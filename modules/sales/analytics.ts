// =============================================================================
// modules/sales/analytics.ts — letture delle vendite per Analytics e agente.
// Aggregati dell'intero periodo nel database (134, analytics_sales_days e
// analytics_products). Giorno operativo Europe/Rome. Sola lettura
// per chiunque faccia parte dell'organizzazione; il regime lo cambia il titolare.
// =============================================================================
import { cache } from 'react';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ValidationError, mapSupabaseError } from '@/lib/errors';
import { readAllPages } from '@/lib/supabase/paging';
import { createClient } from '@/lib/supabase/server';
import { requireSession } from '@/modules/identity/service';
import { daysBetween, type DayCoverage, type SalesDay, type SalesRegime } from './coverage';
import type { SaleView } from './types';

// Le funzioni 090 non sono ancora nei tipi generati: client non tipizzato solo qui.
const db = async (): Promise<SupabaseClient> => (await createClient()) as unknown as SupabaseClient;

const ISO_DAY = z.string().date();
function assertPeriod(from: string, to: string): void {
  if (!ISO_DAY.safeParse(from).success || !ISO_DAY.safeParse(to).success || to < from) throw new ValidationError('Periodo non valido.');
  if (daysBetween(from, to) > 366) throw new ValidationError('Periodo troppo lungo: al più un anno.');
}

export async function getSalesRegime(): Promise<{ regime: SalesRegime; since: string | null; posVerified: boolean }> {
  const session = await requireSession();
  const supabase = await db();
  const [org, pos] = await Promise.all([
    supabase.from('organizations').select('sales_regime, sales_regime_since').eq('id', session.organizationId).single(),
    supabase.from('pos_configs').select('id').eq('organization_id', session.organizationId).eq('is_active', true).not('verified_at', 'is', null).limit(1),
  ]);
  if (org.error) throw mapSupabaseError(org.error);
  if (pos.error) throw mapSupabaseError(pos.error);
  const row = org.data as { sales_regime: SalesRegime; sales_regime_since: string | null };
  return { regime: row.sales_regime, since: row.sales_regime_since, posVerified: (pos.data ?? []).length > 0 };
}

/** Solo il titolare, solo dal sito (dal canale è un'impostazione vietata: P0261). */
export async function setSalesRegime(regime: SalesRegime): Promise<{ regime: SalesRegime; changed: boolean }> {
  await requireSession();
  if (regime !== 'manual' && regime !== 'pos') throw new ValidationError('Regime non valido.');
  const supabase = await db();
  const { data, error } = await supabase.rpc('set_sales_regime', { p_regime: regime });
  if (error) throw mapSupabaseError(error);
  const row = data as { regime: SalesRegime; changed: boolean };
  return { regime: row.regime, changed: row.changed };
}

const num = (v: unknown) => Number(v ?? 0);
const numOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export async function getSalesDaily(from: string, to: string): Promise<SalesDay[]> {
  const session = await requireSession();
  assertPeriod(from, to);
  return readSalesDays(session.organizationId, session.userId, from, to);
}

// React condivide la promessa solo nel render corrente. Sessione e periodo sono
// verificati a ogni ingresso, anche se conti e produzione chiedono gli stessi giorni.
const readSalesDays = cache(async function readSalesDays(
  _organizationId: string, _userId: string, from: string, to: string,
): Promise<SalesDay[]> {
  const supabase = await db();
  const { data, error } = await supabase.rpc('analytics_sales_days', { p_from: from, p_to: to });
  if (error) throw mapSupabaseError(error);
  return ((data ?? []) as Record<string, unknown>[]).map((row) => {
    const r = row.summary as Record<string, unknown>;
    const pendingReturns = num(row.pending_returns);
    const missingClosures = num(row.missing_closures);
    return {
      day: String(r.day), receipts: num(r.receipts), posReceipts: num(r.pos_receipts), manualReceipts: num(r.manual_receipts),
      reversedReceipts: num(r.reversed_receipts), grossAmount: num(r.gross_amount), reversedAmount: num(r.reversed_amount),
      netAmount: num(r.net_amount), amountMissing: num(r.amount_missing), unitsLinked: num(r.units_linked), unitsUnlinked: num(r.units_unlinked),
      pendingEvents: num(r.pending_events), closureReceipts: numOrNull(r.closure_receipts), closureAmount: numOrNull(r.closure_amount),
      missingReceipts: numOrNull(r.missing_receipts), pendingReturns, missingClosures,
      coverage: pendingReturns || missingClosures ? 'incomplete' : r.coverage as DayCoverage,
    };
  });
});

