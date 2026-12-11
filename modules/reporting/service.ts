// =============================================================================
// modules/reporting/service.ts
// Service layer per reporting. Autorizza (org corrente / workspace corretto)
// e delega al repository. Nessuna business logic nei componenti UI.
// =============================================================================

import { createHash } from 'node:crypto';
import { requireOrgId } from '@/modules/identity/service';
import { requireSupplierSession } from '@/modules/identity/workspace';
import { todayISODate } from '@/lib/utils';
import * as repo from './repository';
import { SUPPLIER_QUEUES, type SupplierQueue } from '@/modules/marketplace/types';
import type { OrdersOverview, StockOverview } from './overview';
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
  SupplierDashboardSummary,
  SupplierMonthlySales,
  SupplierProductSales,
  SupplierCustomerStat,
  FinishedGoodTheoretical,
} from './types';

// ---------------------------------------------------------------------------
// Bakery
// ---------------------------------------------------------------------------

export async function getIngredientRequirements(
  planId?: string,
): Promise<IngredientRequirement[]> {
  const orgId = await requireOrgId();
  return repo.listIngredientRequirements(orgId, planId);
}

/** Fabbisogno del piano di un giorno (YYYY-MM-DD): una lettura, senza conoscere l'id del piano. */
export async function getIngredientRequirementsForDate(planDate: string): Promise<IngredientRequirement[]> {
  const orgId = await requireOrgId();
  return repo.listIngredientRequirements(orgId, undefined, planDate);
}

/** Conteggi per la checklist di attivazione giorno-1 (sola lettura, head-only). */
export async function getActivationSnapshot(): Promise<repo.ActivationCountsRow> {
  const orgId = await requireOrgId();
  return repo.getActivationCounts(orgId);
}

export async function getInventoryStockFull(): Promise<InventoryStockFull[]> {
  const orgId = await requireOrgId();
  return repo.listInventoryStockFull(orgId);
}

/** Scorte di /inventory: conteggi, eccezioni e pagina `page` delle registrate (50), nel DB. */
export async function getInventoryStockOverview(page: number | string): Promise<repo.InventoryStockOverview & { pageSize: number }> {
  const orgId = await requireOrgId();
  const n = Number(page);
  const pageSize = 50;
  const safe = Number.isInteger(n) && n >= 1 && n <= 10_000 ? n : 1;
  return { ...(await repo.getInventoryStockOverview(orgId, { page: safe, pageSize })), pageSize };
}

/** TUTTI gli ordini aperti (letti a pagine). */
export async function getOpenOrders(): Promise<OpenOrder[]> {
  const orgId = await requireOrgId();
  return repo.listOpenOrders(orgId);
}

/** Gli ordini aperti più recenti (data desc), al massimo `limit`. */
export async function getRecentOpenOrders(limit: number): Promise<OpenOrder[]> {
  const orgId = await requireOrgId();
  return repo.listOpenOrders(orgId, { limit: Math.min(Math.max(1, Math.trunc(limit)), 50) });
}

/** Riepilogo delle scorte (totali, valore, stati, primi per valore, avvisi) sull'intero insieme, nel DB. */
export async function getStockOverview(): Promise<StockOverview> {
  const orgId = await requireOrgId();
  return repo.getStockOverview(orgId);
}

/** Riepilogo degli ordini aperti (conteggi e importi) sull'intero insieme, nel DB. */
export async function getOrdersOverview(): Promise<OrdersOverview> {
  const orgId = await requireOrgId();
  return repo.getOrdersOverview(orgId);
}

export async function getDashboardSummary(): Promise<DashboardSummary> {
  const orgId = await requireOrgId();
  const today = todayISODate();
  return repo.getDashboardSummary(orgId, today);
}

export async function getRecipeCosts(): Promise<RecipeCost[]> {
  const orgId = await requireOrgId();
  return repo.listRecipeCosts(orgId);
}

export async function getRecipeCost(recipeId: string): Promise<RecipeCost | null> {
  const orgId = await requireOrgId();
  return repo.getRecipeCost(orgId, recipeId);
}

export async function getRecipeCostBreakdown(recipeId: string): Promise<RecipeCostLine[]> {
  const orgId = await requireOrgId();
  return repo.listRecipeCostBreakdown(orgId, recipeId);
}

