-- Semilavorati: una ricetta può produrre sia pezzi vendibili sia un ingrediente interno.
begin;

create table public.preparations (
  recipe_id uuid primary key references public.recipes(id),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  product_id uuid not null unique references public.ingredient_products(id),
  yield_per_batch numeric(10,4) not null check (yield_per_batch > 0 and yield_per_batch < 'NaN'),
  expiry_days integer not null check (expiry_days between 0 and 3650)
);
create index preparations_org on public.preparations(organization_id);
create table public.preparation_runs (
  id uuid primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  recipe_id uuid not null references public.preparations(recipe_id),
  batch_id uuid not null unique references public.ingredient_batches(id) deferrable initially deferred,
  movement_id uuid not null unique references public.inventory_movements(id) deferrable initially deferred,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  doses integer not null check (doses > 0),
  quantity numeric(10,4) not null check (quantity > 0),
  unit_cost numeric(18,8),
  report jsonb not null
);
create index preparation_runs_recipe on public.preparation_runs(recipe_id,created_at desc);
create index preparation_runs_org on public.preparation_runs(organization_id);
alter table public.preparations enable row level security;
alter table public.preparation_runs enable row level security;
revoke all on public.preparations,public.preparation_runs from public,anon,authenticated;
grant select on public.preparations,public.preparation_runs to authenticated;
create trigger trg_whatsapp_forbid_settings before insert or update or delete on public.preparations
  for each row execute function public.fn_whatsapp_forbid_settings();
create policy read_preparations on public.preparations for select to authenticated
  using (organization_id=(select public.current_organization_id()));
create policy read_preparation_runs on public.preparation_runs for select to authenticated
  using (organization_id=(select public.current_organization_id()));

alter table public.production_batch_ingredients
  alter column production_plan_id drop not null,
  add column preparation_run_id uuid references public.preparation_runs(id) deferrable initially deferred,
  add constraint consumption_origin check (num_nonnulls(production_plan_id,preparation_run_id)=1);
create index consumption_preparation on public.production_batch_ingredients(preparation_run_id) where preparation_run_id is not null;
alter table public.inventory_movements
  drop constraint inventory_movements_delta_sign,
  drop constraint inventory_movements_reference_type_check,
  add constraint inventory_movements_reference_type_check check (reference_type in
    ('purchase_order','production_plan','manual','purchase_receipt','sale_line','preparation')),
  add constraint inventory_movements_delta_sign check (
    (movement_type in ('purchase_receipt','initial_stock','sale_reversal','preparation_output') and quantity_delta>0)
    or (movement_type in ('production_usage','waste','return_to_supplier','sale_deduction') and quantity_delta<0)
    or movement_type='manual_adjustment');

-- Le basi si preparano in laboratorio, non si ordinano a un fornitore.
create function public.check_preparation_input() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
declare p public.preparations;
begin
  if tg_table_name='ingredient_products' then
    if (new.unit<>old.unit or new.supplier_id is not null or not new.is_active or new.organization_id<>old.organization_id)
       and exists(select from public.preparations where product_id=old.id) then
      raise exception 'Il semilavorato deve restare attivo, nella sua unità e senza fornitore.' using errcode='P0042';
    end if;
    return new;
  end if;
  select * into p from public.preparations where product_id=new.ingredient_product_id;
  if tg_table_name='inventory_movements' then
    if new.movement_type='preparation_output' then
      if p.recipe_id is null or new.reference_type is distinct from 'preparation' or not exists(
        select from public.preparation_runs r where r.movement_id=new.id and r.id=new.reference_id
          and r.recipe_id=p.recipe_id and r.organization_id=new.organization_id and r.quantity=new.quantity_delta
      ) then raise exception 'Carico di semilavorato non valido.' using errcode='P0042'; end if;
    elsif p.recipe_id is not null and new.movement_type not in ('production_usage','waste') then
      raise exception 'Registra le basi in Produzione. Per lo scarto usa il lotto.' using errcode='P0042';
    end if;
  elsif tg_table_name='ingredient_price_events' then
    if p.recipe_id is not null and (new.source<>'production' or not exists(
      select from public.preparation_runs r where r.id=new.source_id and r.recipe_id=p.recipe_id and r.unit_cost=new.unit_price
    )) then raise exception 'Il costo del semilavorato deriva dai lotti prodotti.' using errcode='P0042'; end if;
  elsif tg_table_name='ingredient_batches' then
    if p.recipe_id is not null and not exists(select from public.preparation_runs where batch_id=new.id and recipe_id=p.recipe_id)
      then raise exception 'Il lotto del semilavorato nasce in Produzione.' using errcode='P0042'; end if;
  elsif p.recipe_id is not null then
    raise exception 'Questo è un semilavorato. Preparalo in laboratorio.' using errcode='P0042';
  end if;
  return new;
