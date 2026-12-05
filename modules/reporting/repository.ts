// =============================================================================
// modules/reporting/repository.ts
// Query sulle viste di reporting. Ogni numero esposto qui proviene da una
// vista SQL reale (security_invoker, RLS dell'utente chiamante).
// Nessun fallback statico: gli errori risalgono al service/page.
// =============================================================================

import { createClient } from '@/lib/supabase/server';
import { mapSupabaseError } from '@/lib/errors';
import { readAllPages } from '@/lib/supabase/paging';
import { STOCK_EXCEPTION_FILTER, STOCK_RECORDED_FILTER, STOCK_SHOWN_FILTER } from '@/lib/inventory-row-filters';
import { toFinishedGoodTheoretical, type FinishedGoodViewRow } from './finished-goods';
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
  let query = supabase
    .from('v_ingredient_requirements')
    .select('*')
    .eq('organization_id', orgId)
    .order('plan_date')
    .order('ingredient_name');

  if (planId) query = query.eq('production_plan_id', planId);
  // Per giorno: la home legge il fabbisogno di oggi insieme al piano, senza aspettarne l'id.
  if (planDate) query = query.eq('plan_date', planDate);

  const { data, error } = await query;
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

const STOCK_COLUMNS = 'ingredient_product_id, ingredient_name, supplier_name, unit, unit_price, current_quantity, min_threshold, stock_status, is_active';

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

export interface InventoryStockOverview {
  /** Righe mostrate (attive, o disattivate con giacenza): il totale del riepilogo. */
  shownTotal: number;
  /** Da verificare e da fare: tutte (sono poche e vanno viste), lette a pagine. */
  exceptions: InventoryStockFull[];
  /** Registrate attive: solo la pagina chiesta, con il loro totale. */
  recorded: InventoryStockFull[];
  recordedTotal: number;
  /** Pagina delle registrate mostrata (l'ultima, se quella chiesta era oltre la fine). */
  recordedPage: number;
  /** Disattivate con giacenza, registrate: tutte, lette a pagine. */
  inactive: InventoryStockFull[];
}

/**
 * Scorte per /inventory: conteggi, eccezioni e una pagina delle registrate nel DB, con gli stessi
 * stati di lib/inventory-row-state.ts (filtri legati a stockRowState da un test). Conteggi in
 * HEAD count=exact; pagina oltre la fine → ultima pagina, mai un falso vuoto.
 */
export async function getInventoryStockOverview(
  orgId: string,
  { page, pageSize }: { page: number; pageSize: number },
): Promise<InventoryStockOverview> {
  const supabase = await createClient();
  const view = (columns: string, opts?: { count: 'exact'; head?: boolean }) =>
    supabase.from('v_inventory_stock_full').select(columns, opts).eq('organization_id', orgId);
  const sorted = <Q extends { order: (c: string) => Q }>(q: Q) => q.order('ingredient_name').order('ingredient_product_id');
  const recordedActive = () => view(STOCK_COLUMNS, { count: 'exact' })
    .eq('is_active', true).gte('current_quantity', 0).or(STOCK_RECORDED_FILTER);
  const rangeOf = (n: number) => [(n - 1) * pageSize, n * pageSize - 1] as const;

  const [shown, exceptions, inactive, first] = await Promise.all([
    view('ingredient_product_id', { count: 'exact', head: true }).or(STOCK_SHOWN_FILTER),
    readAllPages((from, to) => sorted(view(STOCK_COLUMNS).or(STOCK_EXCEPTION_FILTER)).range(from, to)),
    readAllPages((from, to) => sorted(view(STOCK_COLUMNS).eq('is_active', false).gt('current_quantity', 0).or(STOCK_RECORDED_FILTER)).range(from, to)),
    sorted(recordedActive()).range(...rangeOf(page)),
  ]);
  for (const r of [shown, exceptions, inactive]) if (r.error) throw mapSupabaseError(r.error);
  let rows = first;
  let recordedPage = page;
  if (page > 1 && (first.error?.code === 'PGRST103' || (!first.error && (first.data ?? []).length === 0))) {
    const total = first.count ?? (await recordedActive().range(0, 0)).count ?? 0;
    recordedPage = Math.max(1, Math.ceil(total / pageSize));
    rows = await sorted(recordedActive()).range(...rangeOf(recordedPage));
  }
  if (rows.error) throw mapSupabaseError(rows.error);
  return {
    shownTotal: shown.count ?? 0,
    exceptions: exceptions.data.map(toStockFull),
    recorded: (rows.data ?? []).map(toStockFull),
    recordedTotal: rows.count ?? 0,
    recordedPage,
    inactive: inactive.data.map(toStockFull),
  };
}

