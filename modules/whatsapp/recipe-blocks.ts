/** Distinte incollate in chat. La decisione di importare e i collegamenti al catalogo spettano al chiamante. */
import { normalizeUnit, parseIngredientLine } from '@/modules/recipe-import/parse';
import { declaredPortions, readYieldLine } from '@/modules/recipe-import/physical-yield';
import { newTopic } from './conversation';
import type { RecipeDraft } from './frames';
import { numberWord } from './language';
import { looksLikeDocument } from './reading';

type Blocks = { explicit: boolean; recipes: RecipeDraft[]; problem?: string };
type Row = RecipeDraft['ingredients'][number];

const REQUEST = /^(?:(?:(?:mi )?puoi|vorrei|voglio|devo)\s+)?(?:inserisci(?:mi)?|inserire|crea(?:mi|re)?|aggiungi(?:mi)?|aggiungere|importa(?:mi|re)?|salva(?:mi|re)?|registra(?:mi|re)?|carica(?:mi|re)?)\s+(?:(?:una|la|le|quest[ae]|le mie|la mia)\s+)?(?:(due|tre|quattro|cinque|\d+)\s+)?(?:nuov[ae]\s+)?ricett[ae]\b/iu;
const INTRO = /^(?:ti (?:mando|invio|scrivo|detto|passo)|ecco|quest[ae] (?:è|sono))\s+(?:(?:una|la|le|quest[ae]|due|tre|quattro|\d+)\s+){0,2}ricett[ae]\b\s*:?\s*/iu;
const SHEET = /^(?:nuov[ae]\s+)?ricett[ae]\b\s*(?:(?:n[.°]?\s*)?\d+(?=\s*(?:[:.)–-]|$))\s*)?[:.)–-]?\s*/iu;
const NUMBER = /^(?:\d{1,3}[.)](?!\d)|\d{1,3}\s+[-–](?=\s+\p{L}))\s*/u;
const LIST = /^(?:[-–]\s+|[•·*]\s*)/u;
const HEADER = /^ingredienti\b\s*:?\s*/iu;
const METHOD = /^(?:procedimento|preparazione|istruzioni|note)\s*(?::\s*|$)/iu;
const AMOUNT = /(?:\d+\s*(?:kg|g|gr|ml|l|lt|pz|pezz[oi]|gramm[oi]|(?:milli)?litr[oi]|chil[oi]|(?:chilo|kilo)gramm[oi]|fogli[oa]?|bustin[ae]|uov[ao])\b|\b(?:kg|g|gr|ml|l|lt|pz)\.?\s*\d+|[¼½¾])/iu;
const OPERATION = /\b(?:ordin[aei]|fornitor[ei]|carica|ritir[oi]|pianifica|piano|produzione|domani|ieri|oggi|conta|contato|arrivat[oaie]|ricevut[oi]|scart[oa]|vend[oi]|venduto|prodotto|sfornato|magazzino|giacenz[ae]|scadenz[ae]|scorte|prenot\w*|impostazioni|conferma|annulla|cancella|aggiungi|modifica|correggi|fattura|ddt|saldo|spesa|inventario|salva|registra|inserisci|importa|manda|invia)\b/iu;
const RISK = /[«»“”"€$]|(?:^|\s)['‘]|['’](?:$|\s)|\b(?:non|se|forse|esempio|senza salvare|scritto|dice|oppure|circa|invece|anzi|tranne|euro|eur|cost[oi]|prezz[oi]|iva|sconto|totale)\b/iu;
const PORTIONS = /(?:^|\s)\(?(?:per\s+|da\s+)?\d+\s*(?:porzion[ei]|person[ae])\)?[.]?$/iu;
const YIELD = /^(?:resa\b|(?:pezzi\s+per\s+dose|porzion[ei]|person[ae])\s*[:=]|[\d.,]+\s*(?:pezz[oi]|pz)(?:\s+per\s+dose)?\.?$)/iu;
const BAD_NUMBER = /(?:[-–−+~]\s*\d|\d\s*[-–÷×+]\s*\d|\d[.,]\d+[.,]\d|[1-9]\d*\.\d{3}(?!\d)|\d[.,]\d{5,}|\d+\s*[x×]\s*\d|[⅓⅔⅙⅚])/iu;
const MISSING = /\[illeggibile\]|^q\.?\s*b\.?\s+(?:di\s+)?|\bq\.?\s*b\.?$/iu;
const SEPARATOR = /(?<!\d),|,(?!\d)|\s+e\s+(?=\d)/iu;

function empty(): RecipeDraft {
  return { name: '', notes: null, basePortions: null, ingredients: [] };
}

function doseOnly(raw: string): boolean {
  const match = /^(\p{L}+\.?)?\s*\d+(?:[.,/]\d+)?\s*(\p{L}+\.?)?$/u.exec(raw);
  if (!match || (match[1] && match[2])) return false;
  return (!match[1] && !match[2]) || !!normalizeUnit(match[1] ?? match[2]);
}

// Il lettore del sito ammette numeri di elenco come «1.» e toglie il segno iniziale.
// Qui un decimale con il punto deve arrivargli intero e un segno dubbio ferma la scheda.
export function recipeIngredient(rawText: string, allowBareName = false): Row | null {
  const text = rawText.replace(LIST, '').trim();
  if (!text || BAD_NUMBER.test(text) || doseOnly(text) || /\b(?:minut[oi]|ore|gradi|porzion[ei]|resa|ricett[ae]|ingredienti)\b|[°?]/iu.test(text)) return null;
  // parseIngredientLine arrotonda le frazioni al millesimo nella pagina di anteprima.
  // In chat non proponiamo una dose diversa da quella scritta.
  const fraction = /(\d+)\s*\/\s*(\d+)/u.exec(text);
  if (fraction && Number(fraction[1]) * 1000 % Number(fraction[2]) !== 0) return null;
  const before = /^(\p{L}+\.?)\s+(\d+(?:[.,]\d+)?)\s+(.+)$/u.exec(text);
  const after = /^(.+?)\s+(\p{L}+\.?)\s+(\d+(?:[.,]\d+)?)$/u.exec(text);
  const reordered = before && normalizeUnit(before[1]) ? before[2] + ' ' + before[1] + ' ' + before[3]
    : after && normalizeUnit(after[2]) ? after[1] + ' ' + after[3] + ' ' + after[2] : text;
  const missing = MISSING.test(text);
  const row = missing ? null : parseIngredientLine(reordered.replace(/^(\d+)\.(?=\d)/u, '$1,'));
  if (!row && !missing && !allowBareName) return null;
  const name = row?.name ?? text.replace(MISSING, '').trim().replace(/^(?:g|kg|gr|ml|l|lt|pz)\s+|\s+(?:g|kg|gr|ml|l|lt|pz)$/iu, '').trim();
  if (!/\p{L}/u.test(name) || name.length > 200 || AMOUNT.test(name) || /[:;|?[\]]|\s+e\s+|^(?:mescola|cuoci|inforna|unisci|impasta|aggiungi)\w*\b/iu.test(name)) return null;
  if (!row && (normalizeUnit(name) || (/\d/u.test(name) && !missing))) return null;
  const quantity = row?.quantity ?? null;
  if (quantity !== null && (!(quantity > 0) || quantity > 999_999.9999)) return null;
  // «2 uova» esprime un conteggio. «2 tuorli pastorizzati» e «uova 3» restano da chiarire.
  const counted = /^(?:1\s+uovo|(?:[2-9]|[1-9]\d+)\s+uova)$/iu.test(text);
  return { rawText, name, quantity, unit: row?.unit ?? (counted ? 'pz' : null), productId: null };
}

/** Rese in pezzi e porzioni sono due dati distinti, entrambi facoltativi nella lettura. */
function declaration(draft: RecipeDraft, raw: string, title: boolean): boolean {
  const output = readYieldLine(raw, title);
  if (output) {
    if (!output.piecesPerBatch || (draft.piecesPerBatch && draft.piecesPerBatch !== output.piecesPerBatch)) return false;
    draft.piecesPerBatch = output.piecesPerBatch;
  }
  let rest = (output?.rest ?? raw).trim();
  const portions = declaredPortions(rest);
  if (portions) {
    if (draft.basePortions && draft.basePortions !== portions) return false;
    draft.basePortions = portions;
    rest = rest.replace(PORTIONS, '').replace(/^(?:resa|porzion[ei]|person[ae])\s*[:=]?\s*\d*$/iu, '').trim();
  }
  if (!title) return rest === '';
  if (!/\p{L}/u.test(rest) || rest.length > 200 || /\b(?:porzion[ei]|person[ae]|resa)\b/iu.test(rest) || AMOUNT.test(rest)) return false;
  draft.name = rest;
  return true;
}

/**
 * null lascia la conversazione al motore. Un problema in una distinta riconoscibile
 * ferma l'intero messaggio, comprese le schede che da sole sarebbero leggibili.
 */
export function parseRecipeBlocks(text: string): Blocks | null {
  const body = text.trim().replace(/\r\n?/gu, '\n');
  const request = REQUEST.exec(body);
  const explicit = !!request;
  const source = request ? body.slice(request[0].length).replace(/^\s*[:.,!]?\s*(?:di |della |per la )?/iu, '') : body.replace(INTRO, '');
  const marked = explicit || /\bricett[ae]\b|(?:^|\n)\s*ingredienti\b/iu.test(body);
  const first = source.split(/[\n:;|]/u, 1)[0].trim();
  // «Riga 1: 3 kg» modifica un documento. «Burro: 3 kg» da solo
  // non ha un titolo che permetta di distinguerlo da un conteggio.
  if (!marked && (/^(?:riga|righe|codice|articolo)\b/iu.test(first) ||
      (!/[\n;|]/u.test(source) && doseOnly(source.slice(source.indexOf(':') + 1).trim())))) return null;
  if (!source || !/[\n:;|,]/u.test(source)) return null;
  const document = looksLikeDocument(source);
  if (!marked && (document || OPERATION.test(first) || /\b(?:ri)?ordin(?:are|ami|alo|ali|ando|at[oaie])\b/iu.test(first))) return null;
  if (!explicit && (newTopic(first) || body.endsWith('?')) && !RISK.test(first)) return null;
  if (!AMOUNT.test(source) && !(/\bingredienti\b/iu.test(source) && /\n|:/u.test(source)) &&
      !(marked && /\d/u.test(source) && /[\n;|]/u.test(source))) return null;
  if (!marked && (!/\p{L}/u.test(first) || AMOUNT.test(first.replace(/\([^()]*\)/gu, '')) || !/[\n:;|]/u.test(source))) return null;

  const problem = (message: string): Blocks => ({ explicit: false, recipes: [], problem: message });
  if (RISK.test(source) || OPERATION.test(source) || document) {
    return problem('Per evitare equivoci, mandami solo le ricette con i nomi degli ingredienti e le dosi.');
  }

  const recipes: RecipeDraft[] = [];
  let draft = empty();
  let procedure = false;
  let gap = false;
  let inList = false;
  const unreadable = 'Non riesco a distinguere tutte le righe. Scrivi ogni titolo su una riga e sotto gli ingredienti con le dosi.';
  const invalidYield = 'Controlla la resa. Indica separatamente le porzioni e gli eventuali pezzi per dose.';
  // Un numero seguito da un punto decimale non apre un nuovo blocco.
  const lines = source.replace(/[ \t]+(?=\d{1,3}[.)]\s+\p{L})/gu, '\n').split(/[\n;|]/u);
  for (const original of lines) {
    if (!original.trim()) { gap = true; continue; }
    let line = original.trim().replace(/^\*{2}(.+?)\*{2}/u, '$1').replace(/^#+\s*/u, '');
    const numbered = NUMBER.test(line);
    line = line.replace(NUMBER, '').replace(LIST, '').trim();
    if (!line) return problem(unreadable);
    const sheet = SHEET.test(line);
    line = line.replace(SHEET, '').trim();
    if (sheet && !line) {
      if (draft.ingredients.length) {
        recipes.push(draft);
        draft = empty();
        procedure = inList = false;
      }
      continue;
    }
    const header = HEADER.test(line);
    line = line.replace(HEADER, '').trim();
    if (header) { inList = true; procedure = false; }
    if (!line) continue;
    if (METHOD.test(line)) {
      procedure = true;
      line = line.replace(METHOD, '');
      if (!line) continue;
    }

    // «Farina: 125 g, burro: 50 g» è una distinta. «Frolla: 125 g farina» ha un titolo.
    const colon = line.indexOf(':');
    const inline = colon > 0 && !header && !YIELD.test(line) && !doseOnly(line.slice(colon + 1).split(SEPARATOR, 1)[0].trim());
    const candidate = inline ? line.slice(0, colon).trim() : line;
    const isTitle = !header && !YIELD.test(line) && !!line.replace(PORTIONS, '').trim() &&
      (sheet || inline || (!inList && !draft.name) || numbered || gap) &&
      !AMOUNT.test(candidate.replace(/\([^()]*\)/gu, '')) && (inline || !/^\d+(?:[.,/]\d+)?\s+/u.test(candidate)) &&
      !MISSING.test(candidate);
    if (isTitle) {
      if (draft.ingredients.length) { recipes.push(draft); draft = empty(); }
      if (draft.name || !declaration(draft, candidate, true)) return problem(unreadable);
      procedure = inList = gap = false;
      if (!inline) continue;
      line = line.slice(colon + 1).trim();
      if (!line) continue;
    }
    if (procedure) {
      draft.notes = draft.notes ? draft.notes + '\n' + line : line;
      if (draft.notes.length > 2000) return problem('Il procedimento supera i 2.000 caratteri. Mandami una versione più breve.');
      continue;
    }
    if (YIELD.test(line) || PORTIONS.test(line) && declaredPortions(line)) {
      if (!declaration(draft, line, false)) return problem(invalidYield);
      continue;
    }
    const parts = line.split(SEPARATOR);
    for (const part of parts) {
      // Un nome isolato fra due distinte può essere un nuovo titolo. Senza
      // indizi non lo trasformiamo in un ingrediente della ricetta precedente.
      const row = recipeIngredient(part.trim(), header || parts.length > 1 || LIST.test(original.trim()));
      if (!row) {
        return problem('Controlla la riga ' + (draft.ingredients.length + 1) + ' degli ingredienti della ricetta ' +
          (recipes.length + 1) + '. Scrivi un solo ingrediente per riga con quantità e unità.');
      }
      if (draft.ingredients.length >= 60) return problem('Ogni ricetta può contenere al massimo 60 ingredienti.');
      draft.ingredients.push(row);
    }
    inList = true;
    gap = false;
  }
  if (!draft.ingredients.length) return recipes.length ? problem(unreadable) : null;
  recipes.push(draft);
  if (request?.[1] && (numberWord(request[1].toLowerCase()) ?? Number(request[1])) !== recipes.length) {
    return problem('Il numero delle ricette non torna. Scrivi i titoli su righe separate e numerali in ordine.');
  }
  if (!marked && recipes.length === 1 && draft.ingredients.length < 2 && !NUMBER.test(first) && !source.includes(':')) return null;
  return { explicit, recipes };
}
