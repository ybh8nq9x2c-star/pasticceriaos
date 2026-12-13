// R4 (092): produzione fatta e completamento con chiave, ottenuto e impronta della ricetta.
import { describe, it, expect } from 'vitest';
import { completePlanOptionsSchema, quickProduceSchema } from '../schemas';

const RECIPE = '22222222-2222-4222-8222-222222222222';
const KEY = '11111111-1111-4111-8111-111111111111';

describe('quickProduceSchema (092)', () => {
  it('ottenuto vuoto = resa della ricetta: il campo resta assente, non diventa zero', () => {
    const r = quickProduceSchema.parse({ recipeId: RECIPE, batchCount: '5', actualOutput: '', requestKey: '', expectedFingerprint: '' });
    expect(r.batchCount).toBe(5);
    expect(r.actualOutput).toBeUndefined();
    expect(r.requestKey).toBeUndefined();
    expect(r.expectedFingerprint).toBeUndefined();
  });

  it('ottenuto dichiarato: 92 su 5 infornate, con chiave e impronta', () => {
    const r = quickProduceSchema.parse({ recipeId: RECIPE, batchCount: 5, actualOutput: '92', requestKey: KEY, expectedFingerprint: 'abc123' });
    expect(r).toMatchObject({ batchCount: 5, actualOutput: 92, requestKey: KEY, expectedFingerprint: 'abc123' });
  });

  it('zero pezzi ottenuti è un fatto dichiarabile (infornata persa), un numero negativo no', () => {
    expect(quickProduceSchema.parse({ recipeId: RECIPE, batchCount: 1, actualOutput: 0 }).actualOutput).toBe(0);
    expect(quickProduceSchema.safeParse({ recipeId: RECIPE, batchCount: 1, actualOutput: -1 }).success).toBe(false);
    expect(quickProduceSchema.safeParse({ recipeId: RECIPE, batchCount: 1, actualOutput: 'tanti' }).success).toBe(false);
  });

  it('accetta dosi positive fino a quattro decimali e valida la chiave', () => {
    expect(quickProduceSchema.safeParse({ recipeId: RECIPE, batchCount: 0 }).success).toBe(false);
    expect(quickProduceSchema.parse({ recipeId: RECIPE, batchCount: '3,5', actualOutput: 70 })).toMatchObject({ batchCount: 3.5, actualOutput: 70 });
    expect(quickProduceSchema.safeParse({ recipeId: RECIPE, batchCount: 0.5 }).success).toBe(true);
    expect(quickProduceSchema.safeParse({ recipeId: RECIPE, batchCount: 0.00001 }).success).toBe(false);
    expect(quickProduceSchema.safeParse({ recipeId: RECIPE, batchCount: 1, requestKey: 'x' }).success).toBe(false);
  });
});

describe('completePlanOptionsSchema (092)', () => {
  it('senza opzioni resta il completamento di prima', () => {
    expect(completePlanOptionsSchema.safeParse({}).success).toBe(true);
  });

  it('chiave non valida rifiutata', () => {
    expect(completePlanOptionsSchema.safeParse({ requestKey: 'x' }).success).toBe(false);
    expect(completePlanOptionsSchema.safeParse({ requestKey: KEY }).success).toBe(true);
  });
});
