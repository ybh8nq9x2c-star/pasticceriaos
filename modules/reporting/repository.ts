// =============================================================================
// modules/reporting/repository.ts
// Query sulle viste di reporting. Ogni numero esposto qui proviene da una
// vista SQL reale (security_invoker, RLS dell'utente chiamante).
// Nessun fallback statico: gli errori risalgono al service/page.
// =============================================================================

import { addDays } from '@/lib/business-calendar';
import type { Database } from '@/lib/database.types';
import { createClient } from '@/lib/supabase/server';
import type { Database as GeneratedDatabase } from '@/lib/database.generated';
import { mapSupabaseError } from '@/lib/errors';
import { exactCount, readAllPages } from '@/lib/supabase/paging';
import { STOCK_EXCEPTION_FILTER, STOCK_RECORDED_FILTER, STOCK_SHOWN_FILTER } from '@/lib/inventory-row-filters';
import { SUPPLY_COLUMNS, SUPPLY_PREVIEW_LIMIT, SUPPLY_STATUSES, supplyPreview, type SupplyPreview } from '@/modules/ordering/supply-read';
import { toFinishedGoodTheoretical, type FinishedGoodViewRow } from './finished-goods';
import {
  ordersOverviewFromRows, parseOrdersOverview, parseStockOverview, stockOverviewFromRows,
  type OrdersOverview, type StockOverview,
} from './overview';
import type {
  IngredientRequirement,
  InventoryStockFull,
  OpenOrder,
  DashboardSummary,
  RecipeCost,
  RecipeCostLine,
  MonthlySpend,
  IngredientPurchaseStat,
  MarketplaceOrderFact,
  SupplierMonthlySales,
  SupplierProductSales,
  SupplierCustomerStat,
  FinishedGoodTheoretical,
} from './types';

const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

// ---------------------------------------------------------------------------
// Attivazione giorno-1: conteggi head-only per la checklist dashboard.
// ---------------------------------------------------------------------------

export interface ActivationCountsRow {
  ingredients: number;
  ingredientsWithThreshold: number;
  ingredientsWithPrice: number;
  recipes: number;
  /** V6: ricette attive con costo per porzione calcolabile (stessa regola di v_recipe_costs). */
  costedRecipes: number;
  /** V6: una ricetta attiva con ingredienti ma costo incompleto (link «Completa il costo»). */
  firstIncompleteRecipeId: string | null;
  suppliers: number;
  completedReceipts: number;
  completedPlans: number;
}

export async function getActivationCounts(orgId: string): Promise<ActivationCountsRow> {
  const supabase = await createClient();
  const head = { count: 'exact' as const, head: true };

  const [ing, thr, price, rec, costed, incomplete, sup, receipts, plans] = await Promise.all([
    supabase.from('ingredient_products').select('id', head).eq('organization_id', orgId).eq('is_active', true),
    supabase.from('inventory_levels').select('id', head).eq('organization_id', orgId).gt('min_threshold', 0),
    supabase.from('ingredient_products').select('id', head).eq('organization_id', orgId).gt('unit_price', 0),
    supabase.from('recipes').select('id', head).eq('organization_id', orgId).eq('is_active', true),
    supabase.from('v_recipe_costs').select('recipe_id', head)
      .eq('organization_id', orgId).eq('is_active', true).not('cost_per_portion', 'is', null),
    supabase.from('v_recipe_costs').select('recipe_id')
      .eq('organization_id', orgId).eq('is_active', true).is('cost_per_portion', null).gt('ingredient_count', 0)
      .order('name').limit(1),
    supabase.from('suppliers').select('id', head).eq('organization_id', orgId).eq('is_active', true),
    supabase.from('purchase_receipts').select('id', head).eq('organization_id', orgId).eq('status', 'completed'),
    supabase.from('production_plans').select('id', head).eq('organization_id', orgId).eq('status', 'completed'),
  ]);
  for (const r of [ing, thr, price, rec, costed, incomplete, sup, receipts, plans]) {
    if (r.error) throw mapSupabaseError(r.error);
  }
  return {
    ingredients: ing.count ?? 0,
    ingredientsWithThreshold: thr.count ?? 0,
    ingredientsWithPrice: price.count ?? 0,
    recipes: rec.count ?? 0,
    costedRecipes: costed.count ?? 0,
    firstIncompleteRecipeId: (incomplete.data?.[0]?.recipe_id as string | undefined) ?? null,
    suppliers: sup.count ?? 0,
    completedReceipts: receipts.count ?? 0,
    completedPlans: plans.count ?? 0,
  };
}

// ---------------------------------------------------------------------------
// Fabbisogno ingredienti per piano
// ---------------------------------------------------------------------------

export async function listIngredientRequirements(
  orgId: string,
  planId?: string,
  planDate?: string,
): Promise<IngredientRequirement[]> {
  const supabase = await createClient();
  const { data, error } = await readAllPages((start, end) => {
    let query = supabase
      .from('v_ingredient_requirements')
      .select('*')
      .eq('organization_id', orgId);
    if (planId) query = query.eq('production_plan_id', planId);
    if (planDate) query = query.eq('plan_date', planDate);
    return query.order('plan_date').order('ingredient_name').order('production_plan_id')
      .order('ingredient_product_id').range(start, end);
  });
  if (error) throw mapSupabaseError(error);

  return (data ?? []).map((r) => ({
    planId:                r.production_plan_id,
    planDate:              r.plan_date,
    planStatus:            r.plan_status,
    ingredientProductId:   r.ingredient_product_id,
    ingredientName:        r.ingredient_name,
    unit:                  r.unit,
    totalRequired:         num(r.total_required),
    currentStock:          num(r.current_stock),
    estimatedShortage:     num(r.estimated_shortage),
    currentUnitPrice:      numOrNull(r.current_unit_price),
    estimatedShortageCost: numOrNull(r.estimated_shortage_cost),
    supplierId:            r.supplier_id,
    supplierName:          r.supplier_name,
    // 087 (D7). Tollerante: su un DB ancora alla 086 le colonne non ci sono.
    unitIncompatible:      r.unit_incompatible === true,
    excludedLines:         num(r.excluded_lines ?? 0),
    excludedRecipeIds:     r.excluded_recipe_ids ?? [],
  }));
}

