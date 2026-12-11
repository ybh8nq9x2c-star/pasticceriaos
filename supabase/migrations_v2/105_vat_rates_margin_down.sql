-- Rollback della 105: le viste tornano alla forma 070, poi cadono le colonne.
drop view if exists public.v_recipe_costs;
drop view if exists public.v_recipe_cost_breakdown;

create view public.v_recipe_costs
with (security_invoker = on) as
select
  r.id as recipe_id, r.organization_id, r.name, r.emoji, r.category, r.base_portions,
  r.sell_price_per_portion, r.is_active,
  count(ri.id) as ingredient_count,
  count(ri.id) filter (where ip.unit_price is not null and unit_conversion_factor(ri.unit, ip.unit) is not null) as priced_ingredient_count,
  sum(ri.quantity * unit_conversion_factor(ri.unit, ip.unit) * ip.unit_price) filter (
    where ip.unit_price is not null and unit_conversion_factor(ri.unit, ip.unit) is not null) as batch_cost,
  case when count(ri.id) > 0 and count(ri.id) = count(ri.id) filter (
      where ip.unit_price is not null and unit_conversion_factor(ri.unit, ip.unit) is not null)
    then sum(ri.quantity * unit_conversion_factor(ri.unit, ip.unit) * ip.unit_price) / r.base_portions end as cost_per_portion,
  case when r.sell_price_per_portion is not null and r.sell_price_per_portion > 0
     and count(ri.id) > 0 and count(ri.id) = count(ri.id) filter (
       where ip.unit_price is not null and unit_conversion_factor(ri.unit, ip.unit) is not null)
    then round((r.sell_price_per_portion
        - sum(ri.quantity * unit_conversion_factor(ri.unit, ip.unit) * ip.unit_price) / r.base_portions
      ) / r.sell_price_per_portion * 100, 1) end as margin_pct
from recipes r
left join recipe_ingredients  ri on ri.recipe_id = r.id
left join ingredient_products ip on ip.id = ri.ingredient_product_id
group by r.id;

create view public.v_recipe_cost_breakdown
with (security_invoker = on) as
select
  r.organization_id, ri.recipe_id, ri.id as recipe_ingredient_id, ri.ingredient_product_id,
  ip.name as ingredient_name, ri.quantity, ri.unit, ip.unit as price_unit, ip.unit_price,
  case when ip.unit_price is not null and unit_conversion_factor(ri.unit, ip.unit) is not null
    then ri.quantity * unit_conversion_factor(ri.unit, ip.unit) * ip.unit_price end as line_cost,
  ri.sort_order
from recipe_ingredients ri
join recipes r              on r.id  = ri.recipe_id
join ingredient_products ip on ip.id = ri.ingredient_product_id;

drop function if exists public.effective_vat_regime(text, text);
alter table public.ingredient_products drop column if exists vat_rate;
alter table public.recipes drop column if exists vat_rate;

comment on view public.v_recipe_costs is
  'Food cost reale per ricetta da prezzi ingredienti correnti. cost_per_portion/margin_pct solo se TUTTI gli ingredienti hanno prezzo e unità convertibile.';
