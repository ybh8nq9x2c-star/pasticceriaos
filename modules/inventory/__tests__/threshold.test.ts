import { beforeEach, expect, it, vi } from 'vitest';
import { updateThreshold } from '../service';
import { updateThresholdSchema } from '../schemas';
import { stockRowState } from '@/lib/inventory-row-state';

const session = vi.hoisted(() => vi.fn());
const db = vi.hoisted(() => ({
  from: vi.fn().mockReturnThis(), update: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
  select: vi.fn().mockReturnThis(), maybeSingle: vi.fn(),
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => db }));
vi.mock('@/modules/identity/service', () => ({ requireSession: session }));
vi.mock('@/modules/customers/service', () => ({}));
vi.mock('@/modules/ordering/service', () => ({}));

const input = { ingredientProductId: '11111111-1111-4111-8111-111111111111', minThreshold: '5', expectedThreshold: '0' };
beforeEach(() => {
  vi.clearAllMocks();
  session.mockResolvedValue({ role: 'owner', organizationId: 'org' });
});

it('attiva e disattiva il riordino per un ingrediente esaurito senza modificare la giacenza', async () => {
  for (const [before, after] of [[0, 5], [5, 0]]) {
    db.maybeSingle.mockResolvedValueOnce({ data: { min_threshold: after }, error: null });
    await updateThreshold({ ...input, expectedThreshold: String(before), minThreshold: String(after) });
    expect(db.update).toHaveBeenLastCalledWith({ min_threshold: after });
    expect(db.eq.mock.calls.slice(-3)).toEqual([
      ['organization_id', 'org'], ['ingredient_product_id', input.ingredientProductId], ['min_threshold', before],
    ]);
    expect(db.select).toHaveBeenCalledWith('min_threshold');
    expect(stockRowState({ minThreshold: after, currentQuantity: 0, stockStatus: 'out_of_stock', unit: 'kg' }).state)
      .toBe(after ? 'to_do' : 'recorded');
  }
});

it('rifiuta il salvataggio senza un livello o se il valore restituito differisce', async () => {
  for (const data of [null, { min_threshold: 3 }]) {
    db.maybeSingle.mockResolvedValueOnce({ data, error: null });
    await expect(updateThreshold(input)).rejects.toThrow(/Ricarica/);
  }
});

it('nega la modifica al lettore', async () => {
  session.mockResolvedValueOnce({ role: 'viewer', organizationId: 'org' });
  await expect(updateThreshold(input)).rejects.toThrow(/sola lettura/);
  expect(db.from).not.toHaveBeenCalled();
});

it('accetta quattro decimali e rifiuta numeri incompleti o fuori scala', () => {
  const parse = (minThreshold: string) => updateThresholdSchema.safeParse({ ...input, minThreshold });
  expect(parse('0,0004')).toMatchObject({ success: true, data: { minThreshold: 0.0004 } });
  for (const invalid of ['', '1x', '-1', '1e3', '0.00001', '1000000']) expect(parse(invalid).success).toBe(false);
});
