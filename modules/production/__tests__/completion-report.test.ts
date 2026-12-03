import { describe, it, expect } from 'vitest';
import { planLineText, quickProduceSummary, toCompletionReport, yieldDifferences } from '../completion-report';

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

describe('092: ottenuto effettivo, previsto e reinvio', () => {
  const raw = {
    version: 8,
    consumption_basis: 'recipe',
    consumed: [{ ingredient_name: 'Farina', quantity: 5, unit: 'kg', lots: [] }],
    skipped: [],
    output: [
      { recipe_name: 'Brioche', quantity: 92, expected_quantity: 100, yield_source: 'declared', batches: 5, ingredients_complete: true },
      { recipe_name: 'Cornetti', quantity: 24, expected_quantity: 24, yield_source: 'recipe', batches: 2, ingredients_complete: true },
    ],
  };

  it('porta previsto, fonte della resa e infornate; il consumo è dichiarato come calcolo', () => {
    const r = toCompletionReport(raw)!;
    expect(r.output[0]).toMatchObject({ quantity: 92, expectedQuantity: 100, yieldSource: 'declared', batches: 5 });
    expect(r.output[1]).toMatchObject({ quantity: 24, expectedQuantity: 24, yieldSource: 'recipe', batches: 2 });
    expect(r.consumptionBasis).toBe('recipe');
    expect(r.replayed).toBe(false);
  });

  it('un esito precedente alla v8 non inventa il previsto: null, resa «da ricetta», nessuna differenza', () => {
    const old = toCompletionReport({ consumed: [], skipped: [], output: [{ recipe_name: 'Pane', quantity: 20 }] })!;
    expect(old.output[0]).toMatchObject({ expectedQuantity: null, yieldSource: 'recipe', batches: null });
    expect(yieldDifferences(old)).toEqual([]);
    expect(yieldDifferences(null)).toEqual([]);
  });

  it('yieldDifferences: solo le ricette con ottenuto dichiarato e diverso dal previsto', () => {
    expect(yieldDifferences(toCompletionReport(raw))).toEqual([{ recipeName: 'Brioche', obtained: 92, expected: 100 }]);
    // Dichiarato ma uguale al previsto: non è una differenza.
    const same = toCompletionReport({ ...raw, output: [{ recipe_name: 'Brioche', quantity: 100, expected_quantity: 100, yield_source: 'declared' }] });
    expect(yieldDifferences(same)).toEqual([]);
    // Una fonte sconosciuta non diventa «dichiarata».
    const odd = toCompletionReport({ ...raw, output: [{ recipe_name: 'Brioche', quantity: 92, expected_quantity: 100, yield_source: 'boh' }] });
    expect(odd!.output[0].yieldSource).toBe('recipe');
    expect(yieldDifferences(odd)).toEqual([]);
  });

  it('il riepilogo dice ottenuti su previsti e che gli ingredienti seguono le infornate intere', () => {
    expect(quickProduceSummary(toCompletionReport(raw))).toBe(
      'Scarico registrato: 1 ingrediente scalato · 116 pz a banco · ottenuti 92 su 100 previsti (ingredienti scalati per le infornate intere, come da ricetta).',
    );
  });

  it('un reinvio riconosciuto dalla chiave si dichiara: «già registrato prima: non ripetuto»', () => {
    const r = toCompletionReport({ ...raw, replayed: true })!;
    expect(r.replayed).toBe(true);
    expect(quickProduceSummary(r)).toContain('già registrato prima: non ripetuto');
    // Solo `true` esplicito vale come reinvio.
    expect(toCompletionReport({ ...raw, replayed: 'true' })!.replayed).toBe(false);
  });
});

describe('093: la produzione detta conta fra le infornate del piano', () => {
  const raw = (plan_line: unknown) => ({ consumed: [{ ingredient_name: 'Farina', quantity: 1, unit: 'kg' }], skipped: [], output: [{ recipe_name: 'Brioche', quantity: 20 }], plan_line });

  it('piano da 2, detta 1: «contata fra le 2 del piano: ne resta 1 da fare»', () => {
    const r = toCompletionReport(raw({ planned_before: 2, posted_before: 0, from_plan: 1, extra: 0, remaining: 1 }));
    expect(r?.planLine).toEqual({ plannedBefore: 2, postedBefore: 0, fromPlan: 1, extra: 0, remaining: 1 });
    expect(quickProduceSummary(r)).toBe('Scarico registrato: 1 ingrediente scalato · 20 pz a banco · contata fra le 2 del piano: ne resta 1 da fare.');
  });
  it('l\'ultima prevista: «il piano per questa ricetta è fatto»', () => {
    expect(planLineText({ plannedBefore: 2, postedBefore: 1, fromPlan: 1, extra: 0, remaining: 0 })).toBe('contata fra le 2 del piano: il piano per questa ricetta è fatto');
  });
  it('più di quelle previste: dichiara la parte del piano e quella in più', () => {
    expect(planLineText({ plannedBefore: 2, postedBefore: 0, fromPlan: 2, extra: 1, remaining: 0 })).toBe('2 infornate del piano e 1 in più: il piano per questa ricetta è fatto');
    expect(planLineText({ plannedBefore: 2, postedBefore: 2, fromPlan: 0, extra: 1, remaining: 0 })).toBe('in più rispetto al piano (le 2 infornate previste erano già registrate)');
  });
  it('ricetta fuori piano o esito precedente alla 093: niente da dichiarare', () => {
    expect(planLineText({ plannedBefore: 0, postedBefore: 0, fromPlan: 0, extra: 2, remaining: 0 })).toBeNull();
    expect(toCompletionReport(raw(undefined))?.planLine).toBeNull();
    expect(quickProduceSummary(toCompletionReport(raw(undefined)))).toBe('Scarico registrato: 1 ingrediente scalato · 20 pz a banco.');
  });
});