/** Fabbisogno dei piani ancora da fare (bozza o in corso) fra due date incluse: l'ordine dei mancanti di più giorni. */
export async function listOpenPlanRequirements(orgId: string, from: string, to: string): Promise<IngredientRequirement[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('v_ingredient_requirements')
    .select('production_plan_id')
    .eq('organization_id', orgId)
    .gte('plan_date', from)
    .lte('plan_date', to)
    .in('plan_status', ['draft', 'in_progress']);
  if (error) throw mapSupabaseError(error);
  const planIds = [...new Set((data ?? []).map((r) => r.production_plan_id as string))];
  const rows: IngredientRequirement[] = [];
  for (const id of planIds) rows.push(...(await listIngredientRequirements(orgId, id)));
  return rows;
}

// ---------------------------------------------------------------------------
// Rimanenza teorica prodotti finiti (FASE 1, da v_finished_goods_daily_theoretical)
// ---------------------------------------------------------------------------

export async function listFinishedGoodsTheoretical(
  orgId: string,
  businessDate: string,
): Promise<FinishedGoodTheoretical[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('v_finished_goods_daily_theoretical')
    .select('sellable_product_id, product_name, produced_qty, sold_qty, wasted_qty, remaining_theoretical, opening_qty' as never)
    .eq('organization_id', orgId)
    .eq('business_date', businessDate)
    .order('remaining_theoretical', { ascending: true }); // i più "scoperti"/in esaurimento prima
  if (error) throw mapSupabaseError(error);
  return ((data ?? []) as unknown as FinishedGoodViewRow[]).map(toFinishedGoodTheoretical);
}

/**
 * P5 round 2 (083): rimanenza del giorno e saldo della proiezione in UNA lettura
 * (stessa riga, stesso snapshot) per la chiusura banco.
 */
export async function listCounterCloseSnapshot(
  orgId: string,
  businessDate: string,
): Promise<(FinishedGoodTheoretical & { balance: number })[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('v_counter_close_snapshot' as never)
    .select('sellable_product_id, product_name, produced_qty, sold_qty, wasted_qty, remaining_theoretical, opening_qty, balance' as never)
    .eq('organization_id' as never, orgId as never)
    .eq('business_date' as never, businessDate as never)
    .order('remaining_theoretical' as never, { ascending: true });
  if (error) throw mapSupabaseError(error);
  return ((data ?? []) as unknown as (FinishedGoodViewRow & { balance: number | string | null })[]).map((r) => ({
    ...toFinishedGoodTheoretical(r),
    balance: Number(r.balance ?? 0),
  }));
}

// ---------------------------------------------------------------------------
// Stock completo
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toStockFull(r: any): InventoryStockFull {
  const unitPrice = numOrNull(r.unit_price);
  const currentQuantity = num(r.current_quantity);
  return {
    ingredientProductId: r.ingredient_product_id,
    ingredientName:      r.ingredient_name,
    supplierId:          r.supplier_id ?? null,
    supplierName:        r.supplier_name ?? null,
    unit:                r.unit,
    unitPrice,
    currentQuantity,
    minThreshold:        num(r.min_threshold),
    stockStatus:         r.stock_status,
    stockValue:          unitPrice !== null ? currentQuantity * unitPrice : null,
    isActive:            r.is_active ?? true,
  };
}

const STOCK_COLUMNS = 'ingredient_product_id, ingredient_name, supplier_id, supplier_name, unit, unit_price, current_quantity, min_threshold, stock_status, is_active';

/**
 * TUTTE le scorte (Analytics: valore, distribuzione, da ordinare). Lette a pagine con ordinamento
 * stabile (nome, poi id: i nomi possono ripetersi) fino all'ultima: nessun troncamento al max_rows.
 */
export async function listInventoryStockFull(
  orgId: string,
): Promise<InventoryStockFull[]> {
  const supabase = await createClient();
  const r = await readAllPages((from, to) => supabase
    .from('v_inventory_stock_full')
    .select(STOCK_COLUMNS)
    .eq('organization_id', orgId)
    .order('ingredient_name')
    .order('ingredient_product_id')
    .range(from, to));
  if (r.error) throw mapSupabaseError(r.error);
  return r.data.map(toStockFull);
}

export type InventoryStockMode = 'regular' | 'tasks' | 'count' | 'reorder';

export interface InventoryStockOverview {
  /** Solo in «Riordino». Il server completa la lettura prima di abilitare le proposte. */
  supply?: SupplyPreview;
  /** Righe mostrate (attive, o disattivate con giacenza): il totale del riepilogo. */
  shownTotal: number;
  /** Tutte le eccezioni. In «Conta» sono già nelle rispettive liste e questa è vuota. */
  exceptions: InventoryStockFull[];
  /** Pagina delle registrate attive, vuota in «Da fare». In «Conta» include anche le eccezioni attive. */
  recorded: InventoryStockFull[];
  /** Totale per la paginazione. In «Da fare» indica tutte le regolari, disattivate comprese. */
  recordedTotal: number;
  /** Pagina delle registrate mostrata (l'ultima, se quella chiesta era oltre la fine). */
  recordedPage: number;
  /** Disattivate con giacenza, anche irregolari in «Conta». Lista vuota in «Da fare». */
  inactive: InventoryStockFull[];
}

