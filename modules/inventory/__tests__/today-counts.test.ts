import { describe, expect, it, vi } from 'vitest';
import { READ_PAGE } from '@/lib/supabase/paging';
import { createClient } from '@/lib/supabase/server';
import { listTodayCounts } from '../repository';

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

function mockRead(rows: unknown[], failSecondPage = false) {
  const query = {
    from: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    gte: vi.fn().mockReturnThis(), lt: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
    range: vi.fn(async (start: number, end: number) => failSecondPage && start > 0
      ? { data: null, error: { code: 'PGRST000', message: 'pagina non disponibile' } }
      : { data: rows.slice(start, end + 1), error: null }),
  };
  vi.mocked(createClient).mockResolvedValue(query as unknown as Awaited<ReturnType<typeof createClient>>);
  return query;
}

describe('Contati oggi', () => {
  it('una riga per conteggio al banco anche senza variazione o con rettifica e scarto insieme', async () => {
    const first = { id: 'a', recipe_id: 'p', created_at: '2026-12-16T12:00Z', recipes: { name: 'Brioche' },
      counted: 5, wasted: 0, kept: 5, difference: 0 };
    const q = mockRead([first, { ...first, id: 'b', counted: 4, wasted: 1, kept: 3, difference: -1 }]);
    const counts = await listTodayCounts('org', 'banco', '2026-12-16');
    expect(q.from).toHaveBeenCalledWith('counter_counts');
    expect(q.eq).toHaveBeenCalledWith('organization_id', 'org');
    expect(q.eq).toHaveBeenCalledWith('business_date', '2026-12-16');
    expect(counts).toMatchObject([
      { kind: 'chiusura', itemId: 'p', counted: 5, wasted: 0, kept: 5, difference: 0 },
      { kind: 'chiusura', itemId: 'p', counted: 4, wasted: 1, kept: 3, difference: -1 },
    ]);
  });

  it('le rettifiche coprono il giorno di Roma e tutte le pagine, comprese le righe alla stessa ora', async () => {
    const q = mockRead(Array.from({ length: READ_PAGE + 1 }, (_, id) => ({
      id, ingredient_product_id: 'f', created_at: '2026-07-14T22:30Z', ingredient_products: { name: 'Farina' },
      quantity_delta: -0.0004, unit: 'kg', notes: 'Rettifica',
    })));
    const rows = await listTodayCounts('org', 'materia', '2026-07-15');
    expect(q.from).toHaveBeenCalledWith('inventory_movements');
    expect(q.eq).toHaveBeenCalledWith('movement_type', 'manual_adjustment');
    expect(q.gte).toHaveBeenCalledWith('created_at', '2026-07-14T22:00:00.000Z');
    expect(q.lt).toHaveBeenCalledWith('created_at', '2026-07-15T22:00:00.000Z');
    expect(q.order).toHaveBeenCalledWith('id');
    expect(q.range).toHaveBeenCalledTimes(2);
    expect(rows).toHaveLength(READ_PAGE + 1);
    expect(rows.at(-1)).toMatchObject({ kind: 'rettifica', delta: -0.0004 });
  });

  it('se una pagina manca, evita di mostrare un totale parziale', async () => {
    mockRead(Array(READ_PAGE).fill({}), true);
    await expect(listTodayCounts('org', 'banco', '2026-12-16')).rejects.toThrow();
  });
});
