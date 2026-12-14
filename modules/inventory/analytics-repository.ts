import type { Database } from '@/lib/database.generated';
import { DatabaseError, mapSupabaseError } from '@/lib/errors';
import { chunked, readAllPages } from '@/lib/supabase/paging';
import { createClient } from '@/lib/supabase/server';
import type { IngredientRequirement } from '@/modules/reporting/types';

// La vista 130 ha già sottratto le dosi registrate dai piani aperti e convertito
// le unità della ricetta in quelle di magazzino. Mai sommare l'intero piano.
export async function listAnalyticsRequirements(orgId: string, today: string, through: string): Promise<IngredientRequirement[]> {
  const db = await createClient<Database>();
  const { data, error } = await readAllPages((start, end) => db.from('v_ingredient_requirements')
    .select('production_plan_id, plan_date, plan_status, ingredient_product_id, ingredient_name, unit, total_required, current_stock, current_unit_price, estimated_shortage, estimated_shortage_cost, supplier_id, supplier_name, unit_incompatible, excluded_lines, excluded_recipe_ids')
    .eq('organization_id', orgId).in('plan_status', ['draft', 'in_progress'])
    .gte('plan_date', today).lte('plan_date', through)
    .order('plan_date').order('production_plan_id').order('ingredient_product_id').range(start, end));
  if (error) throw mapSupabaseError(error);
  return data.map((r) => {
    if (r.total_required == null || !Number.isFinite(r.total_required)) {
      throw new DatabaseError('Fabbisogno del piano non disponibile.');
    }
    return {
      planId: r.production_plan_id, planDate: r.plan_date, planStatus: r.plan_status,
      ingredientProductId: r.ingredient_product_id, ingredientName: r.ingredient_name, unit: r.unit,
      totalRequired: r.total_required, currentStock: r.current_stock ?? 0,
      currentUnitPrice: r.current_unit_price, estimatedShortage: r.estimated_shortage ?? 0,
      estimatedShortageCost: r.estimated_shortage_cost, supplierId: r.supplier_id, supplierName: r.supplier_name,
      unitIncompatible: r.unit_incompatible === true, excludedLines: r.excluded_lines ?? 0,
      excludedRecipeIds: r.excluded_recipe_ids ?? [],
    };
  });
}

// Il dato più recente di v_preparations può riferirsi a un lotto diverso.
// Il costo unitario è quello della singola lavorazione, sulla resa effettiva.
export async function listAnalyticsLotCosts(orgId: string, batchIds: string[]) {
  const db = await createClient<Database>();
  const costs = new Map<string, number | null>();
  // Mantieni il limite di URL per richiesta, con al massimo quattro letture simultanee.
  for (const group of chunked(chunked(batchIds), 4)) {
    const pages = await Promise.all(group.map(ids => db.from('preparation_runs').select('batch_id, unit_cost')
      .eq('organization_id', orgId).in('batch_id', ids)));
    for (const { data, error } of pages) {
      if (error) throw mapSupabaseError(error);
      for (const row of data ?? []) costs.set(row.batch_id, row.unit_cost);
    }
  }
  return costs;
}

// Al banco il registro è distinto. L'uscita di un pezzo non identifica il
// lotto di provenienza, quindi qui si espongono solo saldi per ricetta.
export async function listAnalyticsCounter(orgId: string) {
  const db = await createClient<Database>();
  const { data, error } = await readAllPages((start, end) => db.from('finished_goods_levels')
    .select('recipe_id, current_quantity, recipes!inner(name)')
    .eq('organization_id', orgId).eq('recipes.organization_id', orgId).neq('current_quantity', 0)
    .order('current_quantity').order('recipe_id').range(start, end));
  if (error) throw mapSupabaseError(error);
  return data.map((row) => ({ recipeId: row.recipe_id, name: row.recipes.name, quantity: row.current_quantity }));
}
