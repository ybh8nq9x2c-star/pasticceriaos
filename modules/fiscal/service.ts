// =============================================================================
// modules/fiscal/service.ts — letture fiscali per sito e agente (stessi numeri).
// =============================================================================

import { createClient } from '@/lib/supabase/server';
import type { Database as GeneratedDatabase } from '@/lib/database.generated';
import { mapSupabaseError } from '@/lib/errors';
import { getFiscalPolicy, requireSession } from '@/modules/identity/service';
import { romeToday } from '@/modules/sales/period';
import { buildMonthlyVat, lastMonths, type MonthlyVat, type VatMonthlyRow, type VatSummaryRegime } from './monthly';

export interface VatMonthlyReport {
  /** Regime che vale per i conti; null = non indicato (nessun riepilogo: l'app lo chiede). */
  regime: VatSummaryRegime;
  months: MonthlyVat[];
}

const lastDayOf = (month: string): string => {
  const [y, m] = month.split('-').map(Number);
  return `${month.slice(0, 8)}${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};

/** Riepilogo IVA degli ultimi `count` mesi (compreso quello in corso), oppure dei mesi indicati. */
export async function getVatMonthly(opts: { count?: number; months?: string[] } = {}): Promise<VatMonthlyReport> {
  await requireSession();
  const months = opts.months && opts.months.length > 0 ? [...opts.months].sort() : lastMonths(romeToday(), opts.count ?? 6);
  const supabase = await createClient<GeneratedDatabase>();
  const [policy, { data, error }] = await Promise.all([
    getFiscalPolicy(),
    supabase.rpc('vat_monthly', { p_from: months[0], p_to: lastDayOf(months[months.length - 1]) }),
  ]);
  const regime: VatSummaryRegime = policy.configured ? policy.regime : null;
  if (error) throw mapSupabaseError(error);
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const rows: VatMonthlyRow[] = (data ?? []).map((r) => ({
    month: String(r.month).slice(0, 10), side: r.side, vatRate: num(r.vat_rate), vatNature: r.vat_nature,
    gross: num(r.gross), taxable: num(r.taxable), tax: num(r.tax), items: Number(r.items ?? 0), recipeRateGross: Number(r.recipe_rate_gross ?? 0),
  }));
  return { regime, months: buildMonthlyVat(rows, months, regime) };
}
