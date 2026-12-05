// =============================================================================
// Collaudi repository → DB delle letture di B4 introdotte dalla correzione (RPC della 097, ordini
// recenti); quelli sulle API già esistenti sono in legacy.itest.ts. Letture (PERFORMANCE_REVIEW.md): Analytics, riepilogo della
// giornata, /inventory e /orders contro il DB vero, oltre il max_rows di PostgREST (1000).
// Ogni numero si confronta con una query SQL indipendente sullo stesso DB. Solo dati sintetici,
// solo stack locale (`e2e/perf/run.sh itest`).
// =============================================================================
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { stockRowState } from '@/lib/inventory-row-state';
import * as reporting from '@/modules/reporting/service';
import * as reportingRepo from '@/modules/reporting/repository';
import * as ordering from '@/modules/ordering/service';
import { ordersOverviewFromRows, stockOverviewFromRows } from '@/modules/reporting/overview';
import type { InventoryStockFull } from '@/modules/reporting/types';
import { as, assertLocalStack, createBakery, failingFetch, signIn, sql, sqlJson, type Bakery } from './world';

assertLocalStack();
const bakery = (tag: string, suppliers = 1) => createBakery(tag, suppliers);

const ids = (xs: { orderId: string }[]) => xs.map((x) => x.orderId);
const sorted = (xs: string[]) => [...xs].sort();

/** n bozze da `amount` € (nessuna riga: l'importo è quello della testata), date diverse. */
function insertDrafts(b: Bakery, n: number, amount: number | null, offset = 0): void {
  sql(`insert into purchase_orders (organization_id, supplier_id, status, order_date, total_amount, created_by)
       select '${b.orgId}', '${b.supplierIds[0]}', 'draft', current_date - ((g + ${offset}) % 30), ${amount ?? 'null'}, '${b.owner.id}'
       from generate_series(1, ${n}) g;`);
}

/** Verità SQL degli ordini aperti di una pasticceria. */
const sqlOrders = (orgId: string) => sqlJson<{ count: number; total: number | null; without: number; ids: string[] }>(`
  select json_build_object('count', count(*), 'total', coalesce(sum(total_amount), 0), 'without', count(*) filter (where total_amount is null),
                           'ids', coalesce(json_agg(order_id), '[]'))
  from v_open_orders where organization_id = '${orgId}';`);

// ---------------------------------------------------------------------------
describe('riepilogo degli ordini e ordini recenti oltre 1000 (RPC della 097)', () => {
  it('1001 ordini da €10 e uno senza importo: aggregati dal DB; i 5 recenti con il loro esito', async () => {
    const b = bakery('riepilogo');
    insertDrafts(b, 1001, 10);
    insertDrafts(b, 1, null);
    sql(`insert into purchase_orders (organization_id, supplier_id, status, order_date, total_amount, created_by, sent_at, dispatch_outcome)
         values ('${b.orgId}', '${b.supplierIds[0]}', 'sent', current_date + 1, 3, '${b.owner.id}', now(), 'failed');`);
    const owner = await signIn(b.owner);
    const overview = await as(owner, () => reporting.getOrdersOverview());
    expect(overview.orders).toEqual({ count: 1003, totalKnown: 10013, withoutTotal: 1, byStatus: { draft: 1002, sent: 1, confirmed: 0, partial: 0 } });
    expect(sqlOrders(b.orgId)).toMatchObject({ count: 1003, total: 10013, without: 1 });
    const recent = await as(owner, () => reporting.getRecentOpenOrders(5));
    expect(recent).toHaveLength(5);
    expect(recent[0]).toMatchObject({ status: 'sent', dispatchOutcome: 'failed' });
    const dates = recent.map((o) => o.orderDate);
    expect(dates).toEqual([...dates].sort().reverse());
    // Esiti letti in parallelo; se quella lettura fallisce si rileggono per id: mai un esito perso.
    const parallelFails = await signIn(b.owner, failingFetch((u) => u.pathname === '/rest/v1/purchase_orders' && (u.searchParams.get('select') ?? '').includes('suppliers!inner')));
    const again = await as(parallelFails, () => reporting.getRecentOpenOrders(5));
    expect(again.map((o) => [o.orderId, o.dispatchOutcome])).toEqual(recent.map((o) => [o.orderId, o.dispatchOutcome]));
  });
});

