import { createClient as supabaseClient } from '@supabase/supabase-js';
import { expect, it, vi } from 'vitest';
import { STOCK_EXCEPTION_FILTER, STOCK_RECORDED_FILTER, STOCK_SHOWN_FILTER } from '@/lib/inventory-row-filters';
import { READ_PAGE } from '@/lib/supabase/paging';
import { SUPPLY_PREVIEW_LIMIT } from '@/modules/ordering/supply-read';
import { createClient } from '@/lib/supabase/server';
import { getInventoryStockOverview } from '../service';

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
vi.mock('@/modules/identity/service', () => ({ requireOrgId: async () => 'org' }));
vi.mock('@/modules/identity/workspace', () => ({ requireSupplierSession: vi.fn() }));
vi.mock('@/modules/production/preparation-service', () => ({ getPreparationPlan: vi.fn() }));

// PostgREST in memoria. 51 attive regolari, una disattivata regolare e due
// eccezioni, una delle quali disattivata con saldo negativo.
function stock({ exceptions = 2, fail = '' } = {}) {
  const reads: string[] = [];
  const db = supabaseClient('https://test.invalid', 'test', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (url, init) => {
      const params = new URL(String(url)).searchParams;
      const head = init?.method === 'HEAD';
      const where = params.get('or');
      const inactive = params.get('is_active') === 'eq.false';
      const regular = where === `(${STOCK_RECORDED_FILTER})`;
      const group = head ? 'shown' : where === `(${STOCK_EXCEPTION_FILTER})` ? 'exceptions'
        : inactive ? (regular ? 'inactiveRegular' : 'inactive') : (regular ? 'activeRegular' : 'active');
      const withOrders = params.get('select')?.includes('product:ingredient_products(');
      reads.push(withOrders ? 'joined' : group);
      expect(params.get('organization_id')).toBe('eq.org');
      if (withOrders) {
        expect(params.get('product.organization_id')).toBe('eq.org');
        expect(params.get('product.order_line_items.purchase_orders.organization_id')).toBe('eq.org');
        expect(params.get('product.order_line_items.purchase_orders.status')).toBe('in.(draft,sent,confirmed,partial)');
        expect(params.get('product.order_line_items.limit')).toBe(String(SUPPLY_PREVIEW_LIMIT));
        expect(params.get('product.order_line_items.order')).toBe('id.asc');
        if (fail === 'joined') return Response.json({ message: 'Relazione non disponibile' }, { status: 400 });
      }
      if (group === fail) return Response.json({ message: 'Dati non disponibili' }, { status: 400 });
      if (head) {
        expect(where).toBe(`(${STOCK_SHOWN_FILTER})`);
        return new Response(null, { headers: { 'Content-Range': `*/${52 + exceptions}` } });
      }
      expect(params.get('order')).toBe('ingredient_name.asc,ingredient_product_id.asc');
      if (group === 'inactive') expect(params.get('current_quantity')).toBe('neq.0');
      if (group === 'active') expect(params.get('current_quantity')).toBeNull();
      const total = group === 'exceptions' ? exceptions : inactive ? (regular ? 1 : 2) : (regular ? 51 : 52);
      const offset = Number(params.get('offset'));
      const length = Math.max(0, Math.min(Number(params.get('limit')), total - offset));
      const data = Array.from({ length }, (_, i) => ({
        ingredient_product_id: `${group}-${offset + i}`,
        ingredient_name: 'Farina', unit: 'kg', is_active: !inactive,
        current_quantity: group === 'exceptions' || (group === 'inactive' && i === 1) ? -1 : 2,
        min_threshold: 1, stock_status: 'ok',
        ...(withOrders && { product: i === 3 ? null : {
          order_line_items: Array.from({ length: i === 0 ? 1 : i === 1 ? SUPPLY_PREVIEW_LIMIT : 0 }, () => ({
            ingredient_product_id: `${group}-${offset + i}`, purchase_order_id: 'bozza', unit: 'kg',
            quantity_ordered: 3, quantity_received: null,
            purchase_orders: { status: 'draft', suppliers: { name: 'Molino' } },
          })),
        } }),
      }));
      return Response.json(data, { headers: { 'Content-Range': `${length ? `${offset}-${offset + length - 1}` : '*'}/${total}` } });
    } },
  });
  vi.mocked(createClient).mockResolvedValue(db as unknown as Awaited<ReturnType<typeof createClient>>);
  return reads;
}