/**
 * Scorte per /inventory: conteggi, eccezioni e una pagina delle registrate nel DB, con gli stessi
 * stati di lib/inventory-row-state.ts (filtri legati a stockRowState da un test). Conteggi in
 * HEAD count=exact; pagina oltre la fine → ultima pagina, mai un falso vuoto.
 */
export async function getInventoryStockOverview(
  orgId: string,
  { page, pageSize, counting: legacyCount, mode = legacyCount ? 'count' : 'regular' }:
    { page: number; pageSize: number; mode?: InventoryStockMode; counting?: boolean },
): Promise<InventoryStockOverview> {
  const supabase = await createClient<GeneratedDatabase>();
  const view = (columns: string, opts?: { count: 'exact'; head?: boolean }) =>
    supabase.from('v_inventory_stock_full').select(columns, opts).eq('organization_id', orgId);
  const sorted = <Q extends { order: (c: string) => Q }>(q: Q) => q.order('ingredient_name').order('ingredient_product_id');
  const taskSummary = async (withSupply = false) => {
    // Il join esterno mantiene anche le scorte senza ordini. Se la relazione
    // non è disponibile, separa le letture per mostrare comunque le giacenze.
    const exceptionsRead = async () => {
      if (withSupply) {
        const joined = await readAllPages((from, to) => sorted(supabase.from('v_inventory_stock_full')
          .select(`${STOCK_COLUMNS},product:ingredient_products(order_line_items(${SUPPLY_COLUMNS}))`)
          .eq('organization_id', orgId).or(STOCK_EXCEPTION_FILTER)
          .eq('product.organization_id', orgId)
          .eq('product.order_line_items.purchase_orders.organization_id', orgId)
          .in('product.order_line_items.purchase_orders.status', SUPPLY_STATUSES))
          .order('id', { referencedTable: 'product.order_line_items' })
          .limit(SUPPLY_PREVIEW_LIMIT, { referencedTable: 'product.order_line_items' })
          .range(from, to));
        if (!joined.error) return { exceptions: joined.data.map(toStockFull), supply: supplyPreview(joined.data) };
      }
      const plain = await readAllPages((from, to) => sorted(view(STOCK_COLUMNS).or(STOCK_EXCEPTION_FILTER)).range(from, to));
      if (plain.error) throw mapSupabaseError(plain.error);
      return { exceptions: plain.data.map(toStockFull) };
    };
    const [shown, result] = await Promise.all([
      view('ingredient_product_id', { count: 'exact', head: true }).or(STOCK_SHOWN_FILTER),
      exceptionsRead(),
    ]);
    if (shown.error) throw mapSupabaseError(shown.error);
    return { shownTotal: exactCount(shown, 'scorte mostrate'), ...result };
  };
  if (mode === 'tasks' || mode === 'reorder') {
    const summary = await taskSummary(mode === 'reorder');
    return {
      ...summary, recorded: [], inactive: [], recordedPage: 1,
      recordedTotal: Math.max(0, summary.shownTotal - summary.exceptions.length),
    };
  }
  const counting = mode === 'count';
  // Durante la conta lo stato può cambiare dopo ogni salvataggio. La pagina dipende
  // solo da nome e id, mai dal saldo. Le disattivate hanno una lista separata.
  const activePage = () => {
    const active = view(STOCK_COLUMNS, { count: 'exact' }).eq('is_active', true);
    return counting ? active : active.gte('current_quantity', 0).or(STOCK_RECORDED_FILTER);
  };
  const inactiveRows = () => {
    const inactive = view(STOCK_COLUMNS).eq('is_active', false);
    return counting ? inactive.neq('current_quantity', 0) : inactive.gt('current_quantity', 0).or(STOCK_RECORDED_FILTER);
  };
  const rangeOf = (n: number) => [(n - 1) * pageSize, n * pageSize - 1] as const;

  const [summary, inactive, first] = await Promise.all([
    counting ? null : taskSummary(),
    readAllPages((from, to) => sorted(inactiveRows()).range(from, to)),
    sorted(activePage()).range(...rangeOf(page)),
  ]);
  if (inactive.error) throw mapSupabaseError(inactive.error);
  let rows = first;
  let recordedPage = page;
  if (page > 1 && (first.error?.code === 'PGRST103' || (!first.error && (first.data ?? []).length === 0))) {
    const total = typeof first.count === 'number' ? first.count : await (async () => {
      const r = await activePage().range(0, 0);
      if (r.error) throw mapSupabaseError(r.error);
      return exactCount(r, 'scorte registrate');
    })();
    recordedPage = Math.max(1, Math.ceil(total / pageSize));
    rows = await sorted(activePage()).range(...rangeOf(recordedPage));
  }
  if (rows.error) throw mapSupabaseError(rows.error);
  const recordedTotal = exactCount(rows, 'scorte registrate');
  return {
    // In «Conta» tutte le attive e le disattivate con giacenza coprono le scorte mostrate.
    shownTotal: summary?.shownTotal ?? recordedTotal + inactive.data.length,
    exceptions: summary?.exceptions ?? [],
    recorded: (rows.data ?? []).map(toStockFull),
    recordedTotal,
    recordedPage,
    inactive: inactive.data.map(toStockFull),
  };
}

// ---------------------------------------------------------------------------
// Open Orders
// ---------------------------------------------------------------------------

/**
 * Ordini aperti (v_open_orders) con l'esito dell'invio. Senza `limit`: TUTTI, letti a pagine con
 * ordinamento stabile (data desc, poi id) fino all'ultima — home e dettaglio della giornata li
 * usano come insieme completo. Con `limit`: solo i più recenti (Analytics, «ordini aperti recenti»).
 */
