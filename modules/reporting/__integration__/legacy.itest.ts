// =============================================================================
// Collaudi repository → DB di B4 sulle API che esistevano GIÀ prima della correzione (345ed20):
// getOpenOrders, getDashboardSummary, getInventoryStockOverview, listOrdersPage. Nessun import
// nuovo, così lo stesso file gira invariato sul codice precedente e mostra il difetto
// (PERFORMANCE_REVIEW.md, B4: 1001 ordini da €10 → 1000 ordini e €10.000). Solo dati sintetici,
// solo stack locale (`e2e/perf/run.sh itest`).
// =============================================================================
import { beforeAll, describe, expect, it } from 'vitest';
import * as reporting from '@/modules/reporting/service';
import * as ordering from '@/modules/ordering/service';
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
describe('ordini aperti: 999, 1000, 1001 (soglia del max_rows)', () => {
  let b: Bakery;
  beforeAll(() => { b = bakery('soglia'); });

  for (const [step, add, expected] of [['999', 999, 999], ['1000', 1, 1000], ['1001', 1, 1001]] as const) {
    it(`${step} ordini da €10: elenco completo, conteggio e importo come in SQL`, async () => {
      insertDrafts(b, add, 10, expected);
      const truth = sqlOrders(b.orgId);
      expect(truth.count).toBe(expected);
      const owner = await signIn(b.owner);
      const all = await as(owner, () => reporting.getOpenOrders());
      expect(all).toHaveLength(expected);
      expect(new Set(ids(all)).size).toBe(expected);
      expect(sorted(ids(all))).toEqual(sorted(truth.ids));
      expect(all.reduce((s, o) => s + (o.totalAmount ?? 0), 0)).toBe(expected * 10);

      const summary = await as(owner, () => reporting.getDashboardSummary());
      expect(summary.openOrdersCount).toBe(expected);
      expect(summary.openOrdersTotalValue).toBe(expected * 10);

    });
  }

  it('un ordine senza importo: il totale noto resta, il totale complessivo non si inventa', async () => {
    insertDrafts(b, 1, null);
    const owner = await signIn(b.owner);
    const summary = await as(owner, () => reporting.getDashboardSummary());
    expect(summary.openOrdersCount).toBe(1002);
    expect(summary.openOrdersTotalValue).toBeNull();
  });
});