end $$;
revoke all on function public.check_preparation_input() from public,anon,authenticated;
create trigger prep_catalog before update on public.ingredient_products for each row execute function public.check_preparation_input();
create trigger prep_stock before insert on public.inventory_movements for each row execute function public.check_preparation_input();
create trigger prep_prices before insert on public.ingredient_price_events for each row execute function public.check_preparation_input();
create trigger prep_lot before insert on public.ingredient_batches for each row execute function public.check_preparation_input();
create trigger prep_orders before insert or update of ingredient_product_id on public.order_line_items for each row execute function public.check_preparation_input();

-- L'inserimento dell'arco avviene sotto lo stesso lock del controllo, anche con due editor aperti.
create function public.check_preparation_graph() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
declare org uuid;
begin
  select organization_id into org from public.recipes where id=new.recipe_id;
  if not exists(select from public.ingredient_products where id=new.ingredient_product_id and organization_id=org) then
    raise exception 'Ingrediente non disponibile.' using errcode='P0045';
  end if;
  if not exists(select from public.preparations where product_id=new.ingredient_product_id) then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended('bases:'||org,0));
  if not exists(select from public.preparations where product_id=new.ingredient_product_id and organization_id=org)
  or exists(
    with recursive upstream(id) as (
      select recipe_id from public.preparations where product_id=new.ingredient_product_id and organization_id=org
      union
      select p.recipe_id from upstream u join public.recipe_ingredients i on i.recipe_id=u.id
        join public.preparations p on p.product_id=i.ingredient_product_id and p.organization_id=org
    ) select from upstream where id=new.recipe_id
  ) then raise exception 'Questa combinazione di semilavorati creerebbe un ciclo o usa una base non disponibile.' using errcode='P0042'; end if;
  return new;
end $$;
revoke all on function public.check_preparation_graph() from public,anon,authenticated;
create trigger prep_graph after insert or update on public.recipe_ingredients for each row execute function public.check_preparation_graph();

-- Sostituzione atomica: se una riga crea un ciclo non si perdono le righe precedenti.
create function public.replace_recipe_lines(p_recipe uuid,p_lines jsonb,p_header jsonb default '{}'::jsonb) returns void
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare org uuid:=public.current_organization_id();
begin
  if org is null or public.current_org_role()='viewer' or jsonb_array_length(p_lines) is null or jsonb_array_length(p_lines)=0
     then raise exception 'Ricetta non modificabile.' using errcode='P0050'; end if;
  perform pg_advisory_xact_lock(hashtextextended('bases:'||org,0));
  perform 1 from public.recipes where id=p_recipe and organization_id=org for update;
  if not found or exists(select from jsonb_array_elements(p_lines) x where not exists(
    select from public.ingredient_products ip where ip.organization_id=org and ip.id=(x->>'ingredientProductId')::uuid
      and public.unit_conversion_factor((x->>'unit')::public.unit_of_measure,ip.unit) is not null
  )) then raise exception 'Ricetta o ingrediente non disponibile.' using errcode='P0045'; end if;
  if p_header<>'{}'::jsonb then
    update public.recipes set
      name=coalesce(p_header->>'name',name),
      category=case when p_header?'category' then p_header->>'category' else category end,
      emoji=case when p_header?'emoji' then p_header->>'emoji' else emoji end,
      base_portions=coalesce((p_header->>'basePortions')::integer,base_portions),
      sell_price_per_portion=case when p_header?'sellPricePerPortion' then (p_header->>'sellPricePerPortion')::numeric else sell_price_per_portion end,
      vat_rate=case when p_header?'vatRate' then (p_header->>'vatRate')::numeric else vat_rate end,
      notes=case when p_header?'notes' then p_header->>'notes' else notes end,
      is_active=coalesce((p_header->>'isActive')::boolean,is_active)
    where id=p_recipe and organization_id=org;
    if not found then raise exception 'Ricetta non modificabile.' using errcode='P0050'; end if;
  end if;
  delete from public.recipe_ingredients where recipe_id=p_recipe;
  insert into public.recipe_ingredients(recipe_id,ingredient_product_id,quantity,unit,sort_order)
    select p_recipe,(x->>'ingredientProductId')::uuid,(x->>'quantity')::numeric,(x->>'unit')::public.unit_of_measure,
      coalesce((x->>'sortOrder')::integer,n-1) from jsonb_array_elements(p_lines) with ordinality t(x,n);
