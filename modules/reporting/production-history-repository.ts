import { createClient } from '@/lib/supabase/server';
import { readAllPages } from '@/lib/supabase/paging';
import { mapSupabaseError } from '@/lib/errors';
import type { Database } from '@/lib/database.generated';

export async function readProductionDays(org: string, from: string, to: string, ids?: string[]) {
  const db = await createClient<Database>();
  const { data, error } = await readAllPages((start, end) => {
    let q = db.from('v_finished_goods_daily_theoretical')
      .select('business_date,sellable_product_id,produced_qty,sold_qty,wasted_qty')
      .eq('organization_id', org).gte('business_date', from).lte('business_date', to);
    if (ids?.length) q = q.in('sellable_product_id', ids);
    return q.order('business_date').order('sellable_product_id').range(start,end);
  });
  if (error) throw mapSupabaseError(error);
  return data.map(r => ({ day:r.business_date, recipeId:r.sellable_product_id,
    produced:r.produced_qty, sold:r.sold_qty, wasted:r.wasted_qty }));
}
