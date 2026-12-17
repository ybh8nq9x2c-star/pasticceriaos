import { isUnitConvertible } from '@/lib/units';
import type { Catalog, IngredientRef, Option, RecipeDraft, RecipeRef } from './frames';
import { fold, nearWord, sameWord, STOPWORDS } from './language';

type Resolution =
  | { type: 'ready'; recipe: RecipeDraft }
  | { type: 'ask'; recipe: RecipeDraft; index: number; question: string; options: Option[] }
  | { type: 'blocked'; reason: string };

type Target = { product: IngredientRef; preparation?: RecipeRef; names: string[] };

// Una base ha due nomi possibili ma una sola riga di magazzino. Anche una base
// composta da altre basi si collega come prodotto, senza espanderne la ricetta.
function targets(catalog: Catalog): Target[] {
  const bases = new Map(catalog.recipes.filter(r => r.preparation).map(r => [r.preparation!.productId, r]));
  return catalog.ingredients.map(product => {
    const preparation = bases.get(product.id);
    const names = [fold(product.name)];
    if (preparation) names.push(fold(preparation.name));
    return { product, preparation, names };
  });
}

export function exactRecipeProductId(name: string, catalog: Catalog): string | null {
  const key = fold(name);
  const hits = targets(catalog).filter(t => t.names.includes(key));
  return hits.length === 1 ? hits[0].product.id : null;
}

function words(key: string) {
  return key.split(/[^\p{L}\d]+/u).filter(w => w.length >= 3 && !STOPWORDS.has(w));
}

// Le somiglianze servono solo per proporre scelte, mai per collegare una riga.
function suggest(key: string, candidates: Target[]) {
  const tokens = words(key);
  return candidates.filter(t => t.names.some(name =>
    words(name).some(w => tokens.some(token => sameWord(w, token) || nearWord(w, token)))));
}

function ask(recipe: RecipeDraft, index: number, prompt: string, choices: Target[], allowNew: boolean): Resolution {
  const shown = choices.slice(0, allowNew ? 2 : 3);
  const lines = [prompt];
  const options = shown.map(({ product, preparation }, i) => {
    const name = preparation ? 'Semilavorato «' + preparation.name + '» (' + product.name + ')' : product.name;
    lines.push((i + 1) + '. ' + name + ' · ' + product.unit);
    const label = (i + 1) + '. ' + (preparation?.name ?? product.name);
    return { label: label.length <= 20 ? label : label.slice(0, 19) + '…', value: product.id };
  });
  if (allowNew) options.push({ label: 'Nuovo ingrediente', value: 'new' });
  lines.push(shown.length ? 'Scegli o scrivi il nome esatto del prodotto.' : allowNew
    ? 'Scrivi il nome esatto del prodotto o scegli «Nuovo ingrediente».'
    : 'Scrivi il nome esatto di un prodotto attivo.');
  return { type: 'ask', recipe, index, question: lines.join('\n'), options };
}

export function resolveRecipeLines(draft: RecipeDraft, catalog: Catalog): Resolution {
  // productId può provenire da una lettura approssimativa del testo o della
  // foto. Solo linkChoice indica una scelta esplicita nella conversazione.
  const recipe: RecipeDraft = { ...draft, ingredients: draft.ingredients.map(row => ({ ...row, productId: null })) };
  const all = targets(catalog);
  const used = new Set<string>();
  const fresh = new Set<string>();

  for (const [index, row] of recipe.ingredients.entries()) {
    const key = fold(row.name);
    if (!key) return { type: 'blocked', reason: 'Manca il nome dell’ingrediente alla riga ' + (index + 1) + '.' };
    if (row.quantity !== null && (!(row.quantity > 0) || row.quantity > 999999.9999 || Number(row.quantity.toFixed(4)) !== row.quantity)) {
      return { type: 'blocked', reason: 'Per «' + row.name + '» indica una quantità tra 0,0001 e 999999,9999, con al massimo quattro decimali.' };
    }
    const exact = all.filter(t => t.names.includes(key));
    const namedRecipe = catalog.recipes.find(r => fold(r.name) === key);
    const reserved = namedRecipe || key === fold(recipe.name);
    const allowNew = !reserved && !exact.length;
    const choice = row.linkChoice;
    if (choice === 'new' && allowNew) {
      if (fresh.has(key)) return duplicate(row.name);
      fresh.add(key);
      continue;
    }

    const compatible = (t: Target) => (!row.unit || isUnitConvertible(row.unit, t.product.unit))
      && (!t.preparation || t.preparation.preparation?.unit === t.product.unit);
    const unique = exact.length === 1 && (!namedRecipe || namedRecipe.preparation?.productId === exact[0].product.id);
    const selected = choice ? all.find(t => t.product.id === choice) : unique ? exact[0] : undefined;
    if (selected) {
      if (!compatible(selected)) {
        return { type: 'blocked', reason: 'Controlla la dose di «' + row.name + '». In magazzino «' + selected.product.name + '» si misura in ' + selected.product.unit + '.' };
      }
      if (used.has(selected.product.id)) return duplicate(selected.product.name);
      row.productId = selected.product.id;
      used.add(selected.product.id);
      continue;
    }

    const prompt = choice ? 'Il catalogo è cambiato. Controlla la scelta per «' + row.name + '».'
      : exact.length ? 'Quale prodotto usi per «' + row.name + '»?'
      : reserved ? '«' + row.name + '» è una ricetta senza un semilavorato attivo.'
      : 'Non trovo «' + row.name + '» con questo nome in magazzino.';
    const candidates = exact.length ? exact : suggest(key, all);
    return ask(recipe, index, prompt, candidates.filter(compatible), allowNew);
  }
  return { type: 'ready', recipe };
}

function duplicate(name: string): Resolution {
  return { type: 'blocked', reason: '«' + name + '» compare più volte. Riunisci le quantità in una sola riga.' };
}
