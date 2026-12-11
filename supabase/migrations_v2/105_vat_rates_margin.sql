-- =============================================================================
-- 105_vat_rates_margin.sql — aliquota IVA su ricette e ingredienti, margine per regime
--
-- Il prezzo di vendita della ricetta è il PREZZO IN VETRINA (quello che paga il
-- cliente). Il margine dipende dal regime (104):
--   • regime non indicato  → come prima della 105: (prezzo − costo) / prezzo
--   • ordinario            → sul prezzo SENZA IVA: prezzo / (1 + aliquota/100).
--                            Senza aliquota sulla ricetta il margine NON si calcola
--                            (mai un'aliquota presunta).
--   • forfettario          → le vendite non hanno IVA; il costo comprende l'IVA
--                            pagata sugli ingredienti. Se a un ingrediente manca
--                            l'aliquota il margine NON si calcola.
-- Aliquote ammesse: 4, 5, 10, 22 (ordinaria e ridotte in vigore). I prezzi degli
-- ingredienti restano IVA esclusa (ADR 007).
-- `margin_basis` dice quale regola ha prodotto `margin_pct` (o perché manca).
-- cost-status.ts replica la stessa regola: se cambi una, cambia l'altra.
-- =============================================================================

alter table public.recipes
  add column if not exists vat_rate numeric(4,2)
    constraint recipes_vat_rate_check check (vat_rate is null or vat_rate in (4, 5, 10, 22));
comment on column public.recipes.vat_rate is
  'Aliquota IVA di vendita del prodotto (4, 5, 10, 22). null = non indicata: mai presunta.';

alter table public.ingredient_products
  add column if not exists vat_rate numeric(4,2)
    constraint ingredient_products_vat_rate_check check (vat_rate is null or vat_rate in (4, 5, 10, 22));
comment on column public.ingredient_products.vat_rate is
  'Aliquota IVA d''acquisto dell''ingrediente (4, 5, 10, 22). null = non indicata. Il prezzo resta IVA esclusa.';

-- Regime che vale per i conti: quello scelto; una società senza scelta è in ordinario.
-- Stesso elenco di forme del vincolo 104 e di modules/identity/fiscal-regime.ts.
create or replace function public.effective_vat_regime(p_regime text, p_legal_form text)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_regime is not null then p_regime
    when p_legal_form in ('srl', 'srls', 'spa', 'sas', 'snc', 'sapa', 'cooperativa') then 'ordinario'
  end;
$$;

create or replace view public.v_recipe_costs
with (security_invoker = on) as
with base as (
  select
    r.id                     as recipe_id,
    r.organization_id,
    r.name,
    r.emoji,
    r.category,
    r.base_portions,
    r.sell_price_per_portion,
    r.is_active,
    r.vat_rate               as sell_vat_rate,
    public.effective_vat_regime(o.vat_regime, o.legal_form::text) as regime,
    count(ri.id)             as ingredient_count,
    count(ri.id) filter (
      where ip.unit_price is not null
        and unit_conversion_factor(ri.unit, ip.unit) is not null
    )                        as priced_ingredient_count,
    sum(ri.quantity * unit_conversion_factor(ri.unit, ip.unit) * ip.unit_price) filter (
      where ip.unit_price is not null
        and unit_conversion_factor(ri.unit, ip.unit) is not null
    )                        as batch_cost,
    count(ri.id) filter (where ip.vat_rate is null) as vat_missing_count,
    sum(ri.quantity * unit_conversion_factor(ri.unit, ip.unit) * ip.unit_price * ip.vat_rate / 100) filter (
      where ip.unit_price is not null
        and unit_conversion_factor(ri.unit, ip.unit) is not null
        and ip.vat_rate is not null
    )                        as purchase_vat_batch
  from recipes r
  join organizations o          on o.id = r.organization_id
  left join recipe_ingredients  ri on ri.recipe_id = r.id
  left join ingredient_products ip on ip.id = ri.ingredient_product_id
  group by r.id, o.id
), costed as (
  select b.*,
    case when b.ingredient_count > 0 and b.ingredient_count = b.priced_ingredient_count
      then b.batch_cost / b.base_portions end as cost_per_portion,
    case
      when b.sell_price_per_portion is null or not (b.sell_price_per_portion > 0) then 'no_sell_price'
      when not (b.ingredient_count > 0 and b.ingredient_count = b.priced_ingredient_count) then 'cost_incomplete'
      when b.regime is null then 'as_entered'
      when b.regime = 'ordinario' and b.sell_vat_rate is null then 'sell_vat_rate_missing'
      when b.regime = 'ordinario' then 'net_of_vat'
      when b.vat_missing_count > 0 then 'purchase_vat_missing'
      else 'vat_as_cost'
    end as margin_basis
  from base b
), priced as (
  select c.*,
    case c.margin_basis
      when 'as_entered'  then c.sell_price_per_portion
      when 'vat_as_cost' then c.sell_price_per_portion
      when 'net_of_vat'  then c.sell_price_per_portion / (1 + c.sell_vat_rate / 100)
    end as revenue_per_portion,
    case c.margin_basis
      when 'as_entered'  then c.cost_per_portion
      when 'net_of_vat'  then c.cost_per_portion
      when 'vat_as_cost' then c.cost_per_portion + coalesce(c.purchase_vat_batch, 0) / c.base_portions
    end as margin_cost_per_portion
  from costed c
)
select
  p.recipe_id,
  p.organization_id,
  p.name,
  p.emoji,
  p.category,
  p.base_portions,
  p.sell_price_per_portion,
  p.is_active,
  p.ingredient_count,
  p.priced_ingredient_count,
  p.batch_cost,
  p.cost_per_portion,
  case when p.revenue_per_portion is not null
    then round((p.revenue_per_portion - p.margin_cost_per_portion) / p.revenue_per_portion * 100, 1)
  end                        as margin_pct,
  p.sell_vat_rate,
  p.vat_missing_count,
  p.margin_basis,
  p.revenue_per_portion,
  p.margin_cost_per_portion
from priced p;

comment on view public.v_recipe_costs is
  'Food cost reale per ricetta da prezzi ingredienti correnti (IVA esclusa). cost_per_portion/margin_pct solo se TUTTI gli ingredienti hanno prezzo e unità convertibile. 105: margin_pct segue il regime IVA dell''organizzazione; margin_basis dice con quale regola (o perché manca).';

create or replace view public.v_recipe_cost_breakdown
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
  ri.sort_order,
  ip.vat_rate
from recipe_ingredients ri
join recipes r              on r.id  = ri.recipe_id
join ingredient_products ip on ip.id = ri.ingredient_product_id;
