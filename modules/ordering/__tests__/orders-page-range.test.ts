// Elenco ordini (PERFORMANCE_REVIEW.md, B4): una pagina scorre «da gestire» e poi «storico» nel DB.
import { describe, expect, it, vi } from 'vitest';
import { CLOSED_ORDER_STATUSES, OPEN_ORDER_STATUSES, ORDER_LIST_STATES } from '../list-views';
import type { OrderStatus } from '../types';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({}) }));
const { segmentRange } = await import('../repository');

it('ogni stato alimenta un solo contatore e ogni contatore un solo gruppo della pagina', () => {
  const all = { draft: 1, confirmed: 1, sent: 1, partial: 1, received: 1, cancelled: 1 } satisfies Record<OrderStatus, number>;
  const statuses = Object.keys(all).sort();
  expect([...OPEN_ORDER_STATUSES, ...CLOSED_ORDER_STATUSES].sort()).toEqual(statuses);
  expect(ORDER_LIST_STATES.flatMap(view => [...view.statuses]).sort()).toEqual(statuses);
  for (const view of ORDER_LIST_STATES) {
    expect([OPEN_ORDER_STATUSES, CLOSED_ORDER_STATUSES].filter(group =>
      view.statuses.every(status => group.includes(status)))).toHaveLength(1);
  }
});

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
