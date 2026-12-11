// «domani 60 dosi di brioche» è un piano, non «mostrami le dosi della brioche» (dal vivo, 11/12).
import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { interpret } from '../interpret';
import { CATALOG, TODAY } from './fixtures';

const first = (t: string) => interpret(t, { today: TODAY, catalog: CATALOG, previous: null })[0] as { type: string; draft?: { actionId: string } };

describe('«N dosi di X» è una quantità', () => {
  it.each(['domani 60 dosi di brioche', 'domani nove dosi di crostata', 'per domani 9 dosi di brioche'])('%s → piano', (t) => {
    expect(first(t)).toMatchObject({ type: 'write', draft: { actionId: 'production.plan_set' } });
  });
  it.each(['quali sono le dosi della crostata?', 'dosi della brioche'])('%s → scheda della ricetta', (t) => {
    expect(first(t)).toMatchObject({ type: 'read', draft: { actionId: 'recipes.view' } });
  });
});
