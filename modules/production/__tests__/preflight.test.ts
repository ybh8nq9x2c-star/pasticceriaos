// =============================================================================
// V5 — preflight della conferma produzione: stesse regole di
// post_production_items (066). Consumi per ingrediente, lotti FEFO senza gli
// scaduti, eccezioni esplicite, infornate già postate non riscaricate.
// =============================================================================

import { describe, it, expect } from 'vitest';
import {
  computePlanPreflight,
  preflightNeedsChoice,
  romeToday,
  type PreflightBomLine,
  type PreflightInput,
  type PreflightLot,
} from '../preflight';

const farina = { id: 'farina', name: 'Farina', unit: 'g' as const };
const zucchero = { id: 'zuc', name: 'Zucchero', unit: 'pz' as const };
const burro = { id: 'burro', name: 'Burro', unit: 'kg' as const };

function lot(id: string, expiryDate: string, qty: number, unit: PreflightLot['unit'] = 'g', receivedAt = '2026-11-01T08:00:00Z'): PreflightLot {
  return { id, lotNumber: id.toUpperCase(), expiryDate, quantityRemaining: qty, unit, receivedAt };
}

function input(over: Partial<PreflightInput> = {}): PreflightInput {
  const bom = new Map<string, PreflightBomLine[]>([
    ['pane', [{ quantity: 150, unit: 'g', product: farina }, { quantity: 100, unit: 'g', product: burro }]],
    ['biscotto', [{ quantity: 50, unit: 'g', product: zucchero }]],
  ]);
  return {
    items: [{ recipeId: 'pane', recipeName: 'Pane', batchCount: 2, postedBatchCount: 0, outputPerBatch: 10 }],
    bomByRecipe: bom,
    stockById: new Map([['farina', 1000], ['burro', 5]]),
    lotsByProduct: new Map(),
    today: '2026-11-26',
    ...over,
  };
}

