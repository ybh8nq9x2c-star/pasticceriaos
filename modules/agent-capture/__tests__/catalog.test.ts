import { expect, it, vi } from 'vitest';

const { from } = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ from }) }));
import { readPilotCatalog } from '../catalog';

it('legge solo ricette attive dell’organizzazione e non restituisce risultati parziali su errore', async () => {
  const rows = Array.from({ length: 500 }, (_, id) => ({ id: String(id), name: 'Ricetta ' + id }));
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    range: vi.fn().mockReturnThis(),
    abortSignal: vi.fn()
      .mockResolvedValueOnce({ data: rows, error: null })
      .mockResolvedValueOnce({ data: [{ id: '500', name: 'Sacher' }], error: null })
      .mockResolvedValueOnce({ data: rows, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: 'unavailable' } }),
  };
  from.mockReturnValue(query);
  expect(await readPilotCatalog('org-pilota')).toHaveLength(501);
  expect(from.mock.calls).toEqual([['recipes'], ['recipes']]);
  expect(query.select).toHaveBeenCalledWith('id, name');
  expect(query.eq.mock.calls).toEqual([
    ['organization_id', 'org-pilota'], ['is_active', true],
    ['organization_id', 'org-pilota'], ['is_active', true],
  ]);
  expect(query.range.mock.calls).toEqual([[0, 499], [500, 999]]);
  expect(await readPilotCatalog('org-pilota')).toBeNull();
});
