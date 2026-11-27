-- =============================================================================
-- 070_ingredient_price_precision.sql
-- Pre-V7: precisione dei prezzi convertiti (ADR 007, nota sulla precisione).
--
-- Problema (069): `ingredient_products.unit_price` è NUMERIC(10,4) (003) e la
-- proiezione arrotondava a 4 decimali. Un prezzo al kg proiettato su un prodotto
-- in grammi perdeva la cifra significativa: €0,45/kg → 0,0005 €/g invece di
-- 0,00045 (+11% sul food cost). Stesso caso per l → ml. Anche il registro
-- (`ingredient_price_events.unit_price`, NUMERIC(12,4)) troncava un prezzo
-- inserito direttamente al grammo (0,00045 → 0,0005).
-- La DIREZIONE della conversione (prezzo ÷ fattore, come 053/069) è corretta e
-- non cambia.
--
-- Ora:
--   1. `ingredient_products.unit_price` e `ingredient_price_events.unit_price`
--      → NUMERIC(18,8). L'ALTER TYPE richiede di togliere le viste che leggono la
--      colonna: v_low_stock_alerts, v_inventory_stock_full (008/020),
--      v_ingredient_requirements, v_recipe_costs, v_recipe_cost_breakdown (021).
--      Sono ricreate IDENTICHE (ultima definizione in CHAIN, security_invoker,
--      commenti e grant come l'ACL attuale).
--   2. `fn_ingredient_price_projection` / `fn_ingredient_price_guard`: stesso
--      corpo della 069, arrotondamento alla nuova scala (8) invece di 4.
--   3. Riproiezione: ogni prodotto riprende l'ultimo evento convertito a 8
--      decimali (recupera 0,00045 dove l'evento era in kg/l). Un evento
--      `unknown` del backfill 069 registrato GIÀ arrotondato nell'unità del
--      prodotto resta com'era: la cifra persa non si ricostruisce.
--   4. `v_ingredient_purchase_stats` (021): first/last price erano lo snapshot
--      nell'unità della RIGA d'ordine ma esposti accanto all'unità del PRODOTTO.
--      Ora sono convertiti nell'unità del prodotto (÷ fattore; NULL se la riga
--      non è convertibile). Anche `total_quantity` (stessa vista, stesso
--      difetto) è nell'unità del prodotto; NULL se una riga non è convertibile.
--
-- Fuori scope (stessa scala 10,4, nessuna conversione a valle): snapshot delle
-- righe d'ordine, righe documento, listino. Sono prezzi nell'unità di riga, non
-- proiezioni convertite.
--
-- Tutta la migration in una transazione: se una ricreazione fallisce le viste
-- non restano cancellate.
-- =============================================================================

begin;

-- ── 1. viste dipendenti dalla colonna (e quella da convertire) ───────────────
drop view if exists public.v_low_stock_alerts;
drop view if exists public.v_inventory_stock_full;
drop view if exists public.v_ingredient_requirements;
drop view if exists public.v_recipe_cost_breakdown;
drop view if exists public.v_recipe_costs;
drop view if exists public.v_ingredient_purchase_stats;

-- ── 2. precisione ───────────────────────────────────────────────────────────
alter table public.ingredient_products     alter column unit_price type numeric(18,8);
alter table public.ingredient_price_events alter column unit_price type numeric(18,8);

-- ── 3. proiezione (corpo 069, scala 8) ──────────────────────────────────────
create or replace function public.fn_ingredient_price_projection()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_unit   unit_of_measure;
  v_name   text;
  v_factor numeric;
begin
  select unit, name into v_unit, v_name
  from ingredient_products
  where id = new.ingredient_product_id and organization_id = new.organization_id
  for update;
  if v_unit is null then
    raise exception 'Ingrediente non trovato in questa organizzazione.' using errcode = 'P0045';
  end if;

  v_factor := unit_conversion_factor(new.unit, v_unit);
  if v_factor is null or v_factor = 0 then
    raise exception 'Prezzo in % non convertibile nell''unità di "%" (%).', new.unit, v_name, v_unit
      using errcode = 'P0212';
  end if;

  -- prezzo per unità-prodotto = prezzo per unità-evento ÷ fattore (come 053).
  -- 070: scala della colonna (8), non più 4 (€0,45/kg → 0,00045 €/g).
  perform set_config('bakeryos.price_projection', 'on', true);
  update ingredient_products
     set unit_price = round(new.unit_price / v_factor, 8)
   where id = new.ingredient_product_id;
  perform set_config('bakeryos.price_projection', '', true);
  return null;
end;
$$;
revoke all on function public.fn_ingredient_price_projection() from public, anon, authenticated;

-- ── 4. guard (corpo 069, scala 8 nella riproiezione al cambio di unità) ─────
create or replace function public.fn_ingredient_price_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_projection boolean :=
    coalesce(current_setting('bakeryos.price_projection', true), '') = 'on'
    and not public.is_direct_client_write();
  v_last   record;
  v_factor numeric;
begin
  if tg_op = 'INSERT' then
    -- Il client crea il prodotto SENZA prezzo e lo registra con la RPC.
    -- Un writer di sistema (seed, service role) può: lo registra il trigger
    -- AFTER INSERT come evento `unknown`.
    if new.unit_price is not null and public.is_direct_client_write() then
      raise exception 'Il prezzo si registra con record_ingredient_price, non scrivendo l''anagrafica.'
        using errcode = 'P0214';
    end if;
    return new;
  end if;

  if new.unit_price is distinct from old.unit_price and not v_projection then
    raise exception 'Il prezzo dell''ingrediente si cambia registrando un nuovo prezzo (record_ingredient_price), non scrivendo l''anagrafica.'
      using errcode = 'P0214';
  end if;

  -- Cambio di unità: il prezzo corrente segue l'ultimo evento registrato,
  -- convertito nella nuova unità; se non è convertibile torna «da inserire».
  if new.unit is distinct from old.unit and not v_projection then
    select e.unit_price, e.unit into v_last
    from ingredient_price_events e
    where e.ingredient_product_id = new.id
    order by e.seq desc
    limit 1;
    if v_last is null or v_last.unit_price is null then
      new.unit_price := null;
    else
      v_factor := unit_conversion_factor(v_last.unit, new.unit);
      new.unit_price := case when v_factor is null or v_factor = 0 then null
                             else round(v_last.unit_price / v_factor, 8) end;
    end if;
  end if;

  return new;
end;
$$;
revoke all on function public.fn_ingredient_price_guard() from public, anon, authenticated;

-- ── 5. riproiezione dell'ultimo evento alla nuova scala ─────────────────────
do $$
declare n integer;
begin
  perform set_config('bakeryos.price_projection', 'on', true);
  with last_event as (
    select distinct on (e.ingredient_product_id)
           e.ingredient_product_id, e.unit_price, e.unit
    from ingredient_price_events e
    order by e.ingredient_product_id, e.seq desc
  ), target as (
    select ip.id,
           round(l.unit_price / unit_conversion_factor(l.unit, ip.unit), 8) as price
    from ingredient_products ip
    join last_event l on l.ingredient_product_id = ip.id
    where unit_conversion_factor(l.unit, ip.unit) is not null
      and unit_conversion_factor(l.unit, ip.unit) <> 0
  )
  update ingredient_products ip
     set unit_price = t.price
    from target t
   where ip.id = t.id
     and ip.unit_price is distinct from t.price;
  get diagnostics n = row_count;
  perform set_config('bakeryos.price_projection', '', true);
  raise notice '070: riproiettati alla scala 8 i prezzi di % ingredienti', n;
end $$;

comment on column public.ingredient_products.unit_price is
  'PROIEZIONE (069, ADR 007) dell''ultimo evento di ingredient_price_events, nell''unità del prodotto, '
  'scala 8 (070: €0,45/kg su un prodotto in g = 0,00045 €/g). Si scrive solo registrando un prezzo '
  '(record_ingredient_price); guard P0214 su ogni altra scrittura.';

-- =============================================================================
-- 6. Viste ricreate IDENTICHE (ultima definizione in CHAIN)
-- =============================================================================

-- ── v_low_stock_alerts (008; security_invoker 020) ──────────────────────────
create view public.v_low_stock_alerts
with (security_invoker = on) as
select
  il.organization_id,
  il.ingredient_product_id,
  ip.name                                         as ingredient_name,
  ip.sku                                          as ingredient_sku,
  il.current_quantity,
  il.min_threshold,
  il.unit,
  il.min_threshold - il.current_quantity          as deficit,
  case
    when il.current_quantity <= 0                       then 'out_of_stock'
    when il.current_quantity < il.min_threshold * 0.5  then 'critical'
    else                                                     'low'
  end                                             as alert_level,
  il.last_updated_at,
  ip.supplier_id,
  s.name                                          as supplier_name,
  s.email                                         as supplier_email,
  ip.unit_price
from inventory_levels   il
join ingredient_products ip on ip.id = il.ingredient_product_id
left join suppliers      s  on s.id  = ip.supplier_id
where il.current_quantity < il.min_threshold
   or il.current_quantity <= 0;

comment on view public.v_low_stock_alerts is
  'Ingredienti sotto soglia minima. alert_level: out_of_stock | critical | low.';

-- ── v_inventory_stock_full (008; security_invoker 020) ──────────────────────
create view public.v_inventory_stock_full
with (security_invoker = on) as
select
  il.organization_id,
  il.ingredient_product_id,
  ip.name                                       as ingredient_name,
  ip.sku,
  ip.unit_price,
  il.current_quantity,
  il.min_threshold,
  il.unit,
  il.last_updated_at,
  case
    when il.current_quantity <= 0                      then 'out_of_stock'
    when il.current_quantity < il.min_threshold * 0.5 then 'critical'
    when il.current_quantity < il.min_threshold        then 'low'
    else                                                    'ok'
  end                                           as stock_status,
  greatest(il.min_threshold - il.current_quantity, 0) as deficit,
  ip.supplier_id,
  s.name                                        as supplier_name,
  s.email                                       as supplier_email,
  ip.is_active
from inventory_levels   il
join ingredient_products ip on ip.id = il.ingredient_product_id
left join suppliers      s  on s.id  = ip.supplier_id;

comment on view public.v_inventory_stock_full is
  'Magazzino completo con stato alert calcolato. Tutti i prodotti, anche sopra soglia.';

-- ── v_ingredient_requirements (021) ─────────────────────────────────────────
create view public.v_ingredient_requirements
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
    ip.unit            as unit,            -- unità canonica del prodotto (= unità stock)
    ip.unit_price      as current_unit_price,
    ip.supplier_id,
    -- fabbisogno convertito nell'unità canonica del prodotto
    sum(ri.quantity * ppi.batch_count * coalesce(unit_conversion_factor(ri.unit, ip.unit), 1)) as total_required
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
  coalesce(il.current_quantity, 0)                                    as current_stock,
  greatest(r.total_required - coalesce(il.current_quantity, 0), 0)    as estimated_shortage,
  r.current_unit_price,
  case when r.current_unit_price is not null
       then greatest(r.total_required - coalesce(il.current_quantity, 0), 0) * r.current_unit_price
  end                                                                 as estimated_shortage_cost,
  r.supplier_id,
  s.name  as supplier_name,
  s.email as supplier_email
from req r
left join inventory_levels il on il.ingredient_product_id = r.ingredient_product_id
                             and il.organization_id = r.organization_id
left join suppliers s on s.id = r.supplier_id;

comment on view public.v_ingredient_requirements is
  'Fabbisogno per piano, convertito nell''unità canonica del prodotto. estimated_shortage = max(0, required - stock).';

-- ── v_recipe_costs (021) ────────────────────────────────────────────────────
create view public.v_recipe_costs
with (security_invoker = on) as
select
  r.id                     as recipe_id,
  r.organization_id,
  r.name,
  r.emoji,
  r.category,
  r.base_portions,
  r.sell_price_per_portion,
  r.is_active,
  count(ri.id)             as ingredient_count,
  count(ri.id) filter (
    where ip.unit_price is not null
      and unit_conversion_factor(ri.unit, ip.unit) is not null
  )                        as priced_ingredient_count,
  sum(ri.quantity * unit_conversion_factor(ri.unit, ip.unit) * ip.unit_price) filter (
    where ip.unit_price is not null
      and unit_conversion_factor(ri.unit, ip.unit) is not null
  )                        as batch_cost,
  case
    when count(ri.id) > 0
     and count(ri.id) = count(ri.id) filter (
       where ip.unit_price is not null
         and unit_conversion_factor(ri.unit, ip.unit) is not null
     )
    then sum(ri.quantity * unit_conversion_factor(ri.unit, ip.unit) * ip.unit_price) / r.base_portions
  end                      as cost_per_portion,
  case
    when r.sell_price_per_portion is not null and r.sell_price_per_portion > 0
     and count(ri.id) > 0
     and count(ri.id) = count(ri.id) filter (
       where ip.unit_price is not null
         and unit_conversion_factor(ri.unit, ip.unit) is not null
     )
    then round(
      (r.sell_price_per_portion
        - sum(ri.quantity * unit_conversion_factor(ri.unit, ip.unit) * ip.unit_price) / r.base_portions
      ) / r.sell_price_per_portion * 100, 1)
  end                      as margin_pct
from recipes r
left join recipe_ingredients  ri on ri.recipe_id = r.id
left join ingredient_products ip on ip.id = ri.ingredient_product_id
group by r.id;

comment on view public.v_recipe_costs is
  'Food cost reale per ricetta da prezzi ingredienti correnti. cost_per_portion/margin_pct solo se TUTTI gli ingredienti hanno prezzo e unità convertibile.';

-- ── v_recipe_cost_breakdown (021) ───────────────────────────────────────────
create view public.v_recipe_cost_breakdown
with (security_invoker = on) as
select
  r.organization_id,
  ri.recipe_id,
  ri.id                    as recipe_ingredient_id,
  ri.ingredient_product_id,
  ip.name                  as ingredient_name,
  ri.quantity,
  ri.unit,
  ip.unit                  as price_unit,
  ip.unit_price,
  case
    when ip.unit_price is not null and unit_conversion_factor(ri.unit, ip.unit) is not null
    then ri.quantity * unit_conversion_factor(ri.unit, ip.unit) * ip.unit_price
  end                      as line_cost,
  ri.sort_order
from recipe_ingredients ri
join recipes r              on r.id  = ri.recipe_id
join ingredient_products ip on ip.id = ri.ingredient_product_id;

-- ── v_ingredient_purchase_stats (021) — prezzi e quantità nell'unità del PRODOTTO
-- Stesse colonne, stesso ordine. Cambia solo l'unità di first_price, last_price
-- e total_quantity: prima erano nell'unità della riga d'ordine (es. €/kg) ma
-- l'app li mostrava con l'unità del prodotto (es. /g).
create view public.v_ingredient_purchase_stats
with (security_invoker = on) as
with lines as (
  select
    rol.organization_id,
    rol.ingredient_product_id,
    rol.purchase_order_id,
    rol.received_at,
    rol.quantity_ordered,
    rol.unit_price_snapshot,
    rol.line_total,
    ip.name  as ingredient_name,
    ip.unit  as product_unit,
    nullif(unit_conversion_factor(rol.unit, ip.unit), 0) as factor
  from v_received_order_lines rol
  join ingredient_products ip on ip.id = rol.ingredient_product_id
)
select
  l.organization_id,
  l.ingredient_product_id,
  l.ingredient_name,
  l.product_unit as unit,
  count(distinct l.purchase_order_id)   as orders_count,
  -- NULL se anche una sola riga non è convertibile: niente somme di unità diverse
  case when bool_and(l.factor is not null)
       then sum(l.quantity_ordered * l.factor) end as total_quantity,
  sum(l.line_total)                     as total_spend,
  -- snapshot della riga ÷ fattore = prezzo per unità del prodotto; NULL se la
  -- riga (la prima / l'ultima con prezzo) non è convertibile
  (array_agg(round(l.unit_price_snapshot / l.factor, 8) order by l.received_at asc)
     filter (where l.unit_price_snapshot is not null))[1]  as first_price,
  (array_agg(round(l.unit_price_snapshot / l.factor, 8) order by l.received_at desc)
     filter (where l.unit_price_snapshot is not null))[1]  as last_price,
  max(l.received_at)                    as last_received_at
from lines l
group by l.organization_id, l.ingredient_product_id, l.ingredient_name, l.product_unit;

comment on view public.v_ingredient_purchase_stats is
  'Spesa reale per ingrediente (ordini ricevuti). first/last price dagli snapshot, convertiti nell''unità '
  'del prodotto (070; NULL se la riga non è convertibile) -> variazione prezzo fornitore. total_quantity '
  'nell''unità del prodotto (NULL se una riga non è convertibile).';

-- ── grant: come l'ACL attuale delle viste (default privileges Supabase) ─────
grant all on public.v_low_stock_alerts          to anon, authenticated, service_role;
grant all on public.v_inventory_stock_full      to anon, authenticated, service_role;
grant all on public.v_ingredient_requirements   to anon, authenticated, service_role;
grant all on public.v_recipe_costs              to anon, authenticated, service_role;
grant all on public.v_recipe_cost_breakdown     to anon, authenticated, service_role;
grant all on public.v_ingredient_purchase_stats to anon, authenticated, service_role;

commit;
