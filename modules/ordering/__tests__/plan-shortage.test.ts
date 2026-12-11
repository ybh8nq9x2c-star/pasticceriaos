import { describe, expect, it } from 'vitest';
import { aggregateShortage, incomingByIngredient } from '../plan-shortage';
import type { IngredientRequirement } from '@/modules/reporting/types';

const row = (planDate: string, id: string, required: number, stock: number, unit: 'kg' | 'l' = 'kg'): IngredientRequirement => ({
  planId: `p-${planDate}`, planDate, planStatus: 'draft', ingredientProductId: id, ingredientName: id === 'b' ? 'Burro' : 'Farina 00', unit,
  totalRequired: required, currentStock: stock, estimatedShortage: Math.max(0, required - stock), currentUnitPrice: null, estimatedShortageCost: null,
  supplierId: 's', supplierName: 'Bianchi', unitIncompatible: false, excludedLines: 0, excludedRecipeIds: [],
});

describe('mancanti di più piani', () => {
  it('somma il fabbisogno dei giorni e conta il magazzino una volta', () => {
    const { short } = aggregateShortage([row('2026-12-12', 'b', 20, 12), row('2026-12-13', 'b', 20, 12), row('2026-12-12', 'f', 40, 50), row('2026-12-13', 'f', 40, 50)]);
    expect(short.map((s) => [s.ingredientName, s.shortage])).toEqual([['Burro', 28], ['Farina 00', 30]]);
  });
  it('un giorno solo: la mancanza della vista', () => {
    expect(aggregateShortage([row('2026-12-12', 'b', 20, 12)]).short[0].shortage).toBe(8);
  });
  it('saldo negativo: conta come zero, non aumenta l\'ordine', () => {
    expect(aggregateShortage([row('2026-12-12', 'b', 5, -3), row('2026-12-13', 'b', 5, -3)]).short[0].shortage).toBe(10);
  });
  it('ciò che è già in arrivo non si riordina, e si dice', () => {
    const incoming = incomingByIngredient([{ ingredientProductId: 'b', quantityOrdered: 10000, quantityReceived: 2000, unit: 'g' }], new Map([['b', 'kg' as const]]));
    const out = aggregateShortage([row('2026-12-12', 'b', 20, 12)], incoming);
    expect(out.short).toEqual([]);
    expect(out.coming).toEqual([{ name: 'Burro', amount: 8, unit: 'kg' }]);
    const partly = aggregateShortage([row('2026-12-12', 'b', 30, 12)], incoming);
    expect(partly.short[0].shortage).toBe(10);
  });
  it('una riga d\'ordine in unità non convertibile non vale come arrivo', () => {
    expect(incomingByIngredient([{ ingredientProductId: 'b', quantityOrdered: 5, quantityReceived: null, unit: 'pz' }], new Map([['b', 'kg' as const]])).size).toBe(0);
  });
});
