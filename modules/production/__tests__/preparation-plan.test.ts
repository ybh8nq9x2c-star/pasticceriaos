import { describe, expect, it } from 'vitest';
import type { IngredientRequirement } from '@/modules/reporting/types';
import { planPreparations } from '../preparation-plan';
import { toCompletionReport, quickProduceSummary } from '../completion-report';
import { preparationSchema, makePreparationSchema } from '../preparation-schemas';

const today = '2026-12-13';
const tomorrow = '2026-12-14';
const base = (id: string, stock = 0, days = 1) => ({
  product_id: id, recipe_id: id, name: id, is_active: true, on_hand: stock,
  yield_per_batch: 10, expiry_days: days, unit: 'kg' as const,
});
const line = (product_id: string, input_id: string, required: number, stock = 0) => ({
  product_id, input_id, required, name: input_id, unit: input_id === 'latte' ? 'l' as const : 'kg' as const,
  on_hand: stock, supplier_id: 'fornitore', supplier_name: 'Fattoria', unit_price: 2,
});
const lot = (id: string, quantity: number, expiry = today) => ({
  ingredient_product_id: id, quantity_remaining: quantity, expiry_date: expiry,
  unit: id === 'latte' ? 'l' as const : 'kg' as const,
});
const need = (id: string, totalRequired: number, planDate = today, currentStock = 0): IngredientRequirement => ({
  planId: planDate, planDate, planStatus: 'draft', totalRequired, currentStock,
  ingredientProductId: id, ingredientName: id, unit: id === 'latte' ? 'l' : 'kg',
  excludedLines: 0, excludedRecipeIds: [], unitIncompatible: false,
  currentUnitPrice: 2, supplierId: 'fornitore', supplierName: 'Fattoria',
  estimatedShortage: 0, estimatedShortageCost: 0,
});

describe('Piano di laboratorio', () => {
  const bases = [base('A'), base('B'), base('crema', 10)];
  const lines = [line('A', 'crema', 6), line('B', 'crema', 6), line('crema', 'latte', 8, 5)];
  it('il piano salvato mantiene la disponibilità delle basi già filtrata e mostra il netto delle materie prime', () => {
    const plan = planPreparations([need('crema', 1, tomorrow, 1), need('burro', 3, tomorrow, 4.75)],
      bases, lines, [lot('crema', 2, today), lot('crema', 1, tomorrow), lot('burro', 2, today)], today);
    expect(plan.direct[0].currentStock).toBe(1);
    expect(plan.direct[1]).toMatchObject({ currentStock: 2.75, estimatedShortage: 0.25, estimatedShortageCost: 0.5 });
    expect(plan.purchasing[0]).toMatchObject({ ingredientProductId: 'burro', currentStock: 2.75, estimatedShortage: 0.25 });
  });
  it('somma i consumi di due basi, usa la scorta una volta e compra solo le materie prime', () => {
    const plan = planPreparations([need('A', 1), need('B', 1), need('latte', 2, today, 5)],
      bases, lines, [lot('crema', 10)], today);
    expect(plan.steps.map(s => s.name)).toEqual(['crema', 'A', 'B']);
    expect(plan.steps[0]).toMatchObject({ doses: 1, missing: 2, available: 10 });
    expect(plan.raw).toEqual([{ id: 'latte', name: 'latte', unit: 'l', required: 10, missing: 5 }]);
    expect(plan.purchasing[0]).toMatchObject({ supplierId: 'fornitore', estimatedShortageCost: 10 });
  });
  it('evita di rifare una base già disponibile e di acquistare il latte', () => {
    const plan = planPreparations([need('A', 1), need('crema', 4)], bases, lines, [lot('crema', 10)], today);
    expect(plan.steps.map(s => s.name)).toEqual(['A']);
    expect(plan.purchasing).toEqual([]);
  });
  it('usa i lotti in ordine di scadenza, anche se la richiesta arriva in ordine inverso', () => {
    const plan = planPreparations([need('crema', 7, tomorrow), need('crema', 3)],
      bases, lines, [lot('crema', 7, tomorrow), lot('crema', 3)], today);
    expect(plan.steps).toEqual([]);
  });
  it.each([[0, 2], [1, 1]])('riusa la resa in eccesso solo fino alla scadenza (%i giorni)', (expiry, count) => {
    const plan = planPreparations([need('crema', 6), need('crema', 4, tomorrow)],
      [base('crema', 10, expiry)], lines, [lot('crema', 10, '2026-12-12')], today);
    expect(plan.steps).toHaveLength(count);
    expect(plan.raw[0].required).toBe(8 * count);
  });
  it('indica il primo giorno utile per non far scadere la base prima del piano', () => {
    const plan = planPreparations([need('crema', 6, '2026-12-17')], bases, lines, [], today);
    expect(plan.steps[0].firstProductionDay).toBe('2026-12-16');
  });
  it('il latte usato oggi non si perde domani quando scade il lotto', () => {
    const plan = planPreparations([need('crema', 10), need('crema', 10, tomorrow)],
      [base('crema')], [line('crema', 'latte', 8, 16)], [lot('latte', 8), lot('latte', 8, tomorrow)], today);
    expect(plan.raw[0]).toMatchObject({ required: 16, missing: 0 });
  });
  it('blocca i cicli e le unità incompatibili', () => {
    expect(() => planPreparations([need('A', 1)], bases, [...lines, line('crema', 'A', 1)], [], today)).toThrow(/circolare/);
    expect(() => planPreparations([need('A', 1)], bases, lines, [{ ...lot('A', 1), unit: 'l' }], today)).toThrow(/incompatibile/);
  });
});

describe('Carico e costo di laboratorio', () => {
  const recipeId = '93000000-3333-4000-8000-0000000000e1';
  it('accetta i decimali italiani, richiede la scadenza ed esclude le frazioni di pezzi', () => {
    const input = { recipeId, unit: 'kg', yieldPerBatch: '1,5', expiryDays: '0' };
    expect(preparationSchema.parse(input).yieldPerBatch).toBe(1.5);
    expect(preparationSchema.safeParse({ ...input, unit: 'pz' }).success).toBe(false);
    expect(preparationSchema.safeParse({ ...input, expiryDays: '' }).success).toBe(false);
    expect(makePreparationSchema.safeParse({ recipeId, actual: 0, doses: 1, requestKey: recipeId, expected: recipeId }).success).toBe(false);
  });
  it('mostra il costo totale solo con tutti i prezzi, senza alterare i vecchi resoconti', () => {
    const summary = (consumed: unknown[]) => quickProduceSummary(toCompletionReport({ consumed }));
    const cream = { is_preparation: true, line_cost: 4.8 };
    expect(summary([cream, { line_cost: 1.2 }])).toContain('€ 6,00');
    expect(summary([cream, { line_cost: null }])).toContain('incompleto');
    expect(summary([{}])).not.toContain('Costo');
  });
});
