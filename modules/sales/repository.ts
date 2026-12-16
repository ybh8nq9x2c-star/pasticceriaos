// =============================================================================
// modules/sales/repository.ts
// Accesso DB per il dominio vendite: risoluzione prodotto→ricetta, chiamate RPC
// atomiche (ingest_sale/reverse_sale/relink_sale_lines), viste di lettura.
// Le RPC sono SECURITY DEFINER e fanno l'org-check internamente; le SELECT sono
// org-scoped via RLS (passiamo comunque orgId esplicito, come gli altri moduli).
// Il BOM non si carica più qui: la vendita scala i prodotti finiti (050).
// =============================================================================

import { z } from 'zod';
import type { PickupSale } from './schemas';
import type { ManualCounterSales } from './counter-availability';
import type { Database as GeneratedDatabase } from '@/lib/database.generated';
import type { SupabaseClient } from '@supabase/supabase-js';
import { readAllPages } from '@/lib/supabase/paging';
import { createClient } from '@/lib/supabase/server';
import { mapSupabaseError } from '@/lib/errors';
import type { Json, Database } from '@/lib/database.types';
import type { SaleView, SaleLineView, UnlinkedProduct } from './types';

export async function readCounterPrices(orgId: string, ids?: string[]) {
  if (ids?.length === 0) return [];
  const db = await createClient();
  const result = await readAllPages((from, to) => {
    const query = db.from('recipes').select('id, sell_price_per_portion, base_portions, yield_quantity, yield_unit')
      .eq('organization_id', orgId).order('id').range(from, to);
    return ids ? query.in('id', ids) : query;
  });
  if (result.error) throw mapSupabaseError(result.error);
  return result.data;
}

const norm = (s: string) => s.trim().toLowerCase();

/**
 * Client DB iniettabile. Default = client di SESSIONE (createClient, RLS attiva).
 * Il bordo POS (webhook, NESSUNA sessione) inietta un client SERVICE-ROLE: bypassa
 * RLS, ma tutte le query filtrano comunque `organization_id` ESPLICITO (isolamento
 * tenant garantito a livello applicativo).
 */
export type SalesDb = SupabaseClient<Database>;
const resolveDb = async (client?: SalesDb): Promise<SalesDb> => client ?? ((await createClient()) as unknown as SalesDb);

export interface ResolveRef {
  externalProductRef: string;
  productName: string;
  recipeId?: string | null; // già risolto dall'adapter (prevale)
}

/**
 * Risolve ogni riga in un recipeId con questa precedenza:
 *   1. recipeId esplicito dall'adapter
 *   2. product_mappings (alias POS → ricetta, per la sorgente)
 *   3. match per nome ricetta attiva (su ref o nome prodotto)
 * Ritorna una mappa index-riga → recipeId|null (null = non collegato).
 */
export async function resolveRecipeIds(
  orgId: string,
  source: string,
  refs: ResolveRef[],
  client?: SalesDb,
  opts?: { nameFallback?: boolean },
): Promise<Map<number, string | null>> {
  const supabase = await resolveDb(client);
  const nameFallback = opts?.nameFallback ?? true; // POS: false (mapping ESPLICITO obbligatorio)

  // Le due letture non dipendono l'una dall'altra: partono insieme (un giro di rete in meno prima della scrittura).
  const [mapsRes, recsRes] = await Promise.all([
    supabase
      .from('product_mappings')
      .select('external_product_ref, recipe_id')
      .eq('organization_id', orgId)
      .eq('source', source),
    nameFallback
      ? supabase
          .from('recipes')
          .select('id, name')
          .eq('organization_id', orgId)
          .eq('is_active', true)
      : null,
  ]);
  if (mapsRes.error) throw mapSupabaseError(mapsRes.error);
  if (recsRes?.error) throw mapSupabaseError(recsRes.error);
  const byRef = new Map((mapsRes.data ?? []).map((m) => [norm(m.external_product_ref), m.recipe_id as string]));
  const byName = new Map((recsRes?.data ?? []).map((r) => [norm(r.name), r.id as string]));

  const out = new Map<number, string | null>();
  refs.forEach((r, i) => {
    const explicit = r.recipeId ?? null;
    const viaMap = byRef.get(norm(r.externalProductRef)) ?? null;
    const viaName = nameFallback
      ? byName.get(norm(r.externalProductRef)) ?? byName.get(norm(r.productName)) ?? null
      : null;
    out.set(i, explicit ?? viaMap ?? viaName ?? null);
  });
  return out;
}

// (loadBoms rimossa — 050: il BOM appartiene alla produzione, non alla vendita.)

// ── RPC atomiche ──────────────────────────────────────────────────────────────

const saleEffectSchema = z.object({
  id: z.string().uuid(), total: z.number(), linked: z.number(), absorbed: z.number(),
});