// ---------------------------------------------------------------------------
describe('casi limite delle scorte: prezzi mancanti e zero, saldi negativi, attive e disattivate', () => {
  let b: Bakery;
  let other: Bakery;
  beforeAll(() => {
    b = bakery('limiti');
    other = bakery('altra');
    const idOf = new Map<number, string>();
    const p = (n: number) => { if (!idOf.has(n)) idOf.set(n, randomUUID()); return idOf.get(n)!; };
    // i1 2,5 × 10 · i2 senza prezzo × 5 · i3 0 × 7 · i4 3 × −2 (soglia 5) · i5 1 × 1 (soglia 10) · i6 disattivato 4 × 0
    // i7 disattivato 2 × 3 (registrato) · i8 disattivato 1 × −1 (sotto zero: da verificare)
    const rows = [
      [1, 'Farina', 2.5, true, 10, 0], [2, 'Latte', null, true, 5, 0], [3, 'Sale', 0, true, 7, 0], [4, 'Burro', 3, true, -2, 5],
      [5, 'Uova', 1, true, 1, 10], [6, 'Vecchio', 4, false, 0, 0], [7, 'Residuo', 2, false, 3, 0], [8, 'Storno', 1, false, -1, 0],
    ] as const;
    sql(`
      insert into ingredient_products (id, organization_id, supplier_id, name, unit, unit_price, is_active) values
        ${rows.map(([n, name, price, active]) => `('${p(n)}', '${b.orgId}', '${b.supplierIds[0]}', 'IT ${name}', 'kg', ${price ?? 'null'}, ${active})`).join(',\n')};
      insert into inventory_levels (organization_id, ingredient_product_id, unit, current_quantity, min_threshold) values
        ${rows.map(([n, , , , qty, thr]) => `('${b.orgId}', '${p(n)}', 'kg', ${qty}, ${thr})`).join(',\n')}
      on conflict (organization_id, ingredient_product_id) do update set current_quantity = excluded.current_quantity, min_threshold = excluded.min_threshold;
      insert into ingredient_products (id, organization_id, name, unit, unit_price, is_active) values ('${p(9)}', '${other.orgId}', 'IT Altrui', 'kg', 100, true);
      insert into inventory_levels (organization_id, ingredient_product_id, unit, current_quantity, min_threshold) values ('${other.orgId}', '${p(9)}', 'kg', 50, 0)
      on conflict (organization_id, ingredient_product_id) do update set current_quantity = excluded.current_quantity;
    `);
    insertDrafts(other, 1, 99);
  });

  const expectedStock = {
    stock: { total: 8, unpriced: 1, valueKnown: 25 + 0 - 6 + 1 + 0 + 6 - 1, valuePositive: 25 + 1 + 6, toOrder: 1,
      byStatus: { ok: 4, low: 0, critical: 1, out_of_stock: 3 } },
    alerts: { outOfStock: 3, low: 1 },
  };

  it('titolare: aggregati dal DB uguali ai valori attesi e al calcolo sulle righe complete', async () => {
    const owner = await signIn(b.owner);
    const overview = await as(owner, () => reporting.getStockOverview());
    expect(overview).toMatchObject(expectedStock);
    expect(overview.topValue.map((t) => [t.ingredientName, t.stockValue])).toEqual([['IT Farina', 25], ['IT Residuo', 6], ['IT Uova', 1]]);
    expect(overview.topValue[0].supplierName).toBe('limiti Fornitore 1');
    const rows = await as(owner, () => reporting.getInventoryStockFull());
    const alerts = sql(`select alert_level from v_low_stock_alerts where organization_id = '${b.orgId}'`).split('\n').filter(Boolean);
    expect(stockOverviewFromRows(rows, alerts)).toEqual(overview);
    // Riepilogo della giornata: avvisi da due conteggi esatti su v_low_stock_alerts (non dalla 097).
    const summary = await as(owner, () => reporting.getDashboardSummary());
    expect({ low: summary.lowStockCount, out: summary.outOfStockCount }).toEqual({ low: 1, out: 3 });
    expect({ low: summary.lowStockCount, out: summary.outOfStockCount }).toEqual({ low: alerts.filter((a) => a !== 'out_of_stock').length, out: alerts.filter((a) => a === 'out_of_stock').length });
  });

  it('/inventory: sotto zero (anche disattivato) da verificare, disattivato a zero nascosto, registrati attivi e disattivati', async () => {
    const owner = await signIn(b.owner);
    const inv = await as(owner, () => reporting.getInventoryStockOverview(1));
    const names = (xs: InventoryStockFull[]) => xs.map((x) => x.ingredientName).sort();
    expect(inv.shownTotal).toBe(7);
    expect(names(inv.exceptions)).toEqual(['IT Burro', 'IT Storno', 'IT Uova']);
    expect(inv.exceptions.map((s) => stockRowState(s).state).sort()).toEqual(['to_do', 'to_verify', 'to_verify']);
    expect(names(inv.recorded)).toEqual(['IT Farina', 'IT Latte', 'IT Sale']);
    expect(inv.recordedTotal).toBe(3);
    expect(names(inv.inactive)).toEqual(['IT Residuo']);
  });

  it('sola lettura: stessi numeri del titolare', async () => {
    const viewer = await signIn(b.viewer);
    expect(await as(viewer, () => reporting.getStockOverview())).toMatchObject(expectedStock);
    expect((await as(viewer, () => reporting.getInventoryStockOverview(1))).shownTotal).toBe(7);
  });

  it('un\'altra pasticceria che passa questo id non vede nulla (RLS), e con il suo vede solo il suo', async () => {
    const stranger = await signIn(other.owner);
    const theirs = await as(stranger, () => reportingRepo.getStockOverview(b.orgId));
    expect(theirs.stock.total).toBe(0);
    expect(theirs.topValue).toEqual([]);
    expect((await as(stranger, () => reportingRepo.getOrdersOverview(b.orgId))).orders.count).toBe(0);
    expect(await as(stranger, () => reportingRepo.listOpenOrders(b.orgId))).toEqual([]);
    const own = await as(stranger, () => reporting.getStockOverview());
    expect(own.stock).toMatchObject({ total: 1, valueKnown: 5000 });
    expect((await as(stranger, () => reporting.getOrdersOverview())).orders).toMatchObject({ count: 1, totalKnown: 99 });
  });
});

