import { readYieldLine, validPieces } from '@/modules/recipe-import/physical-yield';
import type { Built, Catalog, Frame, RecipeDraft } from './frames';
import type { Outcome } from './interpret';
import { fold, numberWord } from './language';

function yieldPhrase(text: string): string {
  const phrase = fold(text).replace(/[.!]$/u, '').trim();
  return phrase.replace(/\b([a-z]+)(?= (?:pezz[oi]|pz|porzion[ei]|person[ae])\b)/gu,
    word => String(numberWord(word) ?? word));
}

function proposeYield(recipeId: string, piecesPerBatch: number, frame: Frame = { kind: 'direct' }): Built {
  return {
    type: 'write', frame, notes: [],
    draft: { actionId: 'recipes.set_yield', payload: { recipeId, piecesPerBatch } },
  };
}

const instruction = 'Scrivimi il nome esatto della ricetta e i pezzi per dose, per esempio «Resa di Brioche 20 pezzi per dose».';
const unclear = (said: string): Outcome => ({ type: 'unknown', explained: true, said });

/** Nessuna riscrittura può trasformare una domanda o una produzione in una modifica di ricetta. */
export function isYieldWrite(outcomes: readonly Outcome[]): boolean {
  return outcomes.some(o => o.type === 'write' && o.draft.actionId === 'recipes.set_yield');
}

/** Nome intero, unità fisica esplicita e una sola quantità. Le simulazioni hanno un altro percorso. */
export function yieldCommand(text: string, catalog: Catalog): Outcome | null {
  if (text.includes('\n')) return null;
  const phrase = yieldPhrase(text);
  const query = /^(?:(?:qual e la |mostrami la )?resa di|quanti pezzi (?:per dose di|(?:rende |fa |ottengo da )?(?:una|1) dose di)) ([^?]+)\??$/u.exec(phrase);
  if (query) {
    const recipes = catalog.recipes.filter(r => fold(r.name) === query[1].trim());
    if (recipes.length === 1) return { type: 'read', draft: { actionId: 'recipes.view', payload: { recipeId: recipes[0].id } } };
  }
  if (phrase.includes('?')) return null;
  const declaration = /^(?:(?:imposta|salva|registra|aggiungi|completa) (?:la )?)?resa (?:della ricetta |di |per )?(.+?)(?: a| di|:| =)? (\d+) *(?:pezz[oi]|pz)(?: per dose)?$/u.exec(phrase)
    ?? /^(?:da |con )?(?:una|1) dose di (.+?) (?:rende|da|fa|ottengo|escono) (\d+) *(?:pezz[oi]|pz)$/u.exec(phrase)
    ?? /^(.+?) (?:(?:rende|fa|da) )?(\d+) *(?:pezz[oi]|pz) per dose$/u.exec(phrase);
  if (!declaration) {
    if (/^(?:(?:imposta|salva|registra|aggiungi|completa) (?:la )?)?resa\b.*\d/u.test(phrase)) return unclear(instruction);
    return null;
  }
  const [, recipeName, amount] = declaration;
  const pieces = validPieces(amount);
  if (!pieces) return unclear(instruction);
  const matching = catalog.recipes.filter(r => fold(r.name) === recipeName);
  if (matching.length !== 1) return unclear('Non trovo una sola ricetta con quel nome. ' + instruction);
  return proposeYield(matching[0].id, pieces);
}

/** «12» da solo continua a rispondere alla domanda sulle dosi. */
export function yieldForPlan(frame: Frame, index: number, reply: string, catalog: Catalog): Built | null {
  if (frame.kind !== 'plan') return null;
  const item = frame.items[index];
  if (!item || (item.unit !== 'pieces' && item.unit !== null) || !item.amount) return null;
  const recipe = catalog.recipes.find(r => r.id === item.recipeId);
  if (!recipe || recipe.preparation) return null;
  const phrase = yieldPhrase(reply);
  const declaration = /^(?:resa[: ]+)?(\d+) *(?:pezz[oi]|pz) (?:per|a) dose$/u.exec(phrase)
    ?? /^(?:da |con )?(?:una|1) dose (?:rende|da|fa|ottengo|escono) (\d+) *(?:pezz[oi]|pz)$/u.exec(phrase);
  if (!declaration) {
    const named = yieldCommand(reply, catalog);
    return named?.type === 'write' && named.draft.payload.recipeId === recipe.id ? { ...named, frame } : null;
  }
  const pieces = validPieces(declaration[1]);
  if (!pieces) return {
    type: 'ask', notes: [], question: 'Indica da 1 a 100000 pezzi per dose.',
    pending: { field: 'recipe_batches', frame, index },
  };
  return proposeYield(recipe.id, pieces, frame);
}

/** Un numero senza unità risponde solo alla domanda aperta. Mai scambiare i due dati. */
export function importYieldReply(recipe: RecipeDraft, field: 'recipe_output_pieces' | 'recipe_portions', reply: string): boolean {
  const spoken = yieldPhrase(reply);
  const phrase = String(numberWord(spoken) ?? spoken);
  const declaration = readYieldLine(phrase);
  if (field === 'recipe_output_pieces') {
    const pieces = declaration ? declaration.piecesPerBatch : validPieces(phrase);
    if (!pieces) return false;
    recipe.piecesPerBatch = pieces;
    return true;
  }
  if (declaration) {
    if (!declaration.piecesPerBatch || (recipe.piecesPerBatch && recipe.piecesPerBatch !== declaration.piecesPerBatch)) return false;
    recipe.piecesPerBatch = declaration.piecesPerBatch;
    if (!declaration.rest) return true;
  }
  const portions = /^([1-9]\d{0,3}|10000)(?:\s*(?:porzion[ei]|person[ae]))?$/u.exec(declaration?.rest ?? phrase);
  if (!portions) return false;
  recipe.basePortions = Number(portions[1]);
  return true;
}
