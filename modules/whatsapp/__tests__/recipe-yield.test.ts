import { describe, expect, it } from 'vitest';
import { buildFrame } from '../frames';
import { answerPending, interpret, preserveOriginal } from '../interpret';
import { readRecipes } from '../reading';
import { isYieldWrite } from '../recipe-yield';
import { CATALOG, TODAY } from './fixtures';

const ctx = { catalog: CATALOG, today: TODAY };
const importRecipe = (source: string) => {
  const recipes = readRecipes(`Importa questa ricetta:\n${source}\n500 g farina 00\n2 pz uova`, CATALOG);
  return buildFrame({ kind: 'recipe', recipes }, CATALOG, []);
};

describe('Una dose, due dati distinti', () => {
  it.each([
    'Frolla (10 porzioni)\nResa: 4 pezzi per dose',
    'Frolla (10 porzioni, 4 pezzi)',
    'Frolla (4 pezzi, 10 porzioni)',
    'Frolla (4 pezzi) (10 porzioni)',
    'Frolla\nResa: 10 porzioni e 4 pezzi per dose',
    'Frolla\nPorzioni: 10\nResa: 4 pezzi',
    'Frolla\nResa: 10 porzioni\n4 pezzi per dose',
    'Frolla (10 porzioni)\nPezzi per dose: 4',
    'Frolla (10 porzioni)\n4 pz per dose',
    'Frolla (10 porzioni)\n\nResa: 4 pezzi',
  ])('mantiene la resa fuori dalla distinta per %s', (text) => {
    const preview = importRecipe(text);
    expect(preview).toMatchObject({
      type: 'write', draft: { actionId: 'recipes.import', payload: {
        name: 'Frolla', basePortions: 10, piecesPerBatch: 4,
        ingredients: [{ productId: 'i-farina' }, { productId: 'i-uova', quantity: 2 }],
      } },
    });
  });

  it('nessuna resa dichiarata, nemmeno se le uova sono in pezzi', () => {
    const preview = importRecipe('Frolla (10 porzioni)');
    if (preview.type !== 'write') throw new Error('Manca la proposta');
    expect(preview.draft.payload).not.toHaveProperty('piecesPerBatch');
  });

  it('una resa priva di unità non compila né porzioni né pezzi', () => {
    expect(importRecipe('Frolla\nResa: 10')).toMatchObject({
      type: 'ask', pending: { field: 'recipe_portions' },
    });
  });

  it('la risposta può specificare entrambi i dati anche a voce', () => {
    const preview = importRecipe('Frolla');
    if (preview.type !== 'ask') throw new Error('Manca la domanda');
    expect(answerPending(preview.pending, 'dieci porzioni e quattro pezzi per dose', ctx)).toMatchObject({
      type: 'write', draft: { payload: { basePortions: 10, piecesPerBatch: 4 } },
    });
  });

  it('i pezzi da soli lasciano aperta la domanda sulle porzioni', () => {
    const preview = importRecipe('Frolla (4 pezzi)');
    if (preview.type !== 'ask') throw new Error('Manca la domanda');
    expect(preview.pending.field).toBe('recipe_portions');
    expect(answerPending(preview.pending, '4 pezzi', ctx)).not.toMatchObject({ type: 'write' });
    expect(answerPending(preview.pending, '10 porzioni', ctx)).toMatchObject({
      type: 'write', draft: { payload: { basePortions: 10, piecesPerBatch: 4 } },
    });
  });

  it.each(['Resa: 0 pezzi', 'Resa: 1,5 pezzi', 'Resa: [illeggibile] pezzi', 'Resa: 2 pezzi\nResa: 3 pezzi'])('chiede la resa da chiarire per %s', (line) => {
    const preview = importRecipe(`Frolla (10 porzioni)\n${line}`);
    if (preview.type !== 'ask') throw new Error('Manca la domanda');
    expect(preview.pending.field).toBe('recipe_output_pieces');
    expect(answerPending(preview.pending, '4 pezzi', ctx)).toMatchObject({
      type: 'write', draft: { payload: { basePortions: 10, piecesPerBatch: 4 } },
    });
  });

  it('conserva una resa per ricetta quando il foglio ne contiene due', () => {
    const recipes = readRecipes('Frolla (10 porzioni)\nResa: 4 pezzi\n500 g farina 00\n\nSfoglia (8 porzioni)\n250 g burro', CATALOG);
    expect(recipes).toMatchObject([{ name: 'Frolla', piecesPerBatch: 4 }, { name: 'Sfoglia' }]);
    expect(recipes[1].piecesPerBatch).toBeUndefined();
  });
});

describe('Completare una ricetta dal canale', () => {
  it('chiede i pezzi per dose durante la preparazione del piano', () => {
    expect(interpret('Per domani pianifica 5 crostate', ctx)).toMatchObject([
      { type: 'ask', pending: { field: 'recipe_batches', frame: { kind: 'plan' } } },
    ]);
  });

  it.each(['Quanti pezzi per dose di Crostata?', 'Qual è la resa di Crostata?', 'Quanti pezzi rende una dose di Crostata?'])('la domanda %s legge la scheda', text => {
    expect(interpret(text, ctx)).toMatchObject([{ type: 'read', draft: { actionId: 'recipes.view', payload: { recipeId: 'r-crostata' } } }]);
  });

  it.each(['Resa di Crostata 2 pezzi per dose', 'Imposta la resa di Crostata a 2 pezzi', 'Crostata rende 2 pezzi per dose', 'Da una dose di Crostata ottengo 2 pezzi'])('propone solo una resa esplicita per %s', text => {
    const outcomes = interpret(text, ctx);
    expect(outcomes).toMatchObject([{ type: 'write', draft: {
      actionId: 'recipes.set_yield', payload: { recipeId: 'r-crostata', piecesPerBatch: 2 },
    } }]);
    expect(preserveOriginal(text, outcomes)).toBe(true);
  });

  it.each([
    'Imposta la resa di Crostata a 3 porzioni', 'Resa di Crostata 3,5 pezzi', 'Resa di Crostata 0 pezzi',
    'Resa di Crostata 100001 pezzi', 'Resa di Crostata 1 o 3 pezzi', 'Resa di Cornetti 8 pezzi',
    'Non impostare la resa di Crostata a 3 pezzi', 'Crostata rende 3 pezzi per dose?',
    'Se Crostata rende 3 pezzi per dose', 'Ho fatto 3 crostate', '12 pezzi per dose',
  ])('non modifica la ricetta per %s', text => {
    expect(isYieldWrite(interpret(text, ctx))).toBe(false);
  });

  it('conserva il piano e distingue la risposta sulle dosi dalla dichiarazione di resa', () => {
    const [ask] = interpret('domani 5 crostate e 3 dosi di brioche', ctx);
    if (ask.type !== 'ask') throw new Error('Manca la domanda');
    expect(ask.question).toMatch(/pezzi per dose/iu);
    expect(answerPending(ask.pending, 'Resa di Crostata due pezzi per dose', ctx)).toMatchObject({
      type: 'write', frame: ask.pending.frame, draft: { actionId: 'recipes.set_yield' },
    });
    expect(answerPending(ask.pending, '2 pezzi per dose', ctx)).toMatchObject({
      type: 'write', frame: ask.pending.frame,
      draft: { actionId: 'recipes.set_yield', payload: { recipeId: 'r-crostata', piecesPerBatch: 2 } },
    });
    expect(answerPending(ask.pending, '2', ctx)).toMatchObject({
      type: 'write', draft: { actionId: 'production.plan_set', payload: { items: [{ batchCount: 2 }, { batchCount: 3 }] } },
    });
  });
});