// ---------------------------------------------------------------------------
describe('livello L: 3 305 ordini aperti, 2 213 ingredienti, confronto con SQL', () => {
  let b: Bakery;
  const PAGE = 50;
  beforeAll(() => {
    b = bakery('L', 10);
    const sup = `(array[${b.supplierIds.map((s) => `'${s}'::uuid`).join(',')}])`;
    sql(`
      insert into ingredient_products (organization_id, supplier_id, name, unit, unit_price, is_active)
      -- Nomi unici per pasticceria, a coppie che differiscono solo per la maiuscola («L 0007», «l 0007»).
      select '${b.orgId}', ${sup}[1 + g % 10], case when g % 2 = 0 then 'L ' else 'l ' end || lpad((g / 2)::text, 4, '0'), 'kg',
             case when g % 7 = 0 then null when g % 11 = 0 then 0 else round(((g % 50) * 0.37 + 0.1)::numeric, 2) end,
             g % 13 <> 0
      from generate_series(1, 2213) g;
      insert into inventory_levels (organization_id, ingredient_product_id, unit, current_quantity, min_threshold)
      select organization_id, id, 'kg',
             case when n % 17 = 0 then -(n % 5 + 1) when n % 19 = 0 then 0 else (n % 40) * 1.25 end,
             case when n % 3 = 0 then 0 else n % 30 end
      from (select id, organization_id, row_number() over (order by id) n from ingredient_products where organization_id = '${b.orgId}') x
      on conflict (organization_id, ingredient_product_id) do update set current_quantity = excluded.current_quantity, min_threshold = excluded.min_threshold;
      insert into purchase_orders (organization_id, supplier_id, status, order_date, total_amount, created_by, sent_at, dispatch_outcome)
      select '${b.orgId}', ${sup}[1 + g % 10], s, current_date - (g % 90),
             case when g % 9 = 0 then null else round(((g * 0.73) % 500 + 1)::numeric, 2) end, '${b.owner.id}',
             case when s = 'draft' then null else now() end,
             case when s = 'sent' then (array['delivered', 'manual', 'failed', null])[1 + g % 4] end
      from (select g, (array['draft', 'sent', 'confirmed', 'partial'])[1 + g % 4]::order_status s from generate_series(1, 3305) g) x;
      insert into purchase_orders (organization_id, supplier_id, status, order_date, total_amount, created_by, sent_at)
      select '${b.orgId}', ${sup}[1 + g % 10], (array['received', 'cancelled']::order_status[])[1 + g % 2], current_date - (g % 90), 7, '${b.owner.id}', now()
      from generate_series(1, 400) g;
    `);
  }, 120_000);

  it('ordini aperti: conteggio, importi noti e senza importo, stati = SQL; elenco completo', async () => {
    const truth = sqlJson<{ count: number; total: string; without: number; by: Record<string, number> }>(`
      select json_build_object('count', count(*), 'total', coalesce(sum(total_amount), 0)::text, 'without', count(*) filter (where total_amount is null),
        'by', json_build_object('draft', count(*) filter (where status = 'draft'), 'sent', count(*) filter (where status = 'sent'),
                                'confirmed', count(*) filter (where status = 'confirmed'), 'partial', count(*) filter (where status = 'partial')))
      from v_open_orders where organization_id = '${b.orgId}';`);
    expect(truth.count).toBe(3305);
    const owner = await signIn(b.owner);
    const overview = await as(owner, () => reporting.getOrdersOverview());
    expect(overview.orders.count).toBe(truth.count);
    expect(overview.orders.totalKnown).toBeCloseTo(Number(truth.total), 2);
    expect(overview.orders.withoutTotal).toBe(truth.without);
    expect(overview.orders.byStatus).toEqual(truth.by);
    const all = await as(owner, () => reporting.getOpenOrders());
    expect(all).toHaveLength(3305);
    expect(new Set(ids(all)).size).toBe(3305);
    const fromRows = ordersOverviewFromRows(all);
    expect(fromRows.orders.count).toBe(truth.count);
    expect(fromRows.orders.totalKnown).toBeCloseTo(Number(truth.total), 2);
    expect(fromRows.orders.byStatus).toEqual(truth.by);
  });

  it('scorte: righe, senza prezzo, valore noto e positivo, da riordinare, stati, avvisi = SQL', async () => {
    const truth = sqlJson<{ total: number; unpriced: number; known: string; positive: string; toOrder: number; by: Record<string, number>; out: number; low: number }>(`
      select json_build_object(
        'total', count(*), 'unpriced', count(*) filter (where unit_price is null),
        'known', coalesce(sum(current_quantity * unit_price), 0)::text,
        'positive', coalesce(sum(current_quantity * unit_price) filter (where current_quantity * unit_price > 0), 0)::text,
        'toOrder', count(*) filter (where current_quantity >= 0 and min_threshold > 0 and stock_status <> 'ok'),
        'by', json_build_object('ok', count(*) filter (where stock_status = 'ok'), 'low', count(*) filter (where stock_status = 'low'),
                                'critical', count(*) filter (where stock_status = 'critical'), 'out_of_stock', count(*) filter (where stock_status = 'out_of_stock')),
        'out', (select count(*) from v_low_stock_alerts where organization_id = '${b.orgId}' and alert_level = 'out_of_stock'),
        'low', (select count(*) from v_low_stock_alerts where organization_id = '${b.orgId}' and alert_level <> 'out_of_stock'))
      from v_inventory_stock_full where organization_id = '${b.orgId}';`);
    expect(truth.total).toBe(2213);
    const owner = await signIn(b.owner);
    const o = await as(owner, () => reporting.getStockOverview());
    expect(o.stock.total).toBe(truth.total);
    expect(o.stock.unpriced).toBe(truth.unpriced);
    expect(o.stock.valueKnown).toBeCloseTo(Number(truth.known), 2);
    expect(o.stock.valuePositive).toBeCloseTo(Number(truth.positive), 2);
    expect(o.stock.toOrder).toBe(truth.toOrder);
    expect(o.stock.byStatus).toEqual(truth.by);
    expect(o.alerts).toEqual({ outOfStock: truth.out, low: truth.low });
    // Stessi numeri dal percorso di riserva (letture complete a pagine), senza la 097.
    const rows = await as(owner, () => reporting.getInventoryStockFull());
    expect(rows).toHaveLength(2213);
    const alerts = sql(`select alert_level from v_low_stock_alerts where organization_id = '${b.orgId}'`).split('\n').filter(Boolean);
    const fallback = stockOverviewFromRows(rows, alerts);
    expect(fallback.stock.total).toBe(o.stock.total);
    expect(fallback.stock.valueKnown).toBeCloseTo(o.stock.valueKnown, 2);
    expect(fallback.stock.toOrder).toBe(o.stock.toOrder);
    expect(fallback.topValue.map((t) => t.ingredientProductId)).toEqual(o.topValue.map((t) => t.ingredientProductId));
  });

  it('/inventory: i filtri del DB danno esattamente i gruppi di stockRowState; tutte le pagine, l\'ultima e oltre la fine', async () => {
    const owner = await signIn(b.owner);
    // Verità: righe complete lette senza filtri, classificate in TS con stockRowState.
    const rows = await as(owner, () => reporting.getInventoryStockFull());
    const shown = rows.filter((s) => s.isActive || s.currentQuantity !== 0);
    const exceptions = shown.filter((s) => stockRowState(s).state !== 'recorded').map((s) => s.ingredientProductId);
    const recordedActive = shown.filter((s) => s.isActive && stockRowState(s).state === 'recorded').map((s) => s.ingredientProductId);
    const recordedInactive = shown.filter((s) => !s.isActive && stockRowState(s).state === 'recorded').map((s) => s.ingredientProductId);
    // La fixture copre ogni gruppo, anche i disattivati sotto zero o con giacenza bassa.
    expect(shown.some((s) => !s.isActive && s.currentQuantity < 0)).toBe(true);
    expect(rows.some((s) => !s.isActive && s.currentQuantity === 0)).toBe(true);
    expect(recordedInactive.length).toBeGreaterThan(0);

    const first = await as(owner, () => reporting.getInventoryStockOverview(1));
    expect(first.shownTotal).toBe(shown.length);
    expect(sorted(first.exceptions.map((s) => s.ingredientProductId))).toEqual(sorted(exceptions));
    expect(sorted(first.inactive.map((s) => s.ingredientProductId))).toEqual(sorted(recordedInactive));
    expect(first.recordedTotal).toBe(recordedActive.length);

    const pages = Math.ceil(recordedActive.length / PAGE);
    expect(pages).toBeGreaterThan(20);
    const seen: string[] = [];
    let last: string[] = [];
    for (let p = 1; p <= pages; p++) {
      const page = await as(owner, () => reporting.getInventoryStockOverview(p));
      expect(page.recordedPage).toBe(p);
      last = page.recorded.map((s) => s.ingredientProductId);
      expect(last.length).toBe(p < pages ? PAGE : recordedActive.length - PAGE * (pages - 1));
      seen.push(...last);
    }
    expect(seen.length).toBe(new Set(seen).size);
    expect(sorted(seen)).toEqual(sorted(recordedActive));
    // Oltre la fine: l'ultima pagina, mai un falso vuoto.
    const beyond = await as(owner, () => reporting.getInventoryStockOverview(pages + 7));
    expect(beyond.recordedPage).toBe(pages);
    expect(beyond.recorded.map((s) => s.ingredientProductId)).toEqual(last);
  }, 300_000);

  it('/orders: stato e ricerca applicati prima della pagina; ultima pagina e oltre la fine = SQL', async () => {
    const owner = await signIn(b.owner);
    const truthIds = sql(`
      select po.id from purchase_orders po join suppliers s on s.id = po.supplier_id
      where po.organization_id = '${b.orgId}' and po.status in ('sent', 'confirmed', 'partial') and s.name ilike '%fornitore 1%'
      order by po.order_date desc, po.created_at desc, po.id desc;`).split('\n').filter(Boolean);
    expect(truthIds.length).toBeGreaterThan(50);
    const pages = Math.ceil(truthIds.length / 50);
    const firstPage = await as(owner, () => ordering.listOrdersPage({ state: 'in_arrivo', q: 'Fornitore 1', page: 1 }));
    expect(firstPage.total).toBe(truthIds.length);
    expect(firstPage.items.map((o) => o.id)).toEqual(truthIds.slice(0, 50));
    const lastPage = await as(owner, () => ordering.listOrdersPage({ state: 'in_arrivo', q: 'Fornitore 1', page: pages }));
    expect(lastPage.page).toBe(pages);
    expect(lastPage.items.map((o) => o.id)).toEqual(truthIds.slice((pages - 1) * 50));
    const beyond = await as(owner, () => ordering.listOrdersPage({ state: 'in_arrivo', q: 'Fornitore 1', page: pages + 40 }));
    expect(beyond.page).toBe(pages);
    expect(beyond.items.map((o) => o.id)).toEqual(truthIds.slice((pages - 1) * 50));
    // Conteggi dei filtri sull'intero archivio (senza ricerca).
    const counts = sqlJson<Record<string, number>>(`select json_build_object('all', count(*),
        'bozze', count(*) filter (where status = 'draft'), 'in_arrivo', count(*) filter (where status in ('sent','confirmed','partial')),
        'ricevuti', count(*) filter (where status = 'received'), 'annullati', count(*) filter (where status = 'cancelled'))
      from purchase_orders where organization_id = '${b.orgId}';`);
    expect(firstPage.counts).toEqual(counts);
  });
});