end $$;
revoke all on function public.replace_recipe_lines(uuid,jsonb,jsonb) from public,anon;
grant execute on function public.replace_recipe_lines(uuid,jsonb,jsonb) to authenticated;

create function public.configure_preparation(p_recipe uuid,p_unit public.unit_of_measure,p_yield numeric,p_days integer)
returns uuid language plpgsql security definer set search_path=pg_catalog,public as $$
declare org uuid:=public.current_organization_id(); title text; product uuid;
begin
  if org is null or coalesce(public.current_org_role()::text,'viewer') not in ('owner','baker')
     or public.current_account_type()::text is distinct from 'customer' then
    raise exception 'Permessi insufficienti.' using errcode='P0050';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('bases:'||org,0));
  select name into title from public.recipes where organization_id=org and id=p_recipe and is_active for update;
  if title is null or not exists(select from public.recipe_ingredients where recipe_id=p_recipe)
    then raise exception 'Scegli una ricetta attiva con ingredienti.' using errcode='P0045'; end if;
  if p_unit is null or p_unit not in ('g','kg','ml','l','pz') or p_yield is null or p_yield<=0 or p_yield>=1000000
      or (p_unit='pz' and p_yield<>trunc(p_yield)) or p_yield<>round(p_yield,4) or p_days is null or p_days not between 0 and 3650 then
    raise exception 'Verifica resa, unità e scadenza.' using errcode='P0042';
  end if;
  select product_id into product from public.preparations where recipe_id=p_recipe;
  if product is null then
    insert into public.ingredient_products(organization_id,name,unit)
      values (org,'Base · '||title,p_unit) returning id into product;
    insert into public.preparations values(p_recipe,org,product,p_yield,p_days);
  else
    if not exists(select from public.ingredient_products where id=product and unit=p_unit) then
      raise exception 'L’unità di un semilavorato già configurato non può cambiare.' using errcode='P0042';
    end if;
    update public.preparations set yield_per_batch=p_yield,expiry_days=p_days where recipe_id=p_recipe;
  end if;
  return product;
end $$;
revoke all on function public.configure_preparation(uuid,public.unit_of_measure,numeric,integer) from public,anon;
grant execute on function public.configure_preparation(uuid,public.unit_of_measure,numeric,integer) to authenticated;

-- Motore 092. Il laboratorio usa la stessa allocazione FEFO con origine distinta.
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
  where coalesce(it.actual, (it.batches * coalesce(r.yield_quantity, r.base_portions))::numeric) > 0;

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

-- La validità è scelta dal laboratorio. Giorno zero = scadenza nel giorno di preparazione.
create view public.v_preparations with (security_invoker=true) as
select p.organization_id,p.recipe_id,p.product_id,r.name,r.is_active,i.name as ingredient_name,i.unit,
  p.yield_per_batch,p.expiry_days,i.unit_price,
  least(greatest(coalesce(l.current_quantity,0),0),coalesce(b.usable,0)) as available,
  coalesce(l.current_quantity,0) as on_hand,b.first_expiry,
  last_run.lot_number,last_run.expiry_date,last_run.quantity,last_run.unit_cost,last_run.created_at,
  last_run.report->'consumed' as inputs
from public.preparations p join public.recipes r on r.id=p.recipe_id
join public.ingredient_products i on i.id=p.product_id
left join public.inventory_levels l on l.ingredient_product_id=i.id and l.organization_id=p.organization_id
left join lateral (
  select sum(quantity_remaining) usable,min(expiry_date) first_expiry
  from public.ingredient_batches where ingredient_product_id=i.id and is_active and quantity_remaining>0
    and expiry_date>=(now() at time zone 'Europe/Rome')::date
) b on true
left join lateral (
  select b.lot_number,b.expiry_date,x.quantity,x.unit_cost,x.created_at,x.report from public.preparation_runs x
  join public.ingredient_batches b on b.id=x.batch_id where x.recipe_id=r.id order by x.created_at desc,x.id limit 1
) last_run on true;
revoke all on public.v_preparations from public,anon;
grant select on public.v_preparations to authenticated;

