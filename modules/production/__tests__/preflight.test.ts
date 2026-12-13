// =============================================================================
// V5 — preflight della conferma produzione: stesse regole di
// post_production_items (066). Consumi per ingrediente, lotti FEFO senza gli
// scaduti, eccezioni esplicite, infornate già postate non riscaricate.
// =============================================================================

import { describe, it, expect } from 'vitest';
import {
  canPostRecipe,
  computePlanPreflight,
  hasIncompleteRecipe,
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
    expect(hasIncompleteRecipe(r)).toBe(true);
  });

  it('scorta insufficiente o assente: eccezione con mancante; saldo assente = null', () => {
    const r = computePlanPreflight(input({ stockById: new Map([['farina', 100]]) }));
    const short = r.exceptions.filter((e) => e.kind === 'insufficient_stock');
    expect(hasIncompleteRecipe(r)).toBe(false);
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
    expect(r.output.find((o) => o.recipeId === 'vuota')!.ingredientsComplete).toBe(false);
    expect(hasIncompleteRecipe(r)).toBe(true);
  });

  it('impedisce la chiusura con una ricetta vuota salvo le dosi già registrate', () => {
    const empty = { recipeId: 'vuota', recipeName: 'Vuota', batchCount: 1, postedBatchCount: 0, outputPerBatch: 10 };
    const r = computePlanPreflight(input({ items: [empty] }));
    expect(preflightNeedsChoice(r)).toBe(true);
    expect(hasIncompleteRecipe(r)).toBe(true);
    expect(hasIncompleteRecipe(computePlanPreflight(input({items: [{...empty, postedBatchCount: 1}]})))).toBe(false);
  });

  it('in rapida e tra le preferite abilita solo le ricette con tutte le righe utilizzabili', () => {
    const line = {quantity: 10, unit: 'g', stockUnit: 'kg'} as const;
    expect(canPostRecipe([line])).toBe(true);
    expect(canPostRecipe([])).toBe(false);
    expect(canPostRecipe([line,{...line,quantity: 0}])).toBe(false);
    expect(canPostRecipe([line,{...line,stockUnit: null}])).toBe(false);
    expect(canPostRecipe([line,{...line,stockUnit: 'l'}])).toBe(false);
  });
});

describe('romeToday', () => {
  it('usa il giorno di Roma, non quello UTC', () => {
    expect(romeToday(new Date('2026-11-25T23:30:00Z'))).toBe('2026-11-26');
    expect(romeToday(new Date('2026-07-01T21:59:00Z'))).toBe('2026-07-01');
  });
});

