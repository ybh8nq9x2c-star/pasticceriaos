-- 122. Le dichiarazioni valgono per la scheda vista e confermata dal laboratorio.
-- La produzione senza schede resta possibile. La relativa etichetta resta incompleta.
begin;

create table public.allergen_reviews (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  product_id uuid unique references public.ingredient_products(id) on delete cascade,
  recipe_id uuid unique references public.recipes(id) on delete cascade,
  revision uuid primary key default gen_random_uuid(),
  context_hash text not null,
  composition text,
  source text,
  contains_codes text[] not null,
  traces text[] not null,
  expiry_days integer,
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz not null default now(),
  check (num_nonnulls(product_id,recipe_id)=1),
  check (case when product_id is not null then
    source is not null and length(btrim(source)) between 1 and 200 and
    composition is not null and length(btrim(composition)) between 1 and 1000 and expiry_days is null
    else source is null and composition is null and cardinality(contains_codes)=0
      and expiry_days is not null and expiry_days between 0 and 3650 end),
  check (not (contains_codes && traces))
);
create index allergen_reviews_org on public.allergen_reviews(organization_id);
create index allergen_reviews_reviewer on public.allergen_reviews(reviewed_by);
create trigger trg_whatsapp_forbid_settings before insert or update on public.allergen_reviews
  for each row execute function public.fn_whatsapp_forbid_settings();

-- Nessun riempimento retroattivo con dati del giorno corrente.
create table public.allergen_lots (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  recipe_id uuid not null references public.recipes(id),
  kind text not null check (kind in ('base','finished')),
  run_id uuid unique references public.preparation_runs(id),
  finished_movement_id uuid unique references public.finished_goods_movements(id),
  name text not null, lot_code text not null,
  produced_on date not null, expires_on date, created_at timestamptz not null default now(),
  evidence jsonb not null check (jsonb_typeof(evidence)='array'),
  check (num_nonnulls(run_id,finished_movement_id)=1 and (kind='base')=(run_id is not null)),
  unique (organization_id,lot_code)
);
create index allergen_lots_history on public.allergen_lots(organization_id, created_at desc, id);
create index allergen_lots_recipe on public.allergen_lots(recipe_id, produced_on, organization_id);
alter table public.allergen_reviews enable row level security;
alter table public.allergen_lots enable row level security;
revoke all on public.allergen_reviews, public.allergen_lots from public, anon, authenticated;
grant select on public.allergen_reviews, public.allergen_lots to authenticated;
create policy read_reviews on public.allergen_reviews for select to authenticated
  using (organization_id=(select public.current_organization_id()) and (select public.current_account_type())='customer');
create policy read_lot_evidence on public.allergen_lots for select to authenticated
  using (organization_id=(select public.current_organization_id()) and (select public.current_account_type())='customer');

-- Un altro fornitore o una ricetta modificata richiedono una verifica nuova.
create function public.allergen_context(org uuid, product uuid, recipe uuid) returns text
language sql stable set search_path=pg_catalog,public as $$
  select case when product is not null then (
    select md5(jsonb_build_array(p.id,p.name,p.sku,p.unit,p.supplier_id)::text)
    from public.ingredient_products p where p.id=product and p.organization_id=org
      and not exists(select from public.preparations b where b.product_id=product)
  ) else (
    select md5(jsonb_build_array(r.id,r.name,public.recipe_fingerprint_for(org,r.id))::text)
    from public.recipes r where r.id=recipe and r.organization_id=org
  ) end
$$;
revoke all on function public.allergen_context(uuid,uuid,uuid) from public,anon,authenticated;

create function public.read_allergen_review(p_id uuid, p_recipe boolean) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare
  org uuid:=public.current_organization_id();
  product uuid:=case when not p_recipe then p_id end;
  recipe uuid:=case when p_recipe then p_id end;
  ctx text; rev public.allergen_reviews;
begin
  if org is null or public.current_account_type()::text is distinct from 'customer' then return null; end if;
  ctx:=public.allergen_context(org,product,recipe);
  if ctx is null then return null; end if;
  select * into rev from public.allergen_reviews r where r.organization_id=org
    and (r.product_id=product or r.recipe_id=recipe);
  -- Anche il primo salvataggio deve riferirsi all'articolo o alla ricetta aperti a video.
  if not found then
    return jsonb_build_object('revision','new:'||ctx,'stale',false,'reviewedAt',null,
      'source','','composition','','contains','[]'::jsonb,'traces','[]'::jsonb,'expiryDays',null);
  end if;
  return jsonb_build_object('revision',rev.revision||':'||ctx,'stale',ctx<>rev.context_hash,
    'reviewedAt',rev.reviewed_at,'source',rev.source,'composition',rev.composition,
    'contains',rev.contains_codes,'traces',rev.traces,'expiryDays',rev.expiry_days);
