import { createClient as supabaseClient } from '@supabase/supabase-js';
import { beforeEach, expect, it, vi } from 'vitest';
import { businessToday } from '@/lib/business-calendar';
import { DatabaseError } from '@/lib/errors';
import { IN_CHUNK, READ_PAGE } from '@/lib/supabase/paging';
import { createClient } from '@/lib/supabase/server';
import { createDraftOrdersFromLowStock, listOpenOrderLines, listPendingDeliveryOrders, listReplenishmentLines } from '../service';

const auth = vi.hoisted(() => ({ org: vi.fn(), session: vi.fn(), stock: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
vi.mock('@/modules/identity/service', () => ({ requireOrgId: auth.org, requireSession: auth.session }));
vi.mock('@/modules/reporting/repository', () => ({ getInventoryStockOverview: auth.stock }));

beforeEach(() => {
  vi.resetAllMocks();
  auth.org.mockResolvedValue('org');
});

const id = (n: number) => `abcdef01-1234-4123-a123-${String(n).padStart(12, '0')}`;

function orders({ paged = false, fail = false } = {}) {
  const requests: URLSearchParams[] = [];
  let reading = 0, peak = 0;
  const db = supabaseClient('https://test.invalid', 'test', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async url => {
      const params = new URL(String(url)).searchParams;
      requests.push(params);
      peak = Math.max(peak, ++reading);
      await Promise.resolve();
      reading--;
      const scope = params.get('ingredient_product_id');
      const ids = scope?.startsWith('in.(') ? scope.slice(4, -1).split(',') : [id(0)];
      const offset = Number(params.get('offset'));
      if (fail && offset > 0) return Response.json({ message: 'Pagina non disponibile' }, { status: 400 });
      const items = paged ? Array(READ_PAGE + 1).fill(ids[0]) : ids;
      const rows = items.slice(offset, offset + Number(params.get('limit'))).map((ingredient, i) => ({
        ingredient_product_id: ingredient, purchase_order_id: id(i + offset),
        quantity_ordered: 2, quantity_received: 1.5, unit: 'kg',
        purchase_orders: { status: 'partial', expected_date: '2026-12-17', suppliers: { name: 'Molino' } },
      }));
      return Response.json(rows);
    } },
  });
  vi.mocked(createClient).mockResolvedValue(db as unknown as Awaited<ReturnType<typeof createClient>>);
  return { requests, peak: () => peak };
}

it('il riordino senza filtro include tutte le bozze e gli ordini aperti', async () => {
  const { requests } = orders();
  expect(await listReplenishmentLines()).toMatchObject([{
    orderStatus: 'partial', supplierName: 'Molino', quantityOrdered: 2, quantityReceived: 1.5,
  }]);
  expect(requests[0].has('ingredient_product_id')).toBe(false);
  expect(requests[0].get('purchase_orders.status')).toBe('in.(draft,sent,confirmed,partial)');
});

function deliveries(fail = false, early = false) {
  const requests: URL[] = [];
  const received = { purchase_order_id: id(0), quantity_ordered: 2, quantity_received: 2 };
  const preview = Array(25).fill(received);
  if (early) preview[0] = { ...received, quantity_received: 0 };
  const headers = Array.from({ length: READ_PAGE + 1 }, (_, i) => ({
    id: id(i), status: i ? 'sent' : 'partial', dispatch_outcome: i ? 'failed' : null,
    expected_date: i ? null : '2026-12-20', suppliers: i ? null : { name: 'Molino' },
    order_line_items: i === 0 ? preview : i === READ_PAGE ? [{ quantity_ordered: 2, quantity_received: null }]
      : i === 1 ? [{ quantity_ordered: 2, quantity_received: 3 }] : [],
  }));
  const lines = [
    ...Array(READ_PAGE).fill(received),
    { ...received, quantity_received: 1.9999 },
    { ...received, quantity_received: 1 },
  ];
  const db = supabaseClient('https://test.invalid', 'test', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async input => {
      const url = new URL(String(input));
      requests.push(url);
      const from = Number(url.searchParams.get('offset'));
      const order = url.pathname.endsWith('/purchase_orders');
      if (fail && !order && from) return Response.json({ message: 'Dati non disponibili' }, { status: 400 });
      return Response.json((order ? headers : lines).slice(from, from + Number(url.searchParams.get('limit'))));
    } },
  });
  vi.mocked(createClient).mockResolvedValue(db as unknown as Awaited<ReturnType<typeof createClient>>);
  return requests;
}

