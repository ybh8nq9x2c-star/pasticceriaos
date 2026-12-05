// Riepiloghi di B4 (modules/reporting/overview.ts): regole del percorso di riserva e lettura delle
// risposte delle RPC della 097. Una risposta incompleta è un errore (fonte non disponibile), mai zero.
import { describe, expect, it } from 'vitest';
import { ordersOverviewFromRows, parseOrdersOverview, parseStockOverview, stockOverviewFromRows } from '../overview';
import type { InventoryStockFull, StockStatus } from '../types';

const row = (id: string, qty: number, price: number | null, threshold: number, status: StockStatus, isActive = true): InventoryStockFull => ({
  ingredientProductId: id, ingredientName: id, supplierName: null, unit: 'kg', unitPrice: price,
  currentQuantity: qty, minThreshold: threshold, stockStatus: status, stockValue: price === null ? null : qty * price, isActive,
});

describe('stockOverviewFromRows', () => {
  const rows = [
    row('a', 10, 2.5, 0, 'ok'), row('b', 5, null, 0, 'ok'), row('c', 7, 0, 0, 'ok'), row('d', -2, 3, 5, 'out_of_stock'),
    row('e', 1, 1, 10, 'critical'), row('f', 0, 4, 0, 'out_of_stock', false), row('g', 3, 2, 0, 'ok', false),
  ];
  const o = stockOverviewFromRows(rows, ['out_of_stock', 'out_of_stock', 'critical']);

  it('senza prezzo è ignoto, non zero; prezzo zero vale zero; saldi negativi nel valore noto, non nel positivo', () => {
    expect(o.stock).toMatchObject({ total: 7, unpriced: 1, valueKnown: 25 + 0 - 6 + 1 + 0 + 6, valuePositive: 25 + 1 + 6 });
  });
  it('da riordinare con la regola di stockRowState: sotto zero escluso (è da verificare)', () => {
    expect(o.stock.toOrder).toBe(1);
  });
  it('stati, avvisi e primi per valore (valore desc, poi id)', () => {
    expect(o.stock.byStatus).toEqual({ ok: 4, low: 0, critical: 1, out_of_stock: 2 });
    expect(o.alerts).toEqual({ outOfStock: 2, low: 1 });
    expect(o.topValue.map((t) => t.ingredientProductId)).toEqual(['a', 'g', 'e']);
    const tie = stockOverviewFromRows([row('z', 1, 5, 0, 'ok'), row('m', 1, 5, 0, 'ok')], []);
    expect(tie.topValue.map((t) => t.ingredientProductId)).toEqual(['m', 'z']);
  });
  it('insieme vuoto: zeri veri', () => {
    expect(stockOverviewFromRows([], [])).toEqual({
      stock: { total: 0, unpriced: 0, valueKnown: 0, valuePositive: 0, toOrder: 0, byStatus: { ok: 0, low: 0, critical: 0, out_of_stock: 0 } },
      topValue: [], alerts: { outOfStock: 0, low: 0 },
    });
  });
});

describe('ordersOverviewFromRows', () => {
  it('1001 ordini da €10 e uno senza importo', () => {
    const orders = [...Array.from({ length: 1001 }, () => ({ status: 'draft', totalAmount: 10 })), { status: 'sent', totalAmount: null }];
    expect(ordersOverviewFromRows(orders).orders).toEqual({ count: 1002, totalKnown: 10010, withoutTotal: 1, byStatus: { draft: 1001, sent: 1, confirmed: 0, partial: 0 } });
  });
});

describe('parseStockOverview / parseOrdersOverview', () => {
  const stock = {
    stock: { total: 6, unpriced: 1, value_known: '20.50', value_positive: 26, to_order: 1, by_status: { ok: 3, low: 0, critical: 1, out_of_stock: 2 } },
    top_value: [{ ingredient_product_id: 'i1', ingredient_name: 'Farina', supplier_name: null, unit: 'kg', current_quantity: 10, stock_value: 25 }],
    alerts: { out_of_stock: 2, low: 1 },
  };
  const orders = { orders: { count: 1002, total_known: 10010, without_total: 1, by_status: { draft: 1001, sent: 1, confirmed: 0, partial: 0 } } };

  it('legge le risposte (numeric come stringa compreso)', () => {
    expect(parseStockOverview(stock)).toMatchObject({ stock: { total: 6, valueKnown: 20.5 }, topValue: [{ ingredientName: 'Farina', supplierName: null, stockValue: 25 }], alerts: { outOfStock: 2, low: 1 } });
    expect(parseOrdersOverview(orders).orders).toEqual({ count: 1002, totalKnown: 10010, withoutTotal: 1, byStatus: { draft: 1001, sent: 1, confirmed: 0, partial: 0 } });
  });

  const broken: [string, unknown][] = [
    ['null', null], ['array', []], ['senza stock', { ...stock, stock: undefined }],
    ['totale mancante', { ...stock, stock: { ...stock.stock, total: undefined } }],
    ['totale nullo', { ...stock, stock: { ...stock.stock, total: null } }],
    ['valore non numerico', { ...stock, stock: { ...stock.stock, value_known: 'n/d' } }],
    ['stato mancante', { ...stock, stock: { ...stock.stock, by_status: { ok: 3 } } }],
    ['top_value non elenco', { ...stock, top_value: {} }],
    ['avvisi mancanti', { ...stock, alerts: undefined }],
  ];
  for (const [name, raw] of broken) {
    it(`scorte, ${name}: errore, mai zero`, () => expect(() => parseStockOverview(raw)).toThrow(/non valido/));
  }
  for (const [name, raw] of [
    ['null', null], ['senza orders', {}], ['conteggio stringa vuota', { orders: { ...orders.orders, count: '' } }],
    ['stati mancanti', { orders: { ...orders.orders, by_status: undefined } }],
  ] as [string, unknown][]) {
    it(`ordini, ${name}: errore, mai zero`, () => expect(() => parseOrdersOverview(raw)).toThrow(/non valido/));
  }
});