/** Distinte con i costi di riga di più ricette, in una lettura (chiave: recipeId). */
export async function getRecipeCostBreakdowns(recipeIds: string[]): Promise<Map<string, RecipeCostLine[]>> {
  const orgId = await requireOrgId();
  return repo.listRecipeCostBreakdowns(orgId, [...new Set(recipeIds)]);
}

/**
 * Impronta della home del giorno per l'organizzazione corrente. Non contiene
 * dati: solo un hash che cambia quando cambiano piano, ricevimenti aperti,
 * ordini aperti o prezzi. Serve alla home già aperta per rileggersi da sola.
 */
export async function getHomePulse(today: string): Promise<string> {
  const orgId = await requireOrgId();
  const rows = await repo.getTodayPulseRows(orgId, today);
  return createHash('sha256').update(JSON.stringify([orgId, today, rows])).digest('hex').slice(0, 24);
}

export async function getMonthlySpend(monthsBack = 6): Promise<MonthlySpend[]> {
  const orgId = await requireOrgId();
  return repo.listMonthlySpend(orgId, monthsBack);
}

export async function getIngredientPurchaseStats(limit = 10): Promise<IngredientPurchaseStat[]> {
  const orgId = await requireOrgId();
  return repo.listIngredientPurchaseStats(orgId, limit);
}

// ---------------------------------------------------------------------------
// Rimanenza teorica prodotti finiti (FASE 1) — derivata, read-only.
// "Calcolata da produzione confermata e vendite registrate" per la data.
// ---------------------------------------------------------------------------

/** Rimanenze teoriche di una giornata (default: oggi). Ordinate per rimasto crescente. */
export async function getFinishedGoodsTheoretical(
  businessDate?: string,
): Promise<FinishedGoodTheoretical[]> {
  const orgId = await requireOrgId();
  return repo.listFinishedGoodsTheoretical(orgId, businessDate ?? todayISODate());
}

/**
 * Riepilogo per la dashboard: TUTTI i prodotti di oggi (063). Prima erano i primi
 * 5 per rimanenza crescente → l'azione "Registra invenduto" non vedeva i prodotti
 * con più avanzo, proprio quelli da buttare/registrare.
 */
export async function getTodayFinishedGoodsTheoreticalSummary(): Promise<FinishedGoodTheoretical[]> {
  return getFinishedGoodsTheoretical();
}

/** P5 round 2 (083): chiusura banco — quantità proposta e saldo atteso dalla stessa lettura. */
export async function getCounterCloseSnapshot(): Promise<(FinishedGoodTheoretical & { balance: number })[]> {
  const orgId = await requireOrgId();
  return repo.listCounterCloseSnapshot(orgId, todayISODate());
}

// ---------------------------------------------------------------------------
// Supplier — KPI e analytics derivati dagli ordini marketplace REALI.
// Guard: solo org con account_type = 'supplier'.
// ---------------------------------------------------------------------------

const IN_PROGRESS_STATUSES = ['accepted', 'in_preparation', 'shipped'] as const;

export async function getSupplierOrderFacts(): Promise<MarketplaceOrderFact[]> {
  const { orgId } = await requireSupplierSession();
  return repo.listSupplierOrderFacts(orgId);
}

/** Gli ultimi ordini ricevuti (mai le bozze): una pagina sola, non tutto lo storico. */
export async function getSupplierRecentOrders(limit = 5): Promise<MarketplaceOrderFact[]> {
  const { orgId } = await requireSupplierSession();
  return repo.listSupplierOrderFactsPage(orgId, [], 0, limit);
}

/** Righe per pagina nell'elenco degli ordini del fornitore. */
export const SUPPLIER_ORDERS_PAGE_SIZE = 50;

/**
 * Elenco degli ordini del fornitore: una pagina filtrata sul database e i conteggi esatti di ogni filtro,
 * letti insieme. Prima la pagina scaricava tutti gli ordini per filtrarli e contarli: oltre il tetto di righe
 * dell'API l'elenco e i conteggi si troncavano senza dirlo.
 */
