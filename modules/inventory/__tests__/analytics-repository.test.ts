import { beforeEach, expect, it, vi } from 'vitest';
import { DatabaseError } from '@/lib/errors';
import { IN_CHUNK } from '@/lib/supabase/paging';
import { createClient } from '@/lib/supabase/server';
import { listAnalyticsLotCosts } from '../analytics-repository';

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
const filter = vi.fn();
const query = { from: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), in: filter };
const ids = Array.from({ length: 5 * IN_CHUNK + 1 }, (_, i) => String(i));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createClient).mockResolvedValue(query as unknown as Awaited<ReturnType<typeof createClient>>);
});

it('legge tutti i costi in gruppi limitati mantenendo il filtro sulla pasticceria', async () => {
  let reading = 0, peak = 0;
  filter.mockImplementation(async (column: string, group: string[]) => {
    expect(column).toBe('batch_id');
    expect(group.length).toBeLessThanOrEqual(IN_CHUNK);
    peak = Math.max(peak, ++reading);
    await Promise.resolve();
    reading--;
    return { data: group.map(id => ({ batch_id: id, unit_cost: Number(id) })), error: null };
  });
  const costs = await listAnalyticsLotCosts('org', ids);
  expect(peak).toBe(4);
  expect(query.eq.mock.calls).toEqual(Array(6).fill(['organization_id', 'org']));
  expect(costs).toEqual(new Map(ids.map(id => [id, Number(id)])));
});

it('se un gruppo fallisce non restituisce valori parziali', async () => {
  filter.mockResolvedValueOnce({ data: [], error: null })
    .mockResolvedValueOnce({ data: null, error: { message: 'Dati non disponibili' } })
    .mockResolvedValue({ data: [], error: null });
  await expect(listAnalyticsLotCosts('org', ids)).rejects.toBeInstanceOf(DatabaseError);
  expect(filter).toHaveBeenCalledTimes(4);
});
