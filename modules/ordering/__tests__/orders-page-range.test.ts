// Elenco ordini (PERFORMANCE_REVIEW.md, B4): una pagina scorre «da gestire» e poi «storico» nel DB.
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({}) }));
const { segmentRange } = await import('../repository');

describe('segmentRange', () => {
  // 120 aperti, poi 80 chiusi; pagine da 50.
  const page = (n: number) => [(n - 1) * 50, n * 50 - 1] as const;
  it('pagina tutta nel primo gruppo', () => {
    expect(segmentRange(...page(1), 0, 120)).toEqual([0, 49]);
    expect(segmentRange(...page(1), 120, 80)).toBeNull();
  });
  it('pagina a cavallo dei due gruppi', () => {
    expect(segmentRange(...page(3), 0, 120)).toEqual([100, 119]);
    expect(segmentRange(...page(3), 120, 80)).toEqual([0, 29]);
  });
  it('pagina tutta nel secondo gruppo', () => {
    expect(segmentRange(...page(4), 0, 120)).toBeNull();
    expect(segmentRange(...page(4), 120, 80)).toEqual([30, 79]);
  });
  it('gruppo vuoto: nessuna lettura', () => {
    expect(segmentRange(...page(1), 0, 0)).toBeNull();
  });
});
