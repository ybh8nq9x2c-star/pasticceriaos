/** Una ricetta in più messaggi usa la stessa bozza e gli stessi controlli dell'importazione da foto. */
import { recipeIngredient } from './recipe-blocks';
import { declaredPortions, readYieldLine } from '@/modules/recipe-import/physical-yield';
import { newTopic } from './conversation';
import { buildFrame, type Built, type Catalog, type RecipeDraft } from './frames';
import { fold } from './language';
import { looksLikeDocument, readRecipes } from './reading';
import { importYieldReply } from './recipe-yield';
import { resolveExactName, resolveSameName } from './resolve';

const START = /^(?:(?:(?:(?:mi )?puoi|posso|vorrei|voglio|devo)\s+)?(?:inserisci(?:mi)?|inserire|crea(?:mi|re)?|aggiungi(?:mi)?|aggiungere|importa(?:mi|re)?|salva(?:mi|re)?|registra(?:mi|re)?|carica(?:mi|re)?|ti (?:mando|invio|scrivo|detto|passo)(?: (?:una |la )?foto (?:di|della))?)\s+(?:(?:una|la|questa|la mia)\s+)?(?:nuova\s+)?|(?:una )?nuova\s+)ricetta\b/iu;
const OTHER = /\b(?:non|se|forse|annulla|cancella|collega|scart[oa]|buttat[oi]|ho (?:finito|fatto|contato|venduto|prodotto|sfornato|ricevuto)|arrivat[oaie]|carica|ordine|ordina|fornitore|ritiro|prenot\w+|conferma|scadenza|simul\w*|magazzino|impostazioni|fattura|ddt|saldo|vend[oi]|incasso|quanto|piano di|domani|ieri)\b/iu;

/** null = nessun comando. La stringa vuota avvia l'inserimento senza alcun dato. */
export function recipeRequest(body: string): string | null {
  const text = body.trim();
  if (/^ricetta[.!]?$/iu.test(text)) return '';
  const match = START.exec(text);
  if (!match || looksLikeDocument(text)) return null;
  const rest = text.slice(match[0].length).replace(/^\s*[:.,!?]?\s*(?:nuova\b\s*|di |per la |della )?/iu, '').trim();
  if (rest && (OTHER.test(rest.split('\n')[0]) || /[?«»]/u.test(rest))) return null;
  return rest;
}

function emptyRecipe(): RecipeDraft {
  return { name: '', ingredients: [], notes: null, basePortions: null };
}

export function recipeStep(recipe: RecipeDraft, catalog: Catalog): Built {
  const frame = { kind: 'recipe' as const, recipes: [recipe] };
  if (!recipe.name || /^Ricetta \d+$/iu.test(recipe.name)) {
    return { type: 'ask', notes: [], pending: { field: 'recipe_name', frame },
      question: recipe.ingredients.length
        ? 'Come si chiama la ricetta? Ho già letto gli ingredienti.'
        : 'Come si chiama la ricetta? Puoi anche inviarmi una foto o scrivere tutto in un messaggio, per esempio\nFrolla (10 porzioni)\n500 g farina 00\n250 g burro' };
  }
  if (!recipe.ingredients.length) {
    return { type: 'ask', notes: [], pending: { field: 'recipe_ingredients', frame },
      question: 'Quali ingredienti servono per «' + recipe.name + '»? Scrivi le quantità con le unità, per esempio «500 g farina 00, 250 g burro», oppure mandami una foto.' };
  }
  const built = buildFrame(frame, catalog, []);
  if (built.type === 'ask' && built.pending.field === 'recipe_portions') {
    built.question += ' Puoi anche aggiungere altri ingredienti prima di indicare le porzioni.';
  }
  return built;
}

/** Foto e ricette complete possono contenere più schede e righe di procedimento.
 * Riusa il lettore della distinta e conserva eventuali dati già detti prima della foto. */
export function recipeSheets(source: string, catalog: Catalog, previous?: RecipeDraft): Built[] {
  const prepared = source.split(/\r?\n/u).map(raw => {
    // Il lettore riconosce le porzioni nel titolo fra parentesi e le righe multiple con «|».
    const line = raw.trim().replace(/^ingredienti\s*:\s*(?=\S)/iu, '')
      .replace(/^(.+?)\s+(?:per |da )?(\d+\s+(?:porzion[ei]|person[ae]))$/iu, '$1 ($2)');
    const parts = line.split(/,(?!\d)|\s+e\s+(?=\d)/iu);
    return parts.length > 1 && recipeIngredient(parts[0]) ? parts.join(' | ') : line;
  }).join('\n');
  const records = readRecipes(prepared, catalog);
  return records.map(r => {
    if (previous && records.length === 1 && (/^Ricetta \d+$/iu.test(r.name) || fold(r.name) === fold(previous.name))) {
      if (/^Ricetta \d+$/iu.test(r.name)) r.name = previous.name;
      if (r.basePortions === null) r.basePortions = previous.basePortions;
      if (r.piecesPerBatch === undefined && previous.piecesPerBatch !== undefined) r.piecesPerBatch = previous.piecesPerBatch;
    }
    return recipeStep(r, catalog);
  });
}