/** La 114 restituisce l'effetto sul banco insieme alla vendita, anche in caso di reinvio. */
export async function ingestWithEffect(payload: Json, client?: SalesDb, systemOrg?: string) {
  const supabase = client
    ? client as unknown as SupabaseClient<GeneratedDatabase>
    : await createClient<GeneratedDatabase>();
  const { data, error } = await supabase.rpc('ingest_sale_with_effect', { p_payload: payload, p_org: systemOrg });
  if (error) throw mapSupabaseError(error);
  return saleEffectSchema.parse(data);
}

export async function registerPickupSale(payload: Json, pickup: PickupSale) {
  const db = await createClient<GeneratedDatabase>();
  const { data, error } = await db.rpc('register_pickup_sale', {
    p_order_id: pickup.orderId, p_payload: payload, p_expected_paid: pickup.expectedPaid,
    p_collect: pickup.collect, p_request_key: pickup.requestKey,
  });
  if (error) throw mapSupabaseError(error);
  return saleEffectSchema.parse(data);
}

/** Storno atomico (movimenti inversi). Idempotente lato DB (status guard). */
export async function reverseSaleRpc(saleId: string, client?: SalesDb): Promise<void> {
  const supabase = await resolveDb(client);
  const { error } = await supabase.rpc('reverse_sale', { p_sale_id: saleId });
  if (error) throw mapSupabaseError(error);
}

/** Storno org-esplicito, attore di SISTEMA (bordo POS). Idempotente. */
export async function reverseSaleSystemRpc(orgId: string, saleId: string, client: SalesDb): Promise<void> {
  const { error } = await client.rpc('reverse_sale_system', { p_org: orgId, p_sale_id: saleId });
  if (error) throw mapSupabaseError(error);
}

/** Cerca una vendita per chiave esterna (per lo storno di un void POS). null se assente. */
export async function findSaleIdByExternal(
  orgId: string,
  source: string,
  externalSaleId: string,
  client?: SalesDb,
  externalStoreId = '',
): Promise<string | null> {
  const supabase = await resolveDb(client);
  const { data, error } = await supabase
    .from('sales')
    .select('id')
    .eq('organization_id', orgId)
    .eq('source', source)
    // external_store_id è 090 (non ancora nei tipi generati): l'identità è nel suo negozio.
    .eq('external_store_id' as 'external_sale_id', externalStoreId)
    .eq('external_sale_id', externalSaleId)
    .maybeSingle();
  if (error) throw mapSupabaseError(error);
  return (data?.id as string) ?? null;
}

/** Righe da ricollegare per relink_sale_lines (formato RPC). */
export interface RelinkLine {
  sale_line_id: string;
  recipe_id: string;
  quantity: number;
}

/**
 * Ricollega righe unlinked di una vendita ESISTENTE (post-correzione mapping):
 * RPC atomica — aggiorna righe, scala i prodotti finiti, ricalcola lo stato.
 */
export async function relinkSaleLinesRpc(saleId: string, lines: RelinkLine[], client?: SalesDb): Promise<number> {
  const supabase = await resolveDb(client);
  const { data, error } = await supabase.rpc('relink_sale_lines', {
    p_sale_id: saleId,
    p_lines: lines as unknown as Json,
  });
  if (error) throw mapSupabaseError(error);
  return (data as number) ?? 0;
}

// ── Viste di lettura ──────────────────────────────────────────────────────────

export async function listRecentSales(orgId: string, limit = 50): Promise<SaleView[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('sales')
    .select('id, external_sale_id, source, sold_at, status, total_amount, sale_lines(count)')
    .eq('organization_id', orgId)
    .order('sold_at', { ascending: false })
    .limit(limit);
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((s) => {
    const row = s as unknown as {
      id: string;
      external_sale_id: string;
      source: string;
      sold_at: string;
      status: string;
      total_amount: number | null;
      sale_lines: { count: number }[];
    };
    return {
      id: row.id,
      externalSaleId: row.external_sale_id,
      source: row.source,
      soldAt: row.sold_at,
      status: row.status,
      totalAmount: row.total_amount,
      lineCount: row.sale_lines?.[0]?.count ?? 0,
    };
  });
}

export async function listSaleLines(orgId: string, saleId: string): Promise<SaleLineView[]> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase
    .from('sale_lines')
    .select('id, external_product_ref, product_name_snapshot, recipe_id, quantity, status, exception, absorbed_by_count_id, sort_order, recipes(name)')
    .eq('organization_id', orgId)
    .eq('sale_id', saleId)
    .order('sort_order');
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((l) => {
    const row = l as unknown as {
      id: string;
      external_product_ref: string;
      product_name_snapshot: string;
      recipe_id: string | null;
      quantity: number;
      status: SaleLineView['status'];
      exception: string | null;
      absorbed_by_count_id: string | null;
      recipes: { name: string } | { name: string }[] | null;
    };
    const recipeName = Array.isArray(row.recipes) ? row.recipes[0]?.name ?? null : row.recipes?.name ?? null;
    return {
      id: row.id,
      externalProductRef: row.external_product_ref,
      productName: row.product_name_snapshot,
      recipeId: row.recipe_id,
      recipeName,
      quantity: Number(row.quantity),
      status: row.status,
      exception: row.exception,
      absorbedByCount: row.absorbed_by_count_id !== null,
    };
  });
}

