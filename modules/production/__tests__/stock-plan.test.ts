import { describe, expect, it } from 'vitest';
import type { CoverageRecipe } from '../coverage';
import { checkStockPlanSchema, suggestStockPlanSchema } from '../schemas';
import { assessStockPlan } from '../stock-plan';
import type { ProductionPlan } from '../types';

const today = '2026-12-14';
const planDate = '2026-12-15';
const one = { planDate, count: 1 };
const two = { planDate, count: 2 };
const flour = { id: 'flour', name: 'Farina', unit: 'kg' as const };
const eggs = { id: 'eggs', name: 'Uova', unit: 'pz' as const };
const grams = (quantity: number) => ({ product: flour, quantity, unit: 'g' as const });
const egg = { product: eggs, quantity: 1, unit: 'pz' as const };
function recipe(id: string, ...ingredients: CoverageRecipe['ingredients']): CoverageRecipe {
  return { id, name: id, ingredients };
}
const a = recipe('A', grams(500), egg);
const b = recipe('B', grams(300), grams(200));
const c = recipe('C', egg);
function world(...recipes: CoverageRecipe[]): Parameters<typeof assessStockPlan>[1] {
  return { today, plan: null, priorPlans: [], bases: [], lots: [], recipes, stockById: new Map([['flour', 0.5], ['eggs', 1]]) };
}
function draft(recipeId: string, batchCount: number, postedBatchCount: number): ProductionPlan {
  return {
    id: 'plan', organizationId: 'org', planDate, status: 'draft', updatedAt: today, createdAt: today,
    notes: null, completedAt: null, completionReport: null,
    items: [{
      recipeId, recipeName: recipeId, batchCount, postedBatchCount, id: 'row', planId: 'plan',
      basePortions: 1, totalPortions: batchCount, piecesPerBatch: null, recipeEmoji: null, notes: null, sortOrder: 0,
    }],
  };
}
const item = (recipeId: string, batchCount = 1) => ({ recipeId, batchCount });
const ids = (result: ReturnType<typeof assessStockPlan>) => result.items.map(i => i.recipeId);