// Scorte in kg, dosi in grammi: l'anteprima di «Conferma produzione» non arrotonda.
// La RPC scarica il consumo esatto (0,4 g → 0,0004 kg) e riporta quantità e quota
// senza lotto senza arrotondare: l'anteprima deve dire la stessa cosa.
describe('computePlanPreflight · scorte in kg, dosi in grammi: precisione piena', () => {
  const vaniglia = { id: 'vaniglia', name: 'Vaniglia Bourbon', unit: 'kg' as const };
  const cannella = { id: 'cannella', name: 'Cannella', unit: 'kg' as const };
  const bom = new Map<string, PreflightBomLine[]>([
    ['glassa', [{ quantity: 0.4, unit: 'g', product: vaniglia }]],
    ['frollini', [{ quantity: 1.4, unit: 'g', product: cannella }]],
  ]);
  const item = (recipeId: string, batchCount: number) => ({ recipeId, recipeName: recipeId === 'glassa' ? 'Glassa' : 'Frollini', batchCount, postedBatchCount: 0, outputPerBatch: 10 });

  it('0,4 g a saldo zero: il consumo compare e la mancanza anche', () => {
    const r = computePlanPreflight(input({ items: [item('glassa', 1)], bomByRecipe: bom, stockById: new Map([['vaniglia', 0]]) }));
    const v = r.consumption.find((c) => c.ingredientProductId === 'vaniglia');
    expect(v).toBeDefined();
    expect(v!.quantity).toBeCloseTo(0.0004, 12);
    expect(v!.stockAfter).toBeCloseTo(-0.0004, 12);
    const short = r.exceptions.find((e) => e.kind === 'insufficient_stock');
    expect(short).toMatchObject({ kind: 'insufficient_stock', ingredientName: 'Vaniglia Bourbon', stock: 0, unit: 'kg' });
    expect(short && short.kind === 'insufficient_stock' ? short.shortage : NaN).toBeCloseTo(0.0004, 12);
    expect(r.totals.ingredients).toBe(1);
    expect(preflightNeedsChoice(r)).toBe(true);
  });

  it('2 g a magazzino e 1,4 g per dose: con 2 dosi mancano 0,0008 kg, con 1 restano 0,0006 kg', () => {
    const two = computePlanPreflight(input({ items: [item('frollini', 2)], bomByRecipe: bom, stockById: new Map([['cannella', 0.002]]) }));
    const c2 = two.consumption.find((c) => c.ingredientProductId === 'cannella')!;
    expect(c2.quantity).toBeCloseTo(0.0028, 12);
    expect(c2.stockAfter).toBeCloseTo(-0.0008, 12);
    const short = two.exceptions.find((e) => e.kind === 'insufficient_stock');
    expect(short && short.kind === 'insufficient_stock' ? short.shortage : NaN).toBeCloseTo(0.0008, 12);

    const one = computePlanPreflight(input({ items: [item('frollini', 1)], bomByRecipe: bom, stockById: new Map([['cannella', 0.002]]) }));
    const c1 = one.consumption.find((c) => c.ingredientProductId === 'cannella')!;
    expect(c1.quantity).toBeCloseTo(0.0014, 12);
    expect(c1.stockAfter).toBeCloseTo(0.0006, 12);
    expect(one.exceptions.filter((e) => e.kind === 'insufficient_stock')).toEqual([]);
  });

  it('lotti: si scala il lotto e il resto resta senza lotto, senza arrotondare', () => {
    const r = computePlanPreflight(input({
      items: [item('frollini', 2)], bomByRecipe: bom, stockById: new Map([['cannella', 0.002]]),
      lotsByProduct: new Map([['cannella', [lot('c1', '2026-12-10', 0.002, 'kg')]]]),
    }));
    const c = r.consumption.find((x) => x.ingredientProductId === 'cannella')!;
    expect(c.lots.map((l) => [l.lotNumber, l.quantity, l.unit])).toEqual([['C1', 0.002, 'kg']]);
    expect(c.untrackedQuantity).toBeCloseTo(0.0008, 12);
  });

  it('il rumore dei float non è una mancanza né una quota senza lotto', () => {
    const zuccheroKg = { id: 'zkg', name: 'Zucchero', unit: 'kg' as const };
    const r = computePlanPreflight(input({
      items: [item('glassa', 1), item('frollini', 1)],
      // 100 g + 200 g in kg = 0.30000000000000004 contro 0,3 kg a magazzino
      bomByRecipe: new Map<string, PreflightBomLine[]>([
        ['glassa', [{ quantity: 100, unit: 'g', product: zuccheroKg }]],
        ['frollini', [{ quantity: 200, unit: 'g', product: zuccheroKg }]],
      ]),
      stockById: new Map([['zkg', 0.3]]),
      lotsByProduct: new Map([['zkg', [lot('z1', '2026-12-10', 0.3, 'kg')]]]),
    }));
    const z = r.consumption.find((x) => x.ingredientProductId === 'zkg')!;
    expect(z.quantity).toBeCloseTo(0.3, 12);
    expect(z.stockAfter).toBe(0);
    expect(z.untrackedQuantity).toBe(0);
    expect(r.exceptions.filter((e) => e.kind === 'insufficient_stock')).toEqual([]);
  });
});