it('Ricevi mostra una volta ogni ordine con residuo anche oltre le prime mille righe dello stesso ordine', async () => {
  const requests = deliveries();
  expect(await listPendingDeliveryOrders()).toEqual([
    { orderId: id(0), orderStatus: 'partial', dispatchOutcome: null, expectedDate: '2026-12-20', supplierName: 'Molino' },
    { orderId: id(READ_PAGE), orderStatus: 'sent', dispatchOutcome: 'failed', expectedDate: null, supplierName: null },
  ]);
  expect(requests).toHaveLength(4);
  for (const { pathname, searchParams: params } of requests) {
    const header = pathname.endsWith('/purchase_orders');
    const prefix = header ? '' : 'purchase_orders.';
    expect(params.get(prefix + 'organization_id')).toBe('eq.org');
    expect(params.has(prefix + 'marketplace_order_id')).toBe(false);
    expect(params.get(prefix + 'status')).toBe('in.(sent,confirmed,partial)');
    expect(params.get('order')).toBe(header ? 'expected_date.asc.nullslast,id.asc' : 'id.asc');
    expect(params.get('select')).not.toContain('ingredient');
    if (header) {
      expect(params.get('order_line_items.limit')).toBe('25');
      expect(params.get('select')).toContain('order_line_items(quantity_ordered,quantity_received)');
    } else {
      expect(params.get('select')).toBe('purchase_order_id,quantity_ordered,quantity_received,purchase_orders!inner()');
      expect(params.get('purchase_order_id')).toBe(`in.(${id(0)})`);
    }
  }
});

it('Ricevi evita una seconda lettura se il primo gruppo di righe contiene già un residuo', async () => {
  const requests = deliveries(false, true);
  expect((await listPendingDeliveryOrders()).map(order => order.orderId)).toEqual([id(0), id(READ_PAGE)]);
  expect(requests.map(url => url.pathname)).toEqual(['/rest/v1/purchase_orders', '/rest/v1/purchase_orders']);
});

it('Ricevi non nasconde ordini se una pagina delle quantità non risponde', async () => {
  deliveries(true);
  await expect(listPendingDeliveryOrders()).rejects.toBeInstanceOf(DatabaseError);
});

it('mantiene il filtro singolo e le letture senza bozze', async () => {
  const { requests } = orders();
  await listOpenOrderLines(id(0));
  expect(requests[0].get('ingredient_product_id')).toBe(`eq.${id(0)}`);
  expect(requests[0].get('purchase_orders.status')).toBe('in.(sent,confirmed,partial)');
});

it('verifica la sessione anche con una lista vuota e rifiuta gli id non validi prima della query', async () => {
  auth.org.mockRejectedValueOnce(new Error('Accesso richiesto'));
  await expect(listReplenishmentLines([])).rejects.toThrow('Accesso richiesto');
  expect(await listReplenishmentLines([])).toEqual([]);
  await expect(listReplenishmentLines([id(1), 'abc'])).rejects.toThrow('ID ingrediente non valido');
  expect(createClient).not.toHaveBeenCalled();
});

it('raggruppa gli id univoci e legge al massimo quattro gruppi insieme con gli stessi filtri', async () => {
  const { requests, peak } = orders();
  const ids = Array.from({ length: 5 * IN_CHUNK + 1 }, (_, i) => id(i));
  const rows = await listReplenishmentLines([...ids, ids[0], ids[1].toUpperCase()]);
  expect(rows.map(r => r.ingredientProductId)).toEqual(ids);
  expect(peak()).toBeLessThanOrEqual(4);
  expect(requests).toHaveLength(6);
  for (const params of requests) {
    expect(params.get('ingredient_product_id')?.split(',').length).toBeLessThanOrEqual(IN_CHUNK);
    expect(params.get('purchase_orders.organization_id')).toBe('eq.org');
    expect(params.get('purchase_orders.status')).toBe('in.(draft,sent,confirmed,partial)');
    expect(params.get('order')).toBe('id.asc');
  }
});

it('mantiene tutte le righe dello stesso ingrediente fra due pagine', async () => {
  const { requests } = orders({ paged: true });
  const rows = await listReplenishmentLines([id(0)]);
  expect(requests.map(p => p.get('offset'))).toEqual(['0', String(READ_PAGE)]);
  expect(rows.map(r => r.orderId)).toEqual(Array.from({ length: READ_PAGE + 1 }, (_, i) => id(i)));
});

it('un errore sulla pagina successiva esclude un risultato parziale', async () => {
  orders({ paged: true, fail: true });
  await expect(listReplenishmentLines([id(0)])).rejects.toBeInstanceOf(DatabaseError);
});

it('prima della bozza ricontrolla le eccezioni e gli ordini e respinge un’anteprima superata', async () => {
  const { requests } = orders();
  const today = businessToday();
  auth.session.mockResolvedValue({ role: 'baker', organizationId: 'org' });
  auth.stock.mockResolvedValue({ exceptions: [] });
  await expect(createDraftOrdersFromLowStock({ today, need: today, ingredient: id(0), preview: 'vecchia' }))
    .rejects.toThrow('Rivedi le quantità');
  expect(auth.stock).toHaveBeenCalledWith('org', { page: 1, pageSize: 1, mode: 'tasks' });
  expect(requests).toHaveLength(1);
  expect(requests[0].get('ingredient_product_id')).toBe(`eq.${id(0)}`);
  expect(requests[0].get('purchase_orders.status')).toBe('in.(draft,sent,confirmed,partial)');
});
