import { describe, it, expect } from 'vitest';
import { coverageSummary, excludedLabel, requirementRowState, sortRequirements } from '../requirement-state';

const row = (name: string, totalRequired: number, estimatedShortage: number, unitIncompatible = false) =>
  ({ ingredientName: name, totalRequired, estimatedShortage, unitIncompatible });

describe('fabbisogno · righe con unità non convertibile (087, D7)', () => {
  it('distingue escluso, parziale, mancante e coperto', () => {
    expect(requirementRowState(row('Uova', 0, 0, true))).toBe('unit_excluded');
    expect(requirementRowState(row('Zucchero', 400, 300, true))).toBe('unit_partial');
    expect(requirementRowState(row('Zucchero', 400, 0, true))).toBe('unit_partial');
    expect(requirementRowState(row('Farina', 1, 0.6))).toBe('missing');
    expect(requirementRowState(row('Burro', 1, 0))).toBe('covered');
  });

  it('mette in testa le unità da correggere, poi i mancanti dal più grande', () => {
    const sorted = sortRequirements([row('Burro', 1, 0), row('Farina', 1, 0.6), row('Uova', 0, 0, true), row('Latte', 5, 2)]);
    expect(sorted.map((r) => r.ingredientName)).toEqual(['Uova', 'Latte', 'Farina', 'Burro']);
  });

  it('non dichiara «coperto» se una riga è stata esclusa dal calcolo', () => {
    expect(coverageSummary([row('Burro', 1, 0), row('Uova', 0, 0, true)])).toEqual({ missing: 0, unitToFix: 1, covered: false });
    expect(coverageSummary([row('Burro', 1, 0)])).toEqual({ missing: 0, unitToFix: 0, covered: true });
    expect(coverageSummary([row('Farina', 1, 0.6), row('Zucchero', 400, 300, true)])).toEqual({ missing: 2, unitToFix: 1, covered: false });
  });

  it('dice quante righe sono escluse quando il totale è parziale', () => {
    expect(excludedLabel('unit_excluded', 2)).toBe('esclusa dal calcolo');
    expect(excludedLabel('unit_partial', 1)).toBe('una riga esclusa dal calcolo');
    expect(excludedLabel('unit_partial', 3)).toBe('3 righe escluse dal calcolo');
  });
});