export async function listOpenOrders(orgId: string, opts: { limit?: number } = {}): Promise<OpenOrder[]> {
  const supabase = await createClient();
  const viewPage = (from: number, to: number) => supabase
    .from('v_open_orders')
    .select('*')
    .eq('organization_id', orgId)
    .order('order_date', { ascending: false })
    .order('order_id', { ascending: false })
    .range(from, to);
  // UX-08: la vista non espone l'esito dell'invio; lo leggiamo da purchase_orders (RLS org) per non
  // contare tra "in attesa di consegna" un ordine mai recapitato. Le letture complete partono
  // insieme e filtrano per stato, non per un elenco di id (con ~200 ordini inviati l'URL
  // `id=in.(…)` superava il limite del gateway: 414). Entrambe a pagine: oltre 1000 righe
  // PostgREST tronca in silenzio.
  let rows: Record<string, unknown>[];
  const outcomes = new Map<string, string | null>();
  if (opts.limit !== undefined) {
    // Elenco corto (Analytics): la pagina della vista e gli esiti degli STESSI ordini insieme, non in
    // sequenza (un giro di rete in meno). purchase_orders con gli stessi stati, lo stesso join interno
    // sui fornitori e lo stesso ordinamento della vista dà gli stessi id; se non combaciano (scrittura
    // nel mezzo) gli esiti si rileggono per id, al massimo `limit`.
    const n = Math.max(0, opts.limit - 1);
    const [view, same] = await Promise.all([
      viewPage(0, n),
      supabase.from('purchase_orders')
        .select('id, dispatch_outcome, suppliers!inner(id)')
        .eq('organization_id', orgId)
        .in('status', ['draft', 'sent', 'confirmed', 'partial'])
        .order('order_date', { ascending: false })
        .order('id', { ascending: false })
        .range(0, n),
    ]);
    if (view.error) throw mapSupabaseError(view.error);
    rows = (view.data ?? []) as Record<string, unknown>[];
    if (!same.error) for (const row of same.data ?? []) outcomes.set(row.id, row.dispatch_outcome ?? null);
    const missing = rows.filter((r) => r.status === 'sent' && !outcomes.has(r.order_id as string)).map((r) => r.order_id as string);
    if (missing.length > 0) {
      // Pochi id (al massimo `limit`): elenco corto, sotto il limite dell'URL.
      const sent = await supabase.from('purchase_orders').select('id, dispatch_outcome').eq('organization_id', orgId).in('id', missing);
      if (sent.error) throw mapSupabaseError(sent.error);
      for (const row of sent.data ?? []) outcomes.set(row.id, row.dispatch_outcome ?? null);
    }
  } else {
    const [view, sent] = await Promise.all([
      readAllPages<Record<string, unknown>>((from, to) => viewPage(from, to)),
      readAllPages<{ id: string; dispatch_outcome: string | null }>((from, to) => supabase
        .from('purchase_orders')
        .select('id, dispatch_outcome')
        .eq('organization_id', orgId)
        .eq('status', 'sent')
        .order('id')
        .range(from, to)),
    ]);
    if (view.error) throw mapSupabaseError(view.error);
    if (sent.error) throw mapSupabaseError(sent.error);
    rows = view.data;
    for (const row of sent.data) outcomes.set(row.id, row.dispatch_outcome ?? null);
  }

  return rows.map((r) => ({
    orderId:        r.order_id as string,
    supplierName:   r.supplier_name as string,
    status:         r.status as string,
    orderDate:      r.order_date as string,
    expectedDate:   (r.expected_date as string | null) ?? null,
    sentAt:         (r.sent_at as string | null) ?? null,
    lineItemsCount: num(r.line_items_count),
    totalAmount:    numOrNull(r.total_amount),
    dispatchOutcome: outcomes.get(r.order_id as string) ?? null,
  }));
}

/** Livelli di avviso di v_low_stock_alerts, tutti (percorso di riserva del riepilogo). */
async function listLowStockAlertLevels(orgId: string): Promise<string[]> {
  const supabase = await createClient();
  const r = await readAllPages<{ alert_level: string | null }>((from, to) => supabase
    .from('v_low_stock_alerts')
    .select('alert_level, ingredient_product_id')
    .eq('organization_id', orgId)
    .order('ingredient_product_id')
    .range(from, to));
  if (r.error) throw mapSupabaseError(r.error);
  return r.data.map((a) => a.alert_level ?? '');
}

/** Funzione della 097 assente (app rilasciata prima della migration): si ricade sulle letture complete. */
const missingFunction = (e: { code?: string }) => e.code === 'PGRST202';

/**
 * Riepilogo delle scorte sull'intero insieme: totali, valore, stati, primi per valore, avvisi
 * (Analytics, dettaglio della giornata, contatore del canale). Aggregati nel DB con
 * reporting_stock_overview (097, SECURITY INVOKER: RLS di chi chiama). Senza la 097 (PGRST202)
 * stessi aggregati dalle letture complete a pagine. Un errore di lettura è un errore: la fonte
 * risulta non disponibile, mai zero.
 */
export async function getStockOverview(orgId: string): Promise<StockOverview> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase.rpc('reporting_stock_overview', { p_organization_id: orgId });
  if (!error) return parseStockOverview(data);
  if (!missingFunction(error)) throw mapSupabaseError(error);
  const [stock, alerts] = await Promise.all([listInventoryStockFull(orgId), listLowStockAlertLevels(orgId)]);
  return stockOverviewFromRows(stock, alerts);
}