// ---------------------------------------------------------------------------
// Open Orders
// ---------------------------------------------------------------------------

export async function listOpenOrders(orgId: string): Promise<OpenOrder[]> {
  const supabase = await createClient();
  // UX-08: la vista non espone l'esito dell'invio; lo leggiamo da purchase_orders
  // (RLS org) per non contare tra "in attesa di consegna" un ordine mai recapitato.
  // Le due letture partono insieme e la seconda filtra per stato, non per un elenco di id:
  // prima aspettava la vista (un giro di rete in più) e con ~200 ordini inviati l'URL
  // `id=in.(…)` superava il limite del gateway (414) e la fonte «ordini» risultava assente.
  const [view, sent] = await Promise.all([
    supabase
      .from('v_open_orders')
      .select('*')
      .eq('organization_id', orgId)
      .order('order_date', { ascending: false }),
    supabase
      .from('purchase_orders')
      .select('id, dispatch_outcome')
      .eq('organization_id', orgId)
      .eq('status', 'sent'),
  ]);
  if (view.error) throw mapSupabaseError(view.error);
  if (sent.error) throw mapSupabaseError(sent.error);
  const data = view.data;
  const outcomes = new Map<string, string | null>();
  for (const row of sent.data ?? []) outcomes.set(row.id, row.dispatch_outcome ?? null);

  return (data ?? []).map((r) => ({
    orderId:        r.order_id,
    supplierName:   r.supplier_name,
    status:         r.status,
    orderDate:      r.order_date,
    expectedDate:   r.expected_date ?? null,
    sentAt:         r.sent_at ?? null,
    lineItemsCount: num(r.line_items_count),
    totalAmount:    numOrNull(r.total_amount),
    dispatchOutcome: outcomes.get(r.order_id as string) ?? null,
  }));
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

  const [stockResult, openOrdersResult, plansResult, todayPlanResult, monthSpendResult] =
    await Promise.all([
      supabase
        .from('v_low_stock_alerts')
        .select('alert_level')
        .eq('organization_id', orgId),

      supabase
        .from('v_open_orders')
        .select('total_amount')
        .eq('organization_id', orgId),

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

  if (stockResult.error)      throw mapSupabaseError(stockResult.error);
  if (openOrdersResult.error) throw mapSupabaseError(openOrdersResult.error);
  if (plansResult.error)      throw mapSupabaseError(plansResult.error);
  if (todayPlanResult.error)  throw mapSupabaseError(todayPlanResult.error);
  if (monthSpendResult.error) throw mapSupabaseError(monthSpendResult.error);

  const alerts = stockResult.data ?? [];
  const openOrders = openOrdersResult.data ?? [];

  const totalValue = openOrders.every((o) => o.total_amount !== null)
    ? openOrders.reduce((sum, o) => sum + num(o.total_amount), 0)
    : null;

  // Embed tipizzato: production_plan_items dichiara le FK verso plans e recipes
  // nei tipi, quindi nessun cast è necessario.
  const todayPlanData = todayPlanResult.data;
  const todayItems = todayPlanData?.production_plan_items ?? [];

  return {
    lowStockCount:        alerts.filter((a) => a.alert_level !== 'out_of_stock').length,
    outOfStockCount:      alerts.filter((a) => a.alert_level === 'out_of_stock').length,
    openOrdersCount:      openOrders.length,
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
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('v_recipe_costs')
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
    batchCost:             numOrNull(r.batch_cost),
    costPerPortion:        numOrNull(r.cost_per_portion),
    marginPct:             numOrNull(r.margin_pct),
  }));
}

export async function getRecipeCost(orgId: string, recipeId: string): Promise<RecipeCost | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('v_recipe_costs')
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
    batchCost:             numOrNull(data.batch_cost),
    costPerPortion:        numOrNull(data.cost_per_portion),
    marginPct:             numOrNull(data.margin_pct),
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
  const reads = await Promise.all([
    supabase.from('production_plans')
      .select('id, status, updated_at, production_plan_items(recipe_id, batch_count, posted_batch_count)')
      .eq('organization_id', orgId).eq('plan_date', today).neq('status', 'cancelled'),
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
  const { data, error } = await supabase
    .from('v_marketplace_order_facts')
    .select('*')
    .eq('supplier_org_id', supplierOrgId)
    .order('created_at', { ascending: false });

  if (error) throw mapSupabaseError(error);

  return (data ?? []).map((r) => ({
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
  }));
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
