// =============================================================================
// modules/reporting/overview.ts
// Riepiloghi di Analytics e del dettaglio della giornata sull'INTERO insieme (PERFORMANCE_REVIEW.md, B4).
// Le fonti normali sono le RPC reporting_stock_overview e reporting_orders_overview (migration 097:
// aggregati nel DB; due e non una, così scorte e ordini restano fonti indipendenti). Se le funzioni
// non ci sono ancora (app rilasciata prima della migration) gli stessi aggregati si calcolano qui
// dalle letture complete a pagine, con le stesse regole: `*FromRows` sono anche il riferimento dei
// test che confrontano le due strade.
// =============================================================================

import type { InventoryStockFull, OpenOrder, StockStatus } from './types';
import type { UnitOfMeasure } from '@/lib/database.types';

export const OPEN_ORDER_STATUSES = ['draft', 'sent', 'confirmed', 'partial'] as const;
export type OpenOrderStatus = (typeof OPEN_ORDER_STATUSES)[number];

export interface StockTopValue {
  ingredientProductId: string;
  ingredientName: string;
  supplierName: string | null;
  unit: UnitOfMeasure;
  currentQuantity: number;
  stockValue: number;
}

export interface StockOverview {
  stock: {
    /** Righe di v_inventory_stock_full (attive e disattivate). */
    total: number;
    /** Righe senza prezzo in anagrafica: il loro valore è ignoto, non zero. */
    unpriced: number;
    /** Somma di saldo × prezzo delle righe con prezzo (saldi negativi compresi). */
    valueKnown: number;
    /** Somma dei soli valori positivi. */
    valuePositive: number;
    /** «Da fare» di stockRowState: saldo ≥ 0, soglia > 0, stato ≠ ok. */
    toOrder: number;
    byStatus: Record<StockStatus, number>;
  };
  /** I 5 ingredienti di valore positivo più alto (valore desc, id). */
  topValue: StockTopValue[];
  /** v_low_stock_alerts: esauriti e sotto soglia. */
  alerts: { outOfStock: number; low: number };
}

export interface OrdersOverview {
  orders: {
    count: number;
    /** Somma degli importi noti. */
    totalKnown: number;
    /** Ordini senza importo: il totale vale solo per gli importi noti. */
    withoutTotal: number;
    byStatus: Record<OpenOrderStatus, number>;
  };
}

export type ReportingOverview = StockOverview & OrdersOverview;

const STOCK_STATUSES: StockStatus[] = ['ok', 'low', 'critical', 'out_of_stock'];

/** Stessa regola di stockRowState (lib/inventory-row-state.ts) per lo stato «da fare». */
const isToOrder = (s: Pick<InventoryStockFull, 'currentQuantity' | 'minThreshold' | 'stockStatus'>) =>
  s.currentQuantity >= 0 && s.minThreshold > 0 && s.stockStatus !== 'ok';

/** Aggregati delle scorte dalle righe complete (riserva senza la 097, e riferimento dei test). */
export function stockOverviewFromRows(stock: readonly InventoryStockFull[], alertLevels: readonly string[]): StockOverview {
  const byStatus = Object.fromEntries(STOCK_STATUSES.map((s) => [s, 0])) as Record<StockStatus, number>;
  let unpriced = 0, valueKnown = 0, valuePositive = 0, toOrder = 0;
  for (const s of stock) {
    byStatus[s.stockStatus] = (byStatus[s.stockStatus] ?? 0) + 1;
    if (s.stockValue === null) unpriced++;
    else {
      valueKnown += s.stockValue;
      if (s.stockValue > 0) valuePositive += s.stockValue;
    }
    if (isToOrder(s)) toOrder++;
  }
  const topValue = stock
    .filter((s): s is InventoryStockFull & { stockValue: number } => s.stockValue !== null && s.stockValue > 0)
    .sort((a, b) => b.stockValue - a.stockValue || (a.ingredientProductId < b.ingredientProductId ? -1 : a.ingredientProductId > b.ingredientProductId ? 1 : 0))
    .slice(0, 5)
    .map((s) => ({ ingredientProductId: s.ingredientProductId, ingredientName: s.ingredientName, supplierName: s.supplierName, unit: s.unit, currentQuantity: s.currentQuantity, stockValue: s.stockValue }));
  return {
    stock: { total: stock.length, unpriced, valueKnown, valuePositive, toOrder, byStatus },
    topValue,
    alerts: {
      outOfStock: alertLevels.filter((l) => l === 'out_of_stock').length,
      low: alertLevels.filter((l) => l !== 'out_of_stock').length,
    },
  };
}