/** Riepilogo degli ordini aperti sull'intero insieme (reporting_orders_overview, 097), come sopra. */
export async function getOrdersOverview(orgId: string): Promise<OrdersOverview> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase.rpc('reporting_orders_overview', { p_organization_id: orgId });
  if (!error) return parseOrdersOverview(data);
  if (!missingFunction(error)) throw mapSupabaseError(error);
  return ordersOverviewFromRows(await listOpenOrders(orgId));
}

// ---------------------------------------------------------------------------
// Dashboard Summary (bakery, aggregato)
// ---------------------------------------------------------------------------

export async function getDashboardSummary(
  orgId: string,
  today: string,
): Promise<DashboardSummary> {
  const supabase = await createClient();
  const monthStart = today.slice(0, 8) + '01';

  // Avvisi e ordini aperti: aggregati sull'intero insieme (prima: righe scaricate e contate qui,
  // troncate a 1000 da PostgREST).
  // Avvisi: due conteggi esatti su v_low_stock_alerts (tutti, esauriti); stessa fonte di prima, così
  // il riepilogo non dipende anche da v_inventory_stock_full.
  const alertsHead = () => supabase.from('v_low_stock_alerts').select('ingredient_product_id', { count: 'exact', head: true }).eq('organization_id', orgId);
  const [alertsAll, alertsOut, ordersOverview, plansResult, todayPlanResult, monthSpendResult] =
    await Promise.all([
      alertsHead(),
      alertsHead().eq('alert_level', 'out_of_stock'),
      getOrdersOverview(orgId),

      supabase
        .from('production_plans')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId)
        .in('status', ['draft', 'in_progress']),

      supabase
        .from('production_plans')
        .select('id, status, production_plan_items(batch_count, recipes(base_portions))')
        .eq('organization_id', orgId)
        .eq('plan_date', today)
        .neq('status', 'cancelled')
        .maybeSingle(),

      supabase
        .from('v_monthly_purchase_spend')
        .select('total_spend, orders_received')
        .eq('organization_id', orgId)
        .eq('month', monthStart)
        .maybeSingle(),
    ]);

  if (alertsAll.error)        throw mapSupabaseError(alertsAll.error);
  if (alertsOut.error)        throw mapSupabaseError(alertsOut.error);
  if (plansResult.error)      throw mapSupabaseError(plansResult.error);
  if (todayPlanResult.error)  throw mapSupabaseError(todayPlanResult.error);
  if (monthSpendResult.error) throw mapSupabaseError(monthSpendResult.error);

  // Totale solo se tutti gli importi sono noti (stessa regola di prima).
  const totalValue = ordersOverview.orders.withoutTotal === 0 ? ordersOverview.orders.totalKnown : null;

  // Embed tipizzato: production_plan_items dichiara le FK verso plans e recipes
  // nei tipi, quindi nessun cast è necessario.
  const todayPlanData = todayPlanResult.data;
  const todayItems = todayPlanData?.production_plan_items ?? [];

  return {
    lowStockCount:        exactCount(alertsAll, 'avvisi') - exactCount(alertsOut, 'avvisi'),
    outOfStockCount:      exactCount(alertsOut, 'avvisi'),
    openOrdersCount:      ordersOverview.orders.count,
    openOrdersTotalValue: totalValue,
    activePlansCount:     plansResult.count ?? 0,
    todayPlan: todayPlanData
      ? {
          id:            todayPlanData.id,
          status:        todayPlanData.status,
          itemsCount:    todayItems.length,
          totalPortions: todayItems.reduce(
            (s, i) => s + num(i.batch_count) * num(i.recipes?.base_portions ?? 0),
            0,
          ),
        }
      : null,
    monthSpend:          num(monthSpendResult.data?.total_spend),
    monthOrdersReceived: num(monthSpendResult.data?.orders_received),
  };
}

// ---------------------------------------------------------------------------
// Food cost
// ---------------------------------------------------------------------------

export async function listRecipeCosts(orgId: string): Promise<RecipeCost[]> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase
    .from('v_recipe_costs_with_source')
    .select('*')
    .eq('organization_id', orgId)
    .order('name');

  if (error) throw mapSupabaseError(error);

  return (data ?? []).map((r) => ({
    recipeId:              r.recipe_id,
    name:                  r.name,
    emoji:                 r.emoji,
    category:              r.category,
    basePortions:          num(r.base_portions),
    sellPricePerPortion:   numOrNull(r.sell_price_per_portion),
    isActive:              r.is_active,
    ingredientCount:       num(r.ingredient_count),
    pricedIngredientCount: num(r.priced_ingredient_count),
    hasProvisionalPrices:  r.has_provisional_prices === true,
    batchCost:             numOrNull(r.batch_cost),
    costPerPortion:        numOrNull(r.cost_per_portion),
    marginPct:             numOrNull(r.margin_pct),
    sellVatRate:           numOrNull(r.sell_vat_rate),
    vatMissingCount:       num(r.vat_missing_count),
    marginBasis:           r.margin_basis as RecipeCost['marginBasis'],
    revenuePerPortion:     numOrNull(r.revenue_per_portion),
    marginCostPerPortion:  numOrNull(r.margin_cost_per_portion),
  }));
}

