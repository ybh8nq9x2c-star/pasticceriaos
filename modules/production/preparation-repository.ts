import { createClient } from '@/lib/supabase/server';
import { readAllPages, chunked } from '@/lib/supabase/paging';
import { mapSupabaseError } from '@/lib/errors';
import type { Database } from '@/lib/database.generated';

type Functions = Database['public']['Functions'];
export type Base = Database['public']['Views']['v_preparations']['Row'];

export type Input = Database['public']['Views']['v_preparation_inputs']['Row'];
export type Lot = Pick<Database['public']['Tables']['ingredient_batches']['Row'],
  'ingredient_product_id' | 'expiry_date' | 'quantity_remaining' | 'unit'>;

export async function preparationInputs(org: string) {
  const db = await createClient<Database>();
  const result = await readAllPages((start, end) => db.from('v_preparation_inputs').select('*')
    .eq('organization_id', org).order('line_id').range(start, end));
  if (result.error) throw mapSupabaseError(result.error);
  return result.data;
}

export async function planningLots(org: string, ids: string[]) {
  const db = await createClient<Database>();
  const rows: Lot[] = [];
  for (const group of chunked(ids)) {
    const result = await readAllPages((start, end) => db.from('ingredient_batches')
      .select('ingredient_product_id,expiry_date,quantity_remaining,unit')
      .eq('organization_id', org).eq('is_active', true).gt('quantity_remaining', 0)
      .in('ingredient_product_id', group).order('id').range(start, end));
    if (result.error) throw mapSupabaseError(result.error);
    rows.push(...result.data);
  }
  return rows;
}

export async function findBase(org: string, product: string) {
  const db = await createClient<Database>();
  const { data, error } = await db.from('v_preparations')
    .select('recipe_id,available,first_expiry,lot_number,unit_cost')
    .eq('organization_id', org).eq('product_id', product).maybeSingle();
  if (error) throw mapSupabaseError(error);
  return data;
}

export async function listBases(org: string) {
  const db = await createClient<Database>();
  const result = await readAllPages((start, end) => db.from('v_preparations').select('*')
    .eq('organization_id', org).order('recipe_id').range(start, end));
  if (result.error) throw mapSupabaseError(result.error);
  return result.data;
}

export async function availableBases(org: string) {
  const db = await createClient<Database>();
  const result = await readAllPages((start, end) => db.from('v_preparations').select('recipe_id,product_id,available')
    .eq('organization_id', org).order('product_id').range(start, end));
  if (result.error) throw mapSupabaseError(result.error);
  return result.data;
}

export async function setBase(args: Functions['configure_preparation']['Args']) {
  const db = await createClient<Database>();
  const { error } = await db.rpc('configure_preparation', args);
  if (error) throw mapSupabaseError(error);
}

export async function postBase(args: Functions['make_preparation']['Args'] & { p_usage?: import('./actual-usage').Usage }) {
  const db = await createClient<Database>();
  const { data, error } = args.p_usage
    ? await db.rpc('make_preparation_measured', { ...args, p_usage: args.p_usage })
    : await db.rpc('make_preparation', args);
  if (error) throw mapSupabaseError(error);
  return data;
}
