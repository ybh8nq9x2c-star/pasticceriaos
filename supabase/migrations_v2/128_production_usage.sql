-- 128. Le quantità dichiarate seguono il medesimo scarico FEFO delle quantità stimate.
-- Il confronto storico conserva i dati usati, anche dopo una modifica del ricettario.
begin;

-- Mantiene l'impronta 092 per le ricette a pezzi e distingue le altre unità di resa.
create or replace function public.recipe_fingerprint_for(p_org uuid, p_recipe_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select md5(
    coalesce(r.yield_quantity::text, '-') || '|' || r.base_portions::text || '|' ||
    case when r.yield_quantity is not null and r.yield_unit<>'pz' then r.yield_unit::text||'|' else '' end ||
    coalesce((
      select string_agg(ri.ingredient_product_id::text || ':' || trim_scale(ri.quantity)::text || ':' || ri.unit::text,
                        ',' order by ri.ingredient_product_id, ri.id)
      from recipe_ingredients ri where ri.recipe_id = r.id), ''))
  from recipes r
  where r.id = p_recipe_id and r.organization_id = p_org;
$$;

create function public.production_recipe_version(org uuid, recipe uuid)
returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
  select jsonb_build_object('recipeId',r.id,'name',r.name,
    'fingerprint',public.recipe_fingerprint_for(org,r.id),
    'output',coalesce(r.yield_quantity,r.base_portions),
    'outputUnit',case when r.yield_quantity is null then 'porzioni' else r.yield_unit::text end,
    'lines',coalesce((select jsonb_agg(jsonb_build_object(
      'id',ri.ingredient_product_id,'name',ip.name,'unit',ri.unit,
      'quantity',ri.quantity,'stockUnit',ip.unit) order by ri.sort_order,ri.id)
      from public.recipe_ingredients ri left join public.ingredient_products ip
        on ip.id=ri.ingredient_product_id and ip.organization_id=org where ri.recipe_id=r.id),'[]'))
  from public.recipes r where r.id=recipe and r.organization_id=org
$$;
revoke all on function public.production_recipe_version(uuid,uuid) from public,anon,authenticated;

-- Le righe già aperte prima della migrazione restano senza versione iniziale.
alter table public.production_plan_items add column planned_recipe jsonb;
create function public.capture_planned_recipe() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if tg_op='INSERT' or old.recipe_id<>new.recipe_id or (
      old.production_plan_id<>new.production_plan_id and
      (select organization_id from public.production_plans where id=old.production_plan_id)
      is distinct from (select organization_id from public.production_plans where id=new.production_plan_id))
      or (old.posted_batch_count=old.batch_count and new.batch_count>new.posted_batch_count) then
    new.planned_recipe:=public.production_recipe_version(
      (select organization_id from public.production_plans where id=new.production_plan_id),new.recipe_id);
  else
    new.planned_recipe:=old.planned_recipe;
  end if;
  return new;
end $$;
revoke all on function public.capture_planned_recipe() from public,anon,authenticated;
create trigger capture_planned_recipe before insert or update on public.production_plan_items
  for each row execute function public.capture_planned_recipe();

create or replace function public.save_production_plan(
  p_plan_id   uuid,       -- null = nuovo piano (draft)
  p_plan_date date,
  p_notes     text,
  p_items     jsonb       -- null = non toccare le righe (solo testata)
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user   uuid := auth.uid();
  v_org    uuid := public.current_organization_id();
  v_role   org_role;
  v_id     uuid := p_plan_id;
  v_status plan_status;
  v_bad    text;
begin
  perform public.assert_org_writer('save_production_plan');  -- 074 (P1): viewer = sola lettura
  if v_user is null then
    raise exception 'save_production_plan: utente non autenticato' using errcode = 'P0001';
  end if;
  v_role := public.current_org_role();
  if v_role is null or v_role = 'viewer' then
    raise exception 'Non hai i permessi per modificare la produzione (ruolo in sola lettura).' using errcode = 'P0050';
  end if;

  if p_items is not null then
    select r_id::text into v_bad
    from (select (e ->> 'recipe_id')::uuid as r_id from jsonb_array_elements(p_items) e) x
    where not exists (select 1 from recipes where id = x.r_id and organization_id = v_org)
    limit 1;
    if v_bad is not null then
      raise exception 'Ricetta non trovata in questa organizzazione.' using errcode = 'P0045';
    end if;
  end if;

  if v_id is null then
    insert into production_plans (organization_id, plan_date, status, notes, created_by)
    values (v_org, p_plan_date, 'draft', nullif(trim(p_notes), ''), v_user)
    returning id into v_id;
  else
    select status into v_status from production_plans
    where id = v_id and organization_id = v_org for update;
    if v_status is null then
      raise exception 'Piano di produzione non trovato.' using errcode = 'P0044';
    end if;
    if v_status in ('completed', 'cancelled') then
      raise exception 'Non è possibile modificare un piano in stato %.', v_status using errcode = 'P0040';
    end if;
    update production_plans
    set plan_date = coalesce(p_plan_date, plan_date), notes = nullif(trim(p_notes), ''), updated_at = now()
    where id = v_id;
  end if;

  if p_items is not null then
    if v_status is not null and v_status <> 'draft' then
      raise exception 'Le righe si modificano solo su piani in bozza.' using errcode = 'P0040';
    end if;
    -- infornate già postate (produzione rapida) non si possono togliere
    if exists (
      select 1 from production_plan_items ppi
      where ppi.production_plan_id = v_id and ppi.posted_batch_count > 0
        and ppi.posted_batch_count > coalesce((
          select (e ->> 'batch_count')::integer from jsonb_array_elements(p_items) e
          where (e ->> 'recipe_id')::uuid = ppi.recipe_id limit 1), 0)
    ) then
      raise exception 'Alcune infornate sono già state registrate a magazzino (produzione rapida): non puoi scendere sotto quella quantità.'
        using errcode = 'P0047';
    end if;

    -- Le righe confermate mantengono sia la versione sia le dosi già scaricate.
    delete from production_plan_items i where i.production_plan_id=v_id and not exists(
      select from jsonb_array_elements(p_items) e where (e->>'recipe_id')::uuid=i.recipe_id);
    insert into production_plan_items(production_plan_id, recipe_id, batch_count, notes, sort_order)
    select v_id, (e->>'recipe_id')::uuid, (e->>'batch_count')::integer,
           nullif(trim(e->>'notes'), ''), coalesce((e->>'sort_order')::integer, (ord - 1)::integer)
    from jsonb_array_elements(p_items) with ordinality as t(e,ord)
    on conflict(production_plan_id,recipe_id) do update
      set batch_count=excluded.batch_count, notes=excluded.notes, sort_order=excluded.sort_order;
  end if;
  return v_id;
end;
$$;

create or replace function public.move_plan_items(p_command jsonb,p_request_key uuid)
returns uuid language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  org uuid := public.current_organization_id();
  src date := (p_command->>'from')::date;
  dst date := (p_command->>'to')::date;
  source_plan public.production_plans%rowtype;
  target_plan public.production_plans%rowtype;
  moving uuid[];
  fingerprint text := md5(jsonb_build_array(auth.uid(),p_command)::text);
  previous jsonb;
  checked public.production_plans%rowtype;
  expected jsonb;
  actual jsonb;
  pos integer;
begin
  perform public.assert_org_writer('move_plan_items');
  if p_request_key is null or src is null or dst is null or src=dst then
    raise exception 'Controlla i giorni dello spostamento.' using errcode='P0042';
  end if;
  previous := public.command_replay(org,p_request_key,'production.move',fingerprint);
  if previous is not null then return (previous->>'id')::uuid; end if;
  if dst < (now() at time zone 'Europe/Rome')::date then
    raise exception 'Non puoi spostare il piano nel passato.' using errcode='P0042';
  end if;
  select array_agg(distinct value::uuid) into moving from jsonb_array_elements_text(p_command->'recipes');
  if coalesce(cardinality(moving),0) not between 1 and 40 then
    raise exception 'Scegli le ricette da spostare.' using errcode='P0042';
  end if;
  -- Anche due spostamenti opposti e le rapide prendono i lock nello stesso ordine.
  perform pg_advisory_xact_lock(hashtextextended('plan_day:'||org::text||':'||least(src,dst)::text,0));
  perform pg_advisory_xact_lock(hashtextextended('plan_day:'||org::text||':'||greatest(src,dst)::text,0));
  for checked in select * from public.production_plans
    where organization_id=org and plan_date in (src,dst) order by plan_date for update
  loop
    expected := case when checked.plan_date=src then p_command->'source' else p_command->'target' end;
    perform 1 from public.production_plan_items where production_plan_id=checked.id order by recipe_id for update;
    select coalesce(jsonb_object_agg(recipe_id,jsonb_build_array(batch_count,posted_batch_count)),'{}')
      into actual from public.production_plan_items where production_plan_id=checked.id;
    if checked.status<>'draft' or checked.id is distinct from (expected->>'id')::uuid
       or actual is distinct from expected->'items' then
      raise exception 'Il piano è cambiato. Controlla le dosi prima di spostarle.' using errcode='P0053';
    end if;
    if checked.plan_date=src then source_plan:=checked; else target_plan:=checked; end if;
  end loop;
  if source_plan.id is null or target_plan.id is distinct from (p_command->'target'->>'id')::uuid then
    raise exception 'Il piano è cambiato. Rileggi le due giornate.' using errcode='P0053';
  end if;
  if (select count(*) from public.production_plan_items i join public.recipes r on r.id=i.recipe_id
        where i.production_plan_id=source_plan.id and i.recipe_id=any(moving)
          and i.posted_batch_count=0 and r.organization_id=org) <> cardinality(moving) then
    raise exception 'Puoi spostare solo ricette del piano senza dosi già registrate.' using errcode='P0047';
  end if;

  if target_plan.id is null then
    insert into public.production_plans(organization_id,plan_date,status,created_by)
      values(org,dst,'draft',auth.uid()) returning * into target_plan;
  end if;
  select coalesce(max(sort_order),-1) into pos from public.production_plan_items where production_plan_id=target_plan.id;
  -- Le ricette senza una riga di destinazione si spostano con la versione iniziale.
  -- Una riga non può rappresentare due versioni diverse della stessa ricetta.
  if exists (
    select from public.production_plan_items a join public.production_plan_items b using(recipe_id)
    where a.production_plan_id=source_plan.id and b.production_plan_id=target_plan.id and a.recipe_id=any(moving)
      and (a.planned_recipe->>'fingerprint') is distinct from
        (case when b.batch_count=b.posted_batch_count then public.recipe_fingerprint_for(org,b.recipe_id)
              else b.planned_recipe->>'fingerprint' end)
  ) then
    raise exception 'Le due giornate hanno versioni diverse della stessa ricetta. Controlla i piani.' using errcode='P0274';
  end if;
  with to_move as (
    select i.id,pos+row_number() over(order by i.sort_order,i.id) as seq from public.production_plan_items i
    where i.production_plan_id=source_plan.id and i.recipe_id=any(moving)
      and not exists(select from public.production_plan_items t where t.production_plan_id=target_plan.id and t.recipe_id=i.recipe_id)
  )
  update public.production_plan_items i set production_plan_id=target_plan.id,sort_order=m.seq
    from to_move m where m.id=i.id;
  insert into public.production_plan_items as t(production_plan_id,recipe_id,batch_count,notes,sort_order)
    select target_plan.id,i.recipe_id,i.batch_count,i.notes,pos+row_number() over(order by i.sort_order,i.id)
    from public.production_plan_items i where i.production_plan_id=source_plan.id and i.recipe_id=any(moving)
  on conflict(production_plan_id,recipe_id) do update
    set batch_count=t.batch_count+excluded.batch_count, notes=coalesce(t.notes,excluded.notes);
  delete from public.production_plan_items where production_plan_id=source_plan.id and recipe_id=any(moving);
  update public.production_plans set updated_at=now(),
    status=case when id=source_plan.id and not exists(
      select from public.production_plan_items where production_plan_id=source_plan.id
    ) then 'cancelled'::public.plan_status else status end
  where id in (source_plan.id,target_plan.id);
  perform public.command_store(org,p_request_key,'production.move',fingerprint,jsonb_build_object('id',target_plan.id));
  return target_plan.id;
end $$;

-- Quantità, resa e impronta vengono lette con la stessa istantanea.
create function public.production_versions(p_plan uuid default null,p_recipe uuid default null)
returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
  select coalesce(jsonb_agg(jsonb_build_object('current',public.production_recipe_version(
        public.current_organization_id(),x.id),'planned',x.planned,'total',x.total,'posted',x.posted)
      order by x.id),'[]')
  from (
    select i.recipe_id as id,i.planned_recipe as planned,i.batch_count as total,i.posted_batch_count as posted
    from public.production_plan_items i join public.production_plans p on p.id=i.production_plan_id
    where p.id=p_plan and p.organization_id=public.current_organization_id() and p_recipe is null
    union all
    select r.id,null,1,0 from public.recipes r where r.id=p_recipe and p_plan is null
      and r.organization_id=public.current_organization_id()
  ) x
$$;
revoke all on function public.production_versions(uuid,uuid) from public,anon;
grant execute on function public.production_versions(uuid,uuid) to authenticated;

create table public.production_usage_history (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  posted_at timestamptz not null default now(), performed_by uuid not null,
  plan_id uuid, run_id uuid, recipe_id uuid not null,
  batches integer not null check (batches>0), version_used jsonb not null,
  usage_lines jsonb not null, check (num_nonnulls(plan_id,run_id)=1)
);
create index production_usage_period_idx on public.production_usage_history(organization_id,posted_at);
alter table public.production_usage_history enable row level security;
revoke all on public.production_usage_history from public,anon,authenticated;
grant select on public.production_usage_history to authenticated;
create policy read_production_usage on public.production_usage_history for select to authenticated
  using (organization_id=(select public.current_organization_id()));

-- Confronto a parità di righe misurate. Una sostituzione toglie il previsto dal
-- primo articolo e attribuisce il prelievo reale al secondo, nelle rispettive unità.
create function public.production_usage_period(p_from date,p_to date)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $$
begin
  if p_from is null or p_to is null or p_to<p_from or p_to-p_from>365 then
    raise exception 'Seleziona un periodo da 1 a 366 giorni.' using errcode='P0042';
  end if;
  return (
    with lines as (
      select h.id,h.posted_at,l.* from public.production_usage_history h
      cross join lateral jsonb_to_recordset(h.usage_lines) l(original_id uuid,product_id uuid,
        expected numeric,used numeric,measured boolean,original_unit text,unit text)
      where h.organization_id=public.current_organization_id()
        and h.posted_at>=p_from::timestamp at time zone 'Europe/Rome'
        and h.posted_at<(p_to+1)::timestamp at time zone 'Europe/Rome'
    ), expanded as (
      select original_id as product,original_unit as unit,expected,measured,
        case when product_id=original_id then used else 0 end as used from lines
      union all select product_id,unit,0,true,used from lines where product_id<>original_id
    ), totals as (
      select e.product as id,p.name,e.unit,sum(expected) as expected,sum(used) as posted,
        sum(expected) filter (where measured) as compared,sum(used) filter (where measured) as actual,
        sum(abs(used-expected)) filter (where measured) as absolute_difference,
        count(*) filter (where measured) as declared,count(*) as entries
      from expanded e join public.ingredient_products p on p.id=e.product
      where p.organization_id=public.current_organization_id()
      group by e.product,p.name,e.unit
    ) select coalesce(jsonb_agg(t order by t.name,t.id),'[]') from totals t
  );
end $$;
revoke all on function public.production_usage_period(date,date) from public,anon;
grant execute on function public.production_usage_period(date,date) to authenticated;

create or replace function public.allergen_evidence(org uuid, recipe uuid, consumed jsonb,
    path uuid[] default '{}', shared uuid[] default '{}') returns jsonb
language plpgsql stable set search_path=pg_catalog,public as $$
declare
  title text; payload jsonb:='[]'; entry jsonb; use_row jsonb; batch jsonb;
  line record; review public.allergen_reviews; previous public.allergen_lots; issue text;
begin
  select name into title from public.recipes where id=recipe and organization_id=org;
  if title is null or recipe=any(path) or cardinality(path)>=40 then
    return jsonb_build_array(jsonb_build_object('kind','issue','id',recipe,
      'name',coalesce(title,'Ricetta'),'issue','composizione non ricostruibile'));
  end if;
  select * into review from public.allergen_reviews a where a.recipe_id=recipe and a.organization_id=org;
  entry:=jsonb_build_object('id',recipe,'kind','recipe','name',title);
  if review.context_hash is distinct from public.allergen_context(org,null,recipe) then
    entry:=entry||jsonb_build_object('issue','verifica di laboratorio mancante o da aggiornare');
  else
    entry:=entry||jsonb_build_object('revision',review.revision,'traces',review.traces,
      'reviewedAt',review.reviewed_at,'expiryDays',review.expiry_days);
  end if;
  -- Se cambia la composizione la scheda richiede una nuova verifica.
  if exists(select from jsonb_array_elements(consumed) c where (c->'review_recipes') ? recipe::text) then
    entry:=(entry-'expiryDays')||jsonb_build_object('issue','variante di produzione da verificare');
  end if;
  payload:=payload||entry;
  for line in
    select ri.ingredient_product_id as product,ip.name,ip.id,ip.unit,ri.unit as recipe_unit,b.recipe_id as base
    from public.recipe_ingredients ri
      left join public.ingredient_products ip on ip.id=ri.ingredient_product_id and ip.organization_id=org
      left join public.preparations b on b.product_id=ip.id and b.organization_id=org
    where ri.recipe_id=recipe and consumed is null
    union all
    select ip.id,ip.name,ip.id,ip.unit,ip.unit,b.recipe_id
    from jsonb_array_elements(consumed) c
    join public.ingredient_products ip on ip.id=(c->>'ingredient_product_id')::uuid and ip.organization_id=org
    left join public.preparations b on b.product_id=ip.id and b.organization_id=org
    where (c->'recipes') ? recipe::text
  loop
    entry:=jsonb_build_object('id',coalesce(line.id,recipe),'name',coalesce(line.name,'Ingrediente'));
    issue:=null;
    if line.id is null or public.unit_conversion_factor(line.recipe_unit,line.unit) is null then
      issue:='ingrediente non verificabile o unità incompatibile';
    elsif consumed is not null then
      select x into use_row from jsonb_array_elements(consumed) x
        where x->>'ingredient_product_id'=line.id::text;
      if use_row is null then issue:='scarico non documentato'; end if;
    end if;
    if issue is not null then
      payload:=payload||(entry||jsonb_build_object('kind','issue','issue',issue));
    elsif line.base is null then
      select * into review from public.allergen_reviews a where a.product_id=line.id and a.organization_id=org;
      entry:=entry||jsonb_build_object('kind','ingredient');
      if consumed is not null then
        entry:=entry||jsonb_build_object('lots',use_row->'lots','untrackedQuantity',use_row->'untracked_quantity');
        if coalesce((use_row->>'untracked_quantity')::numeric,0)>0
           and jsonb_array_length(coalesce(use_row->'expired_lots_skipped','[]'::jsonb))>0 then
          payload:=payload||(entry||jsonb_build_object('kind','issue','issue','scarico senza lotto in presenza di lotti scaduti'));
        end if;
      end if;
      if review.context_hash is distinct from public.allergen_context(org,line.id,null) then
        entry:=entry||jsonb_build_object('issue','scheda del fornitore mancante o da aggiornare');
      else
        entry:=entry||jsonb_build_object('revision',review.revision,'composition',review.composition,
          'source',review.source,'contains',review.contains_codes,'traces',review.traces,'reviewedAt',review.reviewed_at);
      end if;
      payload:=payload||entry;
    elsif consumed is null then
      payload:=payload||public.allergen_evidence(org,line.base,null,path||recipe);
    else
      if coalesce(jsonb_array_length(use_row->'lots'),0)=0 or coalesce((use_row->>'untracked_quantity')::numeric,0)>0 then
        payload:=payload||(entry||jsonb_build_object('kind','issue','issue','lotto della base non documentato'));
      end if;
      if line.id=any(shared) and jsonb_array_length(use_row->'lots')>1 then
        payload:=payload||(entry||jsonb_build_object('kind','issue','issue','più lotti condivisi fra ricette, ripartizione da verificare'));
      end if;
      for batch in select * from jsonb_array_elements(use_row->'lots') loop
        select l.* into previous from public.preparation_runs pr join public.allergen_lots l on l.run_id=pr.id
          where pr.batch_id=(batch->>'batch_id')::uuid and pr.recipe_id=line.base
            and pr.organization_id=org and l.organization_id=org;
        if not found then
          payload:=payload||(entry||jsonb_build_object('kind','issue','issue','lotto della base privo di scheda storica'));
        else
          payload:=payload||jsonb_build_object('id',previous.id,'kind','lot','name',previous.name,'lot',previous.lot_code)
            ||previous.evidence;
        end if;
      end loop;
    end if;
  end loop;
  if not found then
    payload:=payload||jsonb_build_object('kind','issue','id',recipe,'name',title,'issue','ricetta senza ingredienti');
  end if;
  -- Conserva la prima occorrenza di ciascuna dichiarazione, anche se raggiunta da più basi.
  return (select jsonb_agg(item order by first_ord) from (
    select item,min(ord) as first_ord from jsonb_array_elements(payload) with ordinality t(item,ord) group by item
  ) d);
end $$;
revoke all on function public.allergen_evidence(uuid,uuid,jsonb,uuid[],uuid[]) from public,anon,authenticated;


create or replace function public.post_production_items(
  p_org uuid, p_plan_id uuid, p_user uuid, p_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_run uuid := (p_items->0->>'preparation_run_id')::uuid;
  v_internal boolean;
  v_item record;
  v_live jsonb; v_planned jsonb; v_version jsonb; v_usage jsonb;
  v_seen integer; v_edit jsonb; v_line jsonb;
  v_original ingredient_products; v_product ingredient_products;
  v_unit unit_of_measure; v_standard numeric; v_amount numeric;
  v_finished record;
  v_evidence jsonb;
  v_shared uuid[];
  v_cost numeric;
  v_expired_quantity numeric;
  v_req      record;
  v_batch    record;
  v_before   numeric(12,4);
  v_mov      uuid;
  v_need     numeric;
  v_bfactor  numeric;
  v_take     numeric;
  v_automatic numeric;
  v_reserved numeric;
  v_lots     jsonb;
  v_expired  jsonb;
  v_today    date := (now() at time zone 'Europe/Rome')::date;
  v_consumed jsonb := '[]'::jsonb;
  v_skipped  jsonb;
  v_output   jsonb;
begin
  if (v_run is null) <> (p_plan_id is not null) then
    raise exception 'Origine della produzione non valida.' using errcode='P0042';
  end if;
  -- La tabella temporanea non deve provenire da una sessione chiamante.
  if to_regclass('pg_temp._pp_items8') is not null then
    drop table pg_temp._pp_items8;
  end if;
  create temp table _pp_items8 (recipe_id uuid, batches integer, actual numeric,version_used jsonb) on commit drop;
  -- Una riga per ricetta: infornate sommate; ottenuto sommato solo se dichiarato su tutte.
  insert into _pp_items8(recipe_id,batches,actual)
  select (e ->> 'recipe_id')::uuid,
         sum((e ->> 'batches')::integer)::integer,
         case when bool_and(e ? 'actual_output' and e ->> 'actual_output' is not null)
              then sum((e ->> 'actual_output')::numeric) end
  from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) e
  where (e ->> 'batches')::integer > 0
  group by (e ->> 'recipe_id')::uuid;

  if exists (select 1 from _pp_items8 where actual is not null and (actual = 'NaN'::numeric or actual < 0 or actual > 1000000 or actual<>round(actual,3))) then
    raise exception 'Indica una resa non negativa con al massimo tre decimali.' using errcode = 'P0042';
  end if;

  -- Il motore riceve solo le dosi residue. Se la scheda è cambiata si
  -- sceglie la versione, senza riscrivere la ricetta o la produzione passata.
  perform 1 from recipes r join _pp_items8 it on it.recipe_id=r.id
    where r.organization_id=p_org order by r.id for share of r;
  perform 1 from recipe_ingredients ri join _pp_items8 it on it.recipe_id=ri.recipe_id
    order by ri.id for share of ri;
  if to_regclass('pg_temp._pp_lines128') is not null then drop table pg_temp._pp_lines128; end if;
  create temp table _pp_lines128 (
    recipe_id uuid,original_id uuid,product_id uuid,original_name text,product_name text,
    original_unit unit_of_measure,unit unit_of_measure,expected numeric,used numeric,measured boolean,
    lot_id uuid,lot_number text,
    primary key(recipe_id,original_id)
  ) on commit drop;

  for v_item in select * from _pp_items8 order by recipe_id loop
    v_live:=public.production_recipe_version(p_org,v_item.recipe_id);
    select e->'usage' into v_usage from jsonb_array_elements(p_items) e
      where (e->>'recipe_id')::uuid=v_item.recipe_id;
    v_usage:=nullif(v_usage,'null'::jsonb);
    v_version:=v_live;
    if v_live is null then
      raise exception 'La ricetta non è disponibile.' using errcode='P0042';
    end if;
    if v_usage is not null and (v_usage->>'recipeId' is distinct from v_item.recipe_id::text
      or v_usage->>'seen' is distinct from v_live->>'fingerprint'
      or (v_usage->>'batches')::integer is distinct from v_item.batches
      or jsonb_typeof(v_usage->'lines') is distinct from 'array') then
      raise exception 'La ricetta o le dosi sono cambiate. Rileggi la produzione.' using errcode='P0274';
    end if;
    select planned_recipe into v_planned from production_plan_items
      where production_plan_id=p_plan_id and recipe_id=v_item.recipe_id;
    if v_planned is not null and v_planned->>'fingerprint'<>v_live->>'fingerprint'
       and (p_items->0->>'source')='plan' then
      if v_usage->>'selected'=v_planned->>'fingerprint' then
        v_version:=v_planned;
      elsif v_usage->>'selected' is distinct from v_live->>'fingerprint' then
        raise exception 'La ricetta % è cambiata. Scegli la versione usata nel dettaglio del piano.',v_live->>'name' using errcode='P0274';
      end if;
    end if;
    if v_usage is not null and v_usage->>'selected' is distinct from v_version->>'fingerprint' then
      raise exception 'La versione della ricetta non corrisponde. Ricarica il piano.' using errcode='P0274';
    end if;
    if jsonb_array_length(v_version->'lines')=0 then
      raise exception 'La ricetta % non ha ingredienti. Completala prima di produrre.',v_version->>'name' using errcode='P0042';
    end if;
    if v_run is not null then
      v_version:=v_version||jsonb_build_object('output',(p_items->0->>'base_yield')::numeric,
        'outputUnit',p_items->0->>'base_unit');
    end if;
    update _pp_items8 set version_used=v_version where recipe_id=v_item.recipe_id;
    v_seen:=0;
    for v_line in select * from jsonb_array_elements(v_version->'lines') loop
      select x into v_edit from jsonb_array_elements(v_usage->'lines') x where x->>'originalId'=v_line->>'id';
      if v_edit is not null then v_seen:=v_seen+1; end if;
      select * into v_original from ingredient_products where id=(v_line->>'id')::uuid and organization_id=p_org for share;
      select * into v_product from ingredient_products where id=coalesce((v_edit->>'productId')::uuid,v_original.id)
        and organization_id=p_org for share;
      v_unit:=(v_line->>'unit')::unit_of_measure;
      if v_original.id is null or v_product.id is null or v_line->>'stockUnit' is distinct from v_original.unit::text
        or unit_conversion_factor(v_unit,v_original.unit) is null or unit_conversion_factor(v_unit,v_product.unit) is null
        or (v_product.id<>v_original.id and (not v_product.is_active or exists(
          select from preparations where product_id in (v_product.id,v_original.id)))) then
        raise exception 'Ingrediente o sostituzione non disponibile. Controlla la ricetta e le unità.' using errcode='P0042';
      end if;
      v_amount:=(v_edit->>'quantity')::numeric;
      if v_edit is not null and (jsonb_typeof(v_edit->'quantity') is distinct from 'number'
          or v_edit->>'productId' is null or v_amount<=0 or v_amount>=100000000
          or v_edit->>'unit' is distinct from v_unit::text) then
        raise exception 'Controlla quantità e unità dei consumi dichiarati.' using errcode='P0042';
      end if;
      v_standard:=(v_line->>'quantity')::numeric*v_item.batches;
      v_amount:=coalesce(v_amount,v_standard)*unit_conversion_factor(v_unit,v_product.unit);
      if v_amount<=0 or v_amount>=1000000 or v_amount<>round(v_amount,4) then
        raise exception 'La dose di % non è rappresentabile in %. Usa una misura più precisa.',v_product.name,v_product.unit using errcode='P0042';
      end if;
      if v_product.unit='pz' and v_amount<>trunc(v_amount)
        and exists(select from preparations where product_id=v_product.id) then
        raise exception 'Il semilavorato % si usa a pezzi interi.',v_product.name using errcode='P0042';
      end if;
      insert into _pp_lines128 values(v_item.recipe_id,v_original.id,v_product.id,v_original.name,v_product.name,
        v_original.unit,v_product.unit,v_standard*unit_conversion_factor(v_unit,v_original.unit),v_amount,v_edit is not null,(v_edit->>'lotId')::uuid,null);
    end loop;
    if v_seen<>jsonb_array_length(v_usage->'lines') then
      raise exception 'Riga di consumo sconosciuta o ripetuta.' using errcode='P0042';
    end if;
  end loop;
  v_skipped:='[]';

  for v_req in
    select product_id as ingredient_product_id,product_name as name,unit,sum(used) as qty,
      coalesce(sum(used) filter(where lot_id is null),0) as automatic,
      jsonb_agg(distinct recipe_id) as recipes,
      jsonb_agg(distinct recipe_id) filter (where used<>expected or original_id<>product_id or
        recipe_id in (select i.recipe_id from _pp_items8 i where i.version_used->>'fingerprint'<>
          public.recipe_fingerprint_for(p_org,i.recipe_id))) as review_recipes
    from _pp_lines128 group by product_id,product_name,unit order by product_id
  loop
    select current_quantity into v_before
    from inventory_levels
    where organization_id = p_org and ingredient_product_id = v_req.ingredient_product_id
    for update;
    v_before := coalesce(v_before, 0);

    v_internal := exists(select from public.preparations where product_id=v_req.ingredient_product_id);
    v_expired_quantity := 0;
    if v_internal or v_run is not null then
      select coalesce(sum(b.quantity_remaining*unit_conversion_factor(b.unit,v_req.unit)),0)
        into v_expired_quantity from ingredient_batches b
        where b.organization_id=p_org and b.ingredient_product_id=v_req.ingredient_product_id
          and b.is_active and b.quantity_remaining>0 and b.expiry_date<v_today;
    end if;
    if (v_internal or v_run is not null) and (v_before-v_expired_quantity < v_req.qty or round(v_req.qty,4) <> v_req.qty) then
      raise exception 'Scorta insufficiente o quantità non rappresentabile per %. Controlla la dose e la giacenza.',v_req.name using errcode='P0042';
    end if;
    insert into inventory_movements (
      organization_id, ingredient_product_id, movement_type, quantity_delta, unit,
      reference_type, reference_id, performed_by, qty_before, qty_after
    ) values (
      p_org, v_req.ingredient_product_id, 'production_usage', -v_req.qty, v_req.unit,
      case when v_run is null then 'production_plan' else 'preparation' end, coalesce(v_run,p_plan_id), p_user, v_before, v_before - v_req.qty
    )
    returning id into v_mov;

    -- Le righe con lotto scelto prenotano quella quantità prima dell'assegnazione
    -- automatica. Le altre dosi usano solo il residuo in ordine di scadenza.
    v_need := v_req.qty;
    v_automatic := v_req.automatic;
    v_lots := '[]'::jsonb;
    for v_batch in
      select id, lot_number, expiry_date, quantity_remaining, unit
      from ingredient_batches
      where organization_id = p_org
        and ingredient_product_id = v_req.ingredient_product_id
        and is_active and quantity_remaining > 0
        -- 066: un lotto SCADUTO (giorno Europe/Rome) non si consuma in automatico.
        and expiry_date >= v_today
      order by expiry_date asc, received_at asc, id
      for update
    loop
      exit when v_need <= 0;
      v_bfactor := unit_conversion_factor(v_req.unit, v_batch.unit);
      continue when v_bfactor is null;
      select coalesce(sum(used),0) into v_reserved from _pp_lines128
        where product_id=v_req.ingredient_product_id and lot_id=v_batch.id;
      if v_reserved*v_bfactor>v_batch.quantity_remaining then
        raise exception 'Il lotto % di % non basta. Controlla il residuo.',v_batch.lot_number,v_req.name using errcode='P0054';
      end if;
      v_take:=least(v_batch.quantity_remaining,(v_reserved+v_automatic)*v_bfactor);
      if v_reserved>0 then
        update _pp_lines128 set lot_number=v_batch.lot_number
          where product_id=v_req.ingredient_product_id and lot_id=v_batch.id;
      end if;
      continue when v_take <= 0;
      if v_take<>round(v_take,4) then
        raise exception 'Il prelievo non è rappresentabile in % per il lotto %.',v_batch.unit,v_batch.lot_number using errcode='P0042';
      end if;
      update ingredient_batches set quantity_remaining = quantity_remaining - v_take where id = v_batch.id;
      insert into production_batch_ingredients (
        organization_id, production_plan_id, ingredient_batch_id,
        ingredient_product_id, quantity_used, unit, inventory_movement_id, preparation_run_id
      ) values (p_org, p_plan_id, v_batch.id, v_req.ingredient_product_id, v_take, v_batch.unit, v_mov, v_run);
      v_lots := v_lots || jsonb_build_object(
        'batch_id', v_batch.id, 'lot_number', v_batch.lot_number,
        'expiry_date', v_batch.expiry_date, 'quantity', v_take, 'unit', v_batch.unit,
        'selected',v_reserved>0);
      v_automatic:=v_automatic-(v_take/v_bfactor-v_reserved);
      v_need := v_need - v_take / v_bfactor;
    end loop;
    if v_need<>v_automatic then
      raise exception 'Il lotto scelto per % è scaduto, esaurito o non disponibile. Rileggi i lotti.',v_req.name using errcode='P0054';
    end if;

    select coalesce(jsonb_agg(jsonb_build_object(
             'batch_id', b.id, 'lot_number', b.lot_number, 'expiry_date', b.expiry_date,
             'quantity_remaining', b.quantity_remaining, 'unit', b.unit)
             order by b.expiry_date, b.id), '[]'::jsonb)
      into v_expired
    from ingredient_batches b
    where b.organization_id = p_org
      and b.ingredient_product_id = v_req.ingredient_product_id
      and b.is_active and b.quantity_remaining > 0
      and b.expiry_date < v_today;

    if v_internal and v_req.unit='pz' and v_req.qty<>trunc(v_req.qty) then
      raise exception 'Il semilavorato % si usa a pezzi interi.',v_req.name using errcode='P0042';
    end if;
    if v_internal and v_need>0 then
      raise exception 'Non ci sono abbastanza lotti utilizzabili di %. Prepara prima la quantità mancante.',v_req.name using errcode='P0042';
    end if;
    -- Per una base conta il costo dei lotti effettivamente scaricati, anche se il
    -- prezzo in anagrafica è cambiato. Per le materie prime vale il prezzo corrente.
    if v_internal then
      select case when count(*)=count(x.unit_cost) then sum((v->>'quantity')::numeric*x.unit_cost) end
        into v_cost from jsonb_array_elements(v_lots) v
        left join public.preparation_runs x on x.batch_id=(v->>'batch_id')::uuid and x.organization_id=p_org;
    else
      select unit_price*v_req.qty into v_cost from ingredient_products
        where id=v_req.ingredient_product_id and organization_id=p_org;
    end if;
    v_consumed := v_consumed || jsonb_build_object(
      'recipes',v_req.recipes,'review_recipes',v_req.review_recipes,
      'line_cost', v_cost, 'is_preparation', v_internal,
      'ingredient_product_id', v_req.ingredient_product_id, 'ingredient_name', v_req.name,
      'quantity', v_req.qty, 'unit', v_req.unit, 'movement_id', v_mov,
      'lots', v_lots, 'untracked_quantity', greatest(v_need, 0),
      'expired_lots_skipped', v_expired);
  end loop;

  insert into public.production_usage_history(organization_id,performed_by,plan_id,run_id,recipe_id,batches,version_used,usage_lines)
  select p_org,p_user,p_plan_id,v_run,it.recipe_id,it.batches,it.version_used,
    (select jsonb_agg(to_jsonb(l)-'recipe_id' order by l.original_id) from _pp_lines128 l where l.recipe_id=it.recipe_id)
  from _pp_items8 it;

  select array_agg(shared.product) into v_shared from (
    select product_id as product from _pp_lines128 group by product_id having count(*)>1
  ) shared;
  for v_finished in
  insert into finished_goods_movements (
    organization_id, recipe_id, movement_type, quantity_delta,
    reference_type, reference_id, performed_by, notes
  )
  select p_org, it.recipe_id, 'production_output',
         coalesce(it.actual, (it.batches * (it.version_used->>'output')::numeric)::numeric),
         'production_plan', p_plan_id, p_user,
         nullif(concat_ws(' · ',
           case when exists(select from _pp_lines128 l where l.recipe_id=it.recipe_id and l.measured)
                then 'Consumi dichiarati in laboratorio' end,
           case when it.actual is not null
                 and it.actual <> (it.batches * (it.version_used->>'output')::numeric)::numeric
                then format('ottenuto %s su %s previsti (dichiarato)',
                            trim_scale(it.actual), it.batches * (it.version_used->>'output')::numeric) end), '')
  from _pp_items8 it
  join recipes r on r.id = it.recipe_id
  where coalesce(it.actual, (it.batches * (it.version_used->>'output')::numeric)::numeric) > 0
  returning id, recipe_id
  loop
    v_evidence:=public.allergen_evidence(p_org,v_finished.recipe_id,v_consumed,'{}',v_shared);
    insert into public.allergen_lots(organization_id,recipe_id,kind,finished_movement_id,name,lot_code,
      produced_on,expires_on,evidence)
    values(p_org,v_finished.recipe_id,'finished',v_finished.id,v_evidence#>>'{0,name}',
      'L-'||to_char(v_today,'YYYYMMDD')||'-'||upper(left(v_finished.id::text,13)),
      v_today,v_today+(v_evidence#>>'{0,expiryDays}')::integer,v_evidence);
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object(
           'recipe_id', it.recipe_id, 'recipe_name', r.name,
           'batches', it.batches,
           'quantity', coalesce(it.actual, (it.batches * (it.version_used->>'output')::numeric)::numeric),
           'expected_quantity', (it.batches * (it.version_used->>'output')::numeric)::numeric,
           'yield_source', case when it.actual is not null then 'declared' else 'recipe' end,
           'recipe_fingerprint',it.version_used->>'fingerprint','recipe_version',it.version_used,
           'declared_usage',exists(select from _pp_lines128 l where l.recipe_id=it.recipe_id and l.measured),
           'ingredients_complete', not exists (
             select 1 from jsonb_array_elements(v_skipped) s where (s ->> 'recipe_id')::uuid = it.recipe_id)
         ) order by r.name), '[]'::jsonb)
    into v_output
  from _pp_items8 it
  join recipes r on r.id = it.recipe_id
  where it.actual is not null or (it.batches * (it.version_used->>'output')::numeric) > 0;

  return jsonb_build_object('version', 8, 'plan_id', p_plan_id, 'posted_at', now(),
                            'consumption_basis', case when exists(select from _pp_lines128 where measured) then 'declared' else 'recipe' end,
                            'consumed', v_consumed, 'skipped', v_skipped, 'output', v_output);
end;
$$;
revoke all on function public.post_production_items(uuid, uuid, uuid, jsonb) from public, anon, authenticated;


create or replace function public.quick_produce_measured(
  p_usage jsonb,
  p_recipe_id            uuid,
  p_batch_count          integer,
  p_plan_date            date default null,
  p_request_key          uuid default null,
  p_actual_output        numeric default null,
  p_expected_fingerprint text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_user   uuid := auth.uid();
  v_org    uuid := public.current_organization_id();
  v_role   org_role;
  v_date   date := coalesce(p_plan_date, (now() at time zone 'Europe/Rome')::date);
  v_plan   uuid;
  v_status plan_status;
  v_report jsonb;
  v_hash   text;
  v_fp     text;
  v_planned integer;   -- infornate della ricetta sul piano PRIMA di questo gesto
  v_posted  integer;   -- di cui già registrate
begin
  if v_user is null then
    raise exception 'quick_produce: utente non autenticato' using errcode = 'P0001';
  end if;
  v_role := public.current_org_role();
  if v_role is null or v_role = 'viewer' then
    raise exception 'Non hai i permessi per registrare produzione (ruolo in sola lettura).' using errcode = 'P0050';
  end if;
  if p_batch_count is null or p_batch_count <= 0 then
    raise exception 'Le infornate devono essere almeno 1.' using errcode = 'P0042';
  end if;
  if p_actual_output is not null and (p_actual_output = 'NaN'::numeric or p_actual_output < 0 or p_actual_output > 1000000) then
    raise exception 'L''ottenuto effettivo non può essere negativo.' using errcode = 'P0042';
  end if;
  if not exists (select 1 from recipes where id = p_recipe_id and organization_id = v_org) then
    raise exception 'Ricetta non trovata in questa organizzazione.' using errcode = 'P0045';
  end if;

  -- Stesso invio ⇒ stesso esito, nessun secondo consumo. Stessa chiave, dati diversi ⇒ P0270.
  v_hash := md5(p_recipe_id::text || '|' || p_batch_count::text || '|' || v_date::text || '|'
                || coalesce(trim_scale(p_actual_output)::text, '-'));
  if p_usage is not null then
    if p_request_key is null then raise exception 'Manca la chiave della produzione.' using errcode='P0042'; end if;
    v_hash:=md5(v_hash||p_usage::text);
  end if;
  v_report := public.command_replay(v_org, p_request_key, 'production.quick', v_hash);
  if v_report is not null then
    return v_report;
  end if;

  -- Versione applicabile: la ricetta e le sue dosi restano ferme per la transazione.
  perform 1 from recipes where id = p_recipe_id for share;
  perform 1 from recipe_ingredients where recipe_id = p_recipe_id for share;
  v_fp := public.recipe_fingerprint_for(v_org, p_recipe_id);
  if p_expected_fingerprint is not null and p_expected_fingerprint <> v_fp then
    raise exception 'La ricetta è cambiata dopo la proposta (dosi o resa): ricontrolla il riepilogo e conferma di nuovo.'
      using errcode = 'P0274';
  end if;

  -- find-or-create del piano del giorno, serializzato per org+giorno
  perform pg_advisory_xact_lock(hashtextextended('plan_day:' || v_org::text || ':' || v_date::text, 0));
  select id, status into v_plan, v_status
  from production_plans where organization_id = v_org and plan_date = v_date
  for update;
  if v_plan is null then
    insert into production_plans (organization_id, plan_date, status, notes, created_by)
    values (v_org, v_date, 'draft', 'Produzione rapida', v_user)
    returning id, status into v_plan, v_status;
  end if;
  if v_status = 'cancelled' then
    raise exception 'Il piano di oggi è annullato: riattivalo o crea il piano prima della produzione rapida.'
      using errcode = 'P0040';
  end if;

  -- Riga della ricetta. 093: le infornate dette contano PRIMA fra quelle che il piano prevede e
  -- non sono ancora registrate; solo l'eccedenza allunga il piano. Prima (063) si sommavano
  -- sempre: piano da 2, «ho sfornato» 1, completamento = 3 infornate scaricate per 2 fatte.
  select batch_count, posted_batch_count into v_planned, v_posted
  from production_plan_items
  where production_plan_id = v_plan and recipe_id = p_recipe_id
  for update;
  v_planned := coalesce(v_planned, 0);
  v_posted  := coalesce(v_posted, 0);
  if v_planned>v_posted and exists (
    select from public.production_plan_items i where i.production_plan_id=v_plan and i.recipe_id=p_recipe_id
      and i.planned_recipe->>'fingerprint'<>v_fp
  ) then
    raise exception 'La ricetta del piano è cambiata. Apri il piano e scegli la versione che hai usato.' using errcode='P0274';
  end if;

  insert into production_plan_items (production_plan_id, recipe_id, batch_count, posted_batch_count, notes)
  values (v_plan, p_recipe_id, p_batch_count, p_batch_count, 'Produzione rapida')
  on conflict (production_plan_id, recipe_id) do update
    set posted_batch_count = production_plan_items.posted_batch_count + excluded.batch_count,
        batch_count        = greatest(production_plan_items.batch_count,
                                      production_plan_items.posted_batch_count + excluded.batch_count);

  v_report := public.post_production_items(
    v_org, v_plan, v_user,
    jsonb_build_array(jsonb_build_object(
      'recipe_id', p_recipe_id, 'batches', p_batch_count, 'actual_output', p_actual_output,'usage',p_usage)));
  -- Come è stato contato rispetto al piano: lo dichiarano la ricevuta e il sito.
  v_report := v_report || jsonb_build_object(
    'plan_status', v_status,
    'plan_line', jsonb_build_object(
      'planned_before', v_planned,
      'posted_before',  v_posted,
      'from_plan',      least(p_batch_count, greatest(v_planned - v_posted, 0)),
      'extra',          greatest(p_batch_count - greatest(v_planned - v_posted, 0), 0),
      'remaining',      greatest(v_planned - v_posted - p_batch_count, 0)));
  if v_status = 'completed' then
    update public.production_plans
       set completion_report = public.append_plan_report(completion_report,v_report)
     where id=v_plan and organization_id=v_org;
  else
    insert into public.production_quick_reports(plan_id,report) values (v_plan,v_report);
  end if;
  perform public.command_store(v_org, p_request_key, 'production.quick', v_hash, v_report);
  return v_report;
end;
$$;
revoke all on function public.quick_produce_measured(jsonb,uuid,integer,date,uuid,numeric,text) from public,anon;
grant execute on function public.quick_produce_measured(jsonb,uuid,integer,date,uuid,numeric,text) to authenticated;

create or replace function public.quick_produce(
  p_recipe_id            uuid,
  p_batch_count          integer,
  p_plan_date            date default null,
  p_request_key          uuid default null,
  p_actual_output        numeric default null,
  p_expected_fingerprint text default null
)
returns jsonb language sql security invoker set search_path=pg_catalog,public as $$
  select public.quick_produce_measured(null,p_recipe_id,p_batch_count,p_plan_date,p_request_key,p_actual_output,p_expected_fingerprint)
$$;


create or replace function public.complete_production_plan_measured(
  p_usage jsonb,
  p_plan_id     uuid,
  p_request_key uuid default null,
  p_actuals     jsonb default null      -- [{ "recipe_id", "actual_output" }]
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_org    uuid;
  v_status plan_status;
  v_user   uuid := auth.uid();
  v_items  jsonb;
  v_report jsonb;
  v_hash   text;
  v_bad    text;
begin
  perform public.assert_org_writer('complete_production_plan');  -- 074 (P1): viewer = sola lettura
  if v_user is null then
    raise exception 'complete_production_plan: utente non autenticato' using errcode = 'P0001';
  end if;
  if p_actuals is not null and jsonb_typeof(p_actuals) <> 'array' then
    raise exception 'Ottenuti non validi.' using errcode = 'P0042';
  end if;

  -- Reinvio della stessa conferma: l'esito registrato, non «già completato».
  v_hash := md5(p_plan_id::text || '|' || coalesce(p_actuals::text, '-'));
  if p_usage is not null then
    if p_request_key is null or jsonb_typeof(p_usage)<>'array' then
      raise exception 'Controlla le dichiarazioni dei consumi.' using errcode='P0042';
    end if;
    v_hash:=md5(v_hash||p_usage::text);
  end if;
  v_report := public.command_replay(public.current_organization_id(), p_request_key, 'production.complete', v_hash);
  if v_report is not null then
    return v_report;
  end if;

  select organization_id, status into v_org, v_status
  from production_plans where id = p_plan_id for update;
  if v_org is null then
    raise exception 'complete_production_plan: piano non trovato' using errcode = 'P0044';
  end if;
  if v_org is distinct from current_organization_id() then
    raise exception 'complete_production_plan: piano di un''altra organizzazione' using errcode = 'P0043';
  end if;
  if v_status = 'completed' then
    raise exception 'complete_production_plan: piano già completato' using errcode = 'P0040';
  end if;
  if v_status = 'cancelled' then
    raise exception 'complete_production_plan: piano cancellato' using errcode = 'P0040';
  end if;

  perform 1 from production_plan_items where production_plan_id = p_plan_id for update;
  -- 074 (P1): ogni ricetta del piano deve essere della stessa organizzazione del piano.
  if exists (
    select 1 from production_plan_items i
    join recipes r on r.id = i.recipe_id
    where i.production_plan_id = p_plan_id and r.organization_id is distinct from v_org
  ) then
    raise exception 'Il piano contiene una ricetta di un''altra organizzazione.' using errcode = 'P0044';
  end if;

  if p_usage is not null and (
    (select count(*) from production_plan_items i where i.production_plan_id=p_plan_id and i.batch_count>i.posted_batch_count)<>jsonb_array_length(p_usage)
    or exists(select from production_plan_items i where i.production_plan_id=p_plan_id and i.batch_count>i.posted_batch_count
      and not exists(select from jsonb_array_elements(p_usage) u where u->>'recipeId'=i.recipe_id::text))
  ) then raise exception 'Il piano è cambiato. Controlla le dosi rimaste.' using errcode='P0274'; end if;
  -- L'ottenuto si dichiara solo per infornate che si registrano ORA.
  select r.name into v_bad
  from jsonb_array_elements(coalesce(p_actuals, '[]'::jsonb)) a
  left join production_plan_items i
    on i.production_plan_id = p_plan_id and i.recipe_id = (a ->> 'recipe_id')::uuid
  left join recipes r on r.id = (a ->> 'recipe_id')::uuid
  where i.id is null or i.batch_count <= i.posted_batch_count
  limit 1;
  if found then
    raise exception 'Per % non ci sono infornate da registrare adesso: l''ottenuto si dichiara quando si registra la produzione.',
      coalesce(v_bad, 'una ricetta') using errcode = 'P0042';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'source','plan','usage',(select u from jsonb_array_elements(p_usage) u where u->>'recipeId'=i.recipe_id::text),
           'recipe_id', i.recipe_id, 'batches', i.batch_count - i.posted_batch_count,
           'actual_output', (select (a ->> 'actual_output')::numeric
                             from jsonb_array_elements(coalesce(p_actuals, '[]'::jsonb)) a
                             where (a ->> 'recipe_id')::uuid = i.recipe_id limit 1))), '[]'::jsonb)
    into v_items
  from production_plan_items i
  where i.production_plan_id = p_plan_id and i.batch_count > i.posted_batch_count;

  v_report := public.post_production_items(v_org, p_plan_id, v_user, v_items);

  update production_plan_items set posted_batch_count = batch_count
  where production_plan_id = p_plan_id;
  update production_plans
  set status = 'completed', completed_at = now(), completion_report = v_report
  where id = p_plan_id;
  perform public.command_store(v_org, p_request_key, 'production.complete', v_hash, v_report);
  return v_report;
end;
$$;
revoke all on function public.complete_production_plan_measured(jsonb,uuid,uuid,jsonb) from public,anon;
grant execute on function public.complete_production_plan_measured(jsonb,uuid,uuid,jsonb) to authenticated;

create or replace function public.complete_production_plan(
  p_plan_id     uuid,
  p_request_key uuid default null,
  p_actuals     jsonb default null      -- [{ "recipe_id", "actual_output" }]
)
returns jsonb language sql security invoker set search_path=pg_catalog,public as $$
  select public.complete_production_plan_measured(null,p_plan_id,p_request_key,p_actuals)
$$;


create function public.make_preparation_measured(
  p_usage jsonb,p_recipe uuid,p_doses integer,p_actual numeric,p_key uuid,p_expected text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  org uuid:=public.current_organization_id(); actor uuid:=auth.uid();
  today date:=(now() at time zone 'Europe/Rome')::date;
  cfg public.preparations; product public.ingredient_products; fp text;
  run uuid:=gen_random_uuid(); batch uuid:=gen_random_uuid(); movement uuid:=gen_random_uuid();
  code text; qty numeric; before_qty numeric; receipt jsonb; digest text; cost numeric; per_unit numeric(18,8);
  consumed jsonb;
begin
  if actor is null or org is null or coalesce(public.current_org_role()::text,'viewer') not in ('owner','baker')
     or public.current_account_type()::text is distinct from 'customer' then
    raise exception 'Permessi insufficienti.' using errcode='P0050';
  end if;
  if p_key is null or p_doses is null or p_doses not between 1 and 100000 or p_actual<=0
    or p_actual>=1000000 or p_actual<>round(p_actual,4) then
    raise exception 'Verifica le dosi e la resa effettiva.' using errcode='P0042';
  end if;
  digest:=md5(jsonb_build_array(p_recipe,p_doses,trim_scale(p_actual),p_expected)::text);
  if p_usage is not null then digest:=md5(digest||p_usage::text); end if;
  receipt:=public.command_replay(org,p_key,'preparation.make',digest);
  if receipt is not null then return receipt; end if;
  perform pg_advisory_xact_lock(hashtextextended('bases:'||org,0));
  perform 1 from public.recipes where id=p_recipe and organization_id=org and is_active for update;
  if not found then raise exception 'Ricetta non disponibile.' using errcode='P0045'; end if;
  select * into cfg from public.preparations where organization_id=org and recipe_id=p_recipe for share;
  if not found then raise exception 'Semilavorato non configurato.' using errcode='P0045'; end if;
  select current_quantity into before_qty from public.inventory_levels
    where ingredient_product_id=cfg.product_id and organization_id=org for update;
  select * into strict product from public.ingredient_products where id=cfg.product_id and organization_id=org for update;
  perform 1 from public.recipe_ingredients where recipe_id=p_recipe for share;
  fp:=public.recipe_fingerprint_for(org,p_recipe);
  if p_expected is distinct from (fp||'|'||trim_scale(cfg.yield_per_batch)||'|'||cfg.expiry_days||'|'||today) then
    raise exception 'La ricetta, la resa o la data è cambiata. Ricarica la pagina.' using errcode='P0274';
  end if;
  qty:=coalesce(p_actual,cfg.yield_per_batch*p_doses);
  if qty>=1000000 or (product.unit='pz' and qty<>trunc(qty)) then
    raise exception 'Controlla la quantità ottenuta. I pezzi devono essere interi.' using errcode='P0042';
  end if;
  -- Zero pezzi a banco, la quantità effettiva entra solo nel registro degli ingredienti.
  receipt:=public.post_production_items(org,null,actor,jsonb_build_array(jsonb_build_object(
    'recipe_id',p_recipe,'batches',p_doses,'actual_output',0,'preparation_run_id',run,'base_yield',cfg.yield_per_batch,'base_unit',product.unit,'usage',p_usage)));
  if jsonb_array_length(receipt->'skipped')<>0 or jsonb_array_length(receipt->'consumed')=0 then
    raise exception 'Rivedi gli ingredienti e le unità della ricetta.' using errcode='P0042';
  end if;
  consumed:=receipt->'consumed';
  select case when count(*)=count(c->>'line_cost') then sum((c->>'line_cost')::numeric) end
    into cost from jsonb_array_elements(consumed) c;
  per_unit:=round(cost/qty,8);
  code:='SL-'||to_char(today,'YYYYMMDD')||'-'||upper(left(run::text,8));
  receipt:=jsonb_build_object('run_id',run,'product_id',product.id,'recipe_id',p_recipe,'fingerprint',fp,
    'lot_number',code,'expiry_date',today+cfg.expiry_days,'quantity',qty,'unit',product.unit,
    'expected',cfg.yield_per_batch*p_doses,'cost',cost,'unit_cost',per_unit,
    'consumed',consumed,'batch_id',batch,'movement_id',movement);
  insert into public.preparation_runs(id,organization_id,recipe_id,batch_id,movement_id,created_by,doses,quantity,unit_cost,report)
    values(run,org,p_recipe,batch,movement,actor,p_doses,qty,per_unit,receipt);
  before_qty:=coalesce(before_qty,0);
  insert into public.inventory_movements(id,organization_id,ingredient_product_id,movement_type,quantity_delta,unit,
    reference_type,reference_id,performed_by,qty_before,qty_after,notes)
    values(movement,org,product.id,'preparation_output',qty,product.unit,'preparation',run,actor,before_qty,before_qty+qty,'Lotto '||code);
  insert into public.ingredient_batches(id,organization_id,ingredient_product_id,lot_number,expiry_date,
    quantity_received,quantity_remaining,unit) values(batch,org,product.id,code,today+cfg.expiry_days,qty,qty,product.unit);
  if per_unit is not null then
    perform public.record_ingredient_price_event(org,product.id,per_unit,product.unit,'production',run,actor,'Costo ingredienti del lotto '||code);
  end if;
  perform public.command_store(org,p_key,'preparation.make',digest,receipt);
  return receipt;
end $$;
revoke all on function public.make_preparation_measured(jsonb,uuid,integer,numeric,uuid,text) from public,anon;
grant execute on function public.make_preparation_measured(jsonb,uuid,integer,numeric,uuid,text) to authenticated;

create or replace function public.make_preparation(p_recipe uuid,p_doses integer,p_actual numeric,p_key uuid,p_expected text)
returns jsonb language sql security invoker set search_path=pg_catalog,public as $$
  select public.make_preparation_measured(null,p_recipe,p_doses,p_actual,p_key,p_expected)
$$;


commit;