describe('Proposta di prodotti con le scorte già presenti', () => {
  it('torna sulla prima scelta quando occupa sia la farina di B sia le uova di C', () => {
    const data = world(c, a, b);
    const result = assessStockPlan(two, data);
    expect(result.status).toBe('ready');
    expect(result.items).toEqual([{ recipeName: 'B', ...item('B') }, { recipeName: 'C', ...item('C') }]);
    expect(data.stockById.get('flour')).toBe(0.5);
    expect(data.recipes.map(r => r.id)).toEqual(['C', 'A', 'B']);
  });

  it('mostra solo le dosi copribili insieme e distingue una proposta parziale da una conferma', () => {
    const data = world(a, b, b);
    expect(assessStockPlan(two, data)).toMatchObject({ status: 'partial', message: expect.stringContaining('1 prodotto su 2') });
    const check = assessStockPlan({ planDate, items: [item('A'), item('B')] }, data);
    expect(check).toMatchObject({ status: 'blocked', items: [], message: expect.stringContaining('Farina') });
  });

  it('cambia almeno un prodotto, può conservarne uno e segnala quando non trova alternative', () => {
    const d = recipe('D', grams(250));
    expect(ids(assessStockPlan({ ...two, avoidRecipeIds: ['B', 'C'] }, world(b, c, d)))).toEqual(['D', 'C']);
    expect(assessStockPlan({ ...two, avoidRecipeIds: ['B', 'C'] }, world(b, c)).status).toBe('blocked');
  });

  it('esclude saldi ignoti, negativi o insufficienti, quantità nulle, righe mancanti e unità incompatibili', () => {
    const data = world(recipe('vuota'), recipe('null', { ...egg, product: null }), recipe('zero', grams(0)),
      recipe('unità', { ...egg, unit: 'kg' }), recipe('eccesso', grams(500.4)), c);
    expect(assessStockPlan(one, { ...data, stockById: new Map([['flour', 0.5]]) }).status).toBe('blocked');
    expect(assessStockPlan(one, { ...data, stockById: new Map([['eggs', -1]]) }).status).toBe('blocked');
  });

  it('esclude le preparazioni interne e per i prodotti finiti usa solo i lotti validi della base', () => {
    const data = world(b, c);
    data.bases = [{ product_id: 'flour', recipe_id: 'C' }];
    data.lots = [{ ingredient_product_id: 'flour', expiry_date: today, unit: 'g', quantity_remaining: 500 }];
    expect(assessStockPlan(one, data).status).toBe('blocked');
    data.lots[0].expiry_date = planDate;
    expect(ids(assessStockPlan(two, data))).toEqual(['B']);
    expect(assessStockPlan({ planDate, items: [item('C')] }, data).status).toBe('blocked');
  });

  it('riserva solo le dosi ancora da produrre e impedisce di aggiungere una riga già presente', () => {
    const data = world(recipe('base', grams(500)), recipe('piccola', grams(250)), b);
    data.plan = draft('base', 1.5, 1);
    const proposal = assessStockPlan(two, data);
    expect(ids(proposal)).toEqual(['piccola']);
    expect(proposal.plan).toBe(data.plan);
    data.plan = draft('base', 1.5, 1.5);
    expect(ids(assessStockPlan(two, data))).toEqual(['B']);
    expect(assessStockPlan({ planDate, items: [item('base')] }, data).status).toBe('blocked');
  });

  it('non aggiunge righe su una bozza non verificabile, su un piano concluso o nel passato', () => {
    const data = world(b);
    data.plan = draft('archiviata', 1, 0);
    expect(assessStockPlan(one, data).status).toBe('blocked');
    data.plan = { ...draft('B', 1, 1), status: 'completed' };
    expect(assessStockPlan(one, data).status).toBe('blocked');
    expect(assessStockPlan({ ...one, planDate: '2026-12-13' }, world(b)).status).toBe('blocked');
  });

  it('scala gli impegni precedenti una volta sola anche se le scorte usate scadono prima di domani', () => {
    const data = world(b);
    data.stockById = new Map([['flour', 1]]);
    data.priorPlans = [today, planDate, '2026-12-16'].map(date =>
      ({ planDate: date, items: [{ recipeId: 'B', remainingBatches: 1 }] }));
    data.lots = [{ ingredient_product_id: 'flour', expiry_date: today, unit: 'kg', quantity_remaining: 0.5 }];
    expect(ids(assessStockPlan(one, data))).toEqual(['B']);
    data.priorPlans[0].items[0].remainingBatches = 1.5;
    expect(assessStockPlan(one, data).status).toBe('blocked');
  });

  it('alla conferma rispetta mezza dose ed esclude duplicati e sostituzioni anche se ci sono alternative', () => {
    const data = world(b, c);
    data.stockById = new Map([['flour', 0.25], ['eggs', 1]]);
    const check = (items: ReturnType<typeof item>[]) => assessStockPlan({ planDate, items }, data);
    expect(check([item('B', 0.5)]).items).toEqual([{ recipeName: 'B', ...item('B', 0.5) }]);
    expect(check([item('B')]).status).toBe('blocked');
    expect(check([item('B', 0.2), item('B', 0.2)]).status).toBe('blocked');
    expect(check([item('archiviata')]).status).toBe('blocked');
  });

  it('la stessa selezione mantiene la stessa impronta al riordino e cambia con scorte, ricetta o bozza', () => {
    const data = world(c, b);
    const { fingerprint } = assessStockPlan(two, data);
    expect(fingerprint).toMatch(/^[a-f0-9]{64}$/);
    const check = { planDate, items: [item('C'), item('B')] };
    expect(assessStockPlan(check, world(b, a, c)).fingerprint).toBe(fingerprint);
    expect(assessStockPlan(check, world(c, recipe('B', grams(499)))).fingerprint).not.toBe(fingerprint);
    data.plan = draft('A', 1, 1);
    expect(assessStockPlan(check, data).fingerprint).not.toBe(fingerprint);
    data.plan = null;
    data.stockById = new Map([['flour', 1], ['eggs', 1]]);
    expect(assessStockPlan(check, data).fingerprint).not.toBe(fingerprint);
  });

  it('valida numero di prodotti, data, precisione delle dosi e identificativi prima della lettura', () => {
    const recipeId = 'c0d3d12a-ff99-4549-a149-000012345678';
    expect(suggestStockPlanSchema.parse({ ...one, count: 40 }).count).toBe(40);
    for (const count of [0, 0.5, 41]) expect(suggestStockPlanSchema.safeParse({ ...one, count }).success).toBe(false);
    expect(suggestStockPlanSchema.safeParse({ count: 2, planDate: '2026-02-31' }).success).toBe(false);
    expect(checkStockPlanSchema.safeParse({ planDate, items: [item(recipeId, 0.125)] }).success).toBe(true);
    for (const items of [[], [item('B')], [item(recipeId, 0.00001)], [item(recipeId, 0)]]) {
      expect(checkStockPlanSchema.safeParse({ planDate, items }).success).toBe(false);
    }
  });
});
