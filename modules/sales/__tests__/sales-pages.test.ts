import { beforeEach, expect, it, vi } from 'vitest';
import { listQuickSalePiecesSince, listUnlinkedProducts } from '../repository';
import { getPosReconciliation } from '@/modules/pos/service';

const { from } = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => { throw new Error('Lettura fuori sessione'); } }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ from }) }));
vi.mock('@/modules/identity/service', () => ({ requireSession: async () => ({ organizationId: 'org' }) }));
vi.mock('@/modules/catalog/service', () => ({}));
vi.mock('../service', () => ({}));
vi.mock('@/modules/pos/secret', () => ({}));
vi.mock('@/modules/pos/repository', () => ({}));
vi.mock('@/modules/pos/ingest', () => ({}));

const stamp = '2026-12-10T23:30:00Z';
const query = {
  select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(),
  gte: vi.fn().mockReturnThis(), like: vi.fn().mockReturnThis(), not: vi.fn().mockReturnThis(),
  order: vi.fn().mockReturnThis(), range: vi.fn(),
};
beforeEach(() => {
  vi.clearAllMocks();
  from.mockReturnValue(query);
  query.range.mockImplementation((start: number, end: number) => ({
    data: Array.from({ length: Math.min(end + 1, 1001) - start }, () => ({
      sale_lines: [{ recipe_id: 'r', quantity: 2, status: 'deducted' }],
      external_product_ref: 'sku', product_name_snapshot: 'Cornetto', sales: { source: 'pos:test' },
      event_type: 'sale', received_at: stamp, sold_at: stamp, total_amount: 2, raw_payload: { total_cents: 200 },
    })), error: null,
  }));
});

it('somma anche la vendita rapida numero 1001 e conta ogni riga senza ricetta', async () => {
  expect(await listQuickSalePiecesSince('org', stamp, '2026-12-11')).toEqual({ passage: { r: 2002 }, linked: {} });
  expect(await listUnlinkedProducts('org')).toMatchObject([{ occurrences: 1001 }]);
  expect(query.range).toHaveBeenCalledWith(1000, 1999);
  expect(query.order).toHaveBeenCalledWith('id');
});

it('riconcilia entrambe le pagine sul giorno italiano', async () => {
  expect(await getPosReconciliation()).toMatchObject([{
    day: '2026-12-11', eventsReceived: 1001, salesRecorded: 1001, posTotal: 2002, salesTotal: 2002, mismatch: false,
  }]);
});
it('un errore di lettura non restituisce il totale parziale', async () => {
  query.range.mockImplementation((start: number) => start
    ? { data: null, error: { code: 'P0001', message: 'seconda pagina assente' } }
    : { data: Array(1000).fill({}), error: null });
  await expect(listQuickSalePiecesSince('org', stamp, '2026-12-11')).rejects.toThrow(/seconda pagina/);
});