end $$;
revoke all on function public.read_allergen_review(uuid,boolean) from public,anon;
grant execute on function public.read_allergen_review(uuid,boolean) to authenticated;

create function public.save_allergen_review(p_id uuid, p_recipe boolean, p_revision text, p_reviewed boolean,
    p_contains text[], p_traces text[], p_composition text default null, p_source text default null, p_days integer default null)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  org uuid:=public.current_organization_id(); actor uuid:=auth.uid();
  product uuid:=case when not p_recipe then p_id end;
  recipe uuid:=case when p_recipe then p_id end;
  codes text[];
  ctx text; previous uuid;
begin
  if actor is null or org is null or coalesce(public.current_org_role()::text,'viewer') not in ('owner','baker')
    or public.current_account_type()::text is distinct from 'customer' then
    raise exception 'Solo il titolare o il laboratorio può confermare una scheda.' using errcode='P0050';
  end if;
  if p_id is null or p_recipe is null or p_reviewed is not true or p_contains is null or p_traces is null
    or coalesce(array_ndims(p_contains),1)>1 or coalesce(array_ndims(p_traces),1)>1 then
    raise exception 'Verifica la scheda e le possibili tracce.' using errcode='P0042';
  end if;
  codes:=p_contains||p_traces;
  if cardinality(codes)<>(select count(distinct code) from unnest(codes) code)
    or not (codes <@ array['wheat','spelt','khorasan','rye','barley','oats','triticale','almond','hazelnut','walnut','cashew','pecan','brazil','pistachio','macadamia','crustacean','egg','fish','peanut','soy','milk','celery','mustard','sesame','sulphite','lupin','mollusc'])
    or (p_recipe and (cardinality(p_contains)>0 or p_days is null or p_days not between 0 and 3650
      or p_composition is not null or p_source is not null))
    or (not p_recipe and (p_days is not null or coalesce(length(btrim(p_source)),0) not between 1 and 200
       or coalesce(length(btrim(p_composition)),0) not between 1 and 1000
       or p_source !~ '[^[:space:]]' or p_composition !~ '[^[:space:]]')) then
    raise exception 'Verifica la scheda e le possibili tracce.' using errcode='P0042';
  end if;
  if p_recipe then
    perform 1 from public.recipes where id=recipe and organization_id=org for update;
  else
    perform 1 from public.ingredient_products where id=product and organization_id=org for update;
  end if;
  ctx:=public.allergen_context(org,product,recipe);
  if ctx is null then raise exception 'Scheda non disponibile.' using errcode='P0045'; end if;
  select revision into previous from public.allergen_reviews r where r.organization_id=org
    and (r.product_id=product or r.recipe_id=recipe) for update;
  if p_revision is distinct from (coalesce(previous::text,'new')||':'||ctx) then
    raise exception 'La scheda è cambiata. Ricarica e verifica i dati.' using errcode='P0274';
  end if;
  if previous is null then
    insert into public.allergen_reviews(organization_id,product_id,recipe_id,context_hash,
      contains_codes,traces,composition,source,expiry_days,reviewed_by)
    values(org,product,recipe,ctx,p_contains,p_traces,btrim(p_composition),btrim(p_source),p_days,actor);
  else
    update public.allergen_reviews set context_hash=ctx,contains_codes=p_contains,traces=p_traces,
      composition=btrim(p_composition),source=btrim(p_source),expiry_days=p_days,reviewed_by=actor,
      reviewed_at=now(),revision=gen_random_uuid() where revision=previous and organization_id=org;
  end if;
end $$;
revoke all on function public.save_allergen_review(uuid,boolean,text,boolean,text[],text[],text,text,integer) from public,anon;
grant execute on function public.save_allergen_review(uuid,boolean,text,boolean,text[],text[],text,text,integer) to authenticated;