-- Quantità per dose già convertite nell’unità di magazzino. RLS applicata a ciascuna fonte.
create view public.v_preparation_inputs with (security_invoker=true) as
select p.organization_id, p.product_id, ri.id as line_id, i.id as input_id, i.name, i.unit,
  ri.quantity * public.unit_conversion_factor(ri.unit,i.unit) as required,
  coalesce(l.current_quantity,0) as on_hand, i.unit_price, i.supplier_id, s.name as supplier_name
from public.preparations p
join public.recipe_ingredients ri on ri.recipe_id=p.recipe_id
join public.ingredient_products i on i.id=ri.ingredient_product_id and i.organization_id=p.organization_id
left join public.inventory_levels l on l.ingredient_product_id=i.id and l.organization_id=p.organization_id
left join public.suppliers s on s.id=i.supplier_id and s.organization_id=p.organization_id;
revoke all on public.v_preparation_inputs from public,anon;
grant select on public.v_preparation_inputs to authenticated;

create function public.make_preparation(p_recipe uuid,p_doses integer,p_actual numeric,p_key uuid,p_expected text)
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
    'recipe_id',p_recipe,'batches',p_doses,'actual_output',0,'preparation_run_id',run)));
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
revoke all on function public.make_preparation(uuid,integer,numeric,uuid,text) from public,anon;
grant execute on function public.make_preparation(uuid,integer,numeric,uuid,text) to authenticated;

-- Il fabbisogno considera solo la parte ancora da fare e i lotti validi alla data del piano per le basi.
create or replace view public.v_ingredient_requirements
with (security_invoker = on) as
with req as (
  select
    pp.id              as production_plan_id,
    pp.organization_id,
    pp.plan_date,
    pp.status          as plan_status,
    ip.id              as ingredient_product_id,
    ip.name            as ingredient_name,
    ip.sku             as ingredient_sku,
    ip.unit            as unit,
    ip.unit_price      as current_unit_price,
    ip.supplier_id,
    coalesce(
      sum(ri.quantity * (ppi.batch_count - case when pp.status in ('draft','in_progress') then ppi.posted_batch_count else 0 end) * unit_conversion_factor(ri.unit, ip.unit))
        filter (where unit_conversion_factor(ri.unit, ip.unit) is not null),
      0::numeric
    ) as total_required,
    (count(*) filter (where unit_conversion_factor(ri.unit, ip.unit) is null))::integer as excluded_lines,
    coalesce(
      array_agg(distinct ri.recipe_id) filter (where unit_conversion_factor(ri.unit, ip.unit) is null),
      '{}'::uuid[]
    ) as excluded_recipe_ids
  from production_plan_items ppi
  join production_plans    pp on pp.id = ppi.production_plan_id
  join recipe_ingredients  ri on ri.recipe_id = ppi.recipe_id
  join ingredient_products ip on ip.id = ri.ingredient_product_id
  group by pp.id, pp.organization_id, pp.plan_date, pp.status,
           ip.id, ip.name, ip.sku, ip.unit, ip.unit_price, ip.supplier_id
)
select
  r.production_plan_id,
  r.organization_id,
  r.plan_date,
  r.plan_status,
  r.ingredient_product_id,
  r.ingredient_name,
  r.ingredient_sku,
  r.unit,
  r.total_required,
  coalesce(usable.available,il.current_quantity,0)                                    as current_stock,
  greatest(r.total_required - coalesce(usable.available,il.current_quantity,0), 0)    as estimated_shortage,
  r.current_unit_price,
  case when r.current_unit_price is not null
       then greatest(r.total_required - coalesce(usable.available,il.current_quantity,0), 0) * r.current_unit_price
  end                                                                 as estimated_shortage_cost,
  r.supplier_id,
  s.name  as supplier_name,
  s.email as supplier_email,
  r.excluded_lines > 0   as unit_incompatible,
  r.excluded_lines,
  r.excluded_recipe_ids
from req r
left join inventory_levels il on il.ingredient_product_id = r.ingredient_product_id
                             and il.organization_id = r.organization_id
left join lateral (
  select least(greatest(coalesce(il.current_quantity,0),0),coalesce((
    select sum(b.quantity_remaining) from ingredient_batches b where b.ingredient_product_id=p.product_id
      and b.is_active and b.expiry_date>=greatest(r.plan_date,(now() at time zone 'Europe/Rome')::date)
  ),0)) as available from preparations p where p.product_id=r.ingredient_product_id
) usable on true
left join suppliers s on s.id = r.supplier_id;

commit;
