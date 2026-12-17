import { formatQuantityFull } from '@/lib/units';
import type { Built, Catalog, RecipeDraft } from './frames';
import { fold } from './language';
import { recipeStep } from './recipe-guide';
import { exactRecipeProductId, resolveRecipeLines } from './recipe-links';

export function recipeFrom(step: Built): RecipeDraft {
  const frame = step.type === 'ask' ? step.pending.frame : step.frame;
  if (frame.kind !== 'recipe') throw new Error('Scheda ricetta mancante');
  return frame.recipes[0];
}

/** Prima della resa o dell'associazione non si mostrano né costi né dati dedotti. */
export function recipeOutline(recipe: RecipeDraft, position: number): string {
  return [
    'Bozza ' + position + (recipe.name ? ' · ' + recipe.name : ' · nome da indicare'),
    ...recipe.ingredients.map(i => '• ' + i.name + ' · ' +
      (i.quantity && i.unit ? formatQuantityFull(i.quantity) + ' ' + i.unit : 'dose da indicare')),
    recipe.basePortions ? recipe.basePortions + ' porzioni' : 'Porzioni da indicare',
    ...(recipe.piecesPerBatch ? [recipe.piecesPerBatch + ' pezzi per dose'] : []),
    ...(recipe.notes ? [recipe.notes] : []),
  ].join('\n');
}

export function importQuestion(recipes: RecipeDraft[]): Built {
  const what = recipes.length === 1 ? 'questa ricetta' : 'queste ' + recipes.length + ' ricette';
  return {
    type: 'ask', notes: [],
    question: 'Vuoi registrare ' + what + '? Preparo le anteprime. Ogni ricetta si salva solo con il suo pulsante di conferma.',
    pending: { field: 'recipe_intent', frame: { kind: 'recipe', recipes }, options: [
      { label: 'Prepara anteprime', value: 'preview' }, { label: 'Non importare', value: 'skip' },
    ] },
  };
}

export function reviewRecipe(recipe: RecipeDraft, catalog: Catalog): Built | { type: 'blocked'; reason: string } {
  if (recipe.name && catalog.recipes.some(r => fold(r.name) === fold(recipe.name))) {
    return { type: 'blocked', reason: 'Esiste già una ricetta «' + recipe.name + '». Scegli un altro nome o modifica la ricetta dal sito.' };
  }
  const step = recipeStep(recipe, catalog);
  if (step.type === 'ask') return step;
  const links = resolveRecipeLines(recipe, catalog);
  if (links.type === 'blocked') return links;
  if (links.type === 'ready') return recipeStep(links.recipe, catalog);
  return {
    type: 'ask', notes: [], question: 'Per «' + recipe.name + '»\n' + links.question,
    pending: { field: 'recipe_link', frame: { kind: 'recipe', recipes: [links.recipe] }, index: links.index, options: links.options },
  };
}

export function chooseRecipeLink(recipe: RecipeDraft, index: number, reply: string, catalog: Catalog, button: boolean) {
  // Gli ID e la richiesta di creare un prodotto arrivano solo dai pulsanti della domanda corrente.
  const linkChoice = button ? reply : exactRecipeProductId(reply, catalog);
  if (!linkChoice || !recipe.ingredients[index]) return null;
  const result = structuredClone(recipe);
  result.ingredients[index].linkChoice = linkChoice;
  return result;
}