export async function getSupplierOrdersPage<K extends string>(
  filters: { key: K; statuses: string[]; oldestFirst?: boolean }[],
  activeKey: K,
  page: number,
): Promise<{ orders: MarketplaceOrderFact[]; counts: Record<K, number>; page: number; pages: number }> {
  const { orgId } = await requireSupplierSession();
  const active = filters.find((f) => f.key === activeKey) ?? filters[0];
  const wanted = Number.isInteger(page) && page > 0 ? page : 1;
  const read = (n: number) => repo.listSupplierOrderFactsPage(orgId, active.statuses, (n - 1) * SUPPLIER_ORDERS_PAGE_SIZE, SUPPLIER_ORDERS_PAGE_SIZE, undefined, active.oldestFirst ?? false);
  const [firstRead, ...totals] = await Promise.all([read(wanted), ...filters.map((f) => repo.countSupplierOrders(orgId, f.statuses))]);
  const counts = Object.fromEntries(filters.map((f, i) => [f.key, totals[i]])) as Record<K, number>;
  const pages = Math.max(1, Math.ceil(counts[active.key] / SUPPLIER_ORDERS_PAGE_SIZE));
  // Pagina oltre la fine (elenco accorciato nel frattempo, indirizzo scritto a mano): si mostra l'ultima.
  const current = Math.min(wanted, pages);
  return { orders: current === wanted ? firstRead : await read(current), counts, page: current, pages };
}

/** Ordini mostrati per coda nella home: i più vecchi da evadere, il resto sta in «Ordini clienti». */
export const SUPPLIER_QUEUE_PREVIEW = 5;

export interface SupplierQueueView {
  queue: SupplierQueue;
  /** Conteggio esatto sul database, non la lunghezza dell'anteprima. */
  count: number;
  orders: MarketplaceOrderFact[];
}

/** Le code del fornitore (da accettare, preparare, spedire, consegnare): conteggi esatti e i più vecchi per primi. */
export async function getSupplierQueues(): Promise<SupplierQueueView[]> {
  const { orgId } = await requireSupplierSession();
  return Promise.all(SUPPLIER_QUEUES.map(async (queue) => {
    const [count, orders] = await Promise.all([
      repo.countSupplierOrders(orgId, [queue.status]),
      repo.listSupplierOrderFactsPage(orgId, [queue.status], 0, SUPPLIER_QUEUE_PREVIEW, undefined, true),
    ]);
    return { queue, count, orders };
  }));
}

export async function getSupplierDashboardSummary(): Promise<SupplierDashboardSummary> {
  const { orgId } = await requireSupplierSession();
  const facts = await repo.listSupplierOrderFacts(orgId);

  // Solo ordini effettivamente sottomessi contano come "ricevuti".
  const submitted = facts.filter((f) => f.submittedAt !== null && f.status !== 'draft');
  const valued = submitted.filter((f) => f.status !== 'cancelled');
  const totalValue = valued.reduce((s, f) => s + f.totalValue, 0);

  return {
    ordersReceived:   submitted.filter((f) => f.status !== 'cancelled').length,
    ordersPending:    submitted.filter((f) => f.status === 'submitted').length,
    ordersInProgress: submitted.filter((f) =>
      (IN_PROGRESS_STATUSES as readonly string[]).includes(f.status),
    ).length,
    ordersDelivered:  submitted.filter((f) => f.status === 'delivered').length,
    ordersCancelled:  submitted.filter((f) => f.status === 'cancelled').length,
    activeCustomers:  new Set(valued.map((f) => f.customerOrgId)).size,
    totalValue,
    avgOrderValue:    valued.length > 0 ? totalValue / valued.length : null,
  };
}

export async function getSupplierMonthlySales(monthsBack = 6): Promise<SupplierMonthlySales[]> {
  const { orgId } = await requireSupplierSession();
  return repo.listSupplierMonthlySales(orgId, monthsBack);
}

export async function getSupplierProductSales(limit = 10): Promise<SupplierProductSales[]> {
  const { orgId } = await requireSupplierSession();
  return repo.listSupplierProductSales(orgId, limit);
}

export async function getSupplierCustomerStats(): Promise<SupplierCustomerStat[]> {
  const { orgId } = await requireSupplierSession();
  return repo.listSupplierCustomerStats(orgId);
}
