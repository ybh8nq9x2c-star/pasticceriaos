import type { Database } from '@/lib/database.generated';
import { createClient } from '@/lib/supabase/server';
import { readAllPages } from '@/lib/supabase/paging';
import { mapSupabaseError } from '@/lib/errors';
import { demandContext, type ObservationInput } from './demand-schemas';

export async function readDemandContext(from: string, to: string, targetDay: string) {
  const { data, error } = await (await createClient<Database>()).rpc('analytics_demand', { p_from: from, p_to: to, p_target: targetDay });
  if (error) throw mapSupabaseError(error);
  return demandContext.parse(data);
}

export async function recordDemandObservation(row: ObservationInput) {
  const { data, error } = await (await createClient<Database>()).rpc('record_demand_observation', {
    p_day: row.day, p_recipes: row.recipeIds, p_state: row.state, p_gaps: row.gaps, p_key: row.key,
  });
  if (error) throw mapSupabaseError(error);
  return Number(data);
}

export async function readObservationRecipes(orgId: string) {
  const db = await createClient<Database>();
  const result = await readAllPages((from, to) => db.from('recipes').select('id,name')
    .eq('organization_id', orgId).eq('is_active', true).order('name').order('id').range(from, to));
  if (result.error) throw mapSupabaseError(result.error);
  return result.data;
}

export async function readObservations(orgId: string, start: string, end: string) {
  const db = await createClient<Database>();
  const result = await readAllPages((from, to) => db.from('demand_observations').select('business_day,recipe_id,state')
    .eq('organization_id', orgId).gte('business_day', start).lte('business_day', end)
    .order('id', { ascending: false }).range(from, to));
  if (result.error) throw mapSupabaseError(result.error);
  return result.data;
}