export interface TopProduct { productName: string; recipeId: string | null; linked: boolean; quantity: number; receipts: number; unit: string }

async function productSales(from: string, to: string, ids: string[] | null, limit: number | null): Promise<TopProduct[]> {
  await requireSession();
  assertPeriod(from, to);
  const supabase = await db();
  const { data, error } = await supabase.rpc('analytics_products', { p_from: from, p_to: to, p_ids: ids, p_limit: limit });
  if (error) throw mapSupabaseError(error);
  return ((data ?? []) as Record<string, unknown>[]).map(toProduct);
}

function toProduct(r: Record<string, unknown>): TopProduct {
  return {
    productName: String(r.product_name), recipeId: (r.recipe_id as string | null) ?? null, linked: r.linked === true,
    quantity: num(r.quantity), receipts: num(r.receipts), unit: String(r.unit),
  };
}

export async function getTopProducts(from: string, to: string, limit = 10): Promise<TopProduct[]> {
  return productSales(from, to, null, z.number().int().min(1).max(50).parse(limit));
}

/** Gli ID entrano nella query prima del raggruppamento. Una ricetta può avere più unità. */
export async function getProductsByRecipeIds(from: string, to: string, recipeIds: string[]): Promise<TopProduct[]> {
  return productSales(from, to, z.array(z.string().uuid()).min(1).max(50).parse(recipeIds), null);
}

// L'intero insieme, anche oltre le prime 1.000 combinazioni di ricetta e unità.
// La funzione SQL 134 ordina per quantità, nome, ID e unità prima della paginazione.
export async function getUnitsSold(from: string, to: string): Promise<Array<{ unit: string; quantity: number }>> {
  return (await productTotals(from, to, false)).units;
}

// In Conti la prima pagina contiene già la classifica ordinata dal database.
// Per le pagine successive e per la sola lettura delle quantità bastano due colonne.
export function getSalesProductReport(from: string, to: string) {
  return productTotals(from, to, true);
}

const rankedRow = z.object({
  product_name: z.string(), recipe_id: z.string().uuid().nullable(), linked: z.boolean(),
  unit: z.string(), quantity: z.number().finite().nonnegative(), receipts: z.number().int().nonnegative(),
});

async function productTotals(from: string, to: string, withTop: boolean): Promise<{
  top: TopProduct[];
  units: Array<{ unit: string; quantity: number }>;
}> {
  await requireSession();
  assertPeriod(from, to);
  const supabase = await db();
  let top: TopProduct[] = [];
  const units = z.array(z.object({ unit: z.string(), quantity: z.number().finite().nonnegative() }));
  const { data, error } = await readAllPages(async (start, end) => {
    const first = withTop && start === 0;
    const page = await supabase.rpc('analytics_products', { p_from: from, p_to: to, p_ids: null, p_limit: null })
      .select(first ? 'product_name,recipe_id,linked,quantity,receipts,unit' : 'unit,quantity').range(start, end);
    if (page.error) return { data: null, error: page.error };
    const rows = units.parse(page.data);
    if (first) top = rankedRow.array().parse(page.data?.slice(0, 10)).map(toProduct);
    return { data: rows, error: null };
  });
  if (error) throw mapSupabaseError(error);
  const milli = new Map<string, number>();
  for (const { unit, quantity } of data) milli.set(unit, (milli.get(unit) ?? 0) + Math.round(1000 * Number(quantity)));
  return { top, units: [...milli].map(([unit, total]) => ({ unit, quantity: total / 1000 })) };
}

export interface DaySale extends SaleView { externalStoreId: string }

/** Gli scontrini che compongono un giorno operativo, in ordine di emissione. */
export async function listSalesForDay(day: string, limit = 50, offset = 0): Promise<DaySale[]> {
  await requireSession();
  if (!ISO_DAY.safeParse(day).success) throw new ValidationError('Giorno non valido.');
  const supabase = await db();
  const { data, error } = await supabase.rpc('sales_for_day', { p_day: day, p_limit: limit, p_offset: offset });
  if (error) throw mapSupabaseError(error);
  return ((data ?? []) as Record<string, unknown>[]).map((s) => ({
    id: String(s.id), externalSaleId: String(s.external_sale_id), externalStoreId: String(s.external_store_id ?? ''), source: String(s.source),
    soldAt: String(s.sold_at), status: String(s.status), totalAmount: numOrNull(s.total_amount), lineCount: 0,
  }));
}