function isName(value: string) {
  return value.length <= 120 && /\p{L}/u.test(value) && !/[?!@<>«»\n]|https?:|\b(?:ciao|grazie|va bene|ok|si|sì|no|stop|riprendi|aiuto|salva|invia|fine|procedi|confermo|ingredienti|ricetta|dose|porzioni)\b/iu.test(value);
}

/** Un messaggio può contenere nome, porzioni e più ingredienti. Se un dato è ambiguo
 * la bozza precedente resta intatta. Le quantità isolate valgono solo per la riga chiesta. */
export function recipeInput(body: string, catalog: Catalog, previous?: RecipeDraft, field = 'recipe_name', index = 0): Built | null {
  const r = previous ? structuredClone(previous) : emptyRecipe();
  const input = body.trim();
  if (input === '') return recipeStep(r, catalog);
  if (newTopic(input) || OTHER.test(input) || /[?«»]|(?:^|\s)[−-]\s*\d/u.test(input)) return null;
  if (field === 'recipe_dose') {
    const row = r.ingredients[index];
    if (!row) return null;
    const dose = recipeIngredient(input + ' ingrediente');
    const parsed = dose?.name === 'ingrediente' ? dose : recipeIngredient(input);
    if (!parsed?.unit || !parsed.quantity) return null;
    if (parsed !== dose && fold(parsed.name) !== fold(row.name) &&
      !(row.productId && resolveSameName(parsed.name, catalog.ingredients)?.id === row.productId)) return null;
    row.quantity = parsed.quantity;
    row.unit = parsed.unit;
    return recipeStep(r, catalog);
  }
  if (field === 'recipe_output_pieces') {
    return importYieldReply(r, 'recipe_output_pieces', input) ? recipeStep(r, catalog) : null;
  }
  if (field === 'recipe_portions' && importYieldReply(r, 'recipe_portions', input)) return recipeStep(r, catalog);

  const lines = input.replace(/^(?:aggiungi(?: anche)?|ingredienti?\s*:|anche)\s*/iu, '')
    .replace(/^([^:,;\n]+):\s*(?=\d+\s*(?:kg|g|ml|l|pz)\s+\p{L})/iu, '$1\n');
  const parts = lines.split(/\r?\n|[;|]|,(?!\d)|\s+e\s+(?=\d)/iu).map(s => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  for (const [i, raw] of parts.entries()) {
    if (/^ingredienti\s*:?$/iu.test(raw)) continue;
    const declaration = readYieldLine(raw, true);
    if (declaration) {
      if (r.piecesPerBatch && r.piecesPerBatch !== declaration.piecesPerBatch && field !== 'amend') return null;
      r.piecesPerBatch = declaration.piecesPerBatch;
      if (!declaration.rest) continue;
    }
    let value = (declaration?.rest ?? raw).replace(/^(?:nome(?: della ricetta)?\s*[:=]|si chiama|la ricetta si chiama)\s*/iu, '');
    const portions = declaredPortions(value);
    if (portions) {
      if (r.basePortions && r.basePortions !== portions && field !== 'amend') return null;
      r.basePortions = portions;
      value = value.replace(/^(?:porzion[ei]|person[ae])\s*[:=]\s*\d+$/iu, '')
        .replace(/\s*\(?(?:per |da )?\d+\s*(?:porzion[ei]|person[ae])\)?[.]?$/iu, '').trim();
      if (!value) continue;
    }
    if (!value || /\b(?:porzion[ei]|person[ae]|resa)\b/iu.test(value)) return null;
    if (/^\d+(?:[.,]\d+)?\s*(?:kg|g|gr|ml|l|pz)?$/iu.test(value)) return null;
    const known = resolveSameName(value, catalog.ingredients);
    const line = known ? null : recipeIngredient(value);
    if (!known && !line && /\d\s*(?:kg|g|gr|ml|l|pz)\b/iu.test(value)) return null;
    if (!line && !i && ((field === 'recipe_name' && (!known || parts.length === 1)) || (field === 'amend' && /^nome\s*:/iu.test(raw)))) {
      if (!isName(value)) return null;
      r.name = value;
      continue;
    }
    const name = line?.name ?? value;
    if (!isName(name) || /\d\s*(?:kg|g|ml|l|pz)\b/iu.test(name)) return null;
    const productId = resolveExactName(name, catalog.ingredients)?.id ?? null;
    if (!line && !productId && parts.length === 1 && field !== 'recipe_ingredients') return null;
    const ingredient = { name, productId, quantity: line?.quantity ?? null, unit: line?.unit ?? null, rawText: raw };
    const seen = r.ingredients.findIndex(l => productId ? productId === l.productId : fold(l.name) === fold(name));
    if (seen >= 0) {
      if (field !== 'amend') return null;
      r.ingredients[seen] = ingredient;
    } else r.ingredients.push(ingredient);
  }
  return recipeStep(r, catalog);
}