/** Aggregati degli ordini aperti dalle righe complete (riserva senza la 097, e riferimento dei test). */
export function ordersOverviewFromRows(orders: readonly Pick<OpenOrder, 'status' | 'totalAmount'>[]): OrdersOverview {
  const orderStatus = Object.fromEntries(OPEN_ORDER_STATUSES.map((s) => [s, 0])) as Record<OpenOrderStatus, number>;
  let totalKnown = 0, withoutTotal = 0;
  for (const o of orders) {
    if ((OPEN_ORDER_STATUSES as readonly string[]).includes(o.status)) orderStatus[o.status as OpenOrderStatus]++;
    if (o.totalAmount === null) withoutTotal++;
    else totalKnown += o.totalAmount;
  }
  return { orders: { count: orders.length, totalKnown, withoutTotal, byStatus: orderStatus } };
}

const invalid = (field: string) => new Error(`reporting overview: campo ${field} non valido`);

/** Numero da un campo JSON dell'RPC: un campo mancante o non numerico è un errore, mai zero. */
function n(v: unknown, field: string): number {
  if (v === null || v === undefined || v === '') throw invalid(field);
  const x = typeof v === 'string' ? Number(v) : v;
  if (typeof x !== 'number' || !Number.isFinite(x)) throw invalid(field);
  return x;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown, field: string): Obj => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw invalid(field);
  return v as Obj;
};

/** Risposta di reporting_stock_overview → StockOverview. Forma inattesa = errore (fonte non disponibile). */
export function parseStockOverview(raw: unknown): StockOverview {
  const root = obj(raw, 'radice');
  const stock = obj(root.stock, 'stock');
  const stockBy = obj(stock.by_status, 'stock.by_status');
  const alerts = obj(root.alerts, 'alerts');
  if (!Array.isArray(root.top_value)) throw invalid('top_value');
  return {
    stock: {
      total: n(stock.total, 'stock.total'),
      unpriced: n(stock.unpriced, 'stock.unpriced'),
      valueKnown: n(stock.value_known, 'stock.value_known'),
      valuePositive: n(stock.value_positive, 'stock.value_positive'),
      toOrder: n(stock.to_order, 'stock.to_order'),
      byStatus: Object.fromEntries(STOCK_STATUSES.map((s) => [s, n(stockBy[s], `stock.by_status.${s}`)])) as Record<StockStatus, number>,
    },
    topValue: root.top_value.map((t, i) => {
      const r = obj(t, `top_value[${i}]`);
      return {
        ingredientProductId: String(r.ingredient_product_id),
        ingredientName: String(r.ingredient_name),
        supplierName: r.supplier_name == null ? null : String(r.supplier_name),
        unit: r.unit as UnitOfMeasure,
        currentQuantity: n(r.current_quantity, `top_value[${i}].current_quantity`),
        stockValue: n(r.stock_value, `top_value[${i}].stock_value`),
      };
    }),
    alerts: { outOfStock: n(alerts.out_of_stock, 'alerts.out_of_stock'), low: n(alerts.low, 'alerts.low') },
  };
}

/** Risposta di reporting_orders_overview → OrdersOverview. Forma inattesa = errore (fonte non disponibile). */
export function parseOrdersOverview(raw: unknown): OrdersOverview {
  const orders = obj(obj(raw, 'radice').orders, 'orders');
  const ordersBy = obj(orders.by_status, 'orders.by_status');
  return {
    orders: {
      count: n(orders.count, 'orders.count'),
      totalKnown: n(orders.total_known, 'orders.total_known'),
      withoutTotal: n(orders.without_total, 'orders.without_total'),
      byStatus: Object.fromEntries(OPEN_ORDER_STATUSES.map((s) => [s, n(ordersBy[s], `orders.by_status.${s}`)])) as Record<OpenOrderStatus, number>,
    },
  };
}