export async function getRecipeCost(orgId: string, recipeId: string): Promise<RecipeCost | null> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase
    .from('v_recipe_costs_with_source')
    .select('*')
    .eq('organization_id', orgId)
    .eq('recipe_id', recipeId)
    .maybeSingle();

  if (error) throw mapSupabaseError(error);
  if (!data) return null;

  return {
    recipeId:              data.recipe_id,
    name:                  data.name,
    emoji:                 data.emoji,
    category:              data.category,
    basePortions:          num(data.base_portions),
    sellPricePerPortion:   numOrNull(data.sell_price_per_portion),
    isActive:              data.is_active,
    ingredientCount:       num(data.ingredient_count),
    pricedIngredientCount: num(data.priced_ingredient_count),
    hasProvisionalPrices:  data.has_provisional_prices === true,
    batchCost:             numOrNull(data.batch_cost),
    costPerPortion:        numOrNull(data.cost_per_portion),
    marginPct:             numOrNull(data.margin_pct),
    sellVatRate:           numOrNull(data.sell_vat_rate),
    vatMissingCount:       num(data.vat_missing_count),
    marginBasis:           data.margin_basis as RecipeCost['marginBasis'],
    revenuePerPortion:     numOrNull(data.revenue_per_portion),
    marginCostPerPortion:  numOrNull(data.margin_cost_per_portion),
  };
}

export async function listRecipeCostBreakdown(
  orgId: string,
  recipeId: string,
): Promise<RecipeCostLine[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('v_recipe_cost_breakdown')
    .select('*')
    .eq('organization_id', orgId)
    .eq('recipe_id', recipeId)
    .order('sort_order');

  if (error) throw mapSupabaseError(error);

  return (data ?? []).map((r) => ({
    recipeIngredientId:  r.recipe_ingredient_id,
    ingredientProductId: r.ingredient_product_id,
    ingredientName:      r.ingredient_name,
    quantity:            num(r.quantity),
    unit:                r.unit,
    priceUnit:           r.price_unit,
    unitPrice:           numOrNull(r.unit_price),
    lineCost:            numOrNull(r.line_cost),
    sortOrder:           num(r.sort_order),
    vatRate:             numOrNull(r.vat_rate),
  }));
}

/**
 * Distinte con i costi di riga di PIÙ ricette in una sola lettura (la home e il
 * dettaglio del costo previsto: una richiesta per il piano, non una per ricetta).
 */
export async function listRecipeCostBreakdowns(
  orgId: string,
  recipeIds: string[],
): Promise<Map<string, RecipeCostLine[]>> {
  const out = new Map<string, RecipeCostLine[]>();
  if (recipeIds.length === 0) return out;
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('v_recipe_cost_breakdown')
    .select('*')
    .eq('organization_id', orgId)
    .in('recipe_id', recipeIds)
    .order('sort_order');

  if (error) throw mapSupabaseError(error);

  for (const r of data ?? []) {
    const lines = out.get(r.recipe_id as string) ?? [];
    lines.push({
      recipeIngredientId:  r.recipe_ingredient_id,
      ingredientProductId: r.ingredient_product_id,
      ingredientName:      r.ingredient_name,
      quantity:            num(r.quantity),
      unit:                r.unit,
      priceUnit:           r.price_unit,
      unitPrice:           numOrNull(r.unit_price),
      lineCost:            numOrNull(r.line_cost),
      sortOrder:           num(r.sort_order),
      vatRate:             numOrNull(r.vat_rate),
    });
    out.set(r.recipe_id as string, lines);
  }
  return out;
}

/**
 * Impronta di ciò che la home mostra o usa per decidere (lib/today-focus): poche colonne o una
 * sola riga per fonte, nessun dato di dominio verso il browser. La home aperta la confronta con
 * la propria per sapere se rileggere. Fonti (tutte della pasticceria della sessione, RLS):
 *   - piano di oggi con le sue righe (anche il «registrato» della produzione);
 *   - ricevimenti aperti (stato e ultima modifica);
 *   - ordini fornitore aperti (tabella, non la vista con gli aggregati: stesso insieme di stati);
 *   - ultimo prezzo registrato (069);
 *   - registro di magazzino (quanti movimenti e l'ultimo): ricevimenti, produzione, scarti, rettifiche,
 *     vendite POS che scaricano ingredienti; dà anche il consumo dei lotti;
 *   - registro dei prodotti finiti (quanti e l'ultimo): banco (prodotti, venduti, scarti registrati);
 *   - bozze di lavoro: ultima modifica E quante sono (una bozza eliminata o scaduta cambia il conto).
 * I registri sono append-only: il loro conto cresce a ogni nuovo fatto e non torna indietro.
 */
export async function getTodayPulseRows(orgId: string, today: string): Promise<unknown[]> {
  const supabase = await createClient();
  const current = await createClient<GeneratedDatabase>();
  const days = [today, addDays(today, 1)];
  const reads = await Promise.all([
    supabase.from('production_plans')
      .select('id, plan_date, status, updated_at, production_plan_items(recipe_id, batch_count, posted_batch_count)')
      .eq('organization_id', orgId).in('plan_date', days).neq('status', 'cancelled').order('id'),
    current.from('organizations').select('sales_regime, sales_regime_since').eq('id', orgId),
    current.from('customer_orders').select('id, updated_at, status, pickup_date, pickup_time, total_amount')
      .eq('organization_id', orgId).in('pickup_date', days).order('id'),
    current.from('customer_order_sales').select('sale_id, created_at', { count: 'exact' })
      .eq('organization_id', orgId).order('created_at', { ascending: false }).order('sale_id').limit(1),
    current.from('customer_payments').select('id, created_at', { count: 'exact' })
      .eq('organization_id', orgId).order('created_at', { ascending: false }).order('id').limit(1),
    supabase.from('purchase_receipts')
      .select('id, status, updated_at')
      .eq('organization_id', orgId).in('status', ['draft', 'expected', 'partial']).order('id'),
    supabase.from('purchase_orders')
      .select('id, status, expected_date, sent_at, updated_at')
      .eq('organization_id', orgId).in('status', ['draft', 'sent', 'confirmed', 'partial']).order('id'),
    supabase.from('ingredient_price_events')
      .select('seq').eq('organization_id', orgId).order('seq', { ascending: false }).limit(1),
    // Registri append-only: conta E ultima riga. L'orario da solo non basta (now() è l'inizio della
    // transazione: un movimento confermato più tardi può avere un orario più vecchio dell'ultimo
    // visto); il conto cambia a ogni inserimento.
    supabase.from('inventory_movements')
      .select('id, created_at', { count: 'exact' }).eq('organization_id', orgId).order('created_at', { ascending: false }).order('id').limit(1),
    supabase.from('finished_goods_movements')
      .select('id, created_at', { count: 'exact' }).eq('organization_id', orgId).order('created_at', { ascending: false }).order('id').limit(1),
    supabase.from('work_drafts')
      .select('id, updated_at', { count: 'exact' }).eq('organization_id', orgId).order('updated_at', { ascending: false }).limit(1),
  ]);
  for (const r of reads) if (r.error) throw mapSupabaseError(r.error);
  return reads.map((r) => ('count' in r && r.count !== null ? [r.data, r.count] : r.data));
}