/** Header di una singola vendita (per la pagina di dettaglio). null se non trovata. */
export async function getSale(orgId: string, saleId: string): Promise<SaleView | null> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase
    .from('sales')
    .select(`id, external_sale_id, source, sold_at, status, total_amount, created_by, created_at, sale_lines(count),
      customer_order_sales(order_id,customer_orders(customer_name),customer_payments(amount))`)
    .eq('organization_id', orgId)
    .eq('id', saleId)
    .maybeSingle();
  if (error) throw mapSupabaseError(error);
  if (!data) return null;
  const row = data;
  const pickup = row.customer_order_sales;
  return {
    id: row.id,
    externalSaleId: row.external_sale_id,
    source: row.source,
    soldAt: row.sold_at,
    status: row.status,
    totalAmount: row.total_amount,
    lineCount: row.sale_lines?.[0]?.count ?? 0,
    createdBy: row.created_by,
    createdAt: row.created_at,
    pickup: pickup?.customer_orders ? {
      orderId: pickup.order_id, customerName: pickup.customer_orders.customer_name,
      collected: pickup.customer_payments?.amount ?? null,
    } : undefined,
  };
}

/** Prodotti venduti ma non collegati a una ricetta (alert admin, deduplicati). */
export async function listUnlinkedProducts(orgId: string): Promise<UnlinkedProduct[]> {
  const supabase = await createClient();
  const { data, error } = await readAllPages((from, to) => supabase
    .from('sale_lines')
    .select('external_product_ref, product_name_snapshot, sales!inner(source)')
    .eq('organization_id', orgId)
    .in('status', ['unlinked', 'no_bom', 'unit_mismatch'])
    .order('id').range(from, to));
  if (error) throw mapSupabaseError(error);

  const agg = new Map<string, UnlinkedProduct>();
  for (const l of data ?? []) {
    const row = l as unknown as {
      external_product_ref: string;
      product_name_snapshot: string;
      sales: { source: string } | { source: string }[];
    };
    const source = Array.isArray(row.sales) ? row.sales[0]?.source ?? 'manual' : row.sales?.source ?? 'manual';
    const key = `${source}::${norm(row.external_product_ref)}`;
    const existing = agg.get(key);
    if (existing) existing.occurrences += 1;
    else
      agg.set(key, {
        source,
        externalProductRef: row.external_product_ref,
        productName: row.product_name_snapshot,
        occurrences: 1,
      });
  }
  return [...agg.values()].sort((a, b) => b.occurrences - a.occurrences);
}

/** Ricette attive per la tendina di collegamento. */
export async function listActiveRecipes(orgId: string): Promise<{ id: string; name: string }[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('recipes')
    .select('id, name')
    .eq('organization_id', orgId)
    .eq('is_active', true)
    .order('name');
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((r) => ({ id: r.id as string, name: r.name as string }));
}

/**
 * La 124 lega le vendite dei ritiri alle prenotazioni. Tutte le altre vendite manuali,
 * incluse chat e form libero, sono al passaggio, qualunque sia il codice dello scontrino.
 */
export async function listQuickSalePiecesSince(orgId: string, sinceIso: string, day: string): Promise<ManualCounterSales> {
  const supabase = await createClient();
  const { data, error } = await readAllPages((from, to) => supabase
    .from('sales')
    .select('id, sale_lines(recipe_id, quantity, status), customer_order_sales(customer_orders(pickup_date,status))')
    .eq('organization_id', orgId)
    .eq('source', 'manual')
    .gte('created_at', sinceIso)
    .not('status', 'in', '(reversed,void)')
    .order('created_at').order('id').range(from, to));
  if (error) throw mapSupabaseError(error);
  const totals: ManualCounterSales = { passage: {}, linked: {} };
  type Link = { customer_orders: { pickup_date: string; status: string } | null };
  for (const sale of (data ?? []) as unknown as {
    sale_lines: { recipe_id: string | null; quantity: number | string; status: string }[] | null;
    customer_order_sales: Link | Link[] | null;
  }[]) {
    const link = Array.isArray(sale.customer_order_sales) ? sale.customer_order_sales[0] : sale.customer_order_sales;
    const order = link?.customer_orders;
    const pieces = order?.pickup_date === day && order.status === 'delivered' ? totals.linked : totals.passage;
    for (const line of sale.sale_lines ?? []) {
      if (line.recipe_id && line.status === 'deducted') pieces[line.recipe_id] = (pieces[line.recipe_id] ?? 0) + Number(line.quantity);
    }
  }
  return totals;
}
