import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/modules/identity/workspace', () => ({ requireSupplierSession: vi.fn(async () => ({ orgId: 'sup-1' })) }));
vi.mock('../repository', () => ({
  listSupplierOrderFactsPage: vi.fn(),
  countSupplierOrders: vi.fn(),
}));

import * as repo from '../repository';
import { getSupplierOrdersPage, SUPPLIER_ORDERS_PAGE_SIZE } from '../service';

const FILTERS = [
  { key: 'tutti' as const, statuses: [] },
  { key: 'in_attesa' as const, statuses: ['submitted'] },
];
const list = vi.mocked(repo.listSupplierOrderFactsPage);
const count = vi.mocked(repo.countSupplierOrders);

beforeEach(() => {
  list.mockReset(); count.mockReset();
  list.mockImplementation(async (_org, _statuses, from) => [{ orderId: `o-${from}` }] as never);
  count.mockImplementation(async (_org, statuses) => (statuses.length === 0 ? 1200 : 240));
});

describe('getSupplierOrdersPage', () => {
  it('filtra sul database, conta ogni filtro per intero e legge solo la pagina chiesta', async () => {
    const res = await getSupplierOrdersPage(FILTERS, 'in_attesa', 2);
    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith('sup-1', ['submitted'], SUPPLIER_ORDERS_PAGE_SIZE, SUPPLIER_ORDERS_PAGE_SIZE, undefined, false);
    expect(res.counts).toEqual({ tutti: 1200, in_attesa: 240 });
    expect(res.page).toBe(2);
    expect(res.pages).toBe(Math.ceil(240 / SUPPLIER_ORDERS_PAGE_SIZE));
    expect(res.orders).toEqual([{ orderId: `o-${SUPPLIER_ORDERS_PAGE_SIZE}` }]);
  });

  it('una pagina oltre la fine mostra l’ultima, non un elenco vuoto', async () => {
    const res = await getSupplierOrdersPage(FILTERS, 'in_attesa', 99);
    const last = Math.ceil(240 / SUPPLIER_ORDERS_PAGE_SIZE);
    expect(res.page).toBe(last);
    expect(list).toHaveBeenLastCalledWith('sup-1', ['submitted'], (last - 1) * SUPPLIER_ORDERS_PAGE_SIZE, SUPPLIER_ORDERS_PAGE_SIZE, undefined, false);
  });

  it('pagina non valida o filtro sconosciuto: prima pagina di «tutti»', async () => {
    const res = await getSupplierOrdersPage(FILTERS, 'boh' as never, Number('x'));
    expect(res.page).toBe(1);
    expect(list).toHaveBeenCalledWith('sup-1', [], 0, SUPPLIER_ORDERS_PAGE_SIZE, undefined, false);
  });

  it('nessun ordine: una pagina sola, vuota', async () => {
    count.mockResolvedValue(0); list.mockResolvedValue([]);
    const res = await getSupplierOrdersPage(FILTERS, 'tutti', 1);
    expect(res).toMatchObject({ page: 1, pages: 1, orders: [] });
  });
});
