import { describe, it, expect } from 'vitest';
import { COUNTER_OUTCOME_COPY, counterCloseSummary, parseCount } from '../counter-close';

describe('chiusura banco multi-prodotto', () => {
  it('parseCount: solo interi ≥ 0', () => {
    expect(parseCount('6')).toBe(6);
    expect(parseCount(' 0 ')).toBe(0);
    for (const bad of ['', '-1', '1,5', 'sei', '1e3']) expect(parseCount(bad)).toBeNull();
  });

  it('riepilogo prima del tap: solo le righe incluse; i conteggi non validi bloccano', () => {
    const products = [{ recipeId: 'a' }, { recipeId: 'b' }, { recipeId: 'c' }, { recipeId: 'd' }];
    const rows = {
      a: { include: true, qty: '6' },
      b: { include: true, qty: '2' },
      c: { include: true, qty: '0' },
      d: { include: false, qty: '9' },
    };
    expect(counterCloseSummary(products, rows)).toEqual({ selected: 3, pieces: 8, invalid: 0 });
    expect(counterCloseSummary(products, { ...rows, b: { include: true, qty: 'x' } })).toEqual({ selected: 3, pieces: 6, invalid: 1 });
  });

  it('esito per riga con le parole della tavola', () => {
    expect(COUNTER_OUTCOME_COPY.recorded.label(6)).toBe('6 scartati · Registrato');
    expect(COUNTER_OUTCOME_COPY.recorded.label(1)).toBe('1 scartato · Registrato');
    expect(COUNTER_OUTCOME_COPY.none.label(0)).toBe('Nessuno scarto');
    expect(COUNTER_OUTCOME_COPY.failed.label(1)).toBe('Non riuscito · riprova');
  });
});
