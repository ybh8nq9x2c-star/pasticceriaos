import { describe, expect, it } from 'vitest';
import { recipeInput, recipeRequest, recipeSheets, recipeStep } from '../recipe-guide';
import type { Built } from '../frames';
import { CATALOG } from './fixtures';

function answer(step: Built | null, input: string) {
  if (step?.type !== 'ask' || step.pending.frame.kind !== 'recipe') throw new Error('Attesa una domanda sulla ricetta');
  return recipeInput(input, CATALOG, step.pending.frame.recipes[0], step.pending.field, step.pending.index);
}

describe('Inserimento guidato in chat', () => {
  it.each(['Inserisci ricetta', 'ti mando una ricetta', 'Nuova ricetta!', 'Inserisci ricetta nuova', 'Ricetta', 'Salva la ricetta', 'crea una nuova ricetta',
    'posso inserire una ricetta?', 'vorrei aggiungere una ricetta', 'ti mando la foto della ricetta'])('%s senza dati', phrase => {
    expect(recipeRequest(phrase)).toBe('');
    expect(recipeInput('', CATALOG)).toMatchObject({ type: 'ask', pending: { field: 'recipe_name' } });
  });

  it.each(['Non inserire la ricetta', 'Quanto costa la ricetta?', 'Crea ricetta se arriva la farina', 'è scritto «salva ricetta»',
    'collega "Brioche vuote" alla ricetta Brioche', 'salva la resa di Frolla 12 pezzi'])('non avvia da %s', phrase => {
    expect(recipeRequest(phrase)).toBeNull();
  });

  it('accetta più risposte, protegge la virgola decimale e distingue porzioni e pezzi', () => {
    const title = recipeInput('', CATALOG);
    const ingredients = answer(title, 'Si chiama Frolla fresca');
    expect(ingredients).toMatchObject({ pending: { field: 'recipe_ingredients' } });
    const first = answer(ingredients, '500 g farina 00, 0,25 kg di burro');
    const more = answer(first, 'aggiungi 80 g zucchero');
    const pieces = answer(more, '4 pezzi per dose');
    expect(pieces).toMatchObject({ pending: { field: 'recipe_portions' } });
    expect(answer(pieces, '10')).toMatchObject({ type: 'write', draft: { actionId: 'recipes.import', payload: {
      basePortions: 10, piecesPerBatch: 4, name: 'Frolla fresca',
      ingredients: [{ quantity: 500, productId: 'i-farina' }, { quantity: 0.25, productId: 'i-burro' }, { quantity: 80, productId: 'i-zucchero' }],
    } } });
  });

  it('conserva titolo e porzioni se arrivano prima delle righe', () => {
    const request = recipeRequest('Inserisci ricetta Frolla della casa per 8 porzioni');
    const ingredients = recipeInput(request!, CATALOG);
    expect(answer(ingredients, '500 g farina 00\n250 g burro')).toMatchObject({
      type: 'write', draft: { payload: { name: 'Frolla della casa', basePortions: 8 } } });
  });

  it('chiede una sola dose mancante e non usa una giacenza come dose', () => {
    const ingredients = recipeInput('Frolla (10 porzioni)', CATALOG);
    const missing = answer(ingredients, '500 g farina 00, burro');
    expect(missing).toMatchObject({ pending: { field: 'recipe_dose', index: 1 } });
    expect(answer(missing, 'ho contato 8 kg di mandorle')).toBeNull();
    expect(answer(missing, '250 g zucchero')).toBeNull();
    expect(answer(missing, '0.2 kg')).toMatchObject({ type: 'write', draft: { payload: {
      ingredients: [{ quantity: 500 }, { quantity: 0.2, unit: 'kg' }] } } });
    expect(answer(missing, '2-3 kg')).toBeNull();
    expect(answer(missing, 'burro 250 g')).toMatchObject({ type: 'write' });
    expect(answer(missing, '250 g')).toMatchObject({ type: 'write', draft: { payload: {
      ingredients: [{ productId: 'i-farina' }, { quantity: 250, unit: 'g', productId: 'i-burro' }] } } });
  });

  it('senza un titolo non propone «Ricetta 1», anche se la foto dichiara le porzioni', () => {
    const [missing] = recipeSheets('Ingredienti\n10 porzioni\n500 g farina 00\n250 g burro', CATALOG);
    expect(missing).toMatchObject({ pending: { field: 'recipe_name' } });
    expect(answer(missing, 'Frolla')).toMatchObject({ type: 'write', draft: { payload: { basePortions: 10, name: 'Frolla' } } });
  });

  it('una foto della distinta prosegue la domanda sulla ricetta', () => {
    const [preview] = recipeSheets('500 g farina 00\n250 g burro', CATALOG, { name: 'Frolla', ingredients: [], notes: null, basePortions: 8 });
    expect(preview).toMatchObject({ type: 'write', draft: { payload: { basePortions: 8, name: 'Frolla' } } });
  });

  it('distingue il titolo dalle dosi dopo i due punti', () => {
    const step = recipeInput('Frolla per 10 porzioni: 500 g farina 00, burro: 250 g', CATALOG);
    expect(step).toMatchObject({ type: 'write', draft: { payload: { name: 'Frolla', basePortions: 10,
      ingredients: [{ productId: 'i-farina', quantity: 500 }, { productId: 'i-burro', quantity: 250 }] } } });
    expect(recipeInput('500 g', CATALOG)).toBeNull();
  });

  it('riconosce una lista in riga nella foto e chiede la dose che manca', () => {
    const [step] = recipeSheets('Frolla per 10 porzioni\nIngredienti: 500 g farina 00, 0,25 kg burro, zucchero', CATALOG);
    expect(step).toMatchObject({ type: 'ask', pending: { field: 'recipe_dose', index: 2 } });
    expect(answer(step, '120 g')).toMatchObject({ type: 'write', draft: { payload: { name: 'Frolla', basePortions: 10,
      ingredients: [{ quantity: 500 }, { quantity: 0.25 }, { quantity: 120 }] } } });
  });

  it('non trasferisce le porzioni a una foto con un nome diverso', () => {
    const [step] = recipeSheets('Torta di mele\n500 g farina 00\n250 g burro', CATALOG, {
      name: 'Frolla', ingredients: [], notes: null, basePortions: 8, piecesPerBatch: 4,
    });
    expect(step).toMatchObject({ type: 'ask', pending: { field: 'recipe_portions', frame: {
      recipes: [{ name: 'Torta di mele', basePortions: null }] } } });
  });

  it('non promuove una bozza vuota a proposta', () => {
    expect(recipeStep({ name: 'Torta', basePortions: 4, ingredients: [], notes: null }, CATALOG)).toMatchObject({ type: 'ask' });
    expect(recipeInput('quanto burro ho?', CATALOG)).toBeNull();
    expect(recipeInput('sono arrivati 10 kg di burro', CATALOG)).toBeNull();
    expect(recipeInput('non salvare niente', CATALOG)).toBeNull();
  });
});
