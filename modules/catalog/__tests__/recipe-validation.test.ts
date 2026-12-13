import { describe, expect, it } from 'vitest';
import { createRecipeSchema, updateRecipeSchema } from '../schemas';

const ingredientProductId = 'c001fe5a-d58f-4d97-aed2-a1807aa35d07';
const line = { ingredientProductId, unit: 'g', quantity: '0,1234' };
const recipe = { name: 'Frolla', basePortions: 12, ingredients: [line] };

describe('ingredienti della ricetta', () => {
  it('conserva i quattro decimali e permette di modificare la sola scheda', () => {
    expect(createRecipeSchema.parse(recipe).ingredients[0].quantity).toBe(0.1234);
    expect(updateRecipeSchema.parse({name: 'Frolla'})).toEqual({name: 'Frolla'});
  });
  it.each(['', '0', '-0,1', '0.00001', '1000000', '1kg', '1.000,5', 'Infinity'])('rifiuta la quantità «%s»', quantity => {
    const data = { ...recipe, ingredients: [{ ...line, quantity }] };
    expect(createRecipeSchema.safeParse(data).success).toBe(false);
    expect(updateRecipeSchema.safeParse(data).success).toBe(false);
  });
  it('rifiuta le ricette vuote e le righe duplicate prima di scrivere', () => {
    for (const ingredients of [[], [line, { ...line, ingredientProductId: ingredientProductId.toUpperCase() }]]) {
      expect(createRecipeSchema.safeParse({ ...recipe, ingredients }).success).toBe(false);
      expect(updateRecipeSchema.safeParse({ ingredients }).success).toBe(false);
    }
  });
});
