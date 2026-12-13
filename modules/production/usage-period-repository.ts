import { addDays } from '@/lib/business-calendar';
import type { Database } from '@/lib/database.generated';
import { mapSupabaseError } from '@/lib/errors';
import { createClient } from '@/lib/supabase/server';
import { romeDayStartIso } from '@/modules/inventory/answer';
import { usageHistorySchema, usageSummarySchema, type UsageFilter } from './usage-period-schemas';

export async function readUsageSummary(period: NonNullable<UsageFilter['period']>) {
  const db = await createClient<Database>();
  // L'RPC restituisce un solo JSON con tutti gli ingredienti dell'organizzazione corrente.
  const { data, error } = await db.rpc('production_usage_period', { p_from: period.from, p_to: period.to });
  if (error) throw mapSupabaseError(error);
  return usageSummarySchema.parse(data);
}

const PAGE_SIZE = 25;

export async function readUsageHistory(orgId: string, filter: UsageFilter) {
  const db = await createClient<Database>();
  let query = db.from('production_usage_history')
    .select('id,plan_id,posted_at,batches,version_used,usage_lines')
    .eq('organization_id', orgId);
  if (filter.planId) query = query.eq('plan_id', filter.planId);
  if (filter.period) {
    query = query.gte('posted_at', romeDayStartIso(filter.period.from))
      .lt('posted_at', romeDayStartIso(addDays(filter.period.to, 1)));
  }
  const start = (filter.page - 1) * PAGE_SIZE;
  const { data, error } = await query.order('posted_at', { ascending: false })
    .order('id', { ascending: false }).range(start, start + PAGE_SIZE);
  if (error) throw mapSupabaseError(error);
  const rows = usageHistorySchema.parse(data);
  return { rows: rows.slice(0, PAGE_SIZE), hasNext: rows.length > PAGE_SIZE };
}
