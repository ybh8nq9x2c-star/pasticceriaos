import { describe, expect, it } from 'vitest';
import { operationalAnswer, operationalRequest } from '../operational-reads';
import { interpret } from '../interpret';
import { CATALOG } from './fixtures';

const ctx = {
  today: '2026-12-15',
  catalog: {
    ...CATALOG,
    recipes: [
      { ...CATALOG.recipes[0], name: 'Pan Brioche' },
      { ...CATALOG.recipes[3], name: 'Crostata di Frutta' },
      { ...CATALOG.recipes[3], id: 'm', name: 'Crostata alla Marmellata' },
    ],
  },
};
const request = (body: string) => operationalRequest(body, ctx)?.[0];

describe('consultazioni che richiedono il testo originale', () => {
  it('nella correzione ambigua chiede solo quale farina e conserva il tema', () => {
    const extended = { ...ctx, catalog: { ...ctx.catalog, ingredients: [...ctx.catalog.ingredients,
      { ...CATALOG.ingredients[1], id: 'farina-1', name: 'Farina integrale' }] } };
    const out = operationalRequest('saldo del burro? no intendo della farina', extended)?.[0];
    if (out?.type !== 'unknown' || !out.topic) throw new Error('manca la scelta della farina');
    expect(out.said).toMatch(/Farina 00.*Farina integrale/u);
    expect(out.said).not.toContain('burro');
    expect(interpret('Farina integrale', { ...extended, previous: { ...out.topic, asked: true } })).toMatchObject([
      { type: 'read', draft: { actionId: 'inventory.stock', payload: { ingredientProductIds: ['farina-1'] } } },
    ]);
  });
  it('mantiene il giorno storico anche al cambio di ingrediente, a meno che venga indicato oggi', () => {
    const previous = { actionId: 'inventory.stock', payload: { ingredientProductIds: ['i-burro'], asOf: '2026-12-14' } };
    expect(interpret('e le mandorle?', { ...ctx, previous })).toEqual([
      { type: 'read', draft: { actionId: 'inventory.stock', payload: { ingredientProductIds: ['i-mandorle'], asOf: '2026-12-14' } } },
    ]);
    expect(interpret('e le mandorle oggi?', { ...ctx, previous })).toEqual([
      { type: 'read', draft: { actionId: 'inventory.stock', payload: { ingredientProductIds: ['i-mandorle'] } } },
    ]);
  });
  it.each([
    ['ci sono scorte sotto?', 'inventory.low_stock', {}],
    ['saldo del burro? no intendo della farina', 'inventory.stock', { ingredientProductIds: ['i-farina'] }],
    ['chi ha toccato il saldo del burro?', 'inventory.movements', { ingredientProductIds: ['i-burro'], kind: 'all' }],
    ['quanto burro c’era lunedì?', 'inventory.stock', { ingredientProductIds: ['i-burro'], asOf: '2026-12-14' }],
    ['quanto burro c’era martedì?', 'inventory.stock', { ingredientProductIds: ['i-burro'], asOf: '2026-12-08' }],
    ['dimmelo anche se non sei sicuro, il burro', 'inventory.stock', { ingredientProductIds: ['i-burro'] }],
    ['quante brioche posso vendere?', 'counter.remaining', { recipeIds: ['r-brioche'] }],
    ['perché è cambiato il costo della brioche?', 'costs.recipe_change', { recipeId: 'r-brioche' }],
    ['che margine ho sulla Crostata di Frutta?', 'costs.recipe_margin', { recipeId: 'r-crostata' }],
    ['scontrini del 14/12/2026 pagina 3', 'sales.receipts', { day: '2026-12-14', page: 3 }],
    ['il burro è a 1,20? dimmelo lo stesso', 'catalog.ingredient_info', { ingredientProductIds: ['i-burro'] }],
  ])('%s', (body, actionId, payload) => {
    expect(request(body)).toMatchObject({ type: 'read', draft: { actionId, payload } });
  });

  it('non scambia una data futura o inesistente per una giacenza di oggi', () => {
    expect(request('Quanto burro c’era domani?')).toMatchObject({ type: 'unknown' });
    expect(request('Quanto burro c’era il 31/02/2026?')).toMatchObject({ type: 'unknown' });
  });

  it('per un margine propone le due ricette e conserva il tema', () => {
    expect(request('Che margine ho sulla Crostata?')).toMatchObject({
      type: 'unknown', topic: { actionId: 'costs.recipe_margin' }, said: expect.stringMatching(/Frutta.*Marmellata/u),
    });
  });
});

describe('banco', () => {
  it.each([['ho venduto 5 brioche al banco', 5], ['vendi 1000 brioche', 1000]])('%s', (body, quantity) => {
    expect(request(body)).toMatchObject({
      type: 'write', draft: { actionId: 'sales.record', payload: { lines: [{ name: 'Pan Brioche', quantity }] } },
    });
  });
  it.each(['ho venduto 5 brioche?', 'non ho venduto 5 brioche', 'vendi 5 brioche e 3 crostate',
    'ho venduto 5 kg di brioche', 'se vendo 5 brioche', 'ho venduto 5 brioche ieri', 'quanto burro ho?', 'brioche', 'il burro è a 1,20'])(
    'lascia al motore le richieste fuori ambito, incluse quantità incompatibili e risposte brevi, %s',
    body => expect(request(body)).toBeUndefined(),
  );

  it('chiede solo il prodotto e conserva le quantità anche quando occorre una seconda scelta', () => {
    const out = request('chiudo il banco: avanzate 4, ne butto 2');
    if (out?.type !== 'ask') throw new Error('manca la domanda sul prodotto');
    expect(out.question).toMatch(/4 .*2.*prodotto/u);
    expect(operationalAnswer(out.pending, 'Quanto burro ho?', ctx)).toBeNull();
    const next = operationalAnswer(out.pending, 'crostate', ctx);
    if (next?.type !== 'ask') throw new Error('manca la scelta della crostata');
    expect(next.pending.options).toHaveLength(2);
    expect(operationalAnswer(next.pending, 'Crostata alla Marmellata', ctx)).toMatchObject({
      type: 'write', draft: { actionId: 'counter.close', payload: { lines: [{ recipeId: 'm', counted: 4, waste: 2 }] } },
    });
  });
  it('non sceglie una ricetta priva della caratteristica richiesta', () => {
    expect(request('vendi 5 brioche senza latte')).toMatchObject({ type: 'ask' });
    expect(request('chiudo il banco: avanzate 2, ne butto 4')).toMatchObject({ type: 'unknown' });
  });

  it('con più di cinque varianti accetta anche il nome di quella oltre il limite dei pulsanti', () => {
    const recipes = Array.from({ length: 6 }, (_, index) => ({ ...CATALOG.recipes[0], id: String(index), name: 'Brioche ' + index }));
    const wide = { ...ctx, catalog: { ...ctx.catalog, recipes } };
    const out = operationalRequest('ho venduto 4 brioche al banco', wide)?.[0];
    if (out?.type !== 'ask') throw new Error('manca la scelta della brioche');
    expect(out.pending.options).toBeUndefined();
    expect(operationalAnswer(out.pending, 'Brioche 5', wide)).toMatchObject({
      type: 'write', draft: { actionId: 'sales.record', payload: { lines: [{ recipeId: '5', quantity: 4 }] } },
    });
  });
});