// La coda aperta ha un'impronta propria. Nessuna lettura di piani, prezzi o
// righe dei documenti. Le vendite in sospeso includono anche i giorni passati.
export async function getDecisionPulseRows(orgId: string): Promise<unknown[]> {
  const db = await createClient<GeneratedDatabase>();
  const reads = await Promise.all([
    db.from('organizations').select('sales_regime, sales_regime_since').eq('id', orgId),
    db.from('customer_orders').select('id, updated_at', { count: 'exact' })
      .eq('organization_id', orgId).eq('status', 'delivered').order('updated_at', { ascending: false }).order('id').limit(1),
    db.from('customer_order_sales').select('sale_id, created_at', { count: 'exact' })
      .eq('organization_id', orgId).order('created_at', { ascending: false }).order('sale_id').limit(1),
    db.from('commercial_documents').select('id, updated_at', { count: 'exact' })
      .eq('organization_id', orgId).not('document_status', 'in', '(matched,archived)')
      .order('updated_at', { ascending: false }).order('id').limit(1),
    db.from('pos_events').select('id, processed_at', { count: 'exact' })
      .eq('organization_id', orgId).eq('status', 'failed').order('processed_at', { ascending: false }).order('id').limit(1),
    db.from('sale_lines').select('id', { count: 'exact' })
      .eq('organization_id', orgId).in('status', ['unlinked', 'no_bom', 'unit_mismatch']).order('id').limit(1),
    db.from('inventory_movements').select('id, created_at', { count: 'exact' })
      .eq('organization_id', orgId).order('created_at', { ascending: false }).order('id').limit(1),
    db.from('inventory_lot_counts').select('id, created_at', { count: 'exact' })
      .eq('organization_id', orgId).order('created_at', { ascending: false }).order('id').limit(1),
    db.from('finished_goods_movements').select('id, created_at', { count: 'exact' })
      .eq('organization_id', orgId).order('created_at', { ascending: false }).order('id').limit(1),
  ]);
  for (const r of reads) if (r.error) throw mapSupabaseError(r.error);
  return reads.map(r => [r.data, r.count]);
}

// ---------------------------------------------------------------------------
// Spesa reale (ordini ricevuti)
// ---------------------------------------------------------------------------

export async function listMonthlySpend(orgId: string, monthsBack = 6): Promise<MonthlySpend[]> {
  const supabase = await createClient();
  const since = new Date();
  since.setMonth(since.getMonth() - (monthsBack - 1));
  const sinceMonth = `${since.getFullYear()}-${String(since.getMonth() + 1).padStart(2, '0')}-01`;

  const { data, error } = await supabase
    .from('v_monthly_purchase_spend')
    .select('*')
    .eq('organization_id', orgId)
    .gte('month', sinceMonth)
    .order('month');

  if (error) throw mapSupabaseError(error);

  return (data ?? []).map((r) => ({
    month:          r.month,
    ordersReceived: num(r.orders_received),
    totalSpend:     num(r.total_spend),
  }));
}

export async function listIngredientPurchaseStats(
  orgId: string,
  limit = 10,
): Promise<IngredientPurchaseStat[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('v_ingredient_purchase_stats')
    .select('*')
    .eq('organization_id', orgId)
    .order('total_spend', { ascending: false })
    .limit(limit);

  if (error) throw mapSupabaseError(error);

  return (data ?? []).map((r) => {
    const firstPrice = numOrNull(r.first_price);
    const lastPrice = numOrNull(r.last_price);
    const priceChangePct =
      firstPrice !== null && lastPrice !== null && firstPrice > 0
        ? Math.round(((lastPrice - firstPrice) / firstPrice) * 1000) / 10
        : null;
    return {
      ingredientProductId: r.ingredient_product_id,
      ingredientName:      r.ingredient_name,
      unit:                r.unit,
      ordersCount:         num(r.orders_count),
      // 070: nell'unità del prodotto; null se una riga d'ordine non è convertibile
      totalQuantity:       numOrNull(r.total_quantity),
      totalSpend:          num(r.total_spend),
      firstPrice,
      lastPrice,
      priceChangePct,
      lastReceivedAt:      r.last_received_at,
    };
  });
}

// ---------------------------------------------------------------------------
// Supplier workspace
// ---------------------------------------------------------------------------

