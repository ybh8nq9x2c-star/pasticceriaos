import { describe, expect, it } from 'vitest';
import {
  EXCLUDED_COSTS_NOTE,
  MARGIN_LABEL,
  costStateLabel,
  costSummaryLabel,
  estimatedMarginPct,
  incompleteCostLabel,
  isCostCalculable,
  recipeCostState,
  type CostLineInput,
} from '../cost-status';

const line = (id: string, unitPrice: number | null, lineCost: number | null, name = id): CostLineInput => ({
  ingredientProductId: id, ingredientName: name, unitPrice, lineCost,
});

describe('recipeCostState — costo calcolabile / incompleto (V6)', () => {
  it('tutti i prezzi e resa valida → calcolabile, costo per porzione = somma / porzioni', () => {
    const s = recipeCostState({
      basePortions: 10, sellPricePerPortion: null,
      lines: [line('farina', 0.9, 0.45), line('burro', 9, 2.25), line('uova', 0.3, 1.8)],
    });
    expect(isCostCalculable(s)).toBe(true);
    if (s.kind !== 'complete') throw new Error('atteso complete');
    expect(s.batchCost).toBeCloseTo(4.5);
    expect(s.costPerPortion).toBeCloseTo(0.45);
    expect(s.marginPct).toBeNull(); // niente prezzo di vendita → niente margine
  });

  it('un prezzo mancante → incompleto, mai uno 0 implicito', () => {
    const s = recipeCostState({
      basePortions: 10, sellPricePerPortion: 3,
      lines: [line('farina', 0.9, 0.45), line('burro', null, null, 'Burro')],
    });
    expect(isCostCalculable(s)).toBe(false);
    if (s.kind !== 'incomplete') throw new Error('atteso incomplete');
    expect(s.missingPrices).toEqual([{ ingredientProductId: 'burro', ingredientName: 'Burro' }]);
    expect(s.partialBatchCost).toBeCloseTo(0.45);
    expect(costStateLabel(s)).toBe('Costo incompleto: 1 ingrediente senza prezzo');
  });

  it('lo stesso ingrediente su due righe conta una volta', () => {
    const s = recipeCostState({
      basePortions: 4, sellPricePerPortion: null,
      lines: [line('zucchero', null, null), line('zucchero', null, null), line('latte', null, null)],
    });
    if (s.kind !== 'incomplete') throw new Error('atteso incomplete');
    expect(s.missingPrices).toHaveLength(2);
    expect(costStateLabel(s)).toBe('Costo incompleto: 2 ingredienti senza prezzo');
  });

  it('prezzo presente ma unità non convertibile → incompleto e distinto dal prezzo mancante', () => {
    const s = recipeCostState({
      basePortions: 4, sellPricePerPortion: null,
      lines: [line('uova', 0.3, null), line('latte', null, null)],
    });
    if (s.kind !== 'incomplete') throw new Error('atteso incomplete');
    expect(s.unconvertible.map((x) => x.ingredientProductId)).toEqual(['uova']);
    expect(costStateLabel(s)).toBe('Costo incompleto: 1 ingrediente senza prezzo · 1 con unità da correggere');
  });

  it('resa mancante o non valida → non calcolabile', () => {
    for (const basePortions of [0, -1, null, Number.NaN]) {
      const s = recipeCostState({ basePortions, sellPricePerPortion: null, lines: [line('a', 1, 1)] });
      expect(s.kind).toBe('invalid_yield');
    }
  });

  it('nessun ingrediente → empty, non «0 €»', () => {
    expect(recipeCostState({ basePortions: 4, sellPricePerPortion: 2, lines: [] }).kind).toBe('empty');
  });

  it('un prezzo esplicito 0 è un prezzo: la riga conta (è un dato inserito, non implicito)', () => {
    const s = recipeCostState({ basePortions: 2, sellPricePerPortion: null, lines: [line('acqua', 0, 0), line('a', 1, 2)] });
    expect(s.kind).toBe('complete');
  });
});

describe('margine stimato sugli ingredienti', () => {
  it('stesso arrotondamento della vista 021 (1 decimale)', () => {
    expect(estimatedMarginPct(3, 0.45)).toBe(85);
    expect(estimatedMarginPct(2.5, 1.234)).toBe(50.6);
  });
  it('senza prezzo di vendita (o 0) → nessun margine', () => {
    expect(estimatedMarginPct(null, 1)).toBeNull();
    expect(estimatedMarginPct(0, 1)).toBeNull();
  });
  it('margine e utile per porzione nel caso completo', () => {
    const s = recipeCostState({ basePortions: 10, sellPricePerPortion: 3, lines: [line('a', 1, 4.5)] });
    if (s.kind !== 'complete') throw new Error('atteso complete');
    expect(s.marginPct).toBe(85);
    expect(s.marginPerPortion).toBeCloseTo(2.55);
  });
  it('diciture esatte', () => {
    expect(MARGIN_LABEL).toBe('margine stimato sugli ingredienti');
    expect(EXCLUDED_COSTS_NOTE).toBe('manodopera, energia e altri costi non sono inclusi');
  });
});

describe('etichette', () => {
  it('incompleteCostLabel singolare/plurale', () => {
    expect(incompleteCostLabel(1)).toBe('Costo incompleto: 1 ingrediente senza prezzo');
    expect(incompleteCostLabel(3)).toBe('Costo incompleto: 3 ingredienti senza prezzo');
  });
  it('costSummaryLabel dall\'aggregato della vista', () => {
    expect(costSummaryLabel({ ingredientCount: 5, pricedIngredientCount: 5, costPerPortion: 1.2 })).toBeNull();
    expect(costSummaryLabel({ ingredientCount: 5, pricedIngredientCount: 2, costPerPortion: null }))
      .toBe('Costo incompleto: 3 ingredienti senza prezzo o con unità da correggere');
    expect(costSummaryLabel({ ingredientCount: 0, pricedIngredientCount: 0, costPerPortion: null }))
      .toMatch(/non ha ingredienti/);
  });
});
