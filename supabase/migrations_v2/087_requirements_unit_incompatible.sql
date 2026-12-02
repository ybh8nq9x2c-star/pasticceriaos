-- =============================================================================
-- 087_requirements_unit_incompatible.sql — D7 (ANALISI_CLAUDE; residuo C19 di VOL-8 §8.2)
--
-- v_ingredient_requirements contava le righe ricetta con unità NON convertibile
-- nell'unità di magazzino con un fattore 1 silenzioso:
--     coalesce(unit_conversion_factor(ri.unit, ip.unit), 1)
-- «200 g» di un ingrediente tenuto a pezzi diventavano «200 pz» di fabbisogno,
-- quindi un «manca» falso e una riga sbagliata nelle bozze d'ordine dai mancanti.
-- Il completamento (post_production_items / complete_production_plan) quelle
-- righe le SALTA: il fabbisogno prometteva un consumo che non sarebbe avvenuto.
--
-- Ora, come lo spec TypeScript del fabbisogno live (modules/production/requirements.ts):
--   · total_required somma SOLO le righe convertibili (0 se non ce ne sono);
--   · le righe escluse sono dichiarate in tre colonne nuove, in coda:
--       unit_incompatible   boolean  almeno una riga ricetta esclusa
--       excluded_lines      integer  quante righe ricetta sono escluse
--       excluded_recipe_ids uuid[]   le ricette da correggere
-- Le colonne esistenti restano, stesso nome, ordine e tipo (CREATE OR REPLACE
-- VIEW): chi legge la vista senza le colonne nuove continua a funzionare.
-- estimated_shortage ed estimated_shortage_cost derivano dal nuovo totale.
-- Grant e security_invoker invariati.
-- =============================================================================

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
      sum(ri.quantity * ppi.batch_count * unit_conversion_factor(ri.unit, ip.unit))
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
  coalesce(il.current_quantity, 0)                                    as current_stock,
  greatest(r.total_required - coalesce(il.current_quantity, 0), 0)    as estimated_shortage,
  r.current_unit_price,
  case when r.current_unit_price is not null
       then greatest(r.total_required - coalesce(il.current_quantity, 0), 0) * r.current_unit_price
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
left join suppliers s on s.id = r.supplier_id;

comment on view public.v_ingredient_requirements is
  'Fabbisogno per piano nell''unità canonica del prodotto. total_required somma solo le righe ricetta convertibili; le altre sono escluse e dichiarate (unit_incompatible, excluded_lines, excluded_recipe_ids), come nel completamento (087). estimated_shortage = max(0, required - stock).';

-- Rollback (manuale): la vista della 070 ha tre colonne in meno, quindi serve
--   drop view public.v_ingredient_requirements; poi ricrearla dalla 070 con i suoi grant.
