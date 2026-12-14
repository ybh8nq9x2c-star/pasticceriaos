import { beforeEach, expect, it, vi } from 'vitest';
import { getProductsByRecipeIds, getSalesDaily, getSalesProductReport, getUnitsSold } from '../analytics';

const { rpc, range } = vi.hoisted(() => ({ rpc: vi.fn(), range: vi.fn() }));
vi.mock('@/modules/identity/service', () => ({ requireSession: async () => ({ organizationId: 'org' }) }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc }) }));

beforeEach(() => {
  vi.clearAllMocks();
  rpc.mockReturnValue({ select: () => ({ range }) });
});
const from = '2026-03-29', to = '2026-10-25';

it('separa pezzi e porzioni e legge anche la combinazione 1001', async () => {
  range.mockResolvedValueOnce({ data: Array(1000).fill({ unit: 'pz', quantity: 0.125 }), error: null })
    .mockResolvedValueOnce({ data: [{ unit: 'porzioni', quantity: 8 }, { unit: 'pz', quantity: 2 }], error: null });
  expect(await getUnitsSold(from, to)).toEqual([{ unit: 'pz', quantity: 127 }, { unit: 'porzioni', quantity: 8 }]);
  expect(range).toHaveBeenLastCalledWith(1000, 1999);
  expect(rpc).toHaveBeenCalledWith('analytics_products', { p_from:from, p_to:to, p_ids:null, p_limit:null });
});

it('la domanda puntuale invia il filtro alla funzione SQL', async () => {
  const id = '13400000-1111-4000-8000-000000000001';
  rpc.mockResolvedValueOnce({ data: [{ product_name:'Sfoglia', recipe_id:id, linked:true, quantity:1, receipts:1, unit:'pz' }], error:null });
  expect(await getProductsByRecipeIds(from, to, [id])).toMatchObject([{ recipeId:id, quantity:1 }]);
  expect(rpc).toHaveBeenCalledWith('analytics_products', { p_from:from,p_to:to,p_ids:[id],p_limit:null });
});

it('un reso sospeso o un punto vendita mancante invalida la copertura di cassa', async () => {
  rpc.mockResolvedValueOnce({ data: [
    { summary:{ day:from, coverage:'complete' }, pending_returns:1, missing_closures:0 },
    { summary:{ day:to, coverage:'complete' }, pending_returns:0, missing_closures:1 },
  ], error:null });
  expect(await getSalesDaily(from,to)).toMatchObject([
    { day:from, coverage:'incomplete', pendingReturns:1 },
    { day:to, coverage:'incomplete', missingClosures:1 },
  ]);
});

it('riusa la prima pagina per la classifica e somma tutte le pagine per unità', async () => {
  const sold = Array.from({ length: 1000 }, (_, i) => ({
    product_name: 'Dolce ' + i, recipe_id: null, linked: false, quantity: 20, receipts: 10, unit: 'pz',
  }));
  range.mockResolvedValueOnce({ data: sold, error: null })
    .mockResolvedValueOnce({ data: [{ unit: 'pz', quantity: 1 }, { unit: 'porzioni', quantity: 0.125 }], error: null });
  const result = await getSalesProductReport(from, to);
  expect(result.top.map((p) => p.productName)).toEqual(sold.slice(0, 10).map((p) => p.product_name));
  expect(result.top[0]).toMatchObject({ recipeId: null, linked: false, quantity: 20, receipts: 10, unit: 'pz' });
  expect(result.units).toEqual([{ unit: 'pz', quantity: 20001 }, { unit: 'porzioni', quantity: 0.125 }]);
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(range.mock.calls).toEqual([[0, 999], [1000, 1999]]);
});
