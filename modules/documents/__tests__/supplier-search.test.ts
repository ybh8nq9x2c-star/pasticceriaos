// Ricerca per fornitore nell'elenco documenti (PERFORMANCE_REVIEW.md, B4): l'URL resta sotto il limite.
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({}) }));
const { supplierSearchFilter } = await import('../service');

const sup = (n: number, name = (k: number) => `Fornitore ${k}`) => Array.from({ length: n }, (_, k) => ({ id: `s${k}`, name: name(k) }));

describe('supplierSearchFilter', () => {
  it('pochi corrispondenti: elenco in, senza accenti né maiuscole', () => {
    expect(supplierSearchFilter([{ id: 'a', name: 'Caseificio Sàn Rocco' }, { id: 'b', name: 'Mulino' }], 'san')).toEqual({ ids: ['a'], negate: false });
  });
  it('nessun corrispondente: elenco vuoto (nessuna alternativa fornitore)', () => {
    expect(supplierSearchFilter(sup(5), 'zzz')).toEqual({ ids: [], negate: false });
  });
  it('quasi tutti corrispondono: elenco dei NON corrispondenti (not.in)', () => {
    const list = [...sup(300), { id: 'x', name: 'Mulino' }];
    expect(supplierSearchFilter(list, 'fornitore', 150)).toEqual({ ids: ['x'], negate: true });
  });
  it('troppi in entrambi gli elenchi: null (la pagina avvisa)', () => {
    expect(supplierSearchFilter(sup(400, (k) => (k % 2 ? `Alfa ${k}` : `Beta ${k}`)), 'alfa', 150)).toBeNull();
  });
});
