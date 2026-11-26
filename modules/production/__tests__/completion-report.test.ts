import { describe, it, expect } from 'vitest';
import { quickProduceSummary, toCompletionReport } from '../completion-report';

describe('toCompletionReport (060)', () => {
  it('piano pre-060 o non completato → null', () => {
    expect(toCompletionReport(null)).toBeNull();
    expect(toCompletionReport(undefined)).toBeNull();
    expect(toCompletionReport('x')).toBeNull();
  });

  it('mappa consumi FEFO, righe saltate e accrediti incompleti', () => {
    const r = toCompletionReport({
      version: 5,
      consumed: [{
        ingredient_name: 'Farina', quantity: 400, unit: 'g', untracked_quantity: 0,
        lots: [
          { lot_number: 'EARLY', expiry_date: '2026-11-28', quantity: 300, unit: 'g' },
          { lot_number: 'LATE', expiry_date: '2026-12-06', quantity: 100, unit: 'g' },
        ],
      }],
      skipped: [{
        recipe_name: 'Biscotto', ingredient_name: 'Zucchero', quantity: 50,
        recipe_unit: 'g', stock_unit: 'pz', reason: 'unit_incompatible',
      }],
      output: [
        { recipe_name: 'Pane', quantity: 20, ingredients_complete: true },
        { recipe_name: 'Biscotto', quantity: 20, ingredients_complete: false },
      ],
    });
    expect(r).not.toBeNull();
    expect(r!.consumed[0].lots.map((l) => l.lotNumber)).toEqual(['EARLY', 'LATE']);
    expect(r!.skipped).toHaveLength(1);
    expect(r!.skipped[0]).toMatchObject({ ingredientName: 'Zucchero', reason: 'unit_incompatible', stockUnit: 'pz' });
    expect(r!.output.find((o) => o.recipeName === 'Biscotto')!.ingredientsComplete).toBe(false);
    expect(r!.output.find((o) => o.recipeName === 'Pane')!.ingredientsComplete).toBe(true);
  });

  it('motivo sconosciuto non diventa mai "ok": ricade su unit_incompatible', () => {
    const r = toCompletionReport({ skipped: [{ reason: '???' }], consumed: [], output: [] });
    expect(r!.skipped[0].reason).toBe('unit_incompatible');
  });

  it('066: lotti scaduti non usati e recipe_id delle righe saltate; esiti vecchi → liste vuote', () => {
    const r = toCompletionReport({
      version: 7,
      consumed: [{
        ingredient_name: 'Farina', quantity: 300, unit: 'g', untracked_quantity: 0, lots: [],
        expired_lots_skipped: [{ lot_number: 'SCAD', expiry_date: '2026-11-25', quantity_remaining: 500, unit: 'g' }],
      }],
      skipped: [{ recipe_id: 'r1', recipe_name: 'Biscotto', ingredient_name: 'Zucchero', quantity: 50, recipe_unit: 'g', stock_unit: 'pz', reason: 'unit_incompatible' }],
      output: [],
    });
    expect(r!.consumed[0].expiredLotsSkipped).toEqual([{ lotNumber: 'SCAD', expiryDate: '2026-11-25', quantityRemaining: 500, unit: 'g' }]);
    expect(r!.skipped[0].recipeId).toBe('r1');
    const old = toCompletionReport({ version: 6, consumed: [{ ingredient_name: 'X', lots: [] }], skipped: [{ reason: 'unit_incompatible' }], output: [] });
    expect(old!.consumed[0].expiredLotsSkipped).toEqual([]);
    expect(old!.skipped[0].recipeId).toBeNull();
  });
});

describe('quickProduceSummary (V5, T5)', () => {
  it('dice cosa è cambiato: scalati, a banco, righe saltate, lotti scaduti', () => {
    const r = toCompletionReport({
      consumed: [
        { ingredient_name: 'Farina', quantity: 150, unit: 'g', lots: [], expired_lots_skipped: [{ lot_number: 'S', expiry_date: '2026-11-20', quantity_remaining: 1, unit: 'g' }] },
        { ingredient_name: 'Burro', quantity: 50, unit: 'g', lots: [] },
      ],
      skipped: [{ recipe_name: 'Pane', ingredient_name: 'Uova', reason: 'unit_incompatible' }],
      output: [{ recipe_name: 'Pane', quantity: 10, ingredients_complete: false }],
    });
    expect(quickProduceSummary(r)).toBe('Scarico registrato: 2 ingredienti scalati · 10 pz a banco · 1 riga non scaricata (unità da correggere) · 1 lotto scaduto non usato.');
    expect(quickProduceSummary(null)).toBe('Scarico registrato: magazzino aggiornato.');
  });
});