-- In anteprima si seguono le ricette correnti. Per il consuntivo si leggono
-- esclusivamente le schede congelate dei lotti effettivamente prelevati.
create function public.allergen_evidence(org uuid, recipe uuid, consumed jsonb,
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
  payload:=payload||entry;
  for line in
    select ri.ingredient_product_id as product,ip.name,ip.id,ip.unit,ri.unit as recipe_unit,b.recipe_id as base
    from public.recipe_ingredients ri
      left join public.ingredient_products ip on ip.id=ri.ingredient_product_id and ip.organization_id=org
      left join public.preparations b on b.product_id=ip.id and b.organization_id=org
    where ri.recipe_id=recipe order by ri.sort_order,ri.id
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

create function public.recipe_allergen_preview(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare org uuid:=public.current_organization_id();
begin
  if org is null or public.current_account_type()::text is distinct from 'customer'
    or not exists(select from public.recipes where id=p_id and organization_id=org) then
    raise exception 'Ricetta non disponibile.' using errcode='P0045';
  end if;
  return public.allergen_evidence(org,p_id,null);
end $$;
revoke all on function public.recipe_allergen_preview(uuid) from public,anon;
grant execute on function public.recipe_allergen_preview(uuid) to authenticated;

create function public.capture_base_allergens() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  insert into public.allergen_lots(organization_id,recipe_id,kind,run_id,name,lot_code,produced_on,expires_on,evidence)
  select new.organization_id,new.recipe_id,'base',new.id,r.name,new.report->>'lot_number',
    (new.created_at at time zone 'Europe/Rome')::date,(new.report->>'expiry_date')::date,
    public.allergen_evidence(new.organization_id,new.recipe_id,new.report->'consumed')
  from public.recipes r where r.id=new.recipe_id and r.organization_id=new.organization_id;
  return new;
end $$;
revoke all on function public.capture_base_allergens() from public,anon,authenticated;
create trigger snapshot_base_allergens after insert on public.preparation_runs
  for each row execute function public.capture_base_allergens();

-- Corpo della 121, con RETURNING sull'uscita a banco. Le stesse righe di scarico
-- della transazione identificano i lotti. Nessuna ricerca dell'ultimo movimento.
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
  create temp table _pp_items8 (recipe_id uuid, batches integer, actual numeric) on commit drop;
  -- Una riga per ricetta: infornate sommate; ottenuto sommato solo se dichiarato su tutte.
  insert into _pp_items8
  select (e ->> 'recipe_id')::uuid,
         sum((e ->> 'batches')::integer)::integer,
         case when bool_and(e ? 'actual_output' and e ->> 'actual_output' is not null)
              then sum((e ->> 'actual_output')::numeric) end
  from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) e
  where (e ->> 'batches')::integer > 0
  group by (e ->> 'recipe_id')::uuid;

  if exists (select 1 from _pp_items8 where actual is not null and (actual = 'NaN'::numeric or actual < 0 or actual > 1000000)) then
    raise exception 'L''ottenuto effettivo non può essere negativo.' using errcode = 'P0042';
  end if;

  -- righe NON scaricabili: saltate e DICHIARATE (060)
  select coalesce(jsonb_agg(jsonb_build_object(
           'recipe_id', r.id, 'recipe_name', r.name,
           'ingredient_product_id', ip.id, 'ingredient_name', case when ip.organization_id=p_org then ip.name else 'Non disponibile' end,
           'quantity', ri.quantity * it.batches,
           'recipe_unit', ri.unit, 'stock_unit', case when ip.organization_id=p_org then ip.unit end,
           'reason', case when ip.organization_id is distinct from p_org
                          then 'ingredient_other_org' else 'unit_incompatible' end
         ) order by r.name, ip.name), '[]'::jsonb)
    into v_skipped
  from _pp_items8 it
  join recipes             r  on r.id = it.recipe_id
  join recipe_ingredients  ri on ri.recipe_id = it.recipe_id
  join ingredient_products ip on ip.id = ri.ingredient_product_id
  where unit_conversion_factor(ri.unit, ip.unit) is null
     or ip.organization_id is distinct from p_org;

  -- Consumo: SEMPRE infornate × ricetta (calcolo). L'ottenuto non lo cambia.
  for v_req in
    select ip.id as ingredient_product_id, ip.name, ip.unit,
           sum(ri.quantity * it.batches * unit_conversion_factor(ri.unit, ip.unit)) as qty
    from _pp_items8 it
    join recipe_ingredients  ri on ri.recipe_id = it.recipe_id
    join ingredient_products ip on ip.id = ri.ingredient_product_id
    where ip.organization_id = p_org
      and unit_conversion_factor(ri.unit, ip.unit) is not null
    group by ip.id, ip.name, ip.unit
    having sum(ri.quantity * it.batches * unit_conversion_factor(ri.unit, ip.unit)) > 0
    order by ip.name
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

    v_need := v_req.qty;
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
      v_take := least(v_batch.quantity_remaining, v_need * v_bfactor);
      continue when v_take <= 0;
      update ingredient_batches set quantity_remaining = quantity_remaining - v_take where id = v_batch.id;
      insert into production_batch_ingredients (
        organization_id, production_plan_id, ingredient_batch_id,
        ingredient_product_id, quantity_used, unit, inventory_movement_id, preparation_run_id
      ) values (p_org, p_plan_id, v_batch.id, v_req.ingredient_product_id, v_take, v_batch.unit, v_mov, v_run);
      v_lots := v_lots || jsonb_build_object(
        'batch_id', v_batch.id, 'lot_number', v_batch.lot_number,
        'expiry_date', v_batch.expiry_date, 'quantity', v_take, 'unit', v_batch.unit);
      v_need := v_need - v_take / v_bfactor;
    end loop;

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
      'line_cost', v_cost, 'is_preparation', v_internal,
      'ingredient_product_id', v_req.ingredient_product_id, 'ingredient_name', v_req.name,
      'quantity', v_req.qty, 'unit', v_req.unit, 'movement_id', v_mov,
      'lots', v_lots, 'untracked_quantity', greatest(v_need, 0),
      'expired_lots_skipped', v_expired);
  end loop;

  -- Finiti: l'ottenuto dichiarato, altrimenti infornate × resa della ricetta.
  select array_agg(shared.product) into v_shared from (
    select ri.ingredient_product_id as product from _pp_items8 it
    join recipe_ingredients ri on ri.recipe_id=it.recipe_id
    join preparations p on p.product_id=ri.ingredient_product_id and p.organization_id=p_org
    group by ri.ingredient_product_id having count(*)>1
  ) shared;
  for v_finished in
  insert into finished_goods_movements (
    organization_id, recipe_id, movement_type, quantity_delta,
    reference_type, reference_id, performed_by, notes
  )
  select p_org, it.recipe_id, 'production_output',
         coalesce(it.actual, (it.batches * coalesce(r.yield_quantity, r.base_portions))::numeric),
         'production_plan', p_plan_id, p_user,
         nullif(concat_ws(' · ',
           case when exists (select 1 from jsonb_array_elements(v_skipped) s
                             where (s ->> 'recipe_id')::uuid = it.recipe_id)
                then 'consumo ingredienti INCOMPLETO: righe saltate (vedi esito del piano)' end,
           case when it.actual is not null
                 and it.actual <> (it.batches * coalesce(r.yield_quantity, r.base_portions))::numeric
                then format('ottenuto %s su %s previsti (dichiarato); consumo ingredienti calcolato dalla ricetta',
                            trim_scale(it.actual), it.batches * coalesce(r.yield_quantity, r.base_portions)) end), '')
  from _pp_items8 it
  join recipes r on r.id = it.recipe_id
  where coalesce(it.actual, (it.batches * coalesce(r.yield_quantity, r.base_portions))::numeric) > 0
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
           'quantity', coalesce(it.actual, (it.batches * coalesce(r.yield_quantity, r.base_portions))::numeric),
           'expected_quantity', (it.batches * coalesce(r.yield_quantity, r.base_portions))::numeric,
           'yield_source', case when it.actual is not null then 'declared' else 'recipe' end,
           'recipe_fingerprint', public.recipe_fingerprint_for(p_org, it.recipe_id),
           'ingredients_complete', not exists (
             select 1 from jsonb_array_elements(v_skipped) s where (s ->> 'recipe_id')::uuid = it.recipe_id)
         ) order by r.name), '[]'::jsonb)
    into v_output
  from _pp_items8 it
  join recipes r on r.id = it.recipe_id
  where it.actual is not null or (it.batches * coalesce(r.yield_quantity, r.base_portions)) > 0;

  return jsonb_build_object('version', 8, 'plan_id', p_plan_id, 'posted_at', now(),
                            'consumption_basis', 'recipe',
                            'consumed', v_consumed, 'skipped', v_skipped, 'output', v_output);
end;
$$;
revoke all on function public.post_production_items(uuid, uuid, uuid, jsonb) from public, anon, authenticated;

commit;
