import { createClient } from '@/lib/supabase/server';
import { chunked, readAllPages } from '@/lib/supabase/paging';
import { mapSupabaseError } from '@/lib/errors';
import type { Database } from '@/lib/database.generated';

type Functions = Database['public']['Functions'];
export type LotRow = Database['public']['Tables']['allergen_lots']['Row'];

export async function review(id: string, recipe: boolean) {
  const db = await createClient<Database>();
  const { data, error } = await db.rpc('read_allergen_review', { p_id: id, p_recipe: recipe });
  if (error) throw mapSupabaseError(error);
  return data;
}

export async function saveReview(input: Functions['save_allergen_review']['Args']) {
  const db = await createClient<Database>();
  const { error } = await db.rpc('save_allergen_review', input);
  if (error) throw mapSupabaseError(error);
}

export async function preview(id: string) {
  const db = await createClient<Database>();
  const { data, error } = await db.rpc('recipe_allergen_preview', { p_id: id });
  if (error) throw mapSupabaseError(error);
  return data;
}

export async function findLot(org: string, id: string) {
  const db = await createClient<Database>();
  const { data, error } = await db.from('allergen_lots').select('*')
    .eq('organization_id', org).eq('id', id).maybeSingle();
  if (error) throw mapSupabaseError(error);
  return data;
}

export async function lotByCode(org: string, code: string) {
  const db = await createClient<Database>();
  const { data, error } = await db.from('allergen_lots').select('*')
    .eq('organization_id', org).eq('lot_code', code).maybeSingle();
  if (error) throw mapSupabaseError(error);
  return data;
}

export async function latestLots(org: string, filter: { recipeId?: string; producedOn?: string } = {}) {
  const db = await createClient<Database>();
  let query = db.from('allergen_lots').select('*').eq('organization_id', org);
  if (filter.recipeId) query = query.eq('recipe_id', filter.recipeId);
  if (filter.producedOn) query = query.eq('produced_on', filter.producedOn);
  const { data, error } = await query.order('created_at', { ascending: false }).order('id').limit(50);
  if (error) throw mapSupabaseError(error);
  return data;
}

export async function counterLots(org: string, ids: string[], day: string) {
  const db = await createClient<Database>();
  const rows: LotRow[] = [];
  for (const group of chunked(ids)) {
    const { data, error } = await readAllPages((start, end) => db.from('allergen_lots').select('*')
      .eq('organization_id', org).eq('kind', 'finished').eq('produced_on', day).in('recipe_id', group)
      .order('created_at', { ascending: false }).order('id').range(start, end));
    if (error) throw mapSupabaseError(error);
    rows.push(...data);
  }
  return rows;
}