export async function listSupplierOrderFacts(
  supplierOrgId: string,
): Promise<MarketplaceOrderFact[]> {
  const supabase = await createClient();
  // Tutte le pagine: oltre le 1000 righe del Data API i KPI non devono fermarsi in silenzio.
  // Ordine stabile con l'id in coda, così due pagine non ripetono né saltano righe.
  const { data, error } = await readAllPages((from, to) => supabase
    .from('v_marketplace_order_facts')
    .select('*')
    .eq('supplier_org_id', supplierOrgId)
    .order('created_at', { ascending: false })
    .order('order_id', { ascending: false })
    .range(from, to));

  if (error) throw mapSupabaseError(error);
  return data.map(toOrderFact);
}

const toOrderFact = (r: Database['public']['Views']['v_marketplace_order_facts']['Row']): MarketplaceOrderFact => ({
  orderId:       r.order_id,
  supplierOrgId: r.supplier_org_id,
  customerOrgId: r.customer_org_id,
  supplierName:  r.supplier_name,
  customerName:  r.customer_name,
  status:        r.status,
  createdAt:     r.created_at,
  submittedAt:   r.submitted_at,
  deliveredAt:   r.delivered_at,
  lineCount:     num(r.line_count),
  totalValue:    num(r.total_value),
}) as MarketplaceOrderFact;

/**
 * Una pagina degli ordini ricevuti dal fornitore (mai le bozze del cliente), filtrata per stato sul database.
 * Ordine stabile: più recenti prima, a parità di istante decide l'id (nessun doppione fra pagine).
 * `statuses` vuoto = tutti gli stati.
 */
export async function listSupplierOrderFactsPage(
  supplierOrgId: string,
  statuses: string[],
  from: number,
  size: number,
  /** Solo gli ordini di questa pasticceria (scheda cliente). */
  customerOrgId?: string,
  /** Ordine di lettura: dal più recente (elenco, storico) o dal più vecchio da evadere (code). */
  oldestFirst = false,
): Promise<MarketplaceOrderFact[]> {
  const supabase = await createClient();
  let query = supabase
    .from('v_marketplace_order_facts')
    .select('*')
    .eq('supplier_org_id', supplierOrgId)
    .neq('status', 'draft');
  if (customerOrgId) query = query.eq('customer_org_id', customerOrgId);
  if (oldestFirst) {
    const { data, error } = await (statuses.length > 0 ? query.in('status', statuses as MarketplaceOrderFact['status'][]) : query)
      .order('submitted_at', { ascending: true, nullsFirst: false })
      .order('order_id', { ascending: true })
      .range(from, from + size - 1);
    if (error) throw mapSupabaseError(error);
    return (data ?? []).map(toOrderFact);
  }
  if (statuses.length > 0) query = query.in('status', statuses as MarketplaceOrderFact['status'][]);
  const { data, error } = await query
    .order('created_at', { ascending: false })
    .order('order_id', { ascending: false })
    .range(from, from + size - 1);
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map(toOrderFact);
}

/** Quanti ordini ricevuti (mai le bozze) in quegli stati: conteggio esatto sul database, sotto RLS. */
export async function countSupplierOrders(supplierOrgId: string, statuses: string[], customerOrgId?: string): Promise<number> {
  const supabase = await createClient();
  let query = supabase
    .from('marketplace_orders')
    .select('id', { count: 'exact', head: true })
    .eq('supplier_org_id', supplierOrgId)
    .neq('status', 'draft');
  if (customerOrgId) query = query.eq('customer_org_id', customerOrgId);
  if (statuses.length > 0) query = query.in('status', statuses as MarketplaceOrderFact['status'][]);
  const { count, error } = await query;
  if (error) throw mapSupabaseError(error);
  return count ?? 0;
}

export async function listSupplierMonthlySales(
  supplierOrgId: string,
  monthsBack = 6,
): Promise<SupplierMonthlySales[]> {
  const supabase = await createClient();
  const since = new Date();
  since.setMonth(since.getMonth() - (monthsBack - 1));
  const sinceMonth = `${since.getFullYear()}-${String(since.getMonth() + 1).padStart(2, '0')}-01`;

  const { data, error } = await supabase
    .from('v_supplier_monthly_sales')
    .select('*')
    .eq('supplier_org_id', supplierOrgId)
    .gte('month', sinceMonth)
    .order('month');

  if (error) throw mapSupabaseError(error);

  return (data ?? []).map((r) => ({
    month:          r.month,
    ordersCount:    num(r.orders_count),
    totalValue:     num(r.total_value),
    customersCount: num(r.customers_count),
  }));
}

export async function listSupplierProductSales(
  supplierOrgId: string,
  limit = 10,
): Promise<SupplierProductSales[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('v_supplier_product_sales')
    .select('*')
    .eq('supplier_org_id', supplierOrgId)
    .order('total_revenue', { ascending: false })
    .limit(limit);

  if (error) throw mapSupabaseError(error);

  return (data ?? []).map((r) => ({
    catalogItemId:  r.catalog_item_id,
    name:           r.name_snapshot,
    unit:           r.unit,
    ordersCount:    num(r.orders_count),
    totalQuantity:  num(r.total_quantity),
    totalRevenue:   num(r.total_revenue),
    customersCount: num(r.customers_count),
    lastOrderedAt:  r.last_ordered_at,
  }));
}

export async function listSupplierCustomerStats(
  supplierOrgId: string,
): Promise<SupplierCustomerStat[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('v_supplier_customer_stats')
    .select('*')
    .eq('supplier_org_id', supplierOrgId)
    .order('total_value', { ascending: false, nullsFirst: false });

  if (error) throw mapSupabaseError(error);

  return (data ?? []).map((r) => ({
    customerOrgId:  r.customer_org_id,
    customerName:   r.customer_name,
    ordersCount:    num(r.orders_count),
    totalValue:     num(r.total_value),
    deliveredCount: num(r.delivered_count),
    lastOrderAt:    r.last_order_at,
  }));
}