describe('computePlanPreflight', () => {
  it('consumi per ingrediente con conversione di unità e saldo dopo', () => {
    const r = computePlanPreflight(input());
    const byId = Object.fromEntries(r.consumption.map((c) => [c.ingredientProductId, c]));
    expect(byId.farina.quantity).toBe(300);
    expect(byId.farina.stockAfter).toBe(700);
    expect(byId.burro.quantity).toBe(0.2); // 200 g → kg
    expect(byId.burro.unit).toBe('kg');
    expect(r.output).toEqual([{ recipeId: 'pane', recipeName: 'Pane', quantity: 20, ingredientsComplete: true }]);
    expect(r.exceptions).toEqual([]);
    expect(preflightNeedsChoice(r)).toBe(false);
  });

  it('FEFO: salta il lotto scaduto, usa quello che scade oggi e poi il successivo', () => {
    const r = computePlanPreflight(
      input({
        lotsByProduct: new Map([
          ['farina', [lot('dopo', '2026-12-01', 1000), lot('scaduto', '2026-11-25', 500), lot('oggi', '2026-11-26', 100)]],
        ]),
      }),
    );
    const f = r.consumption.find((c) => c.ingredientProductId === 'farina')!;
    expect(f.lots.map((l) => [l.lotNumber, l.quantity])).toEqual([['OGGI', 100], ['DOPO', 200]]);
    expect(f.expiredLotsSkipped).toEqual([{ lotNumber: 'SCADUTO', expiryDate: '2026-11-25', quantityRemaining: 500, unit: 'g' }]);
    expect(f.untrackedQuantity).toBe(0);
    expect(r.totals.expiredLotsSkipped).toBe(1);
    expect(preflightNeedsChoice(r)).toBe(true);
  });

  it('a parità di scadenza usa prima il lotto ricevuto prima; lotto in altra unità convertito', () => {
    const r = computePlanPreflight(
      input({
        lotsByProduct: new Map([
          ['farina', [lot('b', '2026-12-01', 0.25, 'kg', '2026-11-10T08:00:00Z'), lot('a', '2026-12-01', 200, 'g', '2026-11-05T08:00:00Z')]],
        ]),
      }),
    );
    const f = r.consumption.find((c) => c.ingredientProductId === 'farina')!;
    expect(f.lots).toEqual([
      { lotNumber: 'A', expiryDate: '2026-12-01', quantity: 200, unit: 'g' },
      { lotNumber: 'B', expiryDate: '2026-12-01', quantity: 0.1, unit: 'kg' },
    ]);
  });

  it('solo lotti scaduti: la quantità resta senza lotto, il movimento è comunque intero', () => {
    const r = computePlanPreflight(input({ lotsByProduct: new Map([['farina', [lot('vecchio', '2026-11-20', 900)]]]) }));
    const f = r.consumption.find((c) => c.ingredientProductId === 'farina')!;
    expect(f.quantity).toBe(300);
    expect(f.lots).toEqual([]);
    expect(f.untrackedQuantity).toBe(300);
  });

  it('unità incompatibile: riga esclusa, eccezione esplicita, finito con consumo incompleto', () => {
    const r = computePlanPreflight(
      input({ items: [{ recipeId: 'biscotto', recipeName: 'Biscotto', batchCount: 2, postedBatchCount: 0, outputPerBatch: 20 }] }),
    );
    expect(r.consumption).toEqual([]);
    expect(r.exceptions).toEqual([
      { kind: 'unit_incompatible', recipeId: 'biscotto', recipeName: 'Biscotto', ingredientName: 'Zucchero', quantity: 100, recipeUnit: 'g', stockUnit: 'pz' },
    ]);
    expect(r.output[0]).toMatchObject({ quantity: 40, ingredientsComplete: false });
  });

  it('scorta insufficiente o assente: eccezione con mancante; saldo assente = null', () => {
    const r = computePlanPreflight(input({ stockById: new Map([['farina', 100]]) }));
    const short = r.exceptions.filter((e) => e.kind === 'insufficient_stock');
    expect(short).toEqual([
      { kind: 'insufficient_stock', ingredientProductId: 'burro', ingredientName: 'Burro', required: 0.2, stock: null, shortage: 0.2, unit: 'kg' },
      { kind: 'insufficient_stock', ingredientProductId: 'farina', ingredientName: 'Farina', required: 300, stock: 100, shortage: 200, unit: 'g' },
    ]);
  });

  it('infornate già postate (produzione rapida) non si riscaricano', () => {
    const r = computePlanPreflight(
      input({ items: [{ recipeId: 'pane', recipeName: 'Pane', batchCount: 3, postedBatchCount: 2, outputPerBatch: 10 }] }),
    );
    expect(r.alreadyPosted).toEqual([{ recipeName: 'Pane', batches: 2 }]);
    expect(r.consumption.find((c) => c.ingredientProductId === 'farina')!.quantity).toBe(150);
    expect(r.totals.pieces).toBe(10);
  });

  it('ingrediente non leggibile e ricetta senza ingredienti: dichiarati', () => {
    const bom = new Map<string, PreflightBomLine[]>([
      ['x', [{ quantity: 10, unit: 'g', product: null }]],
      ['vuota', []],
    ]);
    const r = computePlanPreflight(
      input({
        bomByRecipe: bom,
        items: [
          { recipeId: 'x', recipeName: 'X', batchCount: 1, postedBatchCount: 0, outputPerBatch: 1 },
          { recipeId: 'vuota', recipeName: 'Vuota', batchCount: 1, postedBatchCount: 0, outputPerBatch: 1 },
        ],
      }),
    );
    expect(r.exceptions.map((e) => e.kind).sort()).toEqual(['ingredient_unreadable', 'no_ingredients']);
    expect(r.output.find((o) => o.recipeId === 'x')!.ingredientsComplete).toBe(false);
  });
});

describe('romeToday', () => {
  it('usa il giorno di Roma, non quello UTC', () => {
    expect(romeToday(new Date('2026-11-25T23:30:00Z'))).toBe('2026-11-26');
    expect(romeToday(new Date('2026-07-01T21:59:00Z'))).toBe('2026-07-01');
  });
});