// ---------------------------------------------------------------------------
describe('una pasticceria vuota: zero vero, non «non disponibile»', () => {
  it('riepiloghi, /inventory (pagina 1 e 3), /orders e riepilogo della giornata danno zero senza errori', async () => {
    const b = bakery('vuota');
    const owner = await signIn(b.owner);
    const stock = await as(owner, () => reporting.getStockOverview());
    expect(stock).toEqual({ stock: { total: 0, unpriced: 0, valueKnown: 0, valuePositive: 0, toOrder: 0, byStatus: { ok: 0, low: 0, critical: 0, out_of_stock: 0 } }, topValue: [], alerts: { outOfStock: 0, low: 0 } });
    expect(await as(owner, () => reporting.getOrdersOverview())).toEqual({ orders: { count: 0, totalKnown: 0, withoutTotal: 0, byStatus: { draft: 0, sent: 0, confirmed: 0, partial: 0 } } });
    for (const page of [1, 3]) {
      const inv = await as(owner, () => reporting.getInventoryStockOverview(page));
      expect(inv).toMatchObject({ shownTotal: 0, exceptions: [], recorded: [], recordedTotal: 0, recordedPage: 1, inactive: [] });
    }
    const orders = await as(owner, () => ordering.listOrdersPage({ state: null, q: '', page: 1 }));
    expect(orders).toMatchObject({ items: [], total: 0, page: 1, counts: { all: 0, bozze: 0, in_arrivo: 0, ricevuti: 0, annullati: 0 } });
    const summary = await as(owner, () => reporting.getDashboardSummary());
    expect(summary).toMatchObject({ lowStockCount: 0, outOfStockCount: 0, openOrdersCount: 0, openOrdersTotalValue: 0 });
    expect(await as(owner, () => reporting.getOpenOrders())).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
describe('RPC dei riepiloghi in errore', () => {
  let b: Bakery;
  beforeAll(() => { b = bakery('guasto-rpc'); insertDrafts(b, 3, 10); });
  it('RPC dei riepiloghi in errore → errore (nessuna ricaduta silenziosa, nessuno zero)', async () => {
    const c = await signIn(b.owner, failingFetch((u) => u.pathname.startsWith('/rest/v1/rpc/reporting_')));
    await expect(as(c, () => reporting.getOrdersOverview())).rejects.toThrow();
    await expect(as(c, () => reporting.getStockOverview())).rejects.toThrow();
    await expect(as(c, () => reporting.getDashboardSummary())).rejects.toThrow();
  });

});