it('Riordino distingue gli ordini completi, assenti e da rileggere senza sommare due volte le quantità', async () => {
  const reads = stock({ exceptions: 4 });
  const result = await getInventoryStockOverview(1, 'reorder');
  expect(reads.sort()).toEqual(['joined', 'shown']);
  expect(result.exceptions).toHaveLength(4);
  expect(result.supply?.lines).toMatchObject([
    { ingredientProductId: 'exceptions-0', orderStatus: 'draft', supplierName: 'Molino', quantityOrdered: 3 },
  ]);
  expect(result.supply?.missingIds).toEqual(['exceptions-1', 'exceptions-3']);
});

it('Riordino recupera le sole scorte se la lettura con gli ordini fallisce', async () => {
  const reads = stock({ fail: 'joined' });
  const result = await getInventoryStockOverview(1, 'reorder');
  expect(reads.sort()).toEqual(['exceptions', 'joined', 'shown']);
  expect(result.exceptions).toHaveLength(2);
  expect(result.supply).toBeUndefined();
});

it('Da fare legge solo il totale e le eccezioni', async () => {
  const reads = stock();
  const result = await getInventoryStockOverview(8, 'tasks');
  expect(reads.sort()).toEqual(['exceptions', 'shown']);
  expect(result).toMatchObject({ shownTotal: 54, recorded: [], inactive: [], recordedPage: 1, recordedTotal: 52 });
  expect(result.exceptions).toHaveLength(2);
});

it('Da fare recupera anche le eccezioni oltre il limite di PostgREST', async () => {
  const reads = stock({ exceptions: READ_PAGE + 1 });
  const result = await getInventoryStockOverview(1, 'tasks');
  expect(reads.sort()).toEqual(['exceptions', 'exceptions', 'shown']);
  expect(result.exceptions).toHaveLength(READ_PAGE + 1);
  expect(result.recordedTotal).toBe(52);
});

it('Conta legge una pagina delle attive e tutte le disattivate con saldo, incluse quelle sotto zero', async () => {
  const reads = stock();
  const result = await getInventoryStockOverview('2', 'count');
  expect(reads.sort()).toEqual(['active', 'inactive']);
  expect(result).toMatchObject({ shownTotal: 54, recordedPage: 2, recordedTotal: 52, exceptions: [], pageSize: 50 });
  expect(result.recorded.map(r => r.ingredientProductId)).toEqual(['active-50', 'active-51']);
  expect(result.inactive.map(r => r.currentQuantity)).toEqual([2, -1]);
});

it('la vista predefinita del servizio conserva le eccezioni e la paginazione delle regolari', async () => {
  const reads = stock();
  const result = await getInventoryStockOverview(2);
  expect(reads.sort()).toEqual(['activeRegular', 'exceptions', 'inactiveRegular', 'shown']);
  expect(result).toMatchObject({ shownTotal: 54, recordedPage: 2, recordedTotal: 51 });
  expect(result.recorded).toHaveLength(1);
  expect(result.inactive).toHaveLength(1);
  expect(result.exceptions).toHaveLength(2);
});

it.each(['count', 'regular'] as const)('oltre l’ultima pagina recupera quella effettiva in modalità %s', async mode => {
  stock();
  const result = await getInventoryStockOverview(20, mode);
  expect(result.recordedPage).toBe(2);
  expect(result.recorded).toHaveLength(mode === 'count' ? 2 : 1);
});

it('non restituisce una lista vuota se le eccezioni sono illeggibili', async () => {
  stock({ fail: 'exceptions' });
  await expect(getInventoryStockOverview(1, 'tasks')).rejects.toThrow();
});