// ---------------------------------------------------------------------------
describe('esito dell\'invio oltre 1000 ordini inviati', () => {
  it('ogni ordine inviato ha l\'esito scritto nel DB, anche oltre la prima pagina', async () => {
    const b = bakery('esiti');
    sql(`insert into purchase_orders (organization_id, supplier_id, status, order_date, total_amount, created_by, sent_at, dispatch_outcome)
         select '${b.orgId}', '${b.supplierIds[0]}', 'sent', current_date - (g % 20), 5, '${b.owner.id}', now(),
                (array['delivered', 'manual', 'failed', null])[1 + g % 4]
         from generate_series(1, 1005) g;`);
    const truth = new Map(sql(`select id || '|' || coalesce(dispatch_outcome, '') from purchase_orders where organization_id = '${b.orgId}'`)
      .split('\n').map((l) => { const [id, o] = l.split('|'); return [id, o || null] as const; }));
    expect(truth.size).toBe(1005);
    const owner = await signIn(b.owner);
    const all = await as(owner, () => reporting.getOpenOrders());
    expect(all).toHaveLength(1005);
    const mismatches = all.filter((o) => truth.get(o.orderId) !== o.dispatchOutcome);
    expect(mismatches).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
describe('omonimi di fornitori diversi su pagine diverse di /inventory', () => {
  it('l\'ultimo della pagina 1 e il primo della pagina 2 hanno il loro fornitore e il loro id', async () => {
    const b = bakery('omonimi', 2);
    const [s1, s2] = b.supplierIds;
    // Il nome è unico per pasticceria (ingredient_products_name_org_key, sensibile alle maiuscole):
    // gli omonimi sono «Burro» e «burro». 49 nomi prima («A …»), 10 dopo («c …»), in ogni collazione.
    sql(`
      insert into ingredient_products (organization_id, supplier_id, name, unit, unit_price, is_active)
      select '${b.orgId}', '${s1}', 'A ' || lpad(g::text, 2, '0'), 'kg', 1, true from generate_series(1, 49) g;
      insert into ingredient_products (organization_id, supplier_id, name, unit, unit_price, is_active) values
        ('${b.orgId}', '${s1}', 'Burro', 'kg', 1, true), ('${b.orgId}', '${s2}', 'burro', 'kg', 1, true);
      insert into ingredient_products (organization_id, supplier_id, name, unit, unit_price, is_active)
      select '${b.orgId}', '${s2}', 'c ' || lpad(g::text, 2, '0'), 'kg', 1, true from generate_series(1, 10) g;
      insert into inventory_levels (organization_id, ingredient_product_id, unit, current_quantity, min_threshold)
      select '${b.orgId}', id, 'kg', 5, 0 from ingredient_products where organization_id = '${b.orgId}'
      on conflict (organization_id, ingredient_product_id) do update set current_quantity = 5, min_threshold = 0;
    `);
    const truth = new Map(sql(`select i.id || '|' || s.name from ingredient_products i join suppliers s on s.id = i.supplier_id
                               where i.organization_id = '${b.orgId}' and lower(i.name) = 'burro'`)
      .split('\n').map((l) => l.split('|') as [string, string]));
    const owner = await signIn(b.owner);
    const p1 = await as(owner, () => reporting.getInventoryStockOverview(1));
    const p2 = await as(owner, () => reporting.getInventoryStockOverview(2));
    expect(p1.recordedTotal).toBe(61);
    expect(p1.recorded).toHaveLength(50);
    const last = p1.recorded[49];
    const first = p2.recorded[0];
    expect([last.ingredientName.toLowerCase(), first.ingredientName.toLowerCase()]).toEqual(['burro', 'burro']);
    expect(last.ingredientProductId).not.toBe(first.ingredientProductId);
    // Ognuno con il SUO fornitore (mai inventato, mai scambiato) e il suo id.
    expect(last.supplierName).toBe(truth.get(last.ingredientProductId));
    expect(first.supplierName).toBe(truth.get(first.ingredientProductId));
    expect(new Set([last.supplierName, first.supplierName])).toEqual(new Set(['omonimi Fornitore 1', 'omonimi Fornitore 2']));
    // Su ciascuna pagina il nome compare una volta sola: contare gli omonimi della pagina non basta.
    expect(p1.recorded.filter((s) => s.ingredientName.toLowerCase() === 'burro')).toHaveLength(1);
    expect(p2.recorded.filter((s) => s.ingredientName.toLowerCase() === 'burro')).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
describe('un guasto di lettura o di conteggio è una fonte non disponibile, mai zero', () => {
  let b: Bakery;
  beforeAll(() => {
    b = bakery('guasti');
    sql(`insert into purchase_orders (organization_id, supplier_id, status, order_date, total_amount, created_by, sent_at, dispatch_outcome)
         select '${b.orgId}', '${b.supplierIds[0]}', 'sent', current_date, 10, '${b.owner.id}', now(), 'failed' from generate_series(1, 1003);`);
    sql(`insert into ingredient_products (organization_id, name, unit, unit_price, is_active)
         select '${b.orgId}', 'G ' || g, 'kg', 1, true from generate_series(1, 60) g;
         insert into inventory_levels (organization_id, ingredient_product_id, unit, current_quantity, min_threshold)
         select '${b.orgId}', id, 'kg', 3, 0 from ingredient_products where organization_id = '${b.orgId}'
         on conflict (organization_id, ingredient_product_id) do update set current_quantity = 3, min_threshold = 0;`);
  });
  const rest = (path: string) => (u: URL) => u.pathname === `/rest/v1/${path}`;

  it('seconda pagina di v_open_orders in errore → errore, non i primi 1000', async () => {
    const c = await signIn(b.owner, failingFetch((u) => rest('v_open_orders')(u) && u.searchParams.get('offset') === '1000'));
    await expect(as(c, () => reporting.getOpenOrders())).rejects.toThrow();
  });

  it('seconda pagina degli esiti dell\'invio in errore → errore, non esiti mancanti', async () => {
    const c = await signIn(b.owner, failingFetch((u) => rest('purchase_orders')(u) && u.searchParams.get('offset') === '1000'));
    await expect(as(c, () => reporting.getOpenOrders())).rejects.toThrow();
  });

  it('conteggio di /inventory in errore o assente → errore', async () => {
    const failing = await signIn(b.owner, failingFetch((u, init) => rest('v_inventory_stock_full')(u) && init?.method === 'HEAD'));
    await expect(as(failing, () => reporting.getInventoryStockOverview(1))).rejects.toThrow();
    // Risposta senza Content-Range: il conteggio manca e non vale zero.
    const noCount = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await fetch(input, init);
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname !== '/rest/v1/v_inventory_stock_full' || init?.method !== 'HEAD') return res;
      const headers = new Headers(res.headers);
      headers.delete('content-range');
      return new Response(null, { status: 200, headers });
    }) as typeof fetch;
    const missing = await signIn(b.owner, noCount);
    await expect(as(missing, () => reporting.getInventoryStockOverview(1))).rejects.toThrow(/conteggio/);
  });

  it('conteggi di /orders in errore → errore, non «nessun ordine»', async () => {
    const c = await signIn(b.owner, failingFetch((u, init) => rest('purchase_orders')(u) && init?.method === 'HEAD'));
    await expect(as(c, () => ordering.listOrdersPage({ state: null, q: '', page: 1 }))).rejects.toThrow();
  });
});
