// =============================================================================
// modules/whatsapp/interpret.ts — dal testo (digitato o trascritto) alle
// operazioni. REGOLE VERIFICABILI, nessuna chiamata AI, nessun I/O.
//
// Il testo viene diviso in frasi; ogni frase è letta da sola:
//   • ipotesi («se sabato piove forse…»), confronti col passato («ieri 60»),
//     promemoria («prendi il latte tornando») e negazioni NON diventano operazioni;
//   • una consultazione chiara produce una lettura (nessuna conferma);
//   • una modifica chiara produce un quadro (frames.ts) e poi una proposta;
//   • se restano plausibili due operazioni, si chiede di scegliere fra quelle due;
//   • le richieste su impostazioni e fornitori sono riconosciute per essere
//     RIFIUTATE con la ragione: non esiste un quadro che le rappresenti.
// Più righe della stessa operazione finiscono in UN quadro (una sola conferma);
// operazioni diverse restano proposte distinte.
// =============================================================================
import { consultation, protectConsultation } from './consultation';
import { recipeInput, recipeRequest } from './recipe-guide';
import type { UnitOfMeasure } from '@/lib/database.types';
import {
  answerQty, buildVocabulary, findClocks, findDates, findQuantities, fold, formatQty, minutesOf, negativeAmount, STOPWORDS, tokenize, words,
  type DateMention, type Quantity, type Token,
} from './language';
import { correctedAllergy, laboratoryIntent, preparationReply } from './laboratory';
import { scenarioRequest } from './scenario';
import { planReply, planRequest } from './plan-guide';
import { planNameChoice } from './plan-names';
import { commercialIntent, commercialReply } from './commercial';
import { importYieldReply, isYieldWrite, yieldCommand, yieldForPlan } from './recipe-yield';
import { convertQty } from '@/modules/goods-receipts/units';
import { OVEN_DURATIONS } from '@/modules/production/oven-schedule';
import { findMentions, type Ambiguity, type Mention, type Ref } from './resolve';
import { salesPeriod, vatMonth } from './sales-period';
import { answerWorkshop, workshopIntent } from './workshop';
import { addDays } from '@/modules/sales/coverage';
import { ANALYTICS_READ_ONLY, STOCK_VALUE, courtesyFor, guideFor, guideReply, refusalFor, type RefusalRule } from './guide';
import {
  buildFrame, toBatches, type Built, type Catalog, type Draft, type Frame, type IngredientItem, type IngredientRef,
  type Option, type Pending, type RecipeItem, type RecipeRef, type SaidUnit, type SupplierRef,
} from './frames';

export type Outcome =
  | { type: 'read'; draft: Draft }
  | Built
  /** `hints`: altre parole con cui la persona può scegliere l'opzione scrivendo («già presenti» ↔ «Contati 30 kg»). */
  | { type: 'choice'; question: string; options: { label: string; frame: Frame; hints?: string[] }[]; notes: string[] }
  /**
   * Un comando RIPORTATO senza virgolette («nel messaggio c'è scritto annulla l'ordine a Bianchi»): può essere la
   * richiesta o il racconto di un testo. Si chiede quale, con due pulsanti: `confirmLabel` porta all'anteprima del
   * comando (`command`, che resta da confermare), «Sto riportando il messaggio» chiude senza toccare nulla.
   */
  | { type: 'reported'; question: string; said: string; confirmLabel: string; command: Extract<Built, { type: 'write' }> }
  | { type: 'forbidden'; rule: 'suppliers' | 'settings' | RefusalRule; said: string }
  | { type: 'ignored'; reason: 'hypothesis' | 'history' | 'reminder' | 'negated' | 'statement' | 'dependent'; said: string }
  /**
   * `explained`: `said` è già una frase completa per il titolare (cosa non torna e perché), non un frammento da citare.
   * `topic`: la consultazione a cui manca un dato («quale ricetta?»): la risposta breve che segue la completa.
   * `courtesy`: risposta a un saluto o a un grazie: si tace se nello stesso messaggio c'è altro da dire.
   */
  | {
      type: 'unknown'; said: string; explained?: true; topic?: Draft; courtesy?: true;
      /** «Non trovo «…» tra i prodotti del gestionale»: un prodotto nominato che il catalogo non conosce. */
      unknownProduct?: true;
      citedCommand?: true;
    };

/**
 * L'ultima CONSULTAZIONE della stessa chat, se recente (la carica e la convalida il motore: stessa persona,
 * stesso collegamento, stessa organizzazione, pochi minuti). Serve solo a completare una domanda ellittica
 * («e per la crostata?»): non porta mai a una scrittura, e ogni id ripreso deve stare nel catalogo di ORA.
 */
export interface PreviousTopic extends Draft {
  /** Il turno precedente ha chiesto un dato mancante («quale ricetta?»): vale anche una risposta senza «e…». */
  asked?: boolean;
}

export interface InterpretContext {
  today: string;
  catalog: Catalog;
  previous?: PreviousTopic | null;
  /**
   * Giorno di riferimento della pagina da cui si scrive (solo chat del sito, già verificato dal server). Vale
   * dove la frase NON dice un giorno, e solo per piano, simulazione, fabbisogno e ritiri (`planDay`): una data
   * scritta prevale sempre, e vendite, banco, arrivi e sfornate restano su oggi.
   */
  defaultDay?: string | null;
}

/** Il giorno di una richiesta sul piano o sui ritiri: quello detto, altrimenti quello della pagina, altrimenti oggi. */
/** «oggi», «domani» o il giorno della pagina: come si chiama il giorno in cui finirebbe un piano senza data. */
const pageDayWord = (ctx: InterpretContext): string => {
  const day = ctx.defaultDay;
  if (!day || day === ctx.today) return 'oggi';
  return day === addDays(ctx.today, 1) ? 'domani' : `${day.slice(8, 10)}/${day.slice(5, 7)}`;
};
const planDay = (future: { iso: string } | null | undefined, ctx: InterpretContext): string => future?.iso ?? ctx.defaultDay ?? ctx.today;

export interface Clause {
  tokens: Token[];
  text: string;
  said: string;
  dates: DateMention[];
  recipes: Mention<RecipeRef>[];
  recipeDoubts: Ambiguity<RecipeRef>[];
  ingredients: Mention<IngredientRef>[];
  ingredientDoubts: Ambiguity<IngredientRef>[];
  suppliers: Mention<SupplierRef>[];
  supplierDoubts: Ambiguity<SupplierRef>[];
  quantities: Quantity[];
  /** Prodotti nominati che il gestionale non conosce: si dichiarano, non si saltano e non si accostano a un nome simile. */
  strangers: Stranger[];
  hasHole: boolean;
  question: boolean;
}

interface Stranger {
  start: number;
  end: number;
  said: string;
  /** Il prodotto a catalogo che condivide una parola e NON va usato al suo posto («cioccolato al latte» ≠ «Latte intero»). */
  near: string | null;
}

// Verbi che aprono una nuova richiesta dopo «e»: «ordina … e dimmi …».
const VERB_START = /^(?:dimmi|dammi|fammi|mostra\w*|ordin[ai]\w*|riordin\w*|invia\w*|manda\w*|spedisci\w*|prepar\w*|archivi\w*|conserv\w*|controll\w*|confront\w*|registr\w*|apri\w*|chiudi\w*|annulla\w*|crea\w*|aggiungi\w*|aumenta\w*|segna\w*|complet\w*|applic\w*|ricord\w*|prendi\w*|cambia\w*|modific\w*|imposta\w*|quant[oaie])$/u;

const PRODUCED_VERB = /\b(?:sfornat\w*|appena (?:fatt|prodott|cott|uscit)\w*|(?:ho|abbiamo) (?:appena |gia )?(?:fatto|prodotto|finito|cotto|sfornato)|sono uscit\w*|fatta (?:un |una )?(?:altra )?infornata)\b/u;
const PRODUCTION_FIX = /\b(?:anzi|volevo dire|no aspetta|correggo|rettifico|scusa)\b/u;
const startsCorrection = (tokens: Token[], i: number) => PRODUCTION_FIX.exec(words(tokens.slice(i, i + 2)))?.index === 0;

// Nella risposta sugli avanzi accettiamo un elenco di pezzi o un conteggio.
// La presenza del nome di una ricetta, da sola, non basta a farne un conteggio.
function counterList(tokens: Token[], ctx: InterpretContext): boolean {
  if (tokens.some(t => t.norm === '?')) return false;
  const clause = analyse(tokens, ctx);
  if (!clause.recipes.length || clause.recipeDoubts.length || clause.hasHole || !clause.quantities.every(pieceLike)) return false;
  const used = spans([...clause.recipes, ...clause.quantities]);
  const rest = words(tokens.filter((_, i) => !used.has(i))).replace(/\bper domani$/u, '').trim();
  return !rest || rest.split(' ').every(w => /^(?:e|di|il|la|i|le|gli|ne|li|ho|abbiamo|sono|contat[oaie]|rimast[oaie]|avanzat[oaie]|restano|rimangono|butto|buttiamo|scarto|scartiamo|conservo|conserviamo|tengo|teniamo|a|al|banco|tutt[ei])$/u.test(w));
}

// La dettatura può mettere un punto prima della correzione dell'ora.
// Si unisce solo l'inciso orario, mai una seconda richiesta.
function pickupCorrection(tokens: Token[]): boolean {
  const clocks = findClocks(tokens);
  if (!clocks.length) return false;
  const used = spans(clocks);
  const rest = words(tokens.filter((_, i) => !used.has(i)));
  return /^(?:anzi|corregg[oi]|scusa|volevo dire|non|prima ho detto invece viene)$/u.test(rest);
}

function splitClauses(tokens: Token[], ctx: InterpretContext): Token[][] {
  const clauses: Token[][] = [];
  let current: Token[] = [];
  const push = () => {
    if (current.some(t => t.kind !== 'punct')) {
      // «Chiudo il banco. Ho contato 6 ciambelle…» è un solo gesto, anche se la dettatura inserisce un punto.
      const previous = clauses.at(-1);
      if (previous && !previous.some(t => t.norm === '?')
          && /^(?:chiud[oi]|chiudiamo|chiusura) (?:il |del )?banco$/u.test(words(previous)) && counterList(current, ctx)) {
        previous.push(...current);
      } else if (previous && !previous.some(t => t.norm === '?') && !current.some(t => t.norm === '?')
          && /\b(?:prenot\w*|per|a|ritir\w*)\b/u.test(words(previous)) && pickupCorrection(current)) {
        previous.push(...current);
      } else clauses.push(current);
    }
    current = [];
  };
  const initial = (i: number) => tokens[i]?.kind === 'word' && tokens[i].norm.length === 1;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.kind === 'punct' && /[.;?!]/u.test(t.norm)) {
      // «82% m.g. ho in magazzino?»: nel nome a catalogo le iniziali sono due parole.
      // L'ultimo punto può anche chiudere una frase prima di una nuova operazione.
      if (t.raw === '.' && initial(i - 1)) {
        if (initial(i + 1) && tokens[i + 2]?.raw === '.') continue;
        if (tokens[i - 2]?.raw === '.' && initial(i - 3)
          && /^(?:\?|(?:mi|ci|in|a|al|abbiamo|ho|e|sono|resta\w*|rimane\w*|disponibil\w*)\b)/u.test(tokens[i + 1]?.norm ?? '')
          && !/^(?:contat\w*|buttat\w*|comprat\w*|ricevut\w*|sfornat\w*|vendut\w*)$/u.test(tokens[i + 2]?.norm ?? '')) continue;
      }
      // «Riga n. 2» e «DDT nr. 35» sono riferimenti, anche col punto.
      if (t.raw === '.' && /^(?:n|nr|num|art|cod|pag)$/u.test(tokens[i - 1]?.norm ?? '')
          && (tokens[i + 1]?.kind === 'num' || tokens[i + 1]?.kind === 'code')) continue;
      // L'introduzione alla sfornata e il riepilogo delle dosi fanno parte dello stesso carico.
      if (t.norm === '.' && (/^(?:nuova|altra) (?:infornata|sfornata)$/u.test(words(current))
          || (/\b(?:infornata|sfornat\w*)\b/u.test(words(current)) && /^dosi (?:usate|impastate)\b/u.test(words(tokens.slice(i + 1, i + 4)))))) continue;
      // La dettatura inserisce talvolta un punto prima di «anzi 52 pezzi».
      if (t.norm === '.' && startsCorrection(tokens, i + 1) && PRODUCED_VERB.test(words(current))) continue;
      if (t.norm === '?') current.push(t);
      push();
      continue;
    }
    // «il costo È cambiato»: «è» è il verbo, non la congiunzione. Non apre una richiesta nuova.
    const verbToBe = t.norm === 'e' && /^(?:è|é|e')$/iu.test(t.raw.trim());
    if (t.kind === 'word' && (t.norm === 'e' || t.norm === 'poi') && current.length > 0 && !verbToBe) {
      const next = tokens[i + 1];
      const after = next?.norm === 'poi' ? tokens[i + 2] : next;
      // «butto 2 brioche e conservo 5»: è la stessa operazione al banco, non una nuova richiesta.
      const follow = tokens[i + (next?.norm === 'poi' ? 3 : 2)];
      const keepsCount = after?.kind === 'word' && /^conserv/u.test(after.norm) && (follow?.kind === 'num' || follow?.norm === 'ne');
      if (after?.kind === 'word' && VERB_START.test(after.norm) && !keepsCount) { push(); continue; }
    }
    current.push(t);
  }
  push();
  return clauses;
}

function spans(list: { start: number; end: number }[]): Set<number> {
  const used = new Set<number>();
  for (const s of list) for (let i = s.start; i < s.end; i++) used.add(i);
  return used;
}

// «cioccolato AL latte», «crema ALLA nocciola»: la parola dopo è una caratteristica, non il prodotto.
const FLAVOUR_LEAD = /^a(?:l|llo|lla|i|gli|lle)$/u;
// Parole che stanno accanto a una quantità o reggono «al …» senza essere il nome di un prodotto.
const NOT_A_PRODUCT = new RegExp(String.raw`^(?:oltre|insieme|assieme|rispetto|fino|vicino|accanto|riguardo|grazie|quanto|dentro|davanti|merito|` +
  String.raw`aggiung\w*|mett\w*|unisc\w*|pens\w*|arriv\w*|consegn\w*|ricev\w*|scaric\w*|aspett\w*|ordin\w*|riordin\w*|ritir\w*|dovevano|attes[oaie]|manc\w*|rest\w*|riman\w*|rimast\w*|avanz\w*|uscit\w*|ottenut\w*|previst\w*|butt\w*|conserv\w*|teng[oa]|teniamo|` +
  String.raw`sono|erano|era|solo|soltanto|anche|ancora|circa|invece|anzi|correggo|rettifico|scusa|senza|tranne|gia|forse|annulla|altr[oaie]|differenza|dopo|prima|poi|piu|meno|troppo|` +
  String.raw`oggi|ieri|domani|stamattina|stasera|stanotte|adesso|ora|subito|appena|finora|mattina|sera|pomeriggio|notte|ne|lott[oi]|scadenz[ae]|scart\w*|peso|` +
  String.raw`total[ei]|nett[oi]|lord[oi]|precis[oi]|esatt[oi]|scars[oi]|abbondant[ei]|cadauno|roba|merce|prodott[oi]|material[ei]|cos[ae]|quell[oaie]|quest[oaie]|` +
  String.raw`euro|minut[oi]|or[ae]|giorn[oi]|settiman[ae]|mes[ei]|ann[oi]|volt[ae]|person[ae]|banco|piano|magazzino|forno|fornitor[ei]|client[ei]|` +
  String.raw`numero|nr|tavolo|ddt|fattur[ae]|document[oi]|boll[ae]|pagina|pag|rig[ae]|cod|codice|art|articol[oi]|data|prezz[oi]|scont[oi]|iva|importo|tel|telefono)$`, 'u');

function analyse(tokens: Token[], ctx: InterpretContext): Clause {
  const dates = findDates(tokens, ctx.today);
  const dateSpan = spans(dates);
  // Fornitori prima degli ingredienti: «Bianchi» non deve diventare un prodotto.
  const suppliers = findMentions(tokens, ctx.catalog.suppliers, dateSpan);
  const afterSuppliers = new Set([...dateSpan, ...spans(suppliers.mentions), ...spans(suppliers.ambiguous)]);
  const recipes = findMentions(tokens, ctx.catalog.recipes, afterSuppliers);
  const ingredients = findMentions(tokens, ctx.catalog.ingredients, afterSuppliers);
  // Ricetta e ingrediente sulla stessa parola: tiene il nome più lungo; a parità restano entrambi.
  let keepRecipes = recipes.mentions.filter((r) => !ingredients.mentions.some((g) => overlap(r, g) && g.end - g.start > r.end - r.start));
  let keepIngredients = ingredients.mentions.filter((g) => !recipes.mentions.some((r) => overlap(r, g) && r.end - r.start > g.end - g.start));
  // «Pan Brioche» identifica una ricetta intera. Il solo «Pan» potrebbe indicare
  // più ingredienti, ma qui è già compreso nel nome completo.
  const coveredByName = (d: Ambiguity<Ref>, names: Mention<Ref>[]) =>
    names.some(m => m.full && !m.fuzzy && m.start <= d.start && m.end >= d.end && m.end - m.start > d.end - d.start);
  const used = new Set([...afterSuppliers, ...spans(keepRecipes), ...spans(keepIngredients)]);
  const quantities = findQuantities(tokens, used);

  // ── Prodotti che il gestionale non conosce ──
  const covered = new Set([...used, ...spans(recipes.ambiguous), ...spans(ingredients.ambiguous), ...spans(quantities)]);
  const freeWord = (i: number): boolean => {
    const x = tokens[i];
    return !!x && x.kind === 'word' && x.norm.length >= 3 && !covered.has(i) && !STOPWORDS.has(x.norm) && !NOT_A_PRODUCT.test(x.norm) && !VERB_START.test(x.norm);
  };
  const strangers: Omit<Stranger, 'said'>[] = [];
  // 1) «cioccolato al latte» con a catalogo solo «Latte intero»: il nome detto è un ALTRO prodotto.
  const compound = (m: Mention<Ref>): boolean => {
    const lead = tokens[m.start - 1];
    if (lead?.kind !== 'word' || !FLAVOUR_LEAD.test(lead.norm) || !freeWord(m.start - 2)) return false;
    strangers.push({ start: m.start - 2, end: m.end, near: m.ref.name });
    return true;
  };
  keepRecipes = keepRecipes.filter((m) => !compound(m));
  keepIngredients = keepIngredients.filter((m) => !compound(m));
  for (const s of strangers) for (let i = s.start; i < s.end; i++) covered.add(i);

  // 2) Una quantità che non sta accanto a nessun nome del catalogo ma a una parola sconosciuta:
  //    «3 kg di nocciole», «nocciole 3 kg», «…, 30 bignè». Stesso abbinamento di `pair`, uno a uno.
  const named = [...keepRecipes, ...keepIngredients].sort((a, b) => a.start - b.start);
  const free = [...quantities];
  const served = new Set<Mention<Ref>>();
  for (const m of named) {
    const at = free.findIndex((q) => q.end <= m.start && onlyGlue(tokens, q.end, m.start));
    if (at >= 0) { free.splice(at, 1); served.add(m); }
  }
  for (const m of named) {
    if (served.has(m)) continue;
    const at = free.findIndex((q) => q.start >= m.end && onlyGlue(tokens, m.end, q.start));
    if (at >= 0) free.splice(at, 1);
  }
  const breaks = (i: number): boolean => i < 0 || i >= tokens.length || (tokens[i].kind === 'punct' && /[,;:]/u.test(tokens[i].norm)) || tokens[i].norm === 'e';
  const taken = new Set<Quantity>();
  for (const q of free) {
    // La quantità di un prodotto già riconosciuto come estraneo («3 kg di cioccolato al latte»).
    const own = strangers.find((s) => (q.end <= s.start && onlyGlue(tokens, q.end, s.start)) || (q.start >= s.end && onlyGlue(tokens, s.end, q.start)));
    if (own) { own.start = Math.min(own.start, q.start); own.end = Math.max(own.end, q.end); taken.add(q); continue; }
    const explicit = q.unit?.kind === 'stock' || q.unit?.kind === 'container';
    // «Piano di oggi, 3 pezzi di brioche»: conserva la quantità per il
    // chiarimento sul nome. Magazzino ed elenchi misti restano invariati.
    if (q.unit?.unit === 'pz' && quantities.length === 1 && named.length === 0 &&
        tokens.some(token => token.norm === 'piano') && !PRODUCED_VERB.test(words(tokens))) continue;
    const bare = !q.unit && !q.unitHole && Number.isInteger(q.amount) && named.length > 0;
    if (!explicit && !bare) continue;
    // «4 sull’ordine» e «3 senza» descrivono quote dello stesso arrivo. «sull» non è un prodotto.
    if (/^(?:su(?:ll?[oa]?)? |nell? |senza(?: |$))/u.test(words(tokens.slice(q.end, q.end + 4))) &&
        /\b(?:arrivat[oaie]|carica|ricevut[oaie])\b/u.test(words(tokens)) &&
        ON_ORDER.test(words(tokens))) continue;
    let after = q.end;
    while (after < tokens.length && tokens[after].kind === 'word' && /^(?:di|del|dello|della|dei|degli|delle|d)$/u.test(tokens[after].norm)) after++;
    const glued = after > q.end;
    const before = tokens[q.start - 1]?.kind === 'punct' && tokens[q.start - 1].norm === ':' ? q.start - 2 : q.start - 1;
    let span: { start: number; end: number } | null = null;
    if (freeWord(after) && (explicit ? glued || breaks(q.start - 1) : !glued && breaks(q.start - 1))) span = { start: q.start, end: after + 1 };
    else if (freeWord(before) && breaks(before - 1) && (explicit || breaks(q.end))) span = { start: before, end: q.end };
    if (!span) continue;
    strangers.push({ ...span, near: null });
    for (let i = span.start; i < span.end; i++) covered.add(i);
    taken.add(q);
  }

  // In una prenotazione «alle dieci, non alle undici» esclude solo il secondo
  // orario. La frase originale resta disponibile per la scelta dell'ora.
  const clocks = findClocks(tokens);
  const excluded = new Set(clocks.filter(c => tokens[c.start - 1]?.norm === 'non').map(c => c.start - 1));
  const text = clocks.length > excluded.size && excluded.size > 0 && keepRecipes.length > 0
    && (/\b(?:prenota|vuole|ritira)\b/u.test(words(tokens)) || (dates.length > 0 && /\b(?:a|per) \p{Lu}/u.test(tokens.map(t => t.raw).join(' '))))
    ? words(tokens.filter((_, i) => !excluded.has(i))) : words(tokens);
  return {
    tokens, text,
    said: tokens.map((t) => t.raw).join(' ').replace(/\s+([,.;:?!])/gu, '$1').trim(),
    dates,
    recipes: keepRecipes, recipeDoubts: recipes.ambiguous.filter(d => !coveredByName(d, keepIngredients)),
    ingredients: keepIngredients, ingredientDoubts: ingredients.ambiguous.filter(d => !coveredByName(d, keepRecipes)),
    suppliers: suppliers.mentions, supplierDoubts: suppliers.ambiguous,
    quantities: quantities.filter((q) => !taken.has(q)),
    strangers: strangers.sort((a, b) => a.start - b.start).map((s) => ({ ...s, said: tokens.slice(s.start, s.end).map((t) => t.raw).join(' ').toLowerCase() })),
    hasHole: tokens.some((t) => t.kind === 'hole'),
    question: tokens.some((t) => t.norm === '?') || /^(?:quant[oaie]|quando|cosa|che|come|dove|quale|quali|c e|ci sono|e arrivat)\b/u.test(text),
  };
}

function overlap(a: { start: number; end: number }, b: { start: number; end: number }) {
  return a.start < b.end && b.start < a.end;
}

// ── Abbinamento quantità ↔ nome ──────────────────────────────────────────────
interface Paired<T extends Ref> { mention: Mention<T>; quantity: Quantity | null; correctedFrom?: number }

/** Solo articoli, preposizioni e «:» fra una quantità e il suo nome. */
function onlyGlue(tokens: Token[], from: number, to: number): boolean {
  for (let i = from; i < to; i++) {
    const t = tokens[i];
    if (t.kind === 'punct' && t.norm === ':') continue;
    if (t.kind === 'word' && /^(?:di|del|dello|della|dei|degli|delle|d|il|lo|la|i|gli|le|l|ne)$/u.test(t.norm)) continue;
    return false;
  }
  return true;
}

function pair<T extends Ref>(clause: Clause, mentions: Mention<T>[]): { pairs: Paired<T>[]; loose: Quantity[] } {
  const free = [...clause.quantities];
  const pairs: Paired<T>[] = mentions.map((mention) => ({ mention, quantity: null }));
  // 1) quantità subito prima del nome: «40 brioche», «10 kg di burro»
  for (const p of pairs) {
    const at = free.findIndex((q) => q.end <= p.mention.start && onlyGlue(clause.tokens, q.end, p.mention.start));
    if (at >= 0) p.quantity = free.splice(at, 1)[0];
  }
  // 2) quantità subito dopo: «burro 10 kg», «brioche: 40»
  for (const p of pairs) {
    if (p.quantity) continue;
    const at = free.findIndex((q) => q.start >= p.mention.end && onlyGlue(clause.tokens, p.mention.end, q.start));
    if (at >= 0) p.quantity = free.splice(at, 1)[0];
  }
  // 2b) un inciso: «la farina, 30 kg, è in casa». Vale solo con UN prodotto e UNA quantità in tutta la frase:
  // in un elenco («la farina, il burro, 30 kg») la virgola non dice a chi va la quantità.
  if (pairs.length === 1 && !pairs[0].quantity && free.length === 1 && clause.quantities.length === 1 && clause.recipes.length + clause.ingredients.length === 1) {
    const [q] = free;
    const between = clause.tokens.slice(pairs[0].mention.end, q.start);
    const commas = between.filter((t) => t.kind === 'punct' && t.norm === ',').length;
    if (q.start >= pairs[0].mention.end && commas === 1 && onlyGlue(between.filter((t) => !(t.kind === 'punct' && t.norm === ',')), 0, between.length - 1)) {
      pairs[0].quantity = free.splice(0, 1)[0];
    }
  }
  // 3) autocorrezione: «15 crostate, anzi 12» → vale 12, e si ricorda il 15
  const fix = clause.tokens.findIndex((t, i) => t.norm === 'anzi' ||
    (t.norm === 'dire' && clause.tokens[i - 1]?.norm === 'volevo') || (t.norm === 'aspetta' && clause.tokens[i - 1]?.norm === 'no'));
  if (fix >= 0) {
    const replacement = free.find((q) => q.start > fix);
    const target = [...pairs].reverse().find((p) => p.quantity && p.mention.start < fix);
    const namedAfter = pairs.some((p) => p.mention.start > fix);
    if (replacement && target && !namedAfter) {
      target.correctedFrom = target.quantity!.amount;
      target.quantity = { ...replacement, unit: replacement.unit ?? target.quantity!.unit, unitHole: replacement.unitHole };
      free.splice(free.indexOf(replacement), 1);
    }
  }
  return { pairs, loose: free };
}

function recipeItem(p: Paired<RecipeRef>): RecipeItem {
  const q = p.quantity;
  let unit: SaidUnit = null;
  if (q?.unitHole) unit = 'hole';
  else if (q?.unit?.kind === 'batch') unit = 'batches';
  else if (q?.unit?.kind === 'portion') unit = 'portions';
  else if (q?.unit?.kind === 'container') unit = 'container';
  else if (q?.unit?.kind === 'stock' && q.unit.unit === 'pz') unit = 'pieces';
  else if (q?.unit?.kind === 'stock') unit = 'container'; // «2 kg di brioche»: non è un'unità di produzione
  return {
    recipeId: p.mention.ref.id, amount: q ? q.amount : null, unit,
    correctedFrom: p.correctedFrom,
    containerLabel: unit === 'container' ? (q?.raw.replace(/^[\d.,\s]+/u, '') || undefined) : undefined,
  };
}

function ingredientItem(p: Paired<IngredientRef>): IngredientItem {
  const q = p.quantity;
  const stock = q?.unit?.kind === 'stock' ? q.unit.unit as UnitOfMeasure : null;
  return {
    ingredientId: p.mention.ref.id, amount: q ? q.amount : null, unit: stock,
    unitHole: q?.unitHole || undefined,
    containerLabel: q?.unit && q.unit.kind !== 'stock' ? q.raw.replace(/^[\d.,\s]+/u, '') : undefined,
    correctedFrom: p.correctedFrom,
  };
}

// ── Banco: contati, scartati, conservati (R4) ────────────────────────────────
const WASTE_VERB = /^(?:butt\w*|scart\w*)$/u;
const KEEP_VERB = /^(?:conserv\w*|teng[oa]|teniamo|tenut[oaie])$/u;
const LEFT_WORDS = /\b(?:rimast\w*|rimang\w*|rimane|restan\w*|resta|avanz\w*|conserv\w*|teng[oa]|teniamo)\b/u;
const pieceLike = (q: Quantity) => !q.unit || (q.unit.kind === 'stock' && q.unit.unit === 'pz');
const COUNTED = /\b(?:(?:ri)?contat[oaie]|conto|contiamo|rimast[oaie]|avanzat[oaie]|restano|rimangono)\b/u;

/** Un totale e una sua parte, in entrambi gli ordini. Non basta scegliere il numero vicino al prodotto. */
function countedAndWasted(clause: Clause) {
  const [first, second] = clause.quantities;
  if (clause.quantities.length !== 2 || !clause.quantities.every(q => pieceLike(q) && !q.unitHole && Number.isInteger(q.amount))) return null;
  const before = words(clause.tokens.slice(0, first.start));
  const between = words(clause.tokens.slice(first.end, second.start));
  const after = words(clause.tokens.slice(second.end));
  const wasteBefore = /\b(?:butt\w*|scart\w*)(?: solo)?(?: le| i| gli)?$/u;
  if (wasteBefore.test(before) && /^(?:di|dei|delle|su)$/u.test(between)) {
    return { counted: second.amount, waste: first.amount };
  }
  if ((COUNTED.test(before) || /\b(?:su|dei|delle)$/u.test(before) || COUNTED.test(between))
      && (wasteBefore.test(between) || /^(?:(?:li|le) )?(?:butto|scarto|buttati|buttate|scartati|scartate)\b/u.test(after))) {
    return { counted: first.amount, waste: second.amount };
  }
  return null;
}

/**
 * «butto 2 brioche e ne conservo 5»: le due quantità di UN prodotto, ciascuna con il suo verbo.
 * Ritorna null se la frase non ha quella forma; `mismatch` se è detto anche il totale e i conti non tornano.
 */
function wasteKeepSplit(clause: Clause): { waste: number; keep: number; counted: number } | { mismatch: string } | null {
  const qs = [...clause.quantities].sort((a, b) => a.start - b.start);
  if (qs.length < 2 || qs.length > 3 || !qs.every(pieceLike)) return null;
  const verbs = clause.tokens.map((x, i) => ({ i, kind: WASTE_VERB.test(x.norm) ? 'waste' as const : KEEP_VERB.test(x.norm) ? 'keep' as const : null }))
    .filter((v): v is { i: number; kind: 'waste' | 'keep' } => v.kind !== null);
  if (!verbs.some((v) => v.kind === 'waste') || !verbs.some((v) => v.kind === 'keep')) return null;
  const got: { waste?: Quantity; keep?: Quantity } = {};
  // Dentro lo stesso inciso (fra virgole, «:» o «e») quantità e verbo vanno insieme: «2 le butto, 5 le tengo».
  let from = 0;
  for (let i = 0; i <= clause.tokens.length; i++) {
    const x = clause.tokens[i];
    if (x && !(x.kind === 'punct' || (x.kind === 'word' && x.norm === 'e'))) continue;
    const inQ = qs.filter((q) => q.start >= from && q.end <= i);
    const inV = verbs.filter((v) => v.i >= from && v.i < i);
    if (inQ.length === 1 && inV.length === 1 && !got[inV[0].kind]) got[inV[0].kind] = inQ[0];
    from = i + 1;
  }
  // Altrimenti il verbo che regge una quantità è l'ultimo detto prima di lei («butto 2 … conservo 5»)…
  for (const q of qs) {
    if (q === got.waste || q === got.keep) continue;
    const before = [...verbs].reverse().find((v) => v.i < q.start);
    if (before && !got[before.kind]) got[before.kind] = q;
  }
  // …oppure il primo detto dopo («2 le butto, 5 le conservo»).
  for (const q of qs) {
    if (q === got.waste || q === got.keep) continue;
    const after = verbs.find((v) => v.i >= q.end && !got[v.kind]);
    if (after) got[after.kind] = q;
  }
  if (!got.waste || !got.keep) return null;
  const total = qs.find((q) => q !== got.waste && q !== got.keep) ?? null;
  const counted = got.waste.amount + got.keep.amount;
  if (total && total.amount !== counted) {
    return { mismatch: `I conti non tornano: ${formatQty(total.amount)} contati, ma ${formatQty(got.waste.amount)} da buttare più ${formatQty(got.keep.amount)} da conservare fa ${formatQty(counted)}. Riscrivimi i numeri.` };
  }
  return { waste: got.waste.amount, keep: got.keep.amount, counted };
}

/**
 * «ho sfornato 92 brioche rispetto alle 100 previste»: 100 è il previsto (le infornate), 92 l'ottenuto.
 * Anche «5 infornate di brioche, uscite 92». Senza una seconda quantità riconoscibile le righe restano come sono.
 */
const PLANNED = /^(?:previst\w*|attes[ei]|pianificat\w*|programmat\w*)$/u;
/** La quantità è il PREVISTO: «invece di 60», «rispetto ai 100», «su 60», «60 previste». */
function markedExpected(clause: Clause, q: Quantity): boolean {
  return clause.tokens.slice(Math.max(0, q.start - 3), q.start).some((x) => /^(?:rispetto|invece|anziche|su|contro)$/u.test(x.norm) || PLANNED.test(x.norm)) ||
    clause.tokens.slice(q.end, q.end + 2).some((x) => PLANNED.test(x.norm));
}

/**
 * «Ne sono uscite 54 invece di 60», senza il prodotto: l'ottenuto e, se segnato, il previsto (stessi segni di
 * `producedItems`). Il prodotto lo riconosce l'azione dal piano di oggi. null = pezzi non riconoscibili.
 */
function outputWithoutProduct(clause: Clause): { obtained: number; expected: number | null } | null {
  // Il riconoscimento dalla sola resa è lecito solo se non è stato nominato
  // alcun prodotto, nemmeno uno assente dal catalogo o scritto male.
  if (clause.tokens.some(t => t.kind === 'word' && !/^(?:io|noi|ho|abbiamo|appena|ne|mi|ci|sono|uscit[aeio]|sfornat[aeio]|prodott[aeio]|fatt[aeio]|pezz[oi]|pz|invece|anziche|di|rispetto|a|ai|alle|su|previst[aeio]|in|totale|oggi|solo|effettiv[aeio])$/u.test(t.norm))) return null;
  const qs = clause.quantities;
  if (qs.length === 0 || qs.length > 2 || !qs.every((q) => pieceLike(q) && !q.unitHole && Number.isInteger(q.amount))) return null;
  if (qs.length === 1) return markedExpected(clause, qs[0]) ? null : { obtained: qs[0].amount, expected: null };
  const expected = markedExpected(clause, qs[1]) ? qs[1] : markedExpected(clause, qs[0]) ? qs[0] : null;
  if (!expected || expected.amount <= 0) return null;
  return { obtained: (expected === qs[0] ? qs[1] : qs[0]).amount, expected: expected.amount };
}

/** Nella risposta a una domanda e in «Correggi» servono entrambe le unità. */
function explicitProduction(quantities: Quantity[], tokens: Token[]) {
  if (quantities.length !== 2 || quantities.some(q => tokens[q.start].negative) || /\b(?:o|oppure|anzi)\b/u.test(words(tokens))) return null;
  const batch = quantities.find(q => q.unit?.kind === 'batch');
  const output = quantities.find(q => q.unit?.kind === 'stock' && q.unit.unit === 'pz');
  if (!batch || !output || batch.amount <= 0 || batch.amount !== Number(batch.amount.toFixed(4)) || !Number.isInteger(output.amount)) return null;
  return { amount: batch.amount, unit: 'batches' as const, obtained: output.amount };
}

/** «3 dosi di brioche, 54 pezzi, anzi 52». La quantità vicina al nome è
 * l'impasto. La correzione senza unità riguarda l'ultimo valore detto.
 * Un'unità esplicita, invece, individua il valore anche a distanza. */
function correctedProduction(clause: Clause, notes: string[]): RecipeItem | Outcome | null {
  const { tokens, quantities, recipes } = clause;
  if (quantities.length < 2 || !quantities.some(q => q.unit?.kind === 'batch')) return null;
  const fixes = tokens.flatMap((t, i) => i >= quantities[0].end && t.kind === 'word' && startsCorrection(tokens, i) ? [i] : []);
  const ambiguous = /\b(?:o|oppure)\b/u.test(clause.text) || quantities.some(q => tokens[q.start].negative);
  if (!fixes.length && !ambiguous) return null;
  if (!recipes.length || !recipes.every(r => r.ref.id === recipes[0].ref.id) || clause.recipeDoubts.length ||
      clause.ingredients.length || clause.strangers.length) {
    return explain('Quale sfornata vuoi correggere? Scrivi il prodotto, le dosi e i pezzi ottenuti per una ricetta alla volta.');
  }
  const recipe = recipes[0].ref;
  const ask = (): Outcome => ({
    type: 'ask', notes, question: `Quante dosi di ${recipe.name} hai usato e quanti pezzi hai ottenuto? Scrivi entrambi i valori con le unità.`,
    pending: { field: 'production_quantities', frame: { kind: 'produced', items: [{ recipeId: recipe.id, amount: null, unit: 'batches' }] } },
  });
  if (ambiguous || clause.hasHole || fixes.length !== 1) return ask();
  const [fix] = fixes;
  const replacement = quantities.find(q => q.start > fix);
  if (!replacement) return ask();
  const original = quantities.filter(q => q !== replacement);
  const actual = original.filter(q => !markedExpected(clause, q));
  const batch = actual.find(q => q.unit?.kind === 'batch');
  const pieces = actual.find(pieceLike);
  if (!batch || actual.length !== (pieces ? 2 : 1) || (pieces && !Number.isInteger(pieces.amount))) return ask();
  const last = original.filter(q => q.end <= fix).at(-1);
  const target = !replacement.unit ? last : replacement.unit.kind === 'batch' ? batch : pieceLike(replacement) ? pieces : null;
  if (!target || target.end > fix || (target !== batch && target !== pieces)) return ask();
  // «54 brioche con 3 dosi, anzi 52» può riferirsi anche alle brioche.
  if (target === batch && pieces && pieces.end <= fix && !replacement.unit && Number.isInteger(replacement.amount)) return ask();
  const doses = target === batch ? replacement.amount : batch.amount;
  const obtained = target === pieces ? replacement.amount : pieces?.amount;
  if (doses <= 0 || doses !== Number(doses.toFixed(4)) || (obtained != null && !Number.isInteger(obtained))) return ask();
  const unit = target === batch ? (doses === 1 ? 'dose' : 'dosi') : (obtained === 1 ? 'pezzo' : 'pezzi');
  notes.push(`Uso ${answerQty(replacement.amount)} ${unit} al posto di ${answerQty(target.amount)}.`);
  return {
    recipeId: recipe.id, amount: doses, unit: 'batches', obtained,
    correctedFrom: target === batch ? target.amount : undefined,
  };
}

function producedItems(clause: Clause, rec: { pairs: Paired<RecipeRef>[]; loose: Quantity[] }, items: RecipeItem[]): RecipeItem[] {
  // «Brioche, 3 dosi e 54 pezzi» e «3 dosi di brioche, uscite 54 brioche»
  // descrivono una sola sfornata. Le due quantità possono essere entrambe
  // staccate dal nome o accanto a due occorrenze della stessa ricetta.
  if (items.length && items.every(i => i.recipeId === items[0].recipeId) && clause.quantities.length >= 2
      && !clause.ingredients.length && !clause.recipeDoubts.length && !clause.strangers.length) {
    const actual = clause.quantities.filter(q => !markedExpected(clause, q));
    const batch = actual.find(q => q.unit?.kind === 'batch');
    const pieces = actual.find(q => pieceLike(q) && !q.unitHole && Number.isInteger(q.amount));
    const output = /\b(?:uscit[ie]|ottenut[ie]|ricavat[ie])\b/u.test(clause.text);
    if (actual.length === 2 && batch && pieces && (output || (items.length === 1 && (pieces.unit || rec.pairs[0].quantity === pieces)))) {
      return [{ ...items[0], amount: batch.amount, unit: 'batches', obtained: pieces.amount }];
    }
  }
  const own = rec.pairs[0]?.quantity ?? null;
  if (items.length !== 1 || rec.loose.length !== 1 || !own) return items;
  const other = rec.loose[0];
  const isBatch = (q: Quantity) => q.unit?.kind === 'batch';
  if (isBatch(own) !== isBatch(other)) {
    const batch = isBatch(own) ? own : other;
    const out = batch === own ? other : own;
    if (!pieceLike(out) || !Number.isInteger(out.amount)) return items;
    return [{ ...items[0], amount: batch.amount, unit: 'batches', obtained: out.amount }];
  }
  if (!pieceLike(own) || !pieceLike(other)) return items;
  const marked = (q: Quantity) => markedExpected(clause, q);
  const expected = marked(other) ? other : marked(own) ? own : null;
  if (!expected) return items;
  const obtained = expected === own ? other : own;
  return [{ ...items[0], amount: expected.amount, unit: expected.unit || obtained.unit ? 'pieces' : items[0].unit, obtained: obtained.amount }];
}

// ── Rifiuti: impostazioni e fornitori ────────────────────────────────────────
const CHANGE = String.raw`(?:crea\w*|aggiung\w*|inserisc\w*|registr\w*|nuov[oaie]|mett\w*|modific\w*|cambi\w*|aggiorn\w*|elimin\w*|cancell\w*|disattiv\w*|attiv\w*|rinomin\w*|impost\w*|alz\w*|abbass\w*|port\w*|togli\w*|rimuov\w*|invit\w*|collega\w*|scollega\w*|gener\w*|ruot\w*|resett\w*|salv\w*|configur\w*|dai|dare)`;
const SUPPLIER_WRITE = new RegExp(String.raw`\b${CHANGE}\b.*\bfornitor[ei]\b|\bfornitor[ei]\b.*\b${CHANGE}\b`, 'u');
const SETTINGS_TOPIC = String.raw`(?:impostazion\w*|soglia|soglie|scorta minima|scorte minime|minimo|ruol[oi]|permess[oi]|utent[ei]|collaborator\w*|password|credenzial\w*|pos|cassa fiscale|registratore|notifich\w*|integrazion\w*|webhook|partita iva|ragione sociale|profilo fiscale|chiav[ei]|listino|listini|whatsapp|settimana tipo|modello ricorrente|nome della pasticceria|dati dell organizzazione)`;
const SETTINGS_WRITE = new RegExp(String.raw`\b${CHANGE}\b.*\b${SETTINGS_TOPIC}\b|\b${SETTINGS_TOPIC}\b.*\b${CHANGE}\b`, 'u');

function forbidden(clause: Clause): Outcome | null {
  const t = clause.text;
  if (SUPPLIER_WRITE.test(t)) return { type: 'forbidden', rule: 'suppliers', said: clause.said };
  if (SETTINGS_WRITE.test(t)) {
    // Applicare la settimana tipo ESISTENTE è un'operazione quotidiana, cambiarla no.
    if (/\bsettimana tipo\b/u.test(t) && /\bapplic\w*\b/u.test(t) && !/\b(?:modific|cambi|salv|aggiorn|aggiung|togli)\w*\b/u.test(t)) return null;
    return { type: 'forbidden', rule: 'settings', said: clause.said };
  }
  // Storico, esportazioni in blocco di dati personali, accesso libero ai dati: rifiutati per chiunque (guide.ts).
  const refused = refusalFor(t);
  if (refused) return { type: 'forbidden', rule: refused, said: clause.said };
  return null;
}

// ── Vendite: chiedere non è registrare ───────────────────────────────────────
const SALES_WORDS = /\b(?:vendut[oaie]|vendite|vendita|vendiamo|si vende|incass\w*|scontrin\w*)\b/u;
const SALES_ASKING = /\b(?:quant[oaie]|mostra\w*|fammi vedere|dimmi|vedere|elenco|lista|cerca\w*|trova\w*|qual[ei]|com e andat\w*|piu vendut\w*|di piu)\b/u;
/** Una domanda o una richiesta di vedere le vendite. «Ho venduto 5 brioche» (prodotto + quantità, senza domanda) non lo è. */
function asksSales(clause: Clause): boolean {
  if (!SALES_WORDS.test(clause.text)) return false;
  return clause.question || SALES_ASKING.test(clause.text) || !(clause.recipes.length > 0 && clause.quantities.length > 0);
}

// R5 — domande su spesa e costi: anche al passato («il mese scorso») restano letture.
const SPEND_WORDS = /\b(?:spes[oae]|spendiamo|spendo|acquisti)\b/u;
const COST_WORDS = /\b(?:cost[oi]|costa|costano)\b/u;
const ASKING = /\b(?:perche|come mai|quant[oaie]|cambiat\w*|aumentat\w*|salit\w*|sces\w*|diminuit\w*|dimmi|mostra\w*|fammi vedere)\b/u;
/** «IVA di novembre?», «riepilogo IVA», «IVA sugli acquisti del mese scorso» (108): il riepilogo IVA di un mese. */
function asksVatMonth(clause: Clause): boolean {
  const t = clause.text;
  return clause.recipes.length === 0 && clause.ingredients.length === 0 && /\biva\b/u.test(t) && !/\bregime\b|\bforfettari\w*\b|\baliquot\w*\b/u.test(t) &&
    !/\b(?:fattura|ddt|bolla|documento|scontrino)\b/u.test(t) &&
    (/\b(?:riepilogo|riassunto|situazione|stima|totale|quanta|quant e|com e|come va|a credito|a debito|mese|mesi)\b/u.test(t) ||
      /\biva (?:di|del|dello|della|a|in|su|sugli|sulle|degli|delle|per)\b/u.test(t) || /^(?:l )?iva$/u.test(t) ||
      /\b(?:gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre)\b/u.test(t));
}

function asksInsight(clause: Clause): boolean {
  const t = clause.text;
  if (clause.ingredients.length > 0) return false;
  // «IVA del mese scorso», «IVA di ottobre» (108): il passato è il periodo del riepilogo, non un racconto.
  if (asksVatMonth(clause)) return true;
  return (SPEND_WORDS.test(t) && clause.recipes.length === 0 && !/\blista\b/u.test(t)) || (COST_WORDS.test(t) && (clause.question || ASKING.test(t)));
}

// ── Copertura: quali ricette coprono le giacenze, che cosa manca per farne una ──
// Sono CONSULTAZIONI (azione `production.coverage`): mai un quadro, mai una proposta.
const MAKE = String.raw`(?:fare|produrre|preparare|sfornare|infornare|cucinare|realizzare)`;
const CAN = String.raw`(?:posso|possiamo|potrei|potremmo|riesco a|riusciamo a|si puo|si possono|si riesce a|ce la faccio a|ce la facciamo a)`;
const CAN_MAKE = new RegExp(String.raw`\b${CAN} (?:(?:ancora|gia|oggi|adesso|ora|subito|domani) )?${MAKE}\b`, 'u');
/** «fare» da solo è troppo generico («cosa posso fare?» chiede che cosa sa fare il canale). */
const PRODUCE_VERB = /\b(?:produrre|sfornare|infornare|cucinare)\b/u;
const ENOUGH = /\b(?:bast\w+|abbastanza|sufficient\w*|a sufficienza|ce la faccio|ce la facciamo)\b/u;
const EXCLUDE_EXPIRED = /\bsenza (?:usare|utilizzare|contare|includere|considerare) (?:i )?lotti scaduti\b/iu;
const ON_HAND = /\b(?:ingredient\w*|scort\w*|giacenz\w*|magazzino|dispensa|materie prime|(?:quello|quel|cio) che (?:ho|abbiamo|c e|mi resta|mi rimane|ci resta|ci rimane|resta|rimane))\b/u;
const MISSING_FOR = /\b(?:cosa|cos|che|quali ingredienti|quanto) (?:e che )?(?:mi |ci )?(?:manca|mancano|serve|servono|occorre|occorrono) (?:ancora )?per\b/u;
const NEEDS = /\b(?:serv\w+|occorr\w+|ci vuole|ci vogliono|manc\w+)\b/u;
const NOT_COVERAGE = /\b(?:ordin\w*|riordin\w*|prenot\w*|vendut\w*|vendit\w*|cost[oi]|costa\w*|lista|document\w*|fattur\w*|ddt|banco|sfornat\w*)\b/u;

/** 'all' = tutte le ricette attive; 'recipes' = le ricette nominate; 'which' = manca la ricetta; 'plan' = è il fabbisogno di un piano. */
function asksCoverage(clause: Clause): 'all' | 'recipes' | 'which' | 'plan' | null {
  const t = clause.text;
  if (NOT_COVERAGE.test(t)) return null;
  const named = clause.recipes.length + clause.recipeDoubts.length > 0;
  const planned = /\b(?:piano|fabbisogno)\b/u.test(t);
  if (named) {
    if (planned) return null;
    // «bastano le brioche per domani?» parla dei pezzi al banco, non degli ingredienti: serve un riferimento alle scorte.
    if (ENOUGH.test(t) && (ON_HAND.test(t) || clause.ingredients.length > 0 || clause.ingredientDoubts.length > 0 || CAN_MAKE.test(t))) return 'recipes';
    if (MISSING_FOR.test(t)) return 'recipes';
    if (clause.ingredients.length > 0 && NEEDS.test(t) && (clause.question || /\bquant[oaie]\b/u.test(t))) return 'recipes';
    // «posso fare 3 infornate di brioche?» chiede; «domani possiamo fare 40 brioche» (senza domanda) pianifica.
    if (CAN_MAKE.test(t) && (clause.question || !(clause.dates.some((d) => !d.past) && clause.quantities.length > 0))) return 'recipes';
    return null;
  }
  if (clause.ingredients.length > 0 || clause.ingredientDoubts.length > 0) return null;
  if (CAN_MAKE.test(t) && (/\b(?:ricett\w*|dolci|prodotti)\b/u.test(t) || ON_HAND.test(t) || PRODUCE_VERB.test(t))) return 'all';
  if (/\bricett\w*\b/u.test(t) && ON_HAND.test(t) && (clause.question || ENOUGH.test(t) || /\b(?:fattibil\w*|possibil\w*|copert\w*|disponibil\w*|pronte)\b/u.test(t))) return 'all';
  // «mi bastano gli ingredienti?» senza dire per che cosa: per un piano o un giorno è il fabbisogno, altrimenti si chiede la ricetta.
  if (ENOUGH.test(t) && ON_HAND.test(t)) return planned || clause.dates.some((d) => !d.past) ? 'plan' : 'which';
  return null;
}

// ── Consultazioni trasversali (handlers/lookup.ts) ───────────────────────────
// Ricette, fornitore e prezzo di un ingrediente, movimenti del periodo, margini. Tutte letture.
const USED = /\b(?:usat[oaie]|consumat[oaie]|utilizzat[oaie]|impiegat[oaie]|consum[oi])\b/u;
const WASTED = /\b(?:buttat[oaie]|scartat[oaie]|sprecat[oaie]|scart[oi]|sprec[oh]i?)\b/u;
const MOVES = /\b(?:moviment[oi]|storico|entrate e uscite|uscite e entrate)\b/u;
const WHAT = /\b(?:quant[oaie]|cosa|che cosa|quali|qual e|elenco|lista|ultim[ie]|totale)\b/u;
const SHOW = /\b(?:mostra\w*|fammi vedere|dimmi|vedere|dammi)\b/u;
const WENT = /\bcom e andat\w*\b/u;
/** «com'è andata la settimana?»: le vendite del periodo. La produzione e gli ordini non hanno un riepilogo per periodo. */
const asksWent = (clause: Clause) => WENT.test(clause.text) && !/\b(?:produzione|piano|consegn\w*|ordin\w*)\b/u.test(clause.text);
/** Una domanda sui movimenti registrati. Con una quantità accanto a un verbo al presente è una registrazione, non una domanda. */
function asksMovements(clause: Clause): 'usage' | 'waste' | 'all' | null {
  const t = clause.text;
  if (clause.recipes.length + clause.recipeDoubts.length > 0) return null;
  if (/\b(?:esport\w*|csv|excel|stampa\w*|elimin\w*|cancell\w*|lott[oi])\b/u.test(t)) return null;
  const asking = clause.question || WHAT.test(t);
  if (asking && USED.test(t)) return 'usage';
  if (asking && WASTED.test(t)) return 'waste';
  if (MOVES.test(t) && (asking || SHOW.test(t) || MOVES_ASKED.test(t) || /\bcontrolla (?:i )?movimenti\b/u.test(t)) && (clause.ingredients.length > 0 || /\b(?:magazzino|moviment[oi])\b/u.test(t))) return 'all';
  return null;
}

// «60 dosi di brioche» è una quantità, non «le dosi della brioche» (dal vivo, 11/12).
const RECIPE_CARD = /\b(?:cosa c e (?:dentro|in|nel|nello|nella|nei|nelle|negli|nell)|cosa ci va|cosa contien\w*|(?:che|quali) ingredienti (?:ha|hanno|ci sono|ci vanno|usa|usiamo|contien\w*)|ingredienti (?:di|del|dello|della|dei|degli|delle|dell|per)|ricetta (?:di|del|dello|della|dei|degli|delle|dell|per)|com e fatt[oaie]|come sono fatt[ie]|composizione|(?<!(?:\d|\b(?:una|un|due|tre|quattro|cinque|sei|sette|otto|nove|dieci|undici|dodici|quindici|venti|trenta|quaranta|cinquanta|sessanta|settanta|ottanta|novanta|cento)) )dosi (?:di|del|dello|della|dei|degli|delle|dell|per)|quante porzioni|quanti pezzi (?:fa|escono|vengono|da)|scheda (?:di|del|dello|della|dei|degli|delle|dell))\b/u;
const RECIPE_LIST = /\b(?:che|quali|quante|elenco|lista|tutte le) (?:delle |le )?ricette\b/u;
const MARGIN = /\b(?:margin\w*|guadagn\w*|ricaric\w*|quanto (?:mi |ci )?rend\w*|a quanto (?:la |lo |le |li |il |i |l )?vend\w*|prezzo di vendita|prezzi di vendita|piu redditizi\w*|rend\w+ di piu)\b/u;
const COST_RANK = /\b(?:ricett\w*|prodott\w*|dolci)\b.*\b(?:cost\w+ di piu|piu car[ei]|piu costos[ei])\b|\b(?:piu car[ei]|piu costos[ei]|cost\w+ di piu)\b.*\b(?:ricett\w*|prodott\w*|dolci)\b/u;
const SUPPLIED_BY = /\b(?:fornitor[ei]|fornisc\w*|da chi|chi (?:me |ce |mi |ci )?(?:lo |la |li |le |l )?(?:porta|vende|fornisce|consegna)|dove (?:lo |la |li |le )?(?:compr\w*|prend\w*|acquist\w*))\b/u;
const PRICE_OF = /\b(?:prezzo|prezzi|quanto (?:lo |la |li |le )?(?:pago|paghiamo|pagavo)|quanto cost\w+|quanto vien\w+|quanto vengon\w+|a quanto)\b/u;
const NOT_INFO = /\b(?:ordin\w*|riordin\w*|prepar\w*|arrivat\w*|consegnat\w*|ricevut\w*|scaricat\w*|contat\w*|butt\w*|scart\w*)\b/u;
/** Un prezzo da applicare o cambiare è un'altra richiesta (fattura in archivio, oppure il sito). */
const PRICE_CHANGE = /\b(?:fattur\w*|document\w*|ddt|boll[ae]|applic\w*|aggiorn\w*|cambi\w*|modific\w*|impost\w*|mett\w*|alz\w*|abbass\w*)\b/u;
/** «chi me lo fornisce?», «la compro da…»: il pronome riprende l'ingrediente della domanda prima. */
const CLITIC = /\b(?:me|ce|mi|ci|te|ve) (?:lo|la|li|le)\b|\b(?:lo|la|li|le|l) (?:fornisce|forniscono|porta|portano|vende|vendono|consegna|consegnano|compro|compriamo|prendo|prendiamo|pago|paghiamo|paghi)\b/u;
const MOVES_ASKED = /^(?:i |gli )?(?:ultim[ie] )?(?:moviment[oi]|storico)\b/u;
const MUST_MAKE = /\b(?:devo|dobbiamo|c e da|ci sono da|bisogna|tocca|resta da|restano da) (?:ancora )?(?:produrre|fare|preparare|sfornare|infornare)\b/u;
const RAN_OUT = /\b(?:finit[oaie]|esaurit[oaie]|terminat[oaie]|finend\w*|in esaurimento|a zero)\b/u;
const STORE_STATE = /\b(?:com e mess[oa]|come sta|come siamo messi (?:con|a)|situazione (?:del|di|delle)) (?:il |con il |a |le )?(?:magazzino|scorte)\b/u;

// ── Frasi che non sono operazioni ────────────────────────────────────────────
function notAnOperation(clause: Clause): Outcome | null {
  const t = clause.text;
  // «che ricette potrei fare?», «non so se mi bastano gli ingredienti per la crostata»: sono domande sul
  // magazzino di adesso, non ipotesi né negazioni di un comando. Il passato resta un racconto.
  if (asksCoverage(clause) && !clause.dates.some((d) => d.past)) return null;
  // «quanta farina ho usato ieri?», «com'è andata la settimana scorsa?»: il passato qui è il periodo della domanda.
  if (asksMovements(clause) || asksWent(clause)) return null;
  if (/^se\b/u.test(t) || /\b(?:forse|magari|potremmo|potrei|pensavo|penserei|chissa|eventualmente|nel caso|dovessimo|sto pensando|stavo pensando)\b/u.test(t)) {
    return { type: 'ignored', reason: 'hypothesis', said: clause.said };
  }
  if (/\b(?:ricordami|ricordati|ricorda di|promemoria)\b/u.test(t) || (/\b(?:prendi|compra|passa a prendere)\b/u.test(t) && /\b(?:tornando|passando|quando torni|rientrando|venendo|per casa)\b/u.test(t))) {
    return { type: 'ignored', reason: 'reminder', said: clause.said };
  }
  // Il passato è un racconto, tranne quando si chiede delle vendite: «quanto abbiamo venduto ieri?» è una lettura.
  if (clause.dates.some((d) => d.past) && !asksSales(clause) && !asksInsight(clause)) {
    // «chi era di turno ieri?», «cosa abbiamo sfornato ieri?»: una DOMANDA sul passato riceve la guida (dove sul sito, o che il dato non c'è).
    if (clause.question && guideFor(t, 'early')) return null;
    return { type: 'ignored', reason: 'history', said: clause.said };
  }
  if (/\bnon\b/u.test(t) && !clause.question) return { type: 'ignored', reason: 'negated', said: clause.said };
  // «ho già ordinato», «ho inviato l'ordine»: è un racconto, non un comando.
  // «cosa ho ordinato a Molino?» è una domanda, non un racconto.
  // «prenota 2 crostate a nome Rossi, ha già pagato»: il pagamento è un dettaglio della prenotazione, che resta da fare.
  if (!clause.question && !/\b(?:prenot\w*|a nome)\b/u.test(t) && /\b(?:ho|abbiamo|avevo|avevamo|ha|hanno)\s+(?:gia\s+)?(?:ordinato|inviato|mandato|spedito|archiviato|pagato)\b/u.test(t)) {
    return { type: 'ignored', reason: 'statement', said: clause.said };
  }
  return null;
}

function doubt<T extends Ref>(doubts: Ambiguity<T>[], kind: 'recipe' | 'ingredient' | 'supplier', frameFor: (ref: T) => Frame | null): Outcome | null {
  const [first] = doubts;
  if (!first) return null;
  const options = first.candidates.slice(0, 3).map((ref) => ({ ref, frame: frameFor(ref) })).filter((o) => o.frame) as { ref: T; frame: Frame }[];
  if (options.length < 2) return null;
  const more = first.candidates.length > 3 ? ' Se è un altro, scrivimi il nome completo.' : '';
  return {
    type: 'choice', notes: [],
    question: `«${first.said}»: ${kind === 'supplier' ? 'quale fornitore' : kind === 'recipe' ? 'quale prodotto' : 'quale ingrediente'} intendi?${more}`,
    options: options.map((o) => ({ label: o.ref.name.slice(0, 20), frame: o.frame })),
  };
}

function qualifierQuestion(clause: Clause): Outcome | null {
  const odd = [...clause.recipes, ...clause.ingredients].find((m) => m.qualifier);
  if (!odd) return null;
  return {
    type: 'unknown', explained: true,
    said: `Hai scritto «${odd.ref.name.toLowerCase()} ${odd.qualifier}», ma nel gestionale trovo solo «${odd.ref.name}». Non lo sostituisco da solo: se intendi quello, riscrivi il messaggio senza «${odd.qualifier}»; se è un prodotto diverso va prima creato dal sito.`,
  };
}

function customerName(clause: Clause): string | null {
  const tokens = clause.tokens;
  const used = spans([...clause.dates, ...clause.recipes, ...clause.quantities, ...findClocks(tokens)]);
  const proper = (at: number) => tokens[at]?.kind === 'word' && !used.has(at)
    && /^\p{Lu}/u.test(tokens[at].raw)
    && !/^(?:per|alle|prenota\w*|ritir\w*|cliente|nome|viene|vuole|segna\w*|non|anzi|scusa|prima|volevo|corregg[oi])$/u.test(tokens[at].norm);
  for (let i = 0; i < tokens.length; i++) {
    const lead = tokens[i].norm;
    const start =
      (lead === 'nome' && tokens[i - 1]?.norm === 'a') ? i + 1
        : /^(?:signor|signora|sig|sigra|cliente)$/u.test(lead) ? i + 1
          : ((lead === 'per' || lead === 'a') && proper(i + 1)) ? i + 1
            : -1;
    if (start < 0) continue;
    const parts: string[] = [];
    for (let j = start; j < tokens.length && parts.length < 3; j++) {
      const t = tokens[j];
      if (!proper(j)) break;
      parts.push(t.raw);
    }
    if (parts.length > 0) return parts.join(' ');
  }
  // «Luca Prova prenota ...» e «domani Luca Prova viene a prendere ...».
  const verb = tokens.findIndex(x => /^(?:prenota|ritira|viene|vuole)$/u.test(x.norm));
  if (verb > 0) {
    let start = verb;
    while (start > 0 && verb - start < 3 && proper(start - 1)) start--;
    if (start < verb) return tokens.slice(start, verb).map(t => t.raw).join(' ');
  }
  return null;
}

function timeOf(clause: Clause): string | null {
  const clocks = findClocks(clause.tokens);
  if (clocks.length === 0) return null;
  const positive = clocks.filter(c => !/^(?:non|anziche)$/u.test(clause.tokens[c.start - 1]?.norm ?? ''));
  if (!positive.length) return 'ambiguous';
  // «Alle 11, anzi 10» lascia incerto se correggere l'orario o i pezzi.
  // Una quantità prima di «anzi» invece si può correggere senza ambiguità.
  const last = clocks[clocks.length - 1];
  if (/^(?:anzi|scusa|corregg[oi]|volevo dire|o|oppure)\b/u.test(words(clause.tokens.slice(last.end)))
      && clause.quantities.some(q => q.start >= last.end && !q.unit)) return 'ambiguous';
  let chosen = positive[0];
  for (const later of positive.slice(1)) {
    const gap = words(clause.tokens.slice(chosen.end, later.start));
    if (chosen.time !== later.time && !/\b(?:anzi|corregg[oi]|scusa|no|volevo dire|invece|rettifico)\b/u.test(gap)) return 'ambiguous';
    chosen = later;
  }
  return chosen.time ?? 'ambiguous';
}

/**
 * Fin dove guardare i ritiri: «entro le 9», «fino alle 9:30» (compreso), «prima delle 9» (escluso); «mattina» =
 * fino a mezzogiorno compreso (la risposta lo dice); niente = tutto il giorno.
 */
function pickupCutoff(clause: Clause) {
  const raw = clause.tokens.map((x) => x.raw.toLowerCase()).join(' ').replace(/ ([:.]) /gu, '$1');
  const m = /\b(entro|fino a|fino alle|prima delle|prima di)\s+(?:le\s+|alle\s+)?(\d{1,2})(?:[:.](\d{2}))?\b/u.exec(raw);
  if (m) {
    const hour = Number(m[2]);
    const minute = Number(m[3] ?? 0);
    if (hour >= 24 || minute >= 60) return 'invalid';
    return { time: String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0'), exclusive: m[1].startsWith('prima') };
  }
  return /\bmattin\w*\b/u.test(clause.text) ? { time: '12:00', exclusive: false } : null;
}

function pickupList(clause: Clause, date: string): Outcome {
  const cutoff = pickupCutoff(clause);
  if (cutoff === 'invalid') return explain('Quale orario devo usare per i ritiri? Scrivi ad esempio «entro le 11:30».');
  return read('bookings.query', { date, ...(cutoff ? { cutoff } : {}) });
}

// La copertura usa un limite inclusivo al minuto.
function untilOf(clause: Clause): string | null {
  const cutoff = pickupCutoff(clause);
  if (!cutoff || cutoff === 'invalid') return null;
  if (!cutoff.exclusive) return cutoff.time;
  const [hour, minute] = cutoff.time.split(':').map(Number);
  const at = Math.max(0, hour * 60 + minute - 1);
  return String(Math.floor(at / 60)).padStart(2, '0') + ':' + String(at % 60).padStart(2, '0');
}

// ── «Riesco a consegnare le brioche per le 7:30?»: il forno a ritroso dal ritiro (punto 5, sola lettura) ──
// Un'ora precisa («per le», «entro le», «alle») più una domanda di tempo («riesco a», «faccio in tempo», «sono
// pronte») su consegnare, essere pronte, sfornare o fare: è la domanda sul FORNO. La risposta dice comunque gli
// ingredienti, su una riga a parte. Senza ora resta la simulazione («Per domani riesco a fare 60 brioche?»).
const ON_TIME = new RegExp(String.raw`\b(?:${CAN}|faccio in tempo|facciamo in tempo|arrivo in tempo|arriviamo in tempo|(?:sono|saranno|siamo|saremo) pront\w*)\b`, 'u');
const OVEN_VERB = /\b(?:consegn\w*|pront[aeio]|sforn\w*|inforn\w*|cuoc\w*|fare|produrre|preparare)\b/u;
const NOT_OVEN = /\b(?:prenot\w*|ordin\w*|fornitor\w*|ddt|fattur\w*|document\w*|ricevim\w*)\b/u;

const OVEN_SEQUENCE = /\b(?:forno|inforn\w*|sforn\w*|cuoc\w*|giro)\b.*\bprima\b.+\bpoi\b/u;
const TIME_QUESTION = /\b(?:a che ora|quando|quanto tempo|quanto ci (?:metto|vuole)|calcol\w* (?:il |i )?temp\w*|orari del forno|conto dei tempi|chi va prima|che giro|precedenza|scambio il giro)\b/u;

function ovenAsk(clause: Clause, future: DateMention | null, defaultDay: string | null = null): Outcome | null {
  const t = clause.text;
  const asksTime = (TIME_QUESTION.test(t) && /\b(?:forno|inforn\w*|sforn\w*|cuoc\w*|iniziar\w*|inizio|partire|pront\w*)\b/u.test(t))
    || (/\bsimula(?:mi|re)?\b/u.test(t) && findClocks(clause.tokens).length > 0);
  if (!asksTime && (!ON_TIME.test(t) || !OVEN_VERB.test(t) || NOT_OVEN.test(t))) return null;
  const clocks = findClocks(clause.tokens);
  const deadline = clocks.at(-1);
  if (!deadline?.time) return asksTime
    ? explain('Per il calcolo del forno scrivi una ricetta alla volta, i pezzi e l’ora di consegna.')
    : null;
  if (clocks.length > 1 && !/\b(?:anzi|non piu|ma alle|invece|correggo|fino alle|dalle)\b/u.test(t) && clause.recipes.length < 2) {
    return explain('Quale orario devo usare per la consegna?');
  }
  const ids = [...new Set(clause.recipes.map((r) => r.ref.id))];
  if (ids.length > 1) return explain(`Il forno lo calcolo per una ricetta alla volta: chiedimi ad esempio «Riesco a consegnare le ${clause.recipes[0].ref.name.toLowerCase()} per le ${deadline.time.replace(/^0(?=\d)/u, '')}?».`);
  if (ids.length === 0 && clause.recipeDoubts.length > 0) {
    return explain(`Quale ricetta? ${clause.recipeDoubts[0].candidates.slice(0, 3).map((c) => `«${c.name}»`).join(', ')}: riscrivimi la domanda con il nome giusto.`);
  }
  // I numeri dell'ora non sono pezzi: la quantità è il primo numero fuori dall'ora, in pezzi o in dosi.
  const counted = clause.quantities.filter(q => !clocks.some(clock => overlap(clock, q)));
  const said = counted.find((q) => !q.unit || (q.unit.kind === 'stock' && q.unit.unit === 'pz') || q.unit.kind === 'batch') ?? null;
  const integer = said && Number.isInteger(said.amount) && said.amount > 0 ? said : null;
  return read('production.oven_check', {
    recipeId: ids[0] ?? null,
    date: future?.iso ?? defaultDay,
    time: deadline.time,
    pieces: integer && integer.unit?.kind !== 'batch' ? integer.amount : null,
    batches: said?.unit?.kind === 'batch' && said.amount > 0 ? said.amount : null,
  });
}

/** A nome di chi è la prenotazione: «a nome…», «la prenotazione di…», oppure i nomi propri della frase. */
function bookingWho(clause: Clause): string | null {
  const named = customerName(clause);
  if (named) return named;
  const tokens = clause.tokens;
  const stop = /^(?:e|ha|hanno|per|pronta|pronto|ritirato|ritirata|annulla|annullata|conferma|confermata|oggi|domani|la|il|di|del|della)$/u;
  const at = tokens.findIndex((x, i) => /^prenotazion/u.test(x.norm) && /^(?:di|del|della|dei)$/u.test(tokens[i + 1]?.norm ?? ''));
  if (at >= 0) {
    const parts: string[] = [];
    for (const x of tokens.slice(at + 2)) {
      if (x.kind !== 'word' || stop.test(x.norm) || parts.length >= 3) break;
      parts.push(x.raw);
    }
    if (parts.length > 0) return parts.join(' ');
  }
  // Nomi propri: la sequenza più lunga di parole con la maiuscola (escluso un verbo a inizio frase).
  let best: string[] = [];
  let run: string[] = [];
  tokens.forEach((x, i) => {
    const proper = x.kind === 'word' && /^\p{Lu}/u.test(x.raw) && !(i === 0 && stop.test(x.norm));
    if (proper) { run.push(x.raw); if (run.length >= best.length) best = [...run]; } else run = [];
  });
  return best.length > 0 ? best.slice(0, 3).join(' ') : null;
}

const read = (actionId: string, payload: Record<string, unknown> = {}): Outcome => ({ type: 'read', draft: { actionId, payload } });
const explain = (said: string): Outcome => ({ type: 'unknown', explained: true, said });
const COVERAGE = 'production.coverage';
/** Una domanda in chiaro, senza proposta: la risposta breve che segue completa `topic`. */
const askFor = (said: string, topic: Draft): Outcome => ({ type: 'unknown', explained: true, said, topic });

/** «quale ricetta intendi?» per una consultazione: testo, non pulsanti — una lettura non apre proposte. */
function whichRecipe(doubts: Ambiguity<RecipeRef>[], actionId: string = COVERAGE): Outcome {
  const [first] = doubts;
  const names = first.candidates.slice(0, 4).map((c) => `«${c.name}»`);
  return askFor(
    `«${first.said}»: quale ricetta intendi? Trovo ${names.join(', ')}${first.candidates.length > 4 ? ' e altre' : ''}. Riscrivimi il nome completo.`,
    { actionId, payload: {} },
  );
}

/** Simulazione del piano di un giorno: ogni ricetta nominata con la sua quantità, niente dubbi da sciogliere prima. */
function checkFrame(clause: Clause, rec: { pairs: Paired<RecipeRef>[]; loose: Quantity[] }, date: string, ctx: InterpretContext): Outcome[] | null {
  if (clause.recipeDoubts.length > 0 || clause.ingredients.length > 0 || clause.ingredientDoubts.length > 0) return null;
  const pairs = [...rec.pairs];
  if (pairs.length === 1 && !pairs[0].quantity && rec.loose.length === 1) pairs[0] = { ...pairs[0], quantity: rec.loose[0] };
  if (pairs.length === 0 || pairs.length > 5 || pairs.some((p) => !p.quantity)) return null;
  return [buildFrame({ kind: 'check', date, items: pairs.map(recipeItem) }, ctx.catalog, [])];
}

/** La lettura di copertura per le ricette nominate, con le dosi dette (una, se non dette). */
function coverageRead(clause: Clause, rec: { pairs: Paired<RecipeRef>[]; loose: Quantity[] }): Outcome[] {
  const out: Outcome[] = [];
  const items: { recipeId: string; batches: number; pieces?: number; piecesPerBatch?: number }[] = [];
  const pairs = rec.pairs.filter((p, i, all) => all.findIndex((x) => x.mention.ref.id === p.mention.ref.id) === i);
  // «mi bastano gli ingredienti per la crostata per 3 infornate?»: la quantità sciolta vale per l'unica ricetta nominata.
  if (pairs.length === 1 && !pairs[0].quantity && rec.loose.length === 1) pairs[0] = { ...pairs[0], quantity: rec.loose[0] };
  for (const p of pairs.slice(0, 5)) {
    const ref = p.mention.ref;
    const item = recipeItem(p);
    if (item.amount === null) { items.push({ recipeId: ref.id, batches: 1 }); continue; }
    const batches = toBatches(item, ref);
    if ('ask' in batches || batches.batchCount > 999) {
      out.push(askFor(
        `Per ${ref.name} dimmi quante dosi vuoi valutare, ad esempio «mi bastano gli ingredienti per 2 dosi di ${ref.name.toLowerCase()}?».`,
        { actionId: COVERAGE, payload: { items: [{ recipeId: ref.id, batches: 1 }] } },
      ));
      continue;
    }
    items.push({
      recipeId: ref.id, batches: batches.batchCount,
      ...(batches.requestedPieces !== null && batches.piecesPerBatch !== null ? { pieces: batches.requestedPieces, piecesPerBatch: batches.piecesPerBatch } : {}),
    });
  }
  if (items.length > 0) {
    const focus = [...new Set(clause.ingredients.map((m) => m.ref.id))].slice(0, 5);
    out.unshift(read(COVERAGE, { items, ...(focus.length > 0 ? { ingredientProductIds: focus } : {}) }));
  }
  if (pairs.length > 5) out.push(explain('Valuto al massimo 5 ricette per volta: le altre chiedimele in un altro messaggio.'));
  if (clause.recipeDoubts.length > 0) out.push(whichRecipe(clause.recipeDoubts));
  return out;
}

// ── Domande consecutive: «e per la crostata?», «e per 3 infornate?», «e domani?» ──
/** Una domanda ellittica senza nulla a cui agganciarla: si chiede di scriverla per intero, non si indovina. */
function noReference(clause: Clause): Outcome {
  const name = (clause.recipes[0]?.ref.name ?? clause.recipeDoubts[0]?.said ?? null)?.toLowerCase() ?? null;
  const day = clause.dates.find((d) => !d.past)?.label ?? null;
  const example = name ? `mi bastano gli ingredienti per ${name}?` : day ? `cosa facciamo ${day}?` : 'mi bastano gli ingredienti per la crostata?';
  return explain(`«${clause.said}»: non ho una domanda recente a cui collegarla (tengo il filo solo per pochi minuti e solo per le consultazioni). Scrivimela per intero, ad esempio «${example}».`);
}
const FOLLOW_LEAD = /^(?:e|ed|invece|allora|anche|per|mentre)\b/u;
const FOLLOW_GLUE = /^(?:e|ed|invece|allora|anche|mentre|per|di|del|dello|della|dei|degli|delle|d|il|lo|la|i|gli|le|l|un|una|uno|con|ne|fare|farne|quella|quello|quelle|quelli)$/u;
const DATE_FOLLOW = new Set(['production.plan_view', 'production.requirements', 'bookings.query']);
const RECIPE_FOLLOW = new Set(['costs.recipe_change', 'costs.recipe_margin', 'recipes.view']);
const INGREDIENT_FOLLOW = new Set(['inventory.stock', 'catalog.ingredient_info', 'inventory.movements']);

/** Solo nomi a catalogo, quantità, date e parole di raccordo: una domanda che da sola non dice che cosa vuole. */
function elliptical(clause: Clause): boolean {
  if (clause.strangers.length > 0 || clause.suppliers.length + clause.supplierDoubts.length > 0 || clause.hasHole) return false;
  const named = [...clause.recipes, ...clause.recipeDoubts, ...clause.ingredients, ...clause.ingredientDoubts, ...clause.quantities, ...clause.dates];
  if (named.length === 0) return false;
  const covered = spans(named);
  return clause.tokens.every((x, i) => covered.has(i) || x.kind === 'punct' || (x.kind === 'word' && FOLLOW_GLUE.test(x.norm)));
}

/** L'UNICA ricetta dell'ultima consultazione, se è ancora nel catalogo di adesso. */
function previousRecipe(ctx: InterpretContext): RecipeRef | null {
  const prev = ctx.previous;
  if (!prev) return null;
  const payload = prev.payload as { items?: { recipeId?: unknown }[]; recipeId?: unknown; recipeIds?: unknown[] };
  const ids = prev.actionId === COVERAGE ? (payload.items ?? []).map((i) => i.recipeId)
    : RECIPE_FOLLOW.has(prev.actionId) || ['production.allergens', 'production.preparations'].includes(prev.actionId) ? [payload.recipeId]
      : prev.actionId === 'sales.top_products' ? (payload.recipeIds ?? []) : [];
  if (ids.length !== 1) return null;
  return ctx.catalog.recipes.find((r) => r.id === ids[0]) ?? null;
}

/** Gli ingredienti dell'ultima consultazione che sono ancora nel catalogo di adesso («e chi me lo fornisce?»). */
function previousIngredients(ctx: InterpretContext): string[] {
  const prev = ctx.previous;
  if (prev?.actionId === 'production.allergens') return ctx.catalog.ingredients.filter(i => i.id === prev.payload.ingredientProductId).map(i => i.id);
  if (!prev || !INGREDIENT_FOLLOW.has(prev.actionId)) return [];
  const ids = (prev.payload as { ingredientProductIds?: unknown }).ingredientProductIds;
  if (!Array.isArray(ids)) return [];
  return ids.filter((id): id is string => typeof id === 'string' && ctx.catalog.ingredients.some((i) => i.id === id)).slice(0, 5);
}

/** Periodo detto nella frase; se non è detto, gli ultimi 7 giorni (e l'etichetta lo dichiara). */
function movementsPeriod(t: string, today: string): { from: string; to: string; label: string } {
  const said = salesPeriod(t, today);
  if (said.label !== 'oggi' || /\b(?:oggi|stamattina|stamani|stasera|stanotte)\b/u.test(t)) return said;
  return { from: addDays(today, -6), to: today, label: 'ultimi 7 giorni' };
}

/** Completa una domanda ellittica con l'ultima consultazione. null = non è una domanda di questo tipo. */
function followUp(clause: Clause, ctx: InterpretContext, rec: { pairs: Paired<RecipeRef>[]; loose: Quantity[] }): Outcome[] | null {
  if (!elliptical(clause)) return null;
  const lead = FOLLOW_LEAD.test(clause.text);
  const prev = ctx.previous ?? null;
  if (!prev || !(lead || prev.asked)) return null;
  const future = clause.dates.find((d) => !d.past) ?? null;
  const recipes = clause.recipes.length + clause.recipeDoubts.length;
  const ingredients = clause.ingredients.length + clause.ingredientDoubts.length;

  if (prev.actionId === COVERAGE) {
    if (recipes > 0 && clause.ingredientDoubts.length === 0) return coverageRead(clause, rec);
    // «e per 3 infornate?»: stessa ricetta di prima, se era una sola ed è ancora a catalogo.
    const ref = previousRecipe(ctx);
    if (ref && recipes === 0 && ingredients === 0 && clause.quantities.length === 1) {
      const quantity = clause.quantities[0];
      if (prev.payload.weighing && quantity.unit?.kind === 'batch' && quantity.amount > 0 && !clause.tokens[quantity.start].negative) {
        return [read(COVERAGE, { items: [{ recipeId: ref.id, batches: quantity.amount }], weighing: prev.payload.weighing })];
      }
      return coverageRead(clause, { pairs: [{ mention: { ref, start: 0, end: 0, full: true, fuzzy: false, qualifier: null }, quantity: clause.quantities[0] }], loose: [] });
    }
    return null;
  }
  if (INGREDIENT_FOLLOW.has(prev.actionId) && clause.ingredients.length > 0 && recipes === 0 && clause.quantities.length === 0) {
    const ids = [...new Set(clause.ingredients.map((m) => m.ref.id))];
    if (prev.actionId === 'inventory.stock') {
      // «E la farina?» conserva il giorno del saldo appena chiesto. Un giorno
      // detto nella nuova domanda prevale sempre sul precedente.
      const day = clause.dates[0]?.iso ?? prev.payload.asOf;
      if (typeof day === 'string' && day > ctx.today) return [explain('Per quel giorno il saldo di fine giornata non è ancora disponibile.')];
      return [read('inventory.stock', { ingredientProductIds: ids.slice(0, 8),
        ...(typeof day === 'string' && day < ctx.today ? { asOf: day } : {}) })];
    }
    if (prev.actionId === 'catalog.ingredient_info') return [read('catalog.ingredient_info', { ingredientProductIds: ids.slice(0, 5) })];
    // Stesso periodo e stesso tipo di movimento di prima, per un altro ingrediente. Il registro li ricontrolla.
    const { from, to, label, kind } = prev.payload as Record<string, unknown>;
    return [read('inventory.movements', { from, to, label, kind, ingredientProductIds: ids.slice(0, 5) })];
  }
  if (RECIPE_FOLLOW.has(prev.actionId) && clause.recipes.length === 1 && ingredients === 0 && clause.quantities.length === 0) {
    return [read(prev.actionId, { recipeId: clause.recipes[0].ref.id })];
  }
  if (RECIPE_FOLLOW.has(prev.actionId) && clause.recipes.length === 0 && clause.recipeDoubts.length > 0 && ingredients === 0) {
    return [whichRecipe(clause.recipeDoubts, prev.actionId)];
  }
  if (DATE_FOLLOW.has(prev.actionId) && future && recipes + ingredients + clause.quantities.length === 0) {
    return [read(prev.actionId, { date: future.iso, ...(prev.actionId === 'bookings.query' && prev.payload.cutoff ? { cutoff: prev.payload.cutoff } : {}) })];
  }
  return null;
}

/**
 * Consultazioni trasversali e richieste che il registro serviva già ma che l'interprete non raggiungeva.
 * Solo letture o spiegazioni: da qui non nasce mai una proposta. null = la frase non è una di queste.
 */
function consult(clause: Clause, ctx: InterpretContext, future: DateMention | null, supplier: SupplierRef | null): Outcome | Outcome[] | null {
  const t = clause.text;
  const recipes = clause.recipes.length;
  const doubts = clause.recipeDoubts.length;
  const ingredients = clause.ingredients.length + clause.ingredientDoubts.length;
  const lead = FOLLOW_LEAD.test(t);
  // Solo piano e fabbisogno usano questo giorno (righe più sotto): vale quello della pagina, se c'è.
  const date = planDay(future, ctx);
  const named = [...new Set(clause.ingredients.map((m) => m.ref.id))].slice(0, 5);

  // «quanta farina ho usato questa settimana?», «cosa ho buttato?», «ultimi movimenti del burro»
  const moves = asksMovements(clause);
  if (moves) {
    const ids = named.length > 0 ? named : (lead || /\bne\b/u.test(t)) ? previousIngredients(ctx) : [];
    return read('inventory.movements', { ...movementsPeriod(t, ctx.today), kind: moves, ...(ids.length > 0 ? { ingredientProductIds: ids } : {}) });
  }

  // «che margine ho sulla brioche?», «a quanto vendo la crostata?», «quali ricette costano di più?»
  if ((MARGIN.test(t) || COST_RANK.test(t)) && ingredients === 0) {
    if (recipes > 0) return read('costs.recipe_margin', { recipeId: clause.recipes[0].ref.id });
    // Fuori dal turno Analisi si legge il valore delle vendite disponibile a tutti i ruoli.
    if (doubts === 0 && /\bguadagn\w*\b/u.test(t) && !/\b(?:ricett\w*|prodott\w*|dolci|porzion\w*|pezz[oi])\b/u.test(t)) {
      return [
        read('sales.summary', { ...salesPeriod(t, ctx.today) }),
        explain('Qui vedi il valore delle vendite registrate. Il titolare può consultare il risultato del periodo in Analisi sul sito. Per il margine di una ricetta chiedi «Che margine ho sulla crostata?».'),
      ];
    }
    if (doubts > 0) return whichRecipe(clause.recipeDoubts, 'costs.recipe_margin');
    const before = lead || /\bquest[aoe]\b/u.test(t) ? previousRecipe(ctx) : null;
    return read('costs.recipe_margin', before ? { recipeId: before.id } : {});
  }
  // «e quanto costa?» subito dopo una consultazione su UNA ricetta
  if (COST_WORDS.test(t) && recipes + doubts + ingredients === 0 && lead) {
    const before = previousRecipe(ctx);
    if (before) return read('costs.recipe_change', { recipeId: before.id });
  }

  // «cosa c'è nella crostata?», «quante porzioni fa una crostata?», «quanto burro va nella crostata?»
  const inside = /\b(?:c e|ci va|ci vanno|va|vanno|contiene|ci vuole|ci vogliono) (?:dentro |in |nel |nello |nella |nei |nelle |negli |nell )/u.test(t);
  const card = RECIPE_CARD.test(t) || (clause.ingredients.length > 0 && recipes === 1 && inside);
  if (card && !SALES_WORDS.test(t) && !NOT_INFO.test(t) && !/\b(?:piano|banco|rimast\w*|sfornat\w*|prenot\w*|magazzino)\b/u.test(t)) {
    if (recipes > 0) return read('recipes.view', { recipeId: clause.recipes[0].ref.id });
    if (doubts > 0) return whichRecipe(clause.recipeDoubts, 'recipes.view');
    const before = ingredients === 0 && (lead || /\b(?:dentro|quest[aoe])\b/u.test(t)) ? previousRecipe(ctx) : null;
    if (before) return read('recipes.view', { recipeId: before.id });
  }
  // «che ricette abbiamo?», «elenco delle ricette»
  if (RECIPE_LIST.test(t) && recipes + doubts + ingredients === 0 && !COST_WORDS.test(t) && !SALES_WORDS.test(t) && !NOT_INFO.test(t) && !/\b(?:piano|banco)\b/u.test(t)) {
    return read('recipes.view', {});
  }

  // «chi mi fornisce il burro?», «quanto pago la farina?», «e chi me la porta?»
  if (recipes + doubts === 0 && !NOT_INFO.test(t) && !(PRICE_OF.test(t) && PRICE_CHANGE.test(t)) && (SUPPLIED_BY.test(t) || PRICE_OF.test(t)) &&
      (clause.question || /\b(?:chi|dove|qual e|quale|quanto|dimmi|prezzo)\b/u.test(t))) {
    const ids = named.length > 0 ? named
      : clause.ingredientDoubts.length > 0 ? clause.ingredientDoubts[0].candidates.slice(0, 5).map((c) => c.id)
        : (lead || CLITIC.test(t)) && clause.suppliers.length === 0 ? previousIngredients(ctx) : [];
    if (ids.length > 0) return read('catalog.ingredient_info', { ingredientProductIds: ids });
    // «e chi me lo fornisce?» senza una domanda prima su un ingrediente: si chiede quale, in testo.
    if (clause.suppliers.length === 0 && ingredients === 0 && (lead || CLITIC.test(t))) {
      return askFor('Di quale ingrediente? Scrivimi ad esempio «chi mi fornisce il burro?» o «quanto pago la farina?».', { actionId: 'catalog.ingredient_info', payload: {} });
    }
  }
  // «ho usato 2 kg di burro»: il consumo non si dichiara a parte, né è un conteggio o un arrivo.
  if (USED.test(t) && !clause.question && clause.ingredients.length > 0 && clause.quantities.length > 0 && recipes + doubts === 0) {
    return explain('Il consumo di un ingrediente non si registra a parte: lo scala la produzione («ho sfornato 24 brioche»). Se la giacenza non torna, registra quanto ne hai adesso con un conteggio («ho contato 8 kg di burro»); se l\'hai buttato, «ho buttato 2 kg di burro».');
  }
  // «quanto spendo di burro al mese?»: la spesa è per mese, non per ingrediente.
  if (SPEND_WORDS.test(t) && clause.ingredients.length > 0 && recipes === 0 && (clause.question || /\bquant[oaie]\b/u.test(t))) {
    return explain('Non ho la spesa divisa per ingrediente: in chat c\'è la spesa per acquisti mese per mese («quanto abbiamo speso questo mese?»). Di un ingrediente posso dirti il prezzo registrato («quanto pago il burro?») e i consumi («quanto burro ho usato questo mese?»).');
  }
  // «quanto ho speso da Molino?»: si risponde col totale, dicendo che non è diviso per fornitore.
  if (supplier && SPEND_WORDS.test(t) && recipes + ingredients === 0 && (clause.question || /\bquant[oaie]\b/u.test(t))) {
    const months = /\banno\b/u.test(t) ? 12 : /\btrimestre\b/u.test(t) ? 3 : /\b(?:mese scorso|scorso mese)\b/u.test(t) ? 2 : /\bquesto mese\b|\bdel mese\b/u.test(t) ? 1 : 3;
    return [read('purchases.spend', { months }), explain(`Il totale riguarda tutti i fornitori: in chat non ho la spesa del solo ${supplier.name}. La trovi sul sito, in Analytics.`)];
  }

  // «cosa devo produrre oggi?», «quante brioche devo fare domani?»: è il piano del giorno.
  if (MUST_MAKE.test(t) && clause.quantities.length === 0 && (clause.question || /\b(?:cosa|quant[oaie]|quali)\b/u.test(t))) return read('production.plan_view', { date });
  // «il piano di domani è coperto dal magazzino?», «cosa devo ordinare per il piano di domani?»: è il fabbisogno.
  if (/\bpiano\b/u.test(t) && recipes + doubts === 0 && clause.quantities.length === 0 && !/\b(?:ordina|ordinami|compra|comprami)\b/u.test(t) &&
      /\b(?:copert\w*|copr\w*|ordinare|comprare|riordinare|manc\w+|bast\w+|ce la facci\w*|serv\w+|occorr\w+)\b/u.test(t)) {
    return read('production.requirements', { date });
  }
  // «quali ingredienti sono finiti?», «com'è messo il magazzino?»: le scorte sotto soglia.
  if (ingredients === 0 && recipes + doubts === 0 && clause.quantities.length === 0 &&
      ((RAN_OUT.test(t) && /\b(?:ingredient\w*|scort\w*|materie prime|cosa|magazzino)\b/u.test(t) && !/\b(?:piano|produzione|ordin\w*|banco|fare|turno)\b/u.test(t)) || STORE_STATE.test(t))) {
    return read('inventory.low_stock');
  }
  // «cosa abbiamo sfornato oggi?», «quante brioche abbiamo buttato oggi?»: prodotto, venduto e scartato di oggi.
  if (clause.quantities.length === 0 && (clause.question || /\b(?:cosa|quant[oaie]|quali)\b/u.test(t)) && !clause.dates.some((d) => d.past) && !(future && future.iso !== ctx.today) &&
      salesPeriod(t, ctx.today).label === 'oggi') {
    if (/\b(?:sfornat\w*|(?:abbiamo|ho|hanno) (?:gia )?(?:prodotto|fatto|cotto))\b/u.test(t) && /\b(?:cosa|quant[oaie]|quali)\b/u.test(t) && !CAN_MAKE.test(t) && !SALES_WORDS.test(t)) return read('counter.remaining');
    if (recipes > 0 && WASTED.test(t)) return read('counter.remaining');
  }
  // «com'è andata la settimana?»: le vendite del periodo detto (oggi resta il riepilogo del giorno).
  if (asksWent(clause)) {
    const period = salesPeriod(t, ctx.today);
    if (period.label !== 'oggi') return read('sales.summary', { ...period });
  }
  return null;
}

/** Un prodotto nominato e assente dal gestionale si dichiara: né saltato in silenzio, né sostituito con uno dal nome simile. */
function strangerOutcome(clause: Clause, alongside: boolean): Outcome | null {
  if (clause.strangers.length === 0) return null;
  const many = clause.strangers.length > 1;
  const near = [...new Set(clause.strangers.map((s) => s.near).filter((n): n is string => !!n))];
  return named([
    `Non trovo ${clause.strangers.map((s) => `«${s.said}»`).join(', ')} tra i prodotti del gestionale${alongside ? `: non ${many ? 'li ho inclusi' : 'l\'ho incluso'}` : ''}.`,
    ...(near.length > 0 ? [`${near.map((n) => `«${n}»`).join(', ')} ${near.length === 1 ? 'è un altro prodotto' : 'sono altri prodotti'} e non ${near.length === 1 ? 'lo' : 'li'} uso al suo posto.`] : []),
    'Se ha un altro nome riscrivimelo; se è nuovo va prima creato dal sito.',
  ].join(' '));
}
const named = (said: string): Outcome => ({ type: 'unknown', explained: true, unknownProduct: true, said });

/**
 * Le parole di un arrivo che stanno al posto del prodotto senza essere nel catalogo («è arrivato il pistacchio»,
 * «sono arrivati i pistacchi»), unite se vicine («la crema pasticcera»). Non lo sono le parole della consegna («il
 * corriere», «il camion», «i pacchi») né quelle già riconosciute: fornitori, date, quantità, ricette, ingredienti.
 */
const DELIVERY_WORDS = /^(?:finalmente|corriere|camion|furgon[ei]|autista|trasportator[ei]|pacc(?:o|hi)|scatol[ae]|carton[ei]|cass[ae]|bancal[ei]|pedan[ae]|spedizion[ei]|carico|spesa|fornitur[ae]|stamani|tutt[oaie]|qualcosa|niente|nulla|bene|ciao|buongiorno|salve)$/u;
function unnamedStrangers(clause: Clause): Stranger[] {
  const covered = new Set([
    ...spans(clause.dates), ...spans(clause.suppliers), ...spans(clause.supplierDoubts), ...spans(clause.recipes), ...spans(clause.recipeDoubts),
    ...spans(clause.ingredients), ...spans(clause.ingredientDoubts), ...spans(clause.quantities),
  ]);
  const free = (i: number): boolean => {
    const x = clause.tokens[i];
    return !!x && x.kind === 'word' && x.norm.length >= 3 && !covered.has(i) && !STOPWORDS.has(x.norm) && !NOT_A_PRODUCT.test(x.norm)
      && !VERB_START.test(x.norm) && !DELIVERY_WORDS.test(x.norm);
  };
  const found: Stranger[] = [];
  for (let i = 0; i < clause.tokens.length; i++) {
    if (!free(i)) continue;
    let end = i + 1;
    while (free(end)) end++;
    found.push({ start: i, end, near: null, said: clause.tokens.slice(i, end).map((t) => t.raw).join(' ').toLowerCase() });
    i = end;
  }
  return found;
}

// ── Una frase → i suoi esiti ─────────────────────────────────────────────────
// «Senza ordine» è una modalità di ricevimento. Le negazioni di un
// movimento, invece, restano tali anche davanti a una quantità esplicita.
const NO_CHANGE = /\b(?:(?:niente|nessun[ao]?|senza|zero|0|no) (?:una |alcun[ao]? )?(?:vendit[ae]|scart[oi]|sprechi|rettific\w*|modific\w*|registrazion\w*)|senza (?:registrare|salvare|scaricare|scartare|buttare|vendere|cambiare|modificare)|non (?:toccare|buttare|registrare|scartare|vendere|cambiare|segnare|scaricare|caricare|modificare))\b/u;
const DISTRIBUTION = /\b(?:smist\w*|ripartisc\w*|spartir\w*|distribui\w*|trasferiment\w*|negozi|punti vendita|tra (?:i |le )?due sedi|sposta\w* \d+ dei|da spostare|altra meta al|in (?:centro|stazione).*(?:stazione|centro))\b/u;
const SHIFT_TASKS = /^(?:cosa (?:resta|rimane|manca) da fare(?: prima di chiudere| oggi)?|quali sono le cose da fare oggi|cosa (?:devo|dobbiamo) fare (?:oggi|prima di chiudere))$/u;
const NOTIFY_TEAM = /^(?:avvisa|avverti|scrivi a|manda un messaggio a) .*\b(?:banco|colleg\w*|laboratorio|turno)\b/u;
const SHIFT_STATUS = /\b(?:(?:stato|situazione|riepilogo) (?:del )?turno|come siamo messi (?:col|con il) turno|passaggio di consegne|a che punto siamo|problemi (?:col|con il) turno|qualcosa che non torna oggi)\b/u;
const WEIGHT_WORDS = /\b(?:pesat[ae]|pesare|peso|pesi|pesando|pesa|quanto (?:mi )?serve di ogni ingrediente|ingredient[ei]|calcol\w*|conto del\w*)\b/u;
const UNKNOWN_PERCENTAGE = 'Non trovo un ingrediente con questa percentuale. Scrivimi il nome completo come appare in Magazzino.';
const EXPIRED = /\b(?:scadut\w*|scadenz\w*|gia passat\w*|ancora (?:buon\w*|valid\w*)|senza lotto|quanti ne posso usare)\b/u;

function weightRequest(c: Clause): Outcome | null {
  if (!c.recipes.length && !c.recipeDoubts.length) return null;
  const t = c.text;
  if (/\b(?:cost\w*|prezz\w*|ordin\w*|prenot\w*|vend\w*|prodott\w*|sfornat\w*|bast\w*|sufficient\w*|scort\w*|giacenz\w*|manc\w*|consumat\w*|disponibil\w*|rimast\w*|allergen\w*|scadenz\w*)\b/u.test(t)) return null;
  const hasIngredient = c.ingredients.length + c.ingredientDoubts.length > 0;
  const asks = WEIGHT_WORDS.test(t) || (hasIngredient && (NEEDS.test(t) || /\b(?:quant[oaie]|grammi|kg|per)\b/u.test(t)));
  if (!asks || !/\b(?:dos[ei]|impast[oi]|infornat[ae]|pesat[ae])\b/u.test(t)) return null;
  if (c.recipeDoubts.length) return whichRecipe(c.recipeDoubts);
  const batches = c.quantities.filter(q => q.unit?.kind === 'batch');
  let count = batches[0]?.amount;
  // Una correzione senza unità riprende le dosi soltanto se è esplicita.
  const second = c.quantities[1];
  if (second && batches[0] === c.quantities[0] && !second.unit && !second.unitHole && !c.tokens[second.start].negative) {
    const gap = words(c.tokens.slice(batches[0].end, second.start));
    if (/\b(?:scusa|anzi|correggo)(?: per)?$/u.test(gap)) count = second.amount;
    else if (!/\bnon$/u.test(gap)) count = NaN;
  } else if (second) count = NaN;
  if (c.recipes.length !== 1 || batches.length !== 1 || c.quantities.length > 2 || c.hasHole
    || c.tokens[batches[0].start].negative || !Number.isFinite(count) || count <= 0 || count > 999 || count !== Number(count.toFixed(4))) {
    return explain('Per la pesata, indicami una ricetta e quante dosi ti servono.');
  }
  const weighing = /\b(?:in grammi|quanti grammi|in g)\b/u.test(t) ? 'g'
    : /\b(?:in kg|quanti kg|in chili|quanti chili)\b/u.test(t) ? 'kg' : 'recipe';
  return read(COVERAGE, { items: [{ recipeId: c.recipes[0].ref.id, batches: count }], weighing });
}

function interpretClause(clause: Clause, ctx: InterpretContext): Outcome[] {
  const blocked = forbidden(clause);
  if (blocked) return [blocked];
  const t = clause.text;
  if (/\b(?:storn[oi]|annullat[oi])\b/u.test(t) && /\b(?:risult\w*|passat\w*|arrivat\w*|ricevut\w*|quanti storni|registrat\w*|gia|cassa|pos)\b/u.test(t)
    && !/\b(?:al netto|quanto ho venduto|a banco|rimang\w*|storna|annulla|cancella)\b/u.test(t)) {
    const period = salesPeriod(t, ctx.today);
    return [read('sales.receipts', { day: period.to, label: period.label, reversals: true })];
  }
  if (SHIFT_STATUS.test(t) && !/\b(?:personale|dipendent\w*|presenz\w*|orari\w*|chi (?:e|era) di turno|domani|ieri)\b/u.test(t)) return [read('summary.today')];
  if (clause.tokens.some(token => token.percent) && (clause.ingredients.length || clause.ingredientDoubts.length)
      && /\b(?:quant[oaie]|magazzino|giacenz\w*|contat\w*|buttat\w*|scartat\w*)\b/u.test(t)
      && !/\b(?:scont\w*|iva|prezz\w*|cost\w*|margine)\b/u.test(t)) {
    const named = spans([...clause.ingredients, ...clause.ingredientDoubts, ...clause.recipes, ...clause.recipeDoubts]);
    if (clause.tokens.some((token, i) => token.percent && !named.has(i))) return [explain(UNKNOWN_PERCENTAGE)];
  }
  const weights = weightRequest(clause);
  if (weights) return [weights];
  if (EXPIRED.test(t) && !clause.recipes.length && !/\b(?:ddt|bolla|fattura|ordin\w*|consegn\w*|arrivat\w*|ricevut\w*)\b/u.test(t)
    && (clause.question || /\b(?:vedo|dimmi|fammi vedere|mostra\w*|tolto|compres\w*|esclud\w*|inclus\w*|saldo|utilizzabil\w*)\b/u.test(t))
    // «Sono già scaduti?» chiede una condizione del lotto. «Li ho già buttati?» chiede un movimento.
    && (!asksWhetherDone(clause) || /\b(?:sono|e|risulta|risultano) (?:gia )?scadut[oaie]\b/u.test(t))
    && !asksMovements(clause) && !WASTED.test(t) && !USED.test(t) && !MOVES.test(t)) {
    const ids = [...new Set([...clause.ingredients.map(x => x.ref.id), ...clause.ingredientDoubts.flatMap(x => x.candidates.map(c => c.id))])];
    const expired = /\bscadut[oaie]\b/u.test(t) && !/\b(?:non scadut[oaie]|tolto|esclud\w*|senza|usare|utilizz\w*)\b/u.test(t);
    if (ids.length) {
      const weightUnit = /\bquant[oi] (?:kg|chili|chilogrammi)\b/u.test(t) ? 'kg'
        : /\bquant[oi] (?:g|grammi)\b/u.test(t) ? 'g' : null;
      return [read('inventory.stock', {
        ingredientProductIds: ids.slice(0, 8), breakdown: true,
        ...(expired && ids.length === 1 ? { relatedExpired: true } : {}),
        ...(weightUnit ? { weightUnit } : {}),
      })];
    }
    if (expired && /\b(?:lott[oi]|prodott[oi]|ingredient[ei]|magazzino|cosa)\b/u.test(t)) return [read('inventory.expiring', { onlyExpired: true })];
  }
  if (/\b(?:simula(?:mi|re)?|solo un calcolo)\b/u.test(t) && (clause.recipes.length || clause.recipeDoubts.length)) {
    const body = clause.said.replace(/\bsenza (?:modificare|cambiare|salvare) (?:il )?piano\b/iu, '');
    const oven = findClocks(clause.tokens).length ? ovenAsk(clause, clause.dates.find(d => !d.past) ?? null, ctx.defaultDay) : null;
    return [oven ?? scenarioRequest(body, ctx.catalog, ctx.today, ctx.defaultDay ?? null, null)];
  }
  if (clause.question && /\b(?:scopert\w*|rischio di lasciare|per che ora mancano)\b/u.test(t) && clause.recipes.length) {
    return [read('bookings.coverage', { date: planDay(clause.dates.find(d => !d.past) ?? null, ctx),
      until: untilOf(clause), recipeIds: [...new Set(clause.recipes.map(m => m.ref.id))] })];
  }
  if (NO_CHANGE.test(t) && !clause.question) {
    return [explain('Non ho modificato il registro. Per controllare le quantità, chiedimi il saldo del prodotto o i pezzi rimasti a banco.')];
  }
  const skip = notAnOperation(clause);
  if (skip) return [skip];
  const plan = planRequest(clause, planDay(clause.dates[0] ?? null, ctx), ctx);
  if (plan) return [plan];
  const odd = qualifierQuestion(clause);
  if (odd) return [odd];
  const follow = !!ctx.previous && (ctx.previous.asked || FOLLOW_LEAD.test(clause.text)) && elliptical(clause) && !clause.quantities.length;
  const laboratory = laboratoryIntent(clause, ctx, follow, previousRecipe(ctx), previousIngredients(ctx));
  if (laboratory) return [laboratory];
  const others = clause.recipes.length + clause.ingredients.length + clause.recipeDoubts.length + clause.ingredientDoubts.length > 0;
  const lost = strangerOutcome(clause, others);
  if (lost && !others) return [lost];
  const main = [operate(clause, ctx)].flat();
  // Se del resto della frase non si riconosce nessuna operazione, resta «non capito»: il prodotto
  // estraneo si dichiara quando c'è qualcosa di proposto accanto a cui manca.
  if (!lost || main.every((o) => o.type === 'unknown' && !o.explained)) return main;
  return [...main.filter((o) => o.type !== 'unknown' || o.explained), lost];
}

/**
 * «senza ordine», «senza l'ordine», «senza ordini»: merce arrivata fuori da qualsiasi ordine (il ricevimento senza
 * ordine del sito, `receipts.record_without_order`). Vale sia a domanda chiusa sia come risposta alla domanda dell'arrivo.
 */
const WITHOUT_ORDER = /\bsenza (?:l )?ordin[ei]\b/u;

/**
 * La frase dice «senza ordine» e nessun'altra parola sugli ordini. «ordina 2 kg di farina senza ordine» o
 * «sull'ordine … e … senza ordine» non sono un arrivo senza ordine: restano a chi le legge oggi, o si chiede.
 */
function offOrder(t: string): boolean {
  return WITHOUT_ORDER.test(t) && otherOrderWords(t).length === 0;
}

/**
 * Le parole di un'entrata di merce senza il verbo dell'arrivo: «registra…», «carica…», «la merce…». Con «senza
 * ordine» e senza quantità («registra la merce in più in un ricevimento senza ordine», la riga del sito) sono un arrivo.
 */
const ENTRY_WORDS = /\b(?:registr\w*|caric\w*|merce)\b/u;

/**
 * La merce detta senza nome: «la merce», «il resto», «quello in più», «l'eccedenza», «registrala», «caricalo». Sotto la
 * domanda dell'arrivo è il prodotto della domanda; un nome che il catalogo non conosce («il cioccolato») non lo è.
 */
const GOODS_WITHOUT_NAME = /\b(?:merce|resto|eccedenza)\b|\bin pi(?:u\b|ù)|\b(?:registr|caric)\w*(?:l[aoie]|ne)\b/u;

/** Le parole sugli ordini fuori da «senza ordine». */
function otherOrderWords(t: string): string[] {
  return t.replace(new RegExp(WITHOUT_ORDER.source, 'gu'), ' ').match(/\b(?:ordin|riordin)\w*\b/gu) ?? [];
}

function ingredientQuantityChoice(ref: IngredientRef, item: IngredientItem, notes: string[]): Outcome {
  const label = `${formatQty(item.amount!)} ${item.unit ?? ref.unit}`;
  return {
    type: 'choice', notes,
    question: `${label} di ${ref.name}: hai contato ${label} già presenti o sono appena arrivati?`,
    options: [
      { label: `Contati ${label}`.slice(0, 20), hints: ['presenti', 'conteggio', 'inventario'], frame: { kind: 'count', item } },
      {
        label: `Arrivati ${label}`.slice(0, 20), hints: ['arrivata', 'arrivo', 'consegna', 'consegnati'],
        frame: { kind: 'arrival', ingredientId: ref.id, supplierId: null, orderId: null, received: { amount: item.amount!, unit: item.unit }, expected: null, lotNumber: null, expiryDate: null, restNote: null },
      },
    ],
  };
}

const PLAN_ADD = /\b(?:aggiung\w*|aumenta(?:mi)? di|in piu)\b/u;
const PLAN_TOTAL = /\b(?:in totale|in tutto|complessiv[ei])\b/u;
const PLAN_RANGE = /\b(?:aumenta|porta|passa)(?:mi)?\b.*\bda\b/u;
const ASK_PLAN_AMOUNT = 'Indica la ricetta e il giorno, poi specifica quante dosi o quanti pezzi vuoi aggiungere oppure il totale da raggiungere.';

function addsToPlan(clause: Clause): boolean {
  return PLAN_ADD.test(clause.text) || (/\baumenta(?:mi)?\b/u.test(clause.text) &&
    clause.quantities.some(q => clause.tokens[q.start - 1]?.norm === 'di'));
}

function operate(clause: Clause, ctx: InterpretContext): Outcome | Outcome[] {
  const t = clause.text;

  const notes: string[] = [];
  if (clause.hasHole) notes.push('Un punto del messaggio non era chiaro: controlla il riepilogo prima di confermare.');
  const fixed = clause.tokens.filter((x) => x.corrected);
  if (fixed.length > 0) notes.push(`Ho letto ${fixed.map((x) => `«${x.raw}» come «${x.norm}»`).join(', ')}.`);
  const build = (frame: Frame): Outcome => buildFrame(frame, ctx.catalog, notes);
  const future = clause.dates.find((d) => !d.past) ?? null;
  const supplier = clause.suppliers[0]?.ref ?? null;
  const rec = pair(clause, clause.recipes);
  const ing = pair(clause, clause.ingredients);
  const recipeItems = rec.pairs.map(recipeItem);
  const ingredientItems = ing.pairs.map(ingredientItem);
  const noteCorrections = (items: (RecipeItem | IngredientItem)[]) => {
    for (const item of items) {
      if (item.correctedFrom !== undefined && item.amount !== null) notes.push(`Hai detto ${formatQty(item.correctedFrom)} e poi ${formatQty(item.amount)}: uso ${formatQty(item.amount)}.`);
    }
  };



  // Un saluto o un grazie: una risposta di cortesia, non l'aiuto generico.
  const polite = courtesyFor(t);
  if (polite) return { type: 'unknown', explained: true, courtesy: true, said: polite };

  // «La farina è a 30 kg»: il totale da solo non dice se sia un conteggio o un arrivo.
  const ingredient = clause.ingredients[0];
  const stativeQuantity = clause.quantities[0];

  if (clause.ingredients.length === 1 && clause.recipes.length === 0 && clause.quantities.length === 1 && !clause.question
      && stativeQuantity.unit?.kind === 'stock' && ingredient.end + 2 === stativeQuantity.start
      && clause.tokens[ingredient.end]?.norm === 'e' && clause.tokens[ingredient.end + 1]?.norm === 'a'
      && clause.tokens.slice(stativeQuantity.end).every((token) => token.kind === 'punct')
      && clause.tokens.slice(0, ingredient.start).every((token) => /^(?:la|il|lo|l)$/u.test(token.norm))) {
    return ingredientQuantityChoice(ingredient.ref, ingredientItem({ mention: ingredient, quantity: stativeQuantity }), notes);
  }

  if (ctx.previous?.actionId === 'orders.status' && clause.suppliers.length === 1 && clause.supplierDoubts.length === 0
      && supplier && clause.quantities.length === 0 && /^solo (?:quell[oaie]|l ordine) (?:di|del|della|da|a)\b/u.test(t)
      && clause.tokens.slice(clause.suppliers[0].end).every((token) => token.kind === 'punct')) {
    return read('orders.status', { supplierId: supplier.id });
  }

  // ── Domanda ellittica dopo una consultazione: «e per la crostata?», «e per 3 infornate?» ──
  const followed = followUp(clause, ctx, rec);
  if (followed) return followed;

  // «E per 3 infornate di brioche?» senza una consultazione recente: è una domanda, non un piano da proporre.
  if (clause.question && FOLLOW_LEAD.test(t) && elliptical(clause) && !(clause.recipes.length === 0 && clause.ingredients.length > 0)) return noReference(clause);

  // ── «Riesco a consegnare le brioche per le 7:30?»: forno e tempi a ritroso dal ritiro (sola lettura) ──
  const oven = ovenAsk(clause, future, ctx.defaultDay ?? null);
  if (oven) return oven;

  // ── «Ho coperto tutti i ritiri di domani mattina?»: i ritiri contro il piano, per fascia (sola lettura) ──
  if (/\b(?:ritir[io]|ritiri|prenotazion\w*)\b/u.test(t) && /\b(?:copert\w*|copr\w*|bast\w*|abbastanza|sufficient\w*|ci sto dietro|ci siamo|come siamo messi|manc\w*|scopert\w*)\b/u.test(t)
      && !clause.quantities.some((q) => q.unit !== null)) {
    const recipeIds = [...new Set(clause.recipes.map((r) => r.ref.id))];
    return read('bookings.coverage', { date: planDay(future, ctx), until: untilOf(clause), ...(recipeIds.length > 0 ? { recipeIds } : {}) });
  }

  // ── Copertura delle ricette secondo le giacenze (sola lettura) ────────────
  const covering = asksCoverage(clause);
  if (covering === 'all') return read(COVERAGE, {});
  // «Per domani riesco a fare 60 brioche e 3 crostate?»: con un giorno e una quantità per ogni ricetta è la
  // SIMULAZIONE del piano di quel giorno (fabbisogno congiunto, arrivi, limiti), salvabile con un gesto a parte.
  // Senza giorno resta la copertura ricetta per ricetta.
  if (covering === 'recipes' && (future || ctx.defaultDay)) {
    const checked = checkFrame(clause, rec, planDay(future, ctx), ctx);
    if (checked) return checked;
  }
  if (covering === 'recipes') return coverageRead(clause, rec);
  if (covering === 'plan') return read('production.requirements', { date: planDay(future, ctx) });
  if (covering === 'which') {
    return askFor('Per quale ricetta? Scrivimi ad esempio «mi bastano gli ingredienti per la crostata?», oppure «che ricette posso fare?» per vederle tutte.', { actionId: COVERAGE, payload: {} });
  }

  // ── Solo dal sito / dato non registrato (guide.ts): si dice dove, o che il dato non c'è ──
  const pointer = guideFor(t, 'early', clause.quantities.length > 0 && clause.recipes.length + clause.ingredients.length > 0);
  if (pointer) return explain(pointer.reply);
  // «come si fa un ordine?»: chiede come si usa il canale, non lo stato degli ordini.
  if (/^come (?:si fa|si fanno|faccio|facciamo|funziona|si usa|si registra)\b/u.test(t)) return { type: 'unknown', said: clause.said };

  // «IVA di novembre?», «riepilogo IVA del mese», «IVA sugli acquisti di ottobre» (108): il riepilogo del mese.
  // Dopo la guida: «quanta IVA devo versare?» e la liquidazione restano fuori (none.vat_settlement), il regime
  // è un'altra lettura (fiscal.regime), l'IVA di UN documento o di una ricetta non è il riepilogo.
  if (asksVatMonth(clause)) {
    return read('fiscal.vat_month', { month: vatMonth(t, ctx.today) });
  }

  // ── Consultazioni trasversali: ricette, fornitore e prezzo, movimenti, margini ──
  // «Da 3 a 4 le dosi di brioche» è una modifica con un punto di partenza da verificare,
  // anche se «le dosi di brioche» da solo sarebbe una consultazione della ricetta.
  if (PLAN_RANGE.test(t) && /\bdos[ei]\b/u.test(t) && clause.recipes.length > 0 && !clause.ingredients.length
      && !clause.question && !PRODUCED_VERB.test(t) && !/\b(?:ordin\w*|prenot\w*|ritir\w*)\b/u.test(t)) {
    const [from, to] = clause.quantities;
    if (clause.recipes.length !== 1 || clause.recipeDoubts.length || clause.quantities.length !== 2 ||
        clause.tokens[from.start - 1]?.norm !== 'da' || words(clause.tokens.slice(from.end, to.start)) !== 'a' ||
        clause.quantities.some(q => q.unitHole || clause.tokens[q.start].negative || (q.unit && q.unit.kind !== 'batch')) ||
        from.amount <= 0 || to.amount <= from.amount) {
      return explain(ASK_PLAN_AMOUNT);
    }
    return build({ kind: 'plan', date: planDay(future, ctx), items: [{
      recipeId: clause.recipes[0].ref.id, amount: to.amount, unit: 'batches', planChange: { from: from.amount },
    }] });
  }

  const looked = consult(clause, ctx, future, supplier);
  if (looked) return looked;

  // ── R5: letture su coda, costi e spesa (mai una scrittura) ────────────────
  // «che regime IVA ho?», «sono in forfettario?»: il profilo fiscale (104). Cambiarlo è del sito
  // (guida site.vat_regime, prima di qui). «regime» da solo è anche quello delle vendite (manuale/cassa).
  if (clause.recipes.length === 0 && clause.ingredients.length === 0 && clause.quantities.length === 0 &&
      (/\bregime (?:iva|fiscale)\b/u.test(t) || /\b(?:siamo|sono|sei) (?:in|nel) (?:regime )?(?:forfettari\w*|ordinari\w*)\b/u.test(t) || /\bforfettari\w*\b.*\bordinari\w*\b|\bordinari\w*\b.*\bforfettari\w*\b/u.test(t))) {
    return read('fiscal.regime');
  }
  // «cosa c'è da decidere?», «cosa devo sistemare?», «eccezioni aperte»
  if (/\b(?:da (?:decidere|sistemare|risolvere|confermare)|(?:devo|dobbiamo) (?:decidere|sistemare|risolvere)|in sospeso|eccezion\w*)\b/u.test(t) &&
      clause.recipes.length === 0 && clause.ingredients.length === 0 && clause.quantities.length === 0 &&
      !/\b(?:document\w*|fattur\w*|ddt|boll[ae]|ordin\w*|prenotazion\w*|ricevimenti|piano|produzione)\b/u.test(t)) {
    return read('queue.causes');
  }
  // «ordina quello che manca per la settimana», «ordina i mancanti di domani»: l'ordine dei mancanti dei piani, con
  // l'anteprima un fornitore per riga e un tocco per inviare. Senza giorno: la settimana da oggi.
  if (clause.ingredients.length === 0 && clause.quantities.length === 0 && /\b(?:ordin\w*|compr\w*)\b/u.test(t) && /\bmanc\w*\b/u.test(t)
      && (/\b(?:settiman\w*|pian[oi]|produzione)\b/u.test(t) || future)) {
    const range = /\bsettiman\w*\b/u.test(t) || !future ? { from: ctx.today, to: addDays(ctx.today, 6) } : { from: future.iso, to: future.iso };
    return { type: 'write', frame: { kind: 'direct' }, notes, draft: { actionId: 'orders.from_plan', payload: range } };
  }
  // «Cosa manca?», «cosa devo ordinare?»: le scorte sotto soglia. Va letta PRIMA delle regole sugli ordini:
  // «ordinare» senza un prodotto né una quantità non è un ordine, è la domanda su che cosa serve.
  if (clause.ingredients.length === 0 && clause.quantities.length === 0 && /\b(?:cosa (?:devo|dobbiamo|c e da) (?:ri)?ordinare|da riordinare)\b/u.test(t) && !/\bpiano\b/u.test(t)) return read('inventory.low_stock');
  // «perché il costo della brioche è cambiato?», «quanto costa una porzione di crostata?»
  if (COST_WORDS.test(t) && clause.ingredients.length === 0 && (clause.question || ASKING.test(t))) {
    if (clause.recipes.length > 0) return read('costs.recipe_change', { recipeId: clause.recipes[0].ref.id });
    if (/\b(?:ricett\w*|porzion\w*|prodott\w*)\b/u.test(t)) {
      // «perché il costo di questa ricetta è salito?» subito dopo una consultazione su UNA ricetta: è quella.
      const before = /\bquest[aoe]\b/u.test(t) ? previousRecipe(ctx) : null;
      if (before) return read('costs.recipe_change', { recipeId: before.id });
      return askFor('Di quale ricetta vuoi sapere il costo? Scrivi ad esempio «perché è cambiato il costo della brioche».', { actionId: 'costs.recipe_change', payload: {} });
    }
  }
  // «quanto abbiamo speso questo mese?», «spesa degli ultimi 3 mesi»
  if (SPEND_WORDS.test(t) && clause.recipes.length === 0 && clause.ingredients.length === 0 && !/\blista\b/u.test(t) &&
      (clause.question || /\b(?:quant[oaie]|mostra\w*|dimmi|fammi vedere|mes[ei]|trimestre|anno|periodo)\b/u.test(t))) {
    const said = t.match(/\bultimi (\d{1,2}) mesi\b/u);
    const months = said ? Math.min(12, Math.max(1, Number(said[1])))
      : /\banno\b/u.test(t) ? 12 : /\btrimestre\b/u.test(t) ? 3 : /\b(?:mese scorso|scorso mese)\b/u.test(t) ? 2 : /\bquesto mese\b|\bdel mese\b/u.test(t) ? 1 : 3;
    return read('purchases.spend', { months });
  }

  // Consultazioni di magazzino: «quanti kg di burro mi restano?»
  if (clause.ingredients.length > 0 && /\b(?:quant[oaie]|giacenz\w*)\b/u.test(t) &&
      /\b(?:rest\w*|riman\w*|rimast\w*|abbiamo|ho|c e|ce|avanz\w*|giacenz\w*|disponibil\w*|magazzino|scort\w*)\b/u.test(t)) {
    return read('inventory.stock', { ingredientProductIds: clause.ingredients.map((m) => m.ref.id) });
  }
  if (clause.ingredientDoubts.length > 0 && /\b(?:quant[oaie]|giacenz\w*)\b/u.test(t)) {
    return read('inventory.stock', { ingredientProductIds: clause.ingredientDoubts[0].candidates.map((c) => c.id) });
  }

  // Conteggio: «ho contato 8 kg di mandorle» = quantità finale
  if (/\b(?:(?:ri)?contat[oaie]|(?:ri)?conteggio|conta|inventario)\b/u.test(t) && clause.ingredients.length === 1) {
    // «Ho ricontato le mandorle, sono 8 kg». Una quantità isolata è utilizzabile solo
    // se segue l'unica materia prima e nell'inciso non compare un'altra operazione.
    const [p] = ing.pairs, [q] = ing.loose;
    if (!p.quantity && q && clause.quantities.length === 1 && !clause.recipes.length && !clause.ingredientDoubts.length
        && q.start >= p.mention.end && /^(?:sono|ne ho|in tutto sono)$/u.test(words(clause.tokens.slice(p.mention.end, q.start)))) {
      ingredientItems[0] = ingredientItem({ ...p, quantity: q });
    }
    noteCorrections(ingredientItems);
    return build({ kind: 'count', item: ingredientItems[0] });
  }

  // Arrivi: «ne aspettavo 10, ne sono arrivati 8, gli altri venerdì». Con «senza ordine» (e nessun'altra parola
  // sugli ordini) la merce è fuori da qualsiasi ordine: ricevimento senza ordine, mai un carico sull'ordine aperto.
  const off = offOrder(t);
  // Non si indovina quale merce va sull'ordine e quale no (come nella risposta alla domanda dell'arrivo): una cosa alla volta.
  const oneAtATime = (): Outcome => {
    const named = clause.ingredients[0]?.ref;
    const unit = named?.unit ?? 'kg';
    const of = named ? ` di ${named.name.toLowerCase()}` : '';
    return explain(`Una cosa alla volta: scrivimi a parte quello che è arrivato sull'ordine (ad esempio «sono arrivati 8 ${unit}${of}») e ogni prodotto arrivato senza ordine (ad esempio «2 ${unit}${of} senza ordine»).`);
  };
  const arrivals = (): Outcome | Outcome[] => {
    const lot = clause.tokens.findIndex((x) => /^lott[oi]$/u.test(x.norm));
    const lotToken = lot >= 0 ? clause.tokens.slice(lot + 1).find((x) => x.kind === 'code' || x.kind === 'num') : undefined;
    const rest = /\b(?:gli altri|il resto|i restanti|le altre|la differenza)\b/u.test(t) ? (future ? `il resto ${future.label}` : 'il resto più avanti') : null;
    const arrivalFrame = (ingredientId: string | null, receivedQ: Quantity | null, expected: Quantity | null, lotNumber: string | null): Frame => ({
      kind: 'arrival', ingredientId,
      supplierId: supplier?.id ?? null, orderId: null,
      received: receivedQ ? {
        amount: receivedQ.amount, unit: receivedQ.unit?.kind === 'stock' ? receivedQ.unit.unit! : expected?.unit?.unit ?? null,
        ...(receivedQ.unit && receivedQ.unit.kind !== 'stock' ? { containerLabel: receivedQ.raw.replace(/^[\d.,\s]+/u, '') || receivedQ.unit.label } : {}),
        ...(receivedQ.unitHole ? { unitHole: true } : {}),
      } : null,
      expected: expected?.amount ?? null, lotNumber, expiryDate: null, restNote: rest,
      ...(expected && (expected.unit?.unit || receivedQ?.unit?.unit) ? { expectedUnit: expected.unit?.unit ?? receivedQ!.unit!.unit! } : {}),
      ...(off ? { withoutOrder: true } : {}),
    });
    const arrival = (ingredientId: string | null, receivedQ: Quantity | null, expected: Quantity | null, lotNumber: string | null): Outcome =>
      build(arrivalFrame(ingredientId, receivedQ, expected, lotNumber));

    // Più prodotti nello stesso messaggio: un arrivo per ciascuno, ognuno con la SUA quantità.
    // Nessuno viene saltato: chi non ha una quantità accanto viene nominato e richiesto.
    if (clause.ingredients.length > 1) {
      // «2 kg di farina e 3 kg di burro senza ordine»: tutti e due, o solo il burro? Non si indovina.
      if (off) return oneAtATime();
      const counted = ing.pairs.filter((p) => p.quantity);
      const open = ing.pairs.filter((p) => !p.quantity).map((p) => p.mention.ref);
      // Il lotto vale per il prodotto nominato per ultimo prima di «lotto».
      const lotOwner = lot >= 0 ? [...counted].reverse().find((p) => p.mention.start < lot) : undefined;
      const out = counted.map((p) => arrival(p.mention.ref.id, p.quantity, null, p === lotOwner && lotToken ? lotToken.raw : null));
      if (open.length > 0) {
        const [first] = open;
        out.push(explain(counted.length > 0
          ? `Per ${open.map((r) => r.name).join(', ')} non ho capito la quantità arrivata: non ${open.length === 1 ? 'l\'ho registrato' : 'li ho registrati'}. Riscrivimela a parte, ad esempio «sono arrivati 5 ${first.unit} di ${first.name.toLowerCase()}».`
          : `Hai nominato ${open.map((r) => r.name).join(', ')}: dimmi quanto è arrivato di ciascuno, ad esempio «sono arrivati 5 ${first.unit} di ${first.name.toLowerCase()}».`));
      }
      return out;
    }

    const all = [...clause.quantities].sort((a, b) => a.start - b.start);
    const before = (q: Quantity, re: RegExp) => clause.tokens.slice(Math.max(0, q.start - 4), q.start).some((x) => re.test(x.norm));
    const expectedQ = all.find((q) => before(q, /^(?:aspettav\w*|ordinat\w*|dovevano|attes[oi])$/u) || clause.tokens[q.start - 1]?.norm === 'su');
    // La quantità scritta accanto al prodotto è la sua; altrimenti la prima che non è «quella attesa».
    const own = ing.pairs[0]?.quantity ?? null;
    const receivedQ = (own && own !== expectedQ ? own : null) ?? all.find((q) => q !== expectedQ) ?? null;
    // Un arrivo sull'ordine che nomina un prodotto assente dal gestionale, senza quantità accanto («è arrivato il
    // pistacchio»): si dichiara, come «3 kg di pistacchio». Prima il nome si perdeva: «Quanto è arrivato?», e la
    // risposta («3 kg») finiva sull'unica riga d'ordine aperta, di un altro prodotto.
    if (!off && clause.ingredients.length + clause.ingredientDoubts.length + clause.recipes.length + clause.recipeDoubts.length === 0) {
      const unknown = unnamedStrangers(clause);
      if (unknown.length > 0) return strangerOutcome({ ...clause, strangers: unknown }, false)!;
    }
    if (expectedQ && (expectedQ.unitHole || (expectedQ.unit && expectedQ.unit.kind !== 'stock'))) {
      return explain('In quale unità hai espresso la quantità attesa? Scrivi quanto aspettavi e quanto è arrivato con le rispettive unità.');
    }
    // Anche sull'ordine un nome ambiguo va risolto prima di cercare una riga aperta.
    if (clause.ingredients.length === 0) {
      const picked = doubt(clause.ingredientDoubts, 'ingredient', (ref) => arrivalFrame(ref.id, receivedQ, expectedQ ?? null, lotToken ? lotToken.raw : null));
      if (picked) return picked;
    }
    return arrival(clause.ingredients[0]?.ref.id ?? null, receivedQ, expectedQ ?? null, lotToken ? lotToken.raw : null);
  };
  // «Carica ... sull'ordine» non è una richiesta di creare un ordine nuovo.
  // Si passa al normale ricevimento solo con una riga certa e un unico fornitore.
  if (/^carica\b/u.test(t) && ON_ORDER.test(t) && !clause.question) {
    if (WITHOUT_ORDER.test(t) || clause.quantities.length !== 1) return oneAtATime();
    if (clause.ingredients.length === 1 && clause.suppliers.length === 1 && !clause.supplierDoubts.length
        && !clause.ingredientDoubts.length && !clause.strangers.length && !clause.recipes.length
        && ing.pairs[0].quantity?.unit?.kind === 'stock') return arrivals();
    return explain('Per caricare sull’ordine indica il fornitore, il prodotto e la quantità arrivata con la sua unità di misura.');
  }
  if (/\b(?:arrivat[oaie]|consegnat[oaie]|ricevut[oaie]|scaricat[oaie])\b/u.test(t)) {
    // «sono arrivati 8 kg sull'ordine e 2 senza ordine»: quale quantità va dove?
    if (!off && WITHOUT_ORDER.test(t) && !clause.question) return oneAtATime();
    // «è arrivato tutto»: il residuo dell'ordine. «Tutto senza ordine» non è il residuo di nessun ordine.
    if (!off && /\btutt[oaie]\b/u.test(t) && clause.quantities.length === 0) {
      return build({ kind: 'order_ref', op: 'receive_all', supplierId: supplier?.id ?? null, orderId: null });
    }
    if (clause.question && clause.quantities.length === 0) return read('orders.status', { supplierId: supplier?.id ?? null });
    return arrivals();
  }

  // Banco (R4): contati, scartati e conservati sono tre fatti distinti.
  const closingCounter = /\b(?:chiud\w*|chiusura)\b/u.test(t) && /\bbanco\b/u.test(t);
  const saysWaste = clause.tokens.some((x) => WASTE_VERB.test(x.norm));
  const saysKeep = clause.tokens.some((x) => KEEP_VERB.test(x.norm));
  // «butto 2 brioche e ne conservo 5» → contati 7, scartati 2, conservati 5: una sola rilevazione.
  if (clause.recipes.length === 1 && clause.ingredients.length === 0 && !clause.recipeDoubts.length && !clause.question
      && !clause.dates.some(d => d.past) && !/\banzi\b/u.test(t)) {
    const split = saysWaste ? countedAndWasted(clause) ?? (saysKeep ? wasteKeepSplit(clause) : null) : null;
    if (split && 'mismatch' in split) return explain(split.mismatch);
    if (split) {
      if (split.waste > split.counted) return explain('Hai indicato più scarti che pezzi contati. Quanti pezzi hai contato e quanti ne butti?');
      return build({
        kind: 'counter_close', date: ctx.today, nothingLeft: false, closing: closingCounter, destination: null,
        lines: [{ recipeId: clause.recipes[0].ref.id, amount: split.counted, unit: 'pieces', waste: split.waste }],
      });
    }
    if ((saysWaste || saysKeep) && clause.quantities.length > 1) {
      return explain('Quanti pezzi hai contato e quanti ne butti? Scrivimi ad esempio «Ho contato 6 ciambelle, ne scarto 2 e ne conservo 4».');
    }
    // Zero per un singolo prodotto non azzera il resto del banco.
    const last = clause.quantities.at(-1);
    if (!saysWaste && !saysKeep && last?.amount === 0 && pieceLike(last) && !last.unitHole && /\bbanco\b/u.test(t)
        && (clause.quantities.length === 1 || (clause.quantities.length === 2 && /\b(?:in registro|risultano)\b/u.test(t)))
        && /\b(?:contat[oaie]|conto|contiamo)$/u.test(words(clause.tokens.slice(0, last.start)))) {
      return build({ kind: 'counter_close', date: ctx.today, nothingLeft: false, closing: closingCounter,
        lines: [{ recipeId: clause.recipes[0].ref.id, amount: 0, unit: 'pieces', waste: 0 }] });
    }
  }

  // Chiusura del banco: la destinazione degli avanzi è quella detta; se non è detta si chiede.
  if (closingCounter) {
    // «Butto 4» indica lo scarto. Solo un conteggio esplicito può rettificare anche la giacenza.
    if (saysWaste && (saysKeep || (COUNTED.test(t) && recipeItems.length > 1))) {
      return explain('Indica contati, scartati e conservati per un prodotto alla volta, ad esempio «Ho contato 7 brioche, ne butto 4 e ne conservo 3».');
    }
    return build({
      kind: 'counter_close', date: ctx.today, lines: recipeItems, nothingLeft: recipeItems.length === 0 && /\b(?:niente|nessun\w*|zero)\b/u.test(t), closing: true,
      wasteOnly: saysWaste && !COUNTED.test(t),
      destination: saysWaste || /\binvendut\w*\b/u.test(t) ? 'waste' : saysKeep || /\bper domani\b/u.test(t) ? 'keep' : null,
    });
  }

  // «Sono rimaste 7 brioche»: è la rilevazione di quanti ce ne sono. Nessuno scarto implicito.
  if (clause.recipes.length > 0 && clause.ingredients.length === 0 && rec.pairs.every((p) => p.quantity)
      && (LEFT_WORDS.test(t) || (/\b(?:ho|abbiamo) (?:ri)?contat[oaie]\b/u.test(t) && clause.quantities.every(pieceLike) && !clause.dates.length)) &&
      !saysWaste && !/\b(?:invendut\w*|scadut\w*|rovinat\w*|cadut\w*|vendut\w*|sfornat\w*)\b/u.test(t) && !clause.question && !/\bquant[oaie]\b/u.test(t)) {
    noteCorrections(recipeItems);
    return build({ kind: 'counter_close', date: ctx.today, lines: recipeItems, nothingLeft: false, closing: false, destination: 'keep' });
  }

  // Scarti e invenduto: solo quando lo scarto è DETTO (buttato, scartato, scaduto, rovinato, invenduto).
  if (/\b(?:butt\w*|scart\w*|scadut\w*|rovinat\w*|cadut\w*|invendut\w*)\b/u.test(t)) {
    const reason = /\bscadut/u.test(t) ? 'Scaduto' : /\b(?:rovinat|cadut)/u.test(t) ? 'Danneggiato' : /\b(?:invendut|avanzat)/u.test(t) ? 'Invenduto' : 'Altro';
    if (clause.recipes.length === 1 && clause.ingredients.length === 0) {
      return build({ kind: 'counter_waste', item: recipeItems[0], reason });
    }
    if (clause.ingredients.length === 1) {
      return build({ kind: 'waste', target: 'ingredient', item: ingredientItems[0], reason: reason === 'Invenduto' ? 'Altro' : reason });
    }
  }

  // «Quante brioche posso vendere adesso?» riguarda i pezzi liberi, non lo storico.
  if (!future && /\b(?:posso vendere|possiamo vendere|vendibil[ei]|liber[ie] (?:ora|adesso|al banco)|(?:pezzi|sono) liber[ie])\b/u.test(t) && salesPeriod(t, ctx.today).label === 'oggi') {
    const recipeIds = [...new Set(clause.recipes.map(r => r.ref.id))].slice(0, 20);
    return read('counter.remaining', recipeIds.length ? { recipeIds } : {});
  }

  // Letture delle vendite: una domanda o una richiesta di vedere non registra nulla.
  if (asksSales(clause)) {
    const period = salesPeriod(t, ctx.today);
    if (/\bscontrin\w*\b/u.test(t)) return read('sales.receipts', { day: period.to, label: period.from === period.to ? period.label : `${period.label}, ultimo giorno` });
    if (clause.recipes.length > 0) return read('sales.top_products', { ...period, recipeIds: [...new Set(clause.recipes.map((r) => r.ref.id))].slice(0, 10) });
    if (/\b(?:piu vendut\w*|vend\w* di piu|si vende di piu|cosa si vende|cosa vendiamo|prodotti vendut\w*)\b/u.test(t)) return read('sales.top_products', { ...period });
    return read('sales.summary', { ...period });
  }

  // Vendita al banco (dichiarata: «ho venduto 5 brioche»). Nel regime POS l'azione risponde con gli scontrini.
  if (/\b(?:vendut[oaie]|vendita)\b/u.test(t) && clause.recipes.length > 0) return build({ kind: 'sale', lines: recipeItems });

  // Prenotazioni e ritiri
  const aboutBooking = /\bprenotazion\w*\b/u.test(t);
  const bookingStatus = /\b(?:ritirat[oaie]|ha ritirato|hanno ritirato)\b/u.test(t) ? 'delivered' as const
    : aboutBooking && /\b(?:annull\w*|disdett\w*|disdic\w*)\b/u.test(t) ? 'cancelled' as const
      : aboutBooking && /\bpront[oaie]\b/u.test(t) && !clause.question ? 'ready' as const
        : aboutBooking && /\bconferm\w*\b/u.test(t) && !clause.question ? 'confirmed' as const
          : null;
  if (bookingStatus) {
    const who = bookingWho(clause);
    if (who) return build({ kind: 'booking_ref', customer: who, status: bookingStatus });
  }
  // «chi ha ordinato la torta?», «chi ha prenotato la crostata?»: una domanda sulle prenotazioni dei clienti,
  // non un ordine al fornitore né una prenotazione nuova da proporre.
  if (/^chi (?:\w+ )?(?:ha|hanno|aveva|avevano) (?:ordinat|prenotat|ritirat)\w*/u.test(t) && clause.ingredients.length === 0 && !supplier) {
    return pickupList(clause, planDay(future, ctx));
  }
  const hasTiming = !!future || !!findClocks(clause.tokens).length;
  const namedPickup = clause.recipes.length > 0 && !clause.question && !supplier && !clause.ingredients.length
    && !/\b(?:piano|pianific\w*|produci\w*|sfornat\w*|forno|ordin\w*)\b/u.test(t)
    && hasTiming && !!customerName(clause)
    && (/\b(?:segna\w*|metti via|viene .*?prendere|vuole)\b/u.test(t) || (!!future && !!timeOf(clause)));
  if (namedPickup || /\b(?:prenot\w*|ritir(?:[oia]|ano|are)|ordine cliente|a nome)\b/u.test(t) || (clause.recipes.length > 0 && /\b(?:signor|signora|sig|cliente)\b/u.test(t))) {
    if (clause.recipes.length === 0) return pickupList(clause, planDay(future, ctx));
    const time = timeOf(clause);
    if (time === 'ambiguous') return explain('A che ora è il ritiro? Riscrivi la prenotazione con un solo orario valido.');
    return build({ kind: 'booking', customer: customerName(clause), date: future?.iso ?? null, time, items: recipeItems });
  }

  // Un documento GIÀ in archivio (prima degli ordini: «confronta la fattura con
  // l'ordine» parla del documento). Il numero vale com'è scritto, mai per somiglianza.
  if (!clause.question && /\b(?:document\w*|fattur\w*|ddt|boll[ae]|anomali\w*)\b/u.test(t)) {
    const at = clause.tokens.findIndex((x) => /^(?:documento|fattura|ddt|bolla)$/u.test(x.norm));
    const after = at >= 0 ? clause.tokens.slice(at + 1, at + 4).filter((x) => !/^(?:n|nr|numero|num)$/u.test(x.norm)) : [];
    const number = after[0] && (after[0].kind === 'code' || after[0].kind === 'num') ? after[0].raw : null;
    const ref = { number, supplierId: supplier?.id ?? null, documentId: null };
    const direct = (actionId: string): Outcome => ({ type: 'write', frame: { kind: 'direct' }, notes, draft: { actionId, payload: ref } });
    // «applica i prezzi della fattura FT-12»: solo una fattura, solo il verbo esplicito.
    if (/\bprezz[oi]\b/u.test(t) && /\b(?:applic\w*|aggiorn\w*|riport\w*)\b/u.test(t) && /\bfattur\w*\b/u.test(t)) return direct('documents.apply_prices');
    if (/\banomali\w*\b/u.test(t) && /\b(?:risolt\w*|chiud\w*|sistemat\w*|a posto)\b/u.test(t)) return direct('documents.resolve_anomaly');
    if (/\b(?:confront\w*|abbin\w*|associ\w*)\b/u.test(t)) return direct('documents.match');
    if (/\barchivi\w*\b/u.test(t)) return direct('documents.archive');
  }

  // «invia la bozza a Molino», «annulla la bozza di Bianchi»: la bozza È l'ordine non ancora inviato.
  if (!clause.question && /\bbozz[ae]\b/u.test(t) && !/\bordin\w*\b|\briordin\w*\b/u.test(t)) {
    if (/\b(?:invia\w*|manda\w*|spedisci\w*|inoltra\w*)\b/u.test(t)) return build({ kind: 'order_ref', op: 'send', supplierId: supplier?.id ?? null, orderId: null });
    if (/\bannulla\b/u.test(t)) return build({ kind: 'order_ref', op: 'cancel', supplierId: supplier?.id ?? null, orderId: null });
  }

  // «cosa ha ordinato la signora Maria?»: un cliente non è un fornitore, sono le prenotazioni.
  if (/\bordin\w*\b/u.test(t) && /\b(?:signor\w*|sig|client[ei])\b/u.test(t) && clause.ingredients.length === 0 && !supplier) {
    return pickupList(clause, planDay(future, ctx));
  }

  // «registra 2 kg di farina senza ordine», «burro senza ordine»: merce arrivata fuori da un ordine anche senza il
  // verbo dell'arrivo. Non è una richiesta sugli ordini; qui arriva solo ciò che nessuna regola sopra ha già letto
  // (scarto, vendita, prenotazione, documento…). Anche la frase del sito ricopiata da sola («registra la merce in più
  // in un ricevimento senza ordine»): prodotto e quantità li chiede il quadro dell'arrivo.
  if (off && !clause.question && (clause.ingredients.length + clause.ingredientDoubts.length > 0
      || (clause.recipes.length + clause.recipeDoubts.length === 0
        && (clause.quantities.length > 0 || ENTRY_WORDS.test(t))))) {
    return arrivals();
  }
  // «registra 2 kg di farina senza ordine e 3 kg di burro sull'ordine»: un ordine NOMINATO accanto a «senza ordine»,
  // quale merce va dove? Un ordine chiesto o mosso («ordina…», «da ordinare: …», «prepara / invia / annulla l'ordine…»)
  // resta agli ordini qui sotto.
  if (WITHOUT_ORDER.test(t) && !off && !clause.question && clause.ingredients.length + clause.ingredientDoubts.length + clause.quantities.length > 0
      && otherOrderWords(t).every((w) => /^ordin[ei]$/u.test(w))
      && !/\b(?:prepar\w*|invia\w*|manda\w*|spedisci\w*|inoltra\w*|annulla\w*|apri\w*|bozz[ae])\b/u.test(t)) {
    return oneAtATime();
  }

  // Ordini d'acquisto
  if (/\bordin\w*\b|\briordin\w*\b/u.test(t)) {
    if (/\b(?:invia\w*|manda\w*|spedisci\w*|inoltra\w*)\b/u.test(t)) return build({ kind: 'order_ref', op: 'send', supplierId: supplier?.id ?? null, orderId: null });
    if (/\bannulla\b/u.test(t)) return build({ kind: 'order_ref', op: 'cancel', supplierId: supplier?.id ?? null, orderId: null });
    if (/\bapri\w*\b/u.test(t) && /\bricevimento\b/u.test(t)) return build({ kind: 'order_ref', op: 'open_receipt', supplierId: supplier?.id ?? null, orderId: null });
    if (clause.ingredients.length > 0 && !clause.question) {
      const picked = doubt(clause.supplierDoubts, 'supplier', (ref) => ({ kind: 'order', supplierId: ref.id, lines: ingredientItems, expectedDate: future?.iso ?? null }));
      if (picked) return picked;
      noteCorrections(ingredientItems);
      return build({ kind: 'order', supplierId: supplier?.id ?? null, lines: ingredientItems, expectedDate: future?.iso ?? null });
    }
    if (clause.ingredientDoubts.length > 0 && !clause.question) {
      const picked = doubt(clause.ingredientDoubts, 'ingredient', (ref) => ({
        kind: 'order', supplierId: supplier?.id ?? null, expectedDate: future?.iso ?? null,
        lines: [{ ingredientId: ref.id, amount: clause.quantities[0]?.amount ?? null, unit: clause.quantities[0]?.unit?.kind === 'stock' ? clause.quantities[0].unit.unit! : null }],
      }));
      if (picked) return picked;
    }
    return read('orders.status', { supplierId: supplier?.id ?? null });
  }
  if (/\bapri\w*\b/u.test(t) && /\bricevimento\b/u.test(t)) return build({ kind: 'order_ref', op: 'open_receipt', supplierId: supplier?.id ?? null, orderId: null });

  // Produzione
  if (/\bsettimana tipo\b/u.test(t) && /\bapplic\w*\b/u.test(t)) return { type: 'write', frame: { kind: 'direct' }, notes, draft: { actionId: 'production.apply_template', payload: {} } };
  if (/\b(?:fabbisogno|cosa (?:mi )?(?:serve|manca) per)\b/u.test(t)) return read('production.requirements', { date: planDay(future, ctx) });
  if (/\b(?:complet\w*|chiud\w*|conferm\w*)\b/u.test(t) && /\b(?:piano|produzione)\b/u.test(t)) {
    return { type: 'write', frame: { kind: 'direct' }, notes, draft: { actionId: 'production.plan_complete', payload: { planDate: planDay(future, ctx) } } };
  }
  const producedVerb = PRODUCED_VERB.test(t);
  const add = !producedVerb && addsToPlan(clause);
  if (add && (clause.recipes.length || clause.recipeDoubts.length) &&
      (PLAN_TOTAL.test(t) || clause.quantities.some(q => clause.tokens[q.start].negative))) return explain(ASK_PLAN_AMOUNT);
  const planVerb = add || /\b(?:facciamo|faremo|produciamo|prepariamo|da fare|in piano|pianific\w*|in produzione|metti\w*|aggiung\w*|servono|faccio|preparo)\b/u.test(t);
  if (producedVerb && future && future.iso > ctx.today) {
    return explain('Questa data è futura. Puoi preparare il piano e registrare la sfornata il giorno della produzione.');
  }
  const correction = producedVerb || (!future && !planVerb && clause.quantities.length >= 3)
    ? correctedProduction(clause, notes) : null;
  if (correction && 'type' in correction) {
    return producedVerb ? correction : explain('Vuoi modificare il piano o registrare una sfornata? Indica il prodotto, le dosi e i pezzi.');
  }
  const produced = correction ? [correction] : producedVerb ? producedItems(clause, rec, recipeItems) : null;
  if (!producedVerb && (future || planVerb) && rec.pairs.length) {
    // Le ricette dopo «lascia invariati» sono un vincolo, non altre righe a cui manca una quantità.
    const keep = clause.tokens.findIndex((x, i) => x.norm === 'lascia' && /^invariat[aeio]$/u.test(clause.tokens[i + 1]?.norm));
    if (keep >= 0) {
      if (clause.quantities.some(q => q.start > keep)) return explain('Scrivi solo le quantità che vuoi cambiare nel piano.');
      const first = rec.pairs.findIndex(p => p.mention.start > keep);
      if (first >= 0) recipeItems.splice(first);
    }
    if (add) {
      if (recipeItems.length > 1 && /\bin piu\b/u.test(t)) return explain(ASK_PLAN_AMOUNT);
      if (recipeItems.length === 1 && !clause.quantities.length && /\bun(?:a)? altra dose\b/u.test(t)) {
        recipeItems[0] = { ...recipeItems[0], amount: 1, unit: 'batches' };
      }
      // «Una dose in più di brioche»: la locuzione separa la quantità dal nome della ricetta.
      const [q] = rec.loose;
      if (q && recipeItems.length === 1 && clause.quantities.length === 1 &&
          /^in piu(?: di)?$/u.test(words(clause.tokens.slice(q.end, rec.pairs[0].mention.start)))) {
        recipeItems[0] = recipeItem({ mention: rec.pairs[0].mention, quantity: q });
      } else if (q) return explain(ASK_PLAN_AMOUNT);
      for (const item of recipeItems) item.planChange = 'add';
    }
  }
  if (recipeItems.some(i => i.amount !== null) || (clause.recipes.length > 0 && produced?.some(item => item.obtained != null))) {
    if (!correction) noteCorrections(recipeItems);
    if (producedVerb && produced) return build({ kind: 'produced', items: produced });
    if (future || planVerb) return build({ kind: 'plan', date: planDay(future, ctx), items: recipeItems });
    // Nessun verbo e nessuna data: restano plausibili due letture, e solo quelle.
    return {
      type: 'choice', notes,
      question: `${clause.said}: le metto nel piano di ${pageDayWord(ctx)} o sono già sfornate?`,
      options: [
        { label: `Piano di ${pageDayWord(ctx)}`, frame: { kind: 'plan', date: planDay(null, ctx), items: correction ? [{ ...correction, obtained: undefined }] : recipeItems } },
        { label: 'Già sfornate', frame: { kind: 'produced', items: produced ?? producedItems(clause, rec, recipeItems) } },
      ],
    };
  }
  // «Ne sono uscite 54 invece di 60», «ho sfornato 92 pezzi rispetto ai 100 previsti», senza dire di che cosa: il
  // prodotto e le dosi li riconosce production.output_actual dal piano di oggi (e chiede se sono più d'uno).
  if (producedVerb && clause.recipes.length === 0 && clause.recipeDoubts.length === 0 && clause.ingredients.length === 0 &&
      clause.strangers.length === 0 && clause.quantities.length > 0) {
    const said = outputWithoutProduct(clause);
    if (said && !future) return { type: 'write', frame: { kind: 'direct' }, notes, draft: { actionId: 'production.output_actual', payload: { ...said } } };
    return explain('Di quale prodotto? Riscrivimelo con il nome, ad esempio «ho sfornato 92 brioche su 100 previste».');
  }
  if (clause.recipeDoubts.length > 0 && clause.quantities.length > 0) {
    const q = clause.quantities[0];
    const picked = doubt(clause.recipeDoubts, 'recipe', (ref) => {
      const item = recipeItem({ mention: { ref, start: 0, end: 0, full: true, fuzzy: false, qualifier: null }, quantity: q });
      if (add) item.planChange = 'add';
      return producedVerb ? { kind: 'produced', items: [item] } : { kind: 'plan', date: planDay(future, ctx), items: [item] };
    });
    if (picked) return picked;
  }
  if (!producedVerb && /\b(?:piano|in produzione|facciamo|faremo|produciamo|prepariamo|da fare|pianific\w*|faccio|preparo)\b/u.test(t)) {
    const choice = planNameChoice(clause, ctx, planDay(future, ctx), add, notes);
    if (choice) return add && PLAN_TOTAL.test(t) ? explain(ASK_PLAN_AMOUNT) : choice;
  }
  if (/\b(?:piano|produzione|facciamo|in forno|da fare|in programma)\b/u.test(t) && (clause.question || /\b(?:mostra\w*|fammi vedere|dimmi|vedere)\b/u.test(t) || clause.recipes.length === 0)) {
    return read('production.plan_view', { date: planDay(future, ctx) });
  }

  // Altre consultazioni
  if (/\b(?:cosa manca|sotto scorta|scorte basse|da riordinare|cosa devo ordinare|sotto soglia)\b/u.test(t)) return read('inventory.low_stock');
  if (/\b(?:scad\w*|in scadenza)\b/u.test(t) && !/\b(?:document\w*|fattur\w*|ddt|boll[ae])\b/u.test(t)) return read('inventory.expiring');
  if (/\b(?:document\w*|fattur\w*|ddt|boll[ae]|anomali\w*)\b/u.test(t)) {
    // «fatture da verificare» / «DDT da controllare»: solo quel tipo; altrimenti tutti.
    const invoices = /\bfattur\w*\b/u.test(t);
    const notes_ = /\b(?:ddt|boll[ae])\b/u.test(t);
    return read('documents.query', invoices !== notes_ ? { documentType: invoices ? 'invoice' : 'delivery_note' } : {});
  }
  if (/\bricevimenti\b/u.test(t)) return read('receipts.query');
  const counterIds = [...new Set(clause.recipes.map(r => r.ref.id))].slice(0, 20);
  if (/\b(?:rimanenz\w*|al banco|invenduto)\b/u.test(t)) return read('counter.remaining', counterIds.length ? { recipeIds: counterIds } : {});
  if (/\b(?:riepilogo|come va|com e andata|situazione|come siamo messi)\b/u.test(t)) return read('summary.today');
  // Il banco è quello di OGGI: una domanda su un altro periodo non riceve il banco di oggi.
  if (counterIds.length > 0 && /\b(?:quant[oaie])\b/u.test(t) && salesPeriod(t, ctx.today).label === 'oggi') return read('counter.remaining', { recipeIds: counterIds });

  // Solo un ingrediente con una quantità: conteggio o arrivo? Si chiede fra quei due.
  if (clause.ingredients.length === 1 && ing.pairs[0].quantity && clause.recipes.length === 0) {
    return ingredientQuantityChoice(clause.ingredients[0].ref, ingredientItems[0], notes);
  }
  if (clause.ingredients.length > 0 && clause.question) return read('inventory.stock', { ingredientProductIds: clause.ingredients.map((m) => m.ref.id) });

  // «E per la crostata» senza una consultazione recente a cui agganciarla: si chiede, non si indovina.
  if (FOLLOW_LEAD.test(t) && elliptical(clause)) return noReference(clause);

  // Nessuna operazione del registro: se è una funzione che sta solo sul sito, si dice dove.
  const elsewhere = guideFor(t, 'late');
  if (elsewhere) return explain(elsewhere.reply);

  return { type: 'unknown', said: clause.said };
}

/** Più frasi sulla stessa operazione → un quadro solo (una conferma). */
function merge(outcomes: Outcome[], ctx: InterpretContext): Outcome[] {
  const out: Outcome[] = [];
  for (const o of outcomes) {
    if (o.type === 'write') {
      const same = out.find((p): p is Extract<Outcome, { type: 'write' }> => p.type === 'write' && p.frame.kind === o.frame.kind && (
        (p.frame.kind === 'plan' && o.frame.kind === 'plan' && !p.frame.stockCount && !o.frame.stockCount && p.frame.date === o.frame.date) ||
        (p.frame.kind === 'order' && o.frame.kind === 'order' && p.frame.supplierId === o.frame.supplierId) ||
        (p.frame.kind === 'sale' && o.frame.kind === 'sale')));
      if (same) {
        let merged: Frame | null = null;
        if (same.frame.kind === 'plan' && o.frame.kind === 'plan') merged = { ...same.frame, items: [...same.frame.items, ...o.frame.items] };
        if (same.frame.kind === 'order' && o.frame.kind === 'order') merged = { ...same.frame, lines: [...same.frame.lines, ...o.frame.lines] };
        if (same.frame.kind === 'sale' && o.frame.kind === 'sale') merged = { ...same.frame, lines: [...same.frame.lines, ...o.frame.lines] };
        if (merged) {
          out[out.indexOf(same)] = buildFrame(merged, ctx.catalog, [...same.notes, ...o.notes]);
          continue;
        }
      }
    }
    out.push(o);
  }
  return out;
}

/** «chi ha mandato l'ordine?», «chi ha applicato la settimana tipo?»: una domanda su chi ha fatto qualcosa. */
const WHO_DID = /^chi (?:\w+ )?(?:ha|hanno|aveva|avevano) (?:gia )?\w+(?:at|ut|it|ert|us|tt|ss|st)[oaie]\b/u;

// ── Domande su qualcosa di GIÀ FATTO ─────────────────────────────────────────
// «le 40 brioche di domani le ha messe qualcuno?», «risultano sfornate?», «è stata registrata la consegna?»: chi scrive
// vuole sapere se una cosa è stata fatta, non farla. Le regole di `operate()` guardano prodotto, quantità e verbo e la
// prendono per il comando: qui, dopo, la proposta diventa la consultazione che può rispondere.
//   CON «?» basta uno di questi: «qualcuno» con un passato; «risulta/risultano»; il passivo «è stato/sono state +
//   participio»; «hai/avete/hanno/abbiamo/è/sono + già|poi|mai + participio»; «hai/avete + participio».
//   SENZA «?» un passato è di norma un RACCONTO, cioè l'operazione («sono state sfornate 24 brioche», «è stato buttato
//   1 kg di burro», «ho già sfornato le 24 brioche», «abbiamo poi sfornato 24 brioche»). Resta una domanda solo se:
//   • si parla della REGISTRAZIONE e non del fatto: passivo o «qualcuno» con registrato/segnato/inserito/annotato/messo,
//     oppure «è già stato fatto»;
//   • «risulta/risultano» (non «mi risulta che…», che riferisce un fatto);
//   • «abbiamo poi contato le mandorle»: «poi» + participio senza nessuna quantità da registrare;
//   • «sono già arrivati I 30 kg»: essere + già + participio + articolo + numero (una quantità nota, non una notizia).
const DONE = String.raw`\w+(?:at|ut|it|tt|ss|st|ert|ers|es)[oaie]`;
const RECORDED = String.raw`(?:registrat|segnat|inserit|annotat|mess)[oaie]`;
const SOMEONE_DID = /\bqualcun[oa]\b/u;
const AUXILIARY = /\b(?:ha|hanno|abbia|abbiano)\b/u;
const RESULTS = /\brisult(?:a|ano|ava|avano|i|ino)\b(?! che\b)/u;
const PASSIVE_DONE = new RegExp(String.raw`\b(?:e|sono|era|erano|sia|siano) (?:(?:gia|poi|mai|ancora) )?stat[oaie] (?:(?:gia|poi|mai) )?${DONE}\b`, 'u');
const ASKED_DONE = new RegExp(String.raw`\b(?:hai|ha|abbiamo|avete|hanno|e|sono|siamo) (?:gia|poi|mai) ${DONE}\b|^(?:hai|avete) ${DONE}\b`, 'u');
const PASSIVE_RECORDED = new RegExp(String.raw`\b(?:e|sono|era|erano) (?:(?:gia|poi|mai|ancora) )?stat[oaie] (?:(?:gia|poi|mai) )?${RECORDED}\b|\b(?:e|sono) gia stat[oaie] fatt[oaie]\b`, 'u');
const SOMEONE_RECORDED = new RegExp(String.raw`\b${RECORDED}\b`, 'u');
const DONE_AFTERWARDS = new RegExp(String.raw`\b(?:abbiamo|avete|hanno|ha|hai) poi ${DONE}\b`, 'u');
const DONE_KNOWN_QUANTITY = new RegExp(String.raw`\b(?:e|sono) gia ${DONE} (?:il|lo|la|i|gli|le|l) \d`, 'u');

function asksWhetherDone(clause: Clause): boolean {
  const t = clause.text;
  const someone = SOMEONE_DID.test(t) && AUXILIARY.test(t);
  if (clause.question) return someone || RESULTS.test(t) || PASSIVE_DONE.test(t) || ASKED_DONE.test(t);
  return RESULTS.test(t) || PASSIVE_RECORDED.test(t) || (someone && SOMEONE_RECORDED.test(t))
    || (DONE_AFTERWARDS.test(t) && clause.quantities.length === 0) || DONE_KNOWN_QUANTITY.test(t);
}

/** La consultazione che risponde a «è già stato fatto?», dal quadro che la proposta avrebbe aperto. */
function whetherDone(o: Outcome, clause: Clause, ctx: InterpretContext): Outcome | Outcome[] {
  const frame = o.type === 'write' ? o.frame : o.type === 'ask' ? o.pending.frame : o.type === 'choice' ? o.options[0]?.frame : null;
  const movements = (ingredientId: string, kind: 'all' | 'waste') => read('inventory.movements', { ...movementsPeriod(clause.text, ctx.today), kind, ingredientProductIds: [ingredientId] });
  switch (frame?.kind) {
    case 'check': return o;
    case 'plan': return read('production.plan_view', { date: frame.date });
    // Ciò che è stato sfornato oggi sta nel registro del banco: pezzi prodotti, venduti e rimasti (il piano di oggi
    // direbbe le dosi previste, non i pezzi ottenuti).
    case 'produced': return read('counter.remaining');
    case 'preparation': return read('production.preparations', frame.recipeId ? { recipeId: frame.recipeId } : {});
    case 'order': case 'order_ref': return read('orders.status', { supplierId: frame.supplierId ?? clause.suppliers[0]?.ref.id ?? null });
    case 'arrival': return frame.ingredientId ? movements(frame.ingredientId, 'all') : read('receipts.query');
    // Il magazzino non ha una voce «conteggio»: un conteggio salvato è una rettifica. Lo si dice, poi si mostrano i movimenti.
    case 'count': return [movements(frame.item.ingredientId, 'all'), explain('Un conteggio salvato compare fra i movimenti come «rettifica manuale», con la differenza rispetto a prima.')];
    case 'waste': return movements(frame.item.ingredientId, 'waste');
    default: return explain('È una domanda su qualcosa di già fatto: da qui non apro nessuna operazione. Posso dirti che cosa risulta registrato: «a che punto sono gli ordini?», «piano di domani», «ultimi movimenti del burro», «prenotazioni di domani».');
  }
}

/** Una frase che riprende ciò che la precedente chiedeva («registrala di nuovo», «al suo posto», «poi mandali a…»). */
const LEANS_BACK = /\b(?:(?:registr|reinserisc|inserisc|sostitu|corregg|riscriv|mand|invi|spedisc|inoltr|caric|segn|scriv|aggiung|rimett|mett|rifa|ricre|cre)(?:a|i|e|al|il|el|l)?(?:l[oaie]|gli|ne|mel[oaie]|cel[oaie]|glie?l[oaie])|di nuovo|da capo|al suo posto|al posto suo|al loro posto|corrett[oaie]|giust[oaie]|poi|quindi|cosi)\b/u;

// ── Un comando CITATO non è un comando ───────────────────────────────────────
// «nel messaggio c'è scritto “annulla l'ordine a Bianchi”», «scrivi nella frase «annulla l'ordine a Bianchi»»: chi
// scrive parla di un TESTO. Le regole vedono solo le parole (il testo ripiegato non ha più le virgolette) e aprirebbero
// l'anteprima dell'operazione citata. Si decide qui, sul testo com'è scritto, PRIMA di ogni regola. È una citazione
// solo se valgono TUTTE:
//   • fra virgolette (« » “ ” „ " ') ci sono almeno due parole che DA SOLE aprono una proposta;
//   • il resto del messaggio, da solo, non ne apre nessuna (un comando vero accanto a una citazione resta il comando;
//     un messaggio tutto fra virgolette è il comando incollato);
//   • il messaggio intero aprirebbe ESATTAMENTE la proposta della citazione: il resto non le aggiunge nulla. Così
//     «il DDT dice "10 kg di burro", ne sono arrivati 8», «metti "40 brioche" per domani» e «il cliente ha detto
//     "10 crostate per sabato" a nome Rossi» restano ciò che erano: le virgolette lì portano un dato, non un comando.
// L'apostrofo fra due lettere non apre né chiude nulla. Senza virgolette vale lo stesso solo dopo «nella frase», «la
// frase dice», «il testo dice»; «sulla bolla c'è scritto 10 kg di burro, ne sono arrivati 8» è il modo normale di
// leggere un documento e non è mai una citazione, come «Bianchi ha scritto: annulla l'ordine» (una richiesta riferita).
// La risposta è una spiegazione chiusa: non passa dal modello, che potrebbe restituire proprio il comando citato.
const QUOTED_SPAN = /(?<![\p{L}\d])(?:«([^«»\n]{3,200})»|[“„]([^“”„\n]{3,200})[”“]|"([^"\n]{3,200})"|['‘]([^\n]{3,200}?)['’](?![\p{L}\d]))/gu;
const TEXT_SAYS = /(?:\bnella\s+frase|\bla\s+frase\s+dice|\bil\s+testo\s+dice)\s*:?\s+/iu;
/** Ciò che una lettura proporrebbe di scrivere, senza le parole con cui è stato detto. */
const proposals = (outcomes: Outcome[]): string[] => outcomes.flatMap((o) => (
  o.type === 'write' ? [JSON.stringify(o.frame)]
    : o.type === 'ask' ? [JSON.stringify([o.pending.field, o.pending.frame])]
      : o.type === 'choice' ? [JSON.stringify(o.options.map((x) => x.frame))] : []
));
const cited = (phrase: string): Outcome[] => [{
  type: 'unknown', explained: true, citedCommand: true,
  said: `«${phrase.trim()}» è una frase citata: non la eseguo e non tocco nulla. Se vuoi che lo faccia, scrivimela da sola, come comando.`,
}];

function citedCommand(text: string, ctx: InterpretContext): Outcome[] | null {
  const spans = [...text.matchAll(QUOTED_SPAN)].map((m) => ({ whole: m[0], inner: (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').trim() }));
  const phrases = spans.filter((x) => x.inner.split(/\s+/u).length >= 2);
  const says = TEXT_SAYS.exec(text);
  if (phrases.length === 0 && !says) return null;
  const whole = proposals(interpretWhole(text, ctx)).join('|');
  if (!whole) {
    if (/\b(?:messaggio|testo|frase)\b/iu.test(text) && text.includes('?')) {
      const command = phrases.find(x => proposals(interpretWhole(x.inner, ctx)).length);
      if (command) return cited(command.inner);
    }
    // Una data del piano citata dopo la sfornata non sposta il fatto in avanti.
    if (phrases.length === 1) {
      const outside = interpretWhole(text.replace(phrases[0].whole, ' '), ctx);
      const quoted = interpretWhole(phrases[0].inner, ctx);
      if (outside.length === 1 && outside[0].type === 'write' && outside[0].frame.kind === 'produced'
          && quoted.length === 1 && quoted[0].type === 'write' && quoted[0].frame.kind === 'plan') return outside;
    }
    return null;
  }
  const sameAsWhole = (part: string) => proposals(interpretWhole(part, ctx)).join('|') === whole;
  const silent = (part: string) => proposals(interpretWhole(part, ctx)).length === 0;
  if (phrases.length > 0) {
    const outside = phrases.reduce((rest, x) => rest.replace(x.whole, ' '), text);
    const command = /\p{L}/u.test(outside) && silent(outside) ? phrases.find((x) => sameAsWhole(x.inner)) : undefined;
    if (command) return cited(command.inner);
  }
  if (says) {
    const after = text.slice(says.index + says[0].length).replace(/^["'«“„‘\s]+|["'»”“’\s]+$/gu, '');
    if (after && sameAsWhole(after) && silent(text.slice(0, says.index))) return cited(after);
  }
  return null;
}

// ── Un comando RIPORTATO va chiarito ─────────────────────────────────────────
// «Nel messaggio c'è scritto annulla l'ordine a Bianchi», scritto o dettato (il vocale trascritto non ha virgolette):
// può voler dire «annullalo» o «guarda che cosa mi hanno scritto». Non si sceglie al posto di chi scrive e non si apre
// l'anteprima: si chiede, e nessuna proposta di scrittura esiste finché non risponde «Voglio annullarlo». Vale solo se
// TUTTE: dopo «c'è scritto» / «sta scritto» c'è un comando che comincia con un verbo («annulla…», «ordina…») e che da
// solo apre UNA proposta completa; quella proposta è esattamente quella del messaggio intero; ciò che precede non ne
// apre nessuna. Così «sulla bolla c'è scritto 10 kg di burro, ne sono arrivati 8» (un dato letto da un foglio, senza
// verbo) resta l'arrivo che era. Con le virgolette vale la regola della citazione, qui sopra.
const WRITTEN = /\b(?:c\s*['’]?\s*[èeé]|sta)\s+scritt[oa]\b\s*:?\s*/iu;

function reportedCommand(text: string, ctx: InterpretContext): Outcome[] | null {
  const says = WRITTEN.exec(text);
  if (!says) return null;
  const after = text.slice(says.index + says[0].length).replace(/^["'«“„‘\s]+|["'»”“’.!\s]+$/gu, '');
  const first = fold(after.split(/\s+/u)[0] ?? '').replace(/[^\p{L}]/gu, '');
  if (!after || !VERB_START.test(first)) return null;
  const alone = interpretWhole(after, ctx);
  const command = alone.length === 1 && alone[0].type === 'write' ? alone[0] : null;
  if (!command) return null;
  if (proposals(interpretWhole(text, ctx)).join('|') !== proposals(alone).join('|')) return null;
  if (proposals(interpretWhole(text.slice(0, says.index), ctx)).length > 0) return null;
  const frame = command.frame;
  if (frame.kind === 'order_ref' && frame.op === 'cancel') {
    const supplier = ctx.catalog.suppliers.find((s) => s.id === frame.supplierId)?.name;
    return [{
      type: 'reported', said: after, command, confirmLabel: 'Voglio annullarlo',
      question: `Vuoi annullare l'ordine${supplier ? ` a ${supplier}` : ''} o stai riportando il messaggio?`,
    }];
  }
  return [{ type: 'reported', said: after, command, confirmLabel: 'Voglio farlo', question: `«${after}»: vuoi che lo faccia o stai riportando il messaggio?` }];
}

const invalidStockQuantity = () => explain('Hai indicato una quantità negativa. Per un arrivo scrivi quanto è entrato. Per un conteggio scrivi quanto resta, anche zero.');

/** Un totale e due quote dichiarate. Ogni quota deve indicare a quale ricevimento appartiene. */
function splitArrival(clause: Clause, ctx: InterpretContext): Outcome[] {
  const [total, first, second] = clause.quantities;
  const [product] = clause.ingredients;
  const unclear = () => [explain("Indica un prodotto, il totale con l’unità e quanto va sull’ordine e quanto senza ordine. Per esempio «7 kg di burro, 4 sull’ordine e 3 senza».")];
  if (clause.quantities.length !== 3 || !product || clause.ingredients.length !== 1 || product.qualifier ||
      clause.ingredientDoubts.length || clause.strangers.length || clause.recipes.length || clause.recipeDoubts.length ||
      clause.suppliers.length > 1 || clause.supplierDoubts.length || /\b(?:lotto|scadenza|ddt)\b/u.test(clause.text) ||
      total.unit?.kind !== 'stock' || !total.unit.unit || clause.quantities.some(q =>
        !(q.amount > 0) || q.unitHole || (q.unit && q.unit.kind !== 'stock'))) return unclear();
  const unit = total.unit.unit;
  const role = (from: number, to: number) => {
    const tail = words(clause.tokens.slice(from, to)).replace(/ e$/u, '');
    if (/^senza(?: (?:l )?ordine)?$/u.test(tail)) return 'loose';
    if (ON_ORDER.test(tail) && !tail.replace(ON_ORDER, '').trim()) return 'order';
    return null;
  };
  const a = role(first.end, second.start);
  const b = role(second.end, clause.tokens.length);
  if (!a || !b || a === b) return unclear();
  const amounts = [first, second].map(q => convertQty(q.amount, q.unit?.unit ?? unit, unit));
  const [x, y] = amounts;
  if (!x || !y || !convertQty(total.amount, unit, product.ref.unit)) return unclear();
  if (Math.abs(total.amount - x - y) > 0.00005) {
    return [explain(`Hai indicato ${formatQty(total.amount)} ${unit} in tutto. Le due parti sommano ${formatQty(x + y)} ${unit}. Quali quantità devo usare?`)];
  }
  const part = (amount: number, withoutOrder: boolean) => buildFrame({
    kind: 'arrival', ingredientId: product.ref.id, supplierId: clause.suppliers[0]?.ref.id ?? null,
    orderId: null, received: { amount, unit }, expected: null, lotNumber: null, expiryDate: null,
    restNote: null, withoutOrder, split: true,
  }, ctx.catalog);
  return [part(a === 'order' ? x : y, false), part(a === 'loose' ? x : y, true)];
}

/** Un nome dichiarato non si può accorciare alla prima parola in comune con un altro fornitore. */
function namedDelivery(text: string, ctx: InterpretContext): Outcome[] | null {
  const sender = /^\s*(.+?)\s+(?:mi|ci)\s+ha\s+(?:mandat[oaie]|consegnat[oaie]|spedit[oaie]|portat[oaie])\s+(.+)$/iu.exec(text);
  const total = /\btutt[oaie]\b/iu.test(text);
  const end = total
    ? /\b(?:per|da|dall[ao]?|dall[’']|ordine\s+(?:di|del|della))\s+(.+?)\s*[.!]*$/iu.exec(text)
    : /\b(?:da|dal|dalla|sull[’']ordine\s+(?:di|del|della))\s+([\p{L}][\p{L} .'’]+?)\s*[.!]*$/iu.exec(text);
  const before = /\b(?:da|dal|dalla)\s+([\p{L}][\p{L} .'’]+?)\s+(?=\d)/iu.exec(text);
  const named = (sender?.[1] ?? end?.[1] ?? before?.[1])?.replace(/^(?:il )?fornitore\b\s*/iu, '').trim();
  if (!named || /^(?:ddt|d\s*d\s*t|bolla|documento|fattura)$/iu.test(named)) return null;
  const normalize = (s: string) => fold(s).replace(/[^\p{L}\d]+/gu, ' ').trim();
  const name = normalize(named);
  const exact = ctx.catalog.suppliers.filter(s => normalize(s.name) === name);
  const matches = exact.length ? exact : ctx.catalog.suppliers.filter(s => (' ' + normalize(s.name) + ' ').includes(' ' + name + ' '));
  if (!matches.length) return [explain(`Non trovo «${named}» tra i fornitori. Puoi indicare il nome di un fornitore già presente se è lo stesso, oppure inviare il DDT per archiviarlo. Non ho creato un fornitore né caricato merce.`)];
  if (matches.length > 1) return [explain(`Quale fornitore intendi fra ${matches.slice(0, 3).map(s => s.name).join(', ')}? Scrivi il nome completo insieme all’arrivo.`)];
  if (sender) return interpretWhole(`Sono arrivati ${sender[2]} da ${matches[0].name}`, ctx);
  return null;
}

const STOCK_DELIVERY = /\b(?:arrivat[oaie]|consegnat[oaie]|ricevut[oaie])\b/u;
const NOT_DELIVERED = /\b(?:manca(?:no|nt[ei])?|assent[ei]|in meno|(?:non|mai) (?:sono |e |ancora |stat[oaie] )*(?:arrivat[oaie]|consegnat[oaie]|ricevut[oaie]))\b/u;
const END_OF_SHIFT = /\b(?:(?:finit[oa]|terminat[oa]|conclus[oa]|chius[oa]) (?:il |la |un |una )?(?:turno|giornata|lavoro|produzione)|(?:turno|giornata) (?:finit[oa]|terminat[oa]|conclus[oa]|chius[oa])|fine (?:del |della )?(?:turno|giornata))\b/u;

/** Un prodotto assente non eredita il «ricevuti» della prima riga. Si mantiene solo una parte autonoma e certa. */
function partialDelivery(clause: Clause, ctx: InterpretContext): Outcome[] {
  const unclear = () => [explain('Ho letto anche merce mancante. Per il carico indicami solo i prodotti e le quantità che hai ricevuto.')];
  const at = clause.tokens.findIndex(t => /^[,;]$/u.test(t.norm) || /^(?:ma|e)$/iu.test(t.raw));
  if (at < 1 || clause.suppliers.length || clause.supplierDoubts.length || clause.strangers.length ||
      /\b(?:ordine|ddt|bolla|lotto|da|dal|dalla)\b/u.test(clause.text)) return unclear();
  const parts = [clause.tokens.slice(0, at), clause.tokens.slice(at + 1)].map(tokens => analyse(tokens, ctx));
  const arrived = parts.find(p => STOCK_DELIVERY.test(p.text) && !NOT_DELIVERED.test(p.text));
  const missing = parts.find(p => NOT_DELIVERED.test(p.text));
  if (!arrived || !missing || parts.some(p => p.ingredients.length !== 1 || p.ingredients[0].qualifier ||
      p.ingredientDoubts.length || p.recipes.length || p.recipeDoubts.length || p.quantities.length !== 1 ||
      p.quantities[0].unit?.kind !== 'stock') || arrived.ingredients[0].ref.id === missing.ingredients[0].ref.id) return unclear();
  const result = interpretWhole(arrived.said, ctx);
  const [certain] = result;
  if (result.length !== 1 || certain.type !== 'write' || certain.frame.kind !== 'arrival' ||
      certain.frame.ingredientId !== arrived.ingredients[0].ref.id) return unclear();
  return [{ ...certain, notes: [...certain.notes, `${missing.ingredients[0].ref.name} non è nel carico perché hai indicato che manca.`] }];
}

/** «Ho finito il burro» riguarda una sola scorta. L'eventuale inciso «la farina sta finendo» non è un movimento. */
function finishedStock(clause: Clause, ctx: InterpretContext): Outcome[] | null {
  const target = clause.text.match(/(?:^|\b(?:segna|registra|annota) (?:che )?)(?:ho|abbiamo) finit[oaie] (.+)$/u);
  const measured = /\bfinit[oaie]$/u.test(clause.text) && clause.quantities.length === 1;
  if (!target && !measured) return null;
  const part = target ? analyse(tokenize(target[1]), ctx) : clause;
  if (part.recipes.length || part.recipeDoubts.length || part.ingredients.length !== 1 || part.ingredientDoubts.length ||
      part.strangers.length || part.ingredients[0].qualifier || part.quantities.length > 1) return null;
  const ingredient = part.ingredients[0];
  const ref = ingredient.ref;
  // «Ho finito il lavoro con 2 kg di burro» non dice di aver finito il burro.
  const used = spans([ingredient, ...part.quantities]);
  const remaining = words(part.tokens.filter((_, i) => !used.has(i)));
  const glue = remaining.replace(/(?:^| )finit[oaie]$/u, '');
  if (!/^(?:il|la|lo|i|gli|le|l|di|del|della|dello)?$/u.test(glue)) {
    return target && part.quantities.length ? [explain(`Quanta merce resta di ${ref.name}? Indica la quantità che hai contato.`)] : null;
  }
  const item = { ingredientId: ref.id, amount: 0, unit: ref.unit };
  const empty: Frame = { kind: 'count', item };
  const [q] = part.quantities;
  if (!q) return [buildFrame(empty, ctx.catalog, [`Ho capito che di ${ref.name} non resta nulla. Conferma solo se hai verificato il saldo.`])];
  if (q.unit?.kind !== 'stock' || !q.unit.unit || !(q.amount > 0) || !convertQty(q.amount, q.unit.unit, ref.unit)) {
    return [explain(`Quanto resta di ${ref.name}? Indica la quantità in ${ref.unit}, anche zero.`)];
  }
  const qty = `${formatQty(q.amount)} ${q.unit.unit}`;
  return [{
    type: 'choice', notes: [],
    question: `Ho letto ${qty} di ${ref.name}. Non ne resta più o hai scartato questa quantità? Se l’hai usata in produzione, verifica lo scarico prima di registrare uno scarto.`,
    options: [
      { label: 'Saldo a zero', frame: empty },
      { label: `Scarto ${qty}`.slice(0, 20), frame: { kind: 'waste', target: 'ingredient', reason: 'Altro',
        item: { ingredientId: ref.id, amount: q.amount, unit: q.unit.unit } } },
    ],
  }];
}

/** Questi dati vanno letti dalla richiesta originale, prima di completare una domanda precedente. */
export function protectedStockRequest(text: string, ctx: InterpretContext): Outcome[] | null {
  const raw = fold(text);
  // Un «acconto ricevuto» non è una consegna da parte di un fornitore omonimo.
  if (/\b(?:accont[oi]|caparr[ae]|sald[oi]|pagament[oi]) (?:gia )?ricevut[oaie]\b/u.test(raw)) return null;
  // «Segna la prenotazione di Rossi consegnata» è un ritiro, anche se fra i fornitori c'è un Rossi.
  if (/\b(?:prenot\w*|ritir\w*|fattur[ae]|preventiv[oi]|prezz[oi])\b/u.test(raw) &&
      !/\b(?:arrivat[oaie]|ricevut[oaie]|carica)\b/u.test(raw)) return null;
  if (!END_OF_SHIFT.test(raw) && !NOT_DELIVERED.test(raw) &&
      !/\b(?:arrivat[oaie]|consegnat[oaie]|ricevut[oaie]|mandat[oaie]|spedit[oaie]|portat[oaie]|finit[oaie]|carica|ordine)\b|[-−]\s*\d|\bmeno\b/u.test(raw)) return null;
  const names = [...ctx.catalog.recipes, ...ctx.catalog.ingredients, ...ctx.catalog.suppliers].map(r => r.name);
  const tokens = tokenize(text, buildVocabulary(names));
  const clause = analyse(tokens, ctx);
  if (negativeAmount(tokens) && (clause.ingredients.length || clause.ingredientDoubts.length ||
    /\b(?:arrivat[oaie]|ricevut[oaie]|carica|consegnat[oaie]|ordine)\b/u.test(clause.text) ||
    clause.quantities.some(q => q.unit?.kind === 'stock' && q.unit.unit !== 'pz'))) return [invalidStockQuantity()];
  const ignored = notAnOperation(clause);
  const sent = /\b(?:mi|ci) ha (?:mandat[oaie]|consegnat[oaie]|spedit[oaie]|portat[oaie])\b/u.test(clause.text)
    && (clause.quantities.length || clause.strangers.length || clause.ingredients.length) > 0;
  if (clause.question || clause.hasHole || forbidden(clause) || (ignored && !(ignored.type === 'ignored' && ignored.reason === 'statement' && sent)) ||
      /[«»"“”]|\b(?:dice|scritto|detto|riferito|se)\b/u.test(raw)) return null;
  const t = clause.text;
  if (NOT_DELIVERED.test(t) && clause.quantities.length && (STOCK_DELIVERY.test(t) ||
      (/\bmancant[ei]\b/u.test(t) && !/\b(?:ordin\w*|compr\w*|prepar\w*)\b/u.test(t)))) return partialDelivery(clause, ctx);
  if (END_OF_SHIFT.test(t) && clause.ingredients.length && clause.quantities.length &&
      !STOCK_DELIVERY.test(t) && !COUNTED.test(t) && !clause.recipes.length) {
    const [q] = clause.quantities;
    const amount = clause.ingredients.length === 1 && clause.quantities.length === 1 && q.unit?.kind === 'stock'
      ? `${formatQty(q.amount)} ${q.unit.unit} di ${clause.ingredients[0].ref.name}` : 'le quantità indicate';
    return [explain(`A fine turno hai contato ${amount}? Se vuoi aggiornare il magazzino, scrivi «ho contato» con la quantità rimasta.`)];
  }
  if (/\bfinit[oaie]\b/u.test(t)) return finishedStock(clause, ctx);
  if (sent || /\b(?:arrivat[oaie]|ricevut[oaie]|consegnat[oaie]|carica)\b/u.test(t)) {
    const named = namedDelivery(text, ctx);
    if (named) return named;
    if ((clause.quantities.length || /\btutt[oaie]\b/u.test(t)) && (clause.supplierDoubts.length || clause.suppliers.length > 1)) {
      return [explain('A quale fornitore si riferisce l’arrivo? Scrivimi il nome completo insieme alla merce ricevuta.')];
    }
    if (ON_ORDER.test(t) && /\bsenza\b/u.test(t) && (clause.strangers.length || clause.quantities.length >= 3 || /\bsenza$/u.test(t))) {
      return splitArrival(clause, ctx);
    }
    if (/\btutt[oaie]\b/u.test(t) && /\b(?:per|da|dal|dalla|ordine di)$/u.test(t)) {
      return [explain('Per quale fornitore è arrivato tutto? Indica il nome che usi nel gestionale.')];
    }
    if (/\btutt[oaie]\b/u.test(t) && !clause.quantities.length && clause.suppliers.length === 1) return interpretWhole(text, ctx);
  }
  if (/\b(?:arrivat[oaie]|ricevut[oaie]|consegnat[oaie])\b/u.test(t) &&
      /\b(?:aspettav\w*|ordinat\w*|dovevano|attes[oi])\b/u.test(t) && clause.quantities.length === 2) {
    return interpretWhole(text, ctx);
  }
  return null;
}

/** Il numero conserva prefisso, zeri e separatori. Il sito può passare un
 * riferimento univoco. La verifica IVA prepara solo il riepilogo. */
export function invoiceRequest(text: string): Outcome[] | null {
  const found = /^(?:(apri|mostra|mostrami)\s+(?:la\s+)?|(?:verifica|controlla|conferma|salva)\s+(?:l['’]\s*)?(?:(?:il\s+)?riepilogo\s+|(?:la\s+)?stima\s+)?iva\s+(?:(?:della|sulla|per la)\s+)?)fattura\s+(?:(?:n|nr|numero)\.?\s+)?(#[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|(?=[a-z\d./_-]*\d)[a-z\d][a-z\d./_-]{0,99})$/iu.exec(text.trim());
  if (!found) return null;
  const payload = found[2].startsWith('#') ? { documentId: found[2].slice(1).toLowerCase() } : { number: found[2] };
  return found[1]
    ? [{ type: 'read', draft: { actionId: 'documents.invoice_steps', payload } }]
    : [{ type: 'write', frame: { kind: 'direct' }, notes: [], draft: { actionId: 'documents.confirm_vat', payload } }];
}

// Solo una richiesta esplicita e completa. Il numero resta esattamente quello scritto.
export function ddtPriceRequest(text: string): Outcome[] | null {
  const match = /^(?:usa|applica|utilizza|aggiorna)\s+(?:i\s+)?prezzi\s+(?:provvisori\s+)?(?:del|dal)\s+ddt\s+(?:(?:n|nr|numero)\.?\s+)?([a-z0-9][a-z0-9./_-]{0,99})(?:\s+per\s+(?:il\s+costo\s+delle|le)\s+ricette)?$/iu.exec(text.trim());
  if (!match) return null;
  return [{ type: 'write', frame: { kind: 'direct' }, notes: [], draft: {
    actionId: 'documents.apply_ddt_prices', payload: { number: match[1], documentId: null, supplierId: null },
  } }];
}

export function interpret(text: string, ctx: InterpretContext): Outcome[] {
  const outcomes = interpretRequest(text, ctx);
  return consultation(text) ? protectConsultation(outcomes) : outcomes;
}

function interpretRequest(text: string, ctx: InterpretContext): Outcome[] {
  const ddtPrices = ddtPriceRequest(text);
  if (ddtPrices) return ddtPrices;
  const invoice = invoiceRequest(text);
  if (invoice) return invoice;
  if (recipeRequest(text) === '') {
    const start = recipeInput('', ctx.catalog);
    if (start?.type === 'ask') return [start];
  }
  const yieldRequest = yieldCommand(text, ctx.catalog);
  if (yieldRequest) return [yieldRequest];
  return citedCommand(text, ctx) ?? reportedCommand(text, ctx) ?? protectedStockRequest(text, ctx) ?? interpretWhole(text, ctx);
}

function interpretWhole(text: string, ctx: InterpretContext): Outcome[] {
  const names = [...ctx.catalog.recipes, ...ctx.catalog.ingredients, ...ctx.catalog.suppliers].map((r) => r.name);
  // L'inciso iniziale sugli avanzi non fa parte dei dati della prenotazione.
  const request = text.replace(/^\s*(?:lascia (?:gli )?avanzi come sono|non (?:toccare|cambiare) (?:gli )?avanzi|cambiando discorso)\s*[,.:;]\s*(?=(?:prenot\w*|segna\w*)\b)/iu, '');
  const vocabulary = buildVocabulary(names);
  // In una domanda di copertura «senza usare i lotti scaduti» descrive il
  // saldo già usato dal calcolo. «Brioche senza zucchero» resta un nome distinto.
  const tokens = tokenize(ENOUGH.test(fold(request)) ? request.replace(EXCLUDE_EXPIRED, ' ') : request, vocabulary);
  const clauses = splitClauses(tokens, ctx).map((c) => analyse(c, ctx));
  const original = fold(request).replace(/[^\p{L}\d]+/gu, ' ').trim();
  // Nessuna consultazione del messaggio composto aggira un rifiuto.
  const refused = clauses.map(forbidden).find(Boolean);
  if (!refused) {
    const direct = workshopIntent(request, ctx);
    if (direct) return direct;
    if (clauses.length === 1 && /\b(?:ritir[oi]|prenotazion[ei])\b/u.test(original) && clauses[0].question) {
      const bound = pickupCutoff(clauses[0]);
      if (bound === 'invalid' || (bound?.exclusive && bound.time === '00:00')) {
        return [pickupList(clauses[0], planDay(clauses[0].dates.find(d => !d.past), ctx))];
      }
    }
    if (NOTIFY_TEAM.test(original)) return [explain('Non ho inviato alcun messaggio. Avvisa il collega a voce o scrivigli direttamente. Per controllare i ritiri, chiedimi «Chi resta scoperto oggi?».')];
    if (SHIFT_TASKS.test(original)) return [read('summary.today'), read('queue.causes')];
    if (/^chi (?:resta|rimane|e) scopert[oa](?: oggi| domani)?$/u.test(original)) {
      return [read('bookings.coverage', { date: planDay(clauses.flatMap(c => c.dates).find(d => !d.past), ctx), until: null })];
    }
    const last = ctx.previous;
    if (last?.actionId === 'production.oven_check' && /^(?:e )?se (?:parto|inizio|comincio) (?:adesso|ora)$/u.test(original)
        && ctx.catalog.recipes.some(r => r.id === last.payload.recipeId)) {
      return [read('production.oven_check', { ...last.payload, startNow: true })];
    }
    if (last?.actionId === 'bookings.query' && typeof last.payload.date === 'string' && clauses.length === 1
        && /^e (?:entro|prima di|prima delle|fino a)/u.test(original) && pickupCutoff(clauses[0])) {
      return [pickupList(clauses[0], clauses[0].dates[0]?.iso ?? last.payload.date)];
    }
    // Recupero di una produzione dimenticata. Si consulta il giorno indicato, senza
    // registrare la dose oggi né dedurre dal piano uno scarico realmente avvenuto.
    const previous = clauses.flatMap(c => c.dates).find(d => d.past && /^(?:ieri|altroieri)$/iu.test(d.label));
    if (previous && !/\b(?:lascia perdere|dimentica ieri|cambiando discorso|vendut\w*|vendit[ae]|ritir\w*|prenot\w*)\b/u.test(original)) {
      const showPlan = /\bpiano (?:di |dell altro )?(?:ieri|altroieri)\b/u.test(original) && /\b(?:mostra\w*|vedere|apri|qual\w*|controlla|confermare)\b/u.test(original);
      const production = /\b(?:dos[ei]|sfornat\w*|produzione)\b/u.test(original) || clauses.some(c => c.recipes.length);
      const missing = /\b(?:dimenticat\w*|scordat\w*|recuper\w*|da (?:chiudere|confermare|segnare)|non (?:\w+ )?ho segnat\w*|non confermare|non registrare oggi|gia (?:stat\w* )?(?:scaricat\w*|segnat\w*)|senza scalarl\w*)\b/u.test(original);
      if (showPlan || (production && missing)) return [read('production.plan_view', { date: previous.iso })];
      if (clauses.length === 1 && clauses[0].recipes.length && clauses[0].ingredients.length === 1 && !clauses[0].ingredientDoubts.length
          && /\bquant[oaie]\b.*\bscaricat\w*\b/u.test(original)) {
        return [
          explain('Posso mostrarti il consumo di produzione del giorno per tutte le ricette insieme. Per isolare la singola ricetta verifica le causali in Magazzino › Movimenti.'),
          read('inventory.movements', { from: previous.iso, to: previous.iso, label: previous.label, kind: 'usage', ingredientProductIds: [clauses[0].ingredients[0].ref.id] }),
        ];
      }
    }
    if (DUPLICATE_WARNING.test(original)) {
      return [explain('Non ho registrato altro. Scrivi «Ultima ricevuta» per controllare l’ultima operazione confermata.')];
    }
    if (RECEIPT_QUESTION.test(original) && /\b(?:avevo|ordinat\w*|ricevut\w*|ddt)\b/u.test(original)) {
      return [explain('Apri l’ordine e verifica quanto è già arrivato. Indica solo la nuova consegna. Se supera il residuo, controlla la differenza prima di confermare. Non ho caricato nulla.')];
    }
    const allergy = correctedAllergy(request, ctx);
    if (allergy) return [allergy];
    if (DISTRIBUTION.test(original) && clauses.some(c => c.recipes.length || c.recipeDoubts.length)
        && !/\b(?:liber[ie]|quanti ne ho|rimast\w* a banco|disponibil\w*)\b/u.test(original)) {
      return [explain('BakeryOS non registra trasferimenti tra negozi. Le quantità a banco restano invariate. Per vedere i pezzi liberi chiedimi ad esempio «Quante brioche posso vendere adesso?»')];
    }
    if (/\b(?:impastatrice|gia in vasca|messo nell impasto)\b/u.test(original) && !/\b(?:sfornat\w*|prodott\w*)\b/u.test(original)) {
      return [explain('Gli ingredienti vengono scalati quando registri la produzione. Se li hai già pesati per questo impasto, non scaricarli una seconda volta.')];
    }
    if (/\b(?:ha gia prenotato|non prenotare nulla|risulta prenotat\w*)\b/u.test(original) && (request.includes('?') || /\bdimmi\b/u.test(original))) {
      const date = clauses.flatMap(c => c.dates).find(d => !d.past);
      return [read('bookings.query', { date: planDay(date, ctx) })];
    }
    // «Ho 4 kg di burro. Quanti sono ancora buoni?» si legge come una domanda sola.
    if (clauses.length === 2 && clauses[1].question && EXPIRED.test(clauses[1].text)
      && !clauses[1].ingredients.length && clauses[0].ingredients.length === 1
      && /^(?:ho|vedo|risultan\w*)\b/u.test(clauses[0].text)) {
      return [read('inventory.stock', { ingredientProductIds: [clauses[0].ingredients[0].ref.id], breakdown: true })];
    }
    if (((clauses.length > 1 && TIME_QUESTION.test(original) && /\b(?:forno|inforn\w*|sforn\w*|cuoc\w*|giro)\b/u.test(original))
        || (OVEN_SEQUENCE.test(original) && findClocks(tokens).length > 0))
        && new Set(clauses.flatMap(c => c.recipes.map(r => r.ref.id))).size + clauses.flatMap(c => c.recipeDoubts).length > 1) {
      return [explain('Posso calcolare il forno per una ricetta alla volta. Dimmi quale vuoi valutare, quanti pezzi e per che ora. Il piano resta invariato.')];
    }
    // La notazione «x3 dosi» si espande solo per la lettura della distinta.
    if (/\bdos[ei]\b/u.test(original) && ((clauses.length === 2 && clauses[1].question && WEIGHT_WORDS.test(clauses[1].text))
        || /\bx\d+\s+dos[ei]\b/u.test(original))) {
      const expanded = request.replace(/\bx(\d+(?:[,.]\d+)?)\s+(?=dos[ei]\b)/giu, '$1 ');
      const weights = weightRequest(analyse(tokenize(expanded, vocabulary), ctx));
      if (weights) return [weights];
    }
  }
  const business = commercialIntent(request, ctx);
  if (business) return [refused ?? business];
  const byClause = clauses.flatMap((clause) => interpretClause(clause, ctx).map((outcome) => ({ outcome, clause })));
  let outcomes = byClause.map((r) => r.outcome);

  // «Crea il fornitore Rossi e ordinagli 20 kg»: l'ordine dipende dal fornitore che
  // non si può creare. Non diventa un ordine verso un altro Rossi.
  if (outcomes.some((o) => o.type === 'forbidden' && o.rule === 'suppliers')) {
    outcomes = byClause.map(({ outcome: o, clause }) => {
      const isOrder = (o.type === 'write' || o.type === 'ask') && ((o.type === 'write' ? o.frame : o.pending.frame).kind === 'order');
      const leans = /\b(?:ordin\w*gli|mand\w*gli|invi\w*gli|gli|le|lui|loro)\b/u.test(clause.text) || isOrder;
      return isOrder || (o.type === 'choice' && leans) || (o.type === 'unknown' && /\bordin/u.test(clause.text))
        ? { type: 'ignored', reason: 'dependent', said: clause.said } as Outcome
        : o;
    });
  }
  // «cancella la vendita di stamattina e registrala di nuovo con 5 brioche»: la seconda parte si appoggia
  // a ciò che è stato rifiutato. Non diventa una proposta; una richiesta indipendente resta com'è.
  const refusedAt = outcomes.findIndex((o) => o.type === 'forbidden' && o.rule !== 'suppliers' && o.rule !== 'settings');
  if (refusedAt >= 0) {
    outcomes = outcomes.map((o, i) => {
      const proposes = o.type === 'write' || o.type === 'ask' || o.type === 'choice';
      return i > refusedAt && proposes && LEANS_BACK.test(byClause[i].clause.text)
        ? { type: 'ignored', reason: 'dependent', said: byClause[i].clause.said } as Outcome
        : o;
    });
  }
  // Una domanda su chi ha fatto qualcosa non apre mai una proposta, qualunque regola l'abbia presa: con un
  // ordine risponde lo stato degli ordini, altrimenti la guida su chi ha registrato (site.who).
  outcomes = outcomes.map((o, i) => {
    const clause = byClause[i].clause;
    if (!(o.type === 'write' || o.type === 'ask' || o.type === 'choice') || !WHO_DID.test(clause.text)) return o;
    if (/\b(?:ordin|riordin)\w*\b/u.test(clause.text)) return read('orders.status', { supplierId: clause.suppliers[0]?.ref.id ?? null });
    return explain(guideReply('site.who') ?? '');
  });
  // Con più richieste si conserva l'associazione fra ogni esito e la
  // frase originale fino all'ultimo controllo, prima di espandere le letture.
  const veto = /\bnon (?:registrare|salvare|modificare|cambiare|toccare) (?:nulla|niente)\b/u.test(original)
    || clauses.some(c => /^(?:non (?:salvare|registrare|segnare la vendita|modificare il piano|cambiare il piano)|niente (?:vendita|piano))$/u.test(c.text));
  outcomes = outcomes.map((o, i) => {
    if (o.type !== 'write' && o.type !== 'choice' && o.type !== 'ask') return o;
    const frame = o.type === 'choice' ? null : o.type === 'write' ? o.frame : o.pending.frame;
    const c = byClause[i].clause;
    if (frame?.kind === 'check' || asksWhetherDone(c) || (o.type === 'choice' && o.options.every(opt => opt.frame.kind === 'check'))) return o;
    const request = /^(?:puoi|potresti) (?:mettere|aggiungere|segnare|prenotare|registrare|ordinare)\b/u.test(c.text)
      || (frame?.kind === 'plan' && !frame.items.length && /^(?:(?:oggi|domani) )?(?:(?:puoi|potresti) (?:creare|preparare|fare|proporre)|mi (?:crei|prepari|proponi)|crea(?:mi)?|prepara(?:mi)?|fammi|proponi(?:mi)?)\b/u.test(c.text))
      || /:\s*(?:annulla|invia|registra|prenota)\b/iu.test(c.said);
    if (veto || NO_CHANGE.test(c.text) || (c.question && !request) || /\b(?:simula\w*|ipotizza\w*|cosa succede|senza salvare)\b/u.test(c.text)) {
      if (/\b(?:se (?:aggiung\w*|facci\w*|togli\w*|anticip\w*|spost\w*|riesc\w*)|simula\w*)\b/u.test(c.text)) {
        return explain('Per la simulazione indicami il giorno e le quantità da provare. Il piano resta invariato.');
      }
      return explain('Non ho modificato nulla. Indica quale dato vuoi controllare o scrivi l’operazione come richiesta separata.');
    }
    return o;
  });
  // Lo stesso per chi chiede SE una cosa è già stata fatta: la proposta diventa la consultazione che risponde.
  outcomes = outcomes.flatMap((o, i) => (
    (o.type === 'write' || o.type === 'ask' || o.type === 'choice') && asksWhetherDone(byClause[i].clause) ? whetherDone(o, byClause[i].clause, ctx) : o
  ));
  // Un grazie accanto a una richiesta: si risponde alla richiesta.
  if (outcomes.length > 1) outcomes = outcomes.filter((o) => !(o.type === 'unknown' && o.courtesy));
  return merge(outcomes, ctx);
}

const DUPLICATE_WARNING = /\bnon (?:registrar|segnar|caricar)(?:e|l[oaie]) (?:di nuovo|due volte|un altra volta)\b/u;
const RECEIPT_QUESTION = /\bcome (?:lo |la |li |le )?(?:carico|registro la consegna)\b/u;

/** I dati già letti dal gestionale e i vincoli negativi sopravvivono anche
 * quando il modello non risponde o suggerisce un'operazione differente. */
export function preserveOriginal(text: string, outcomes: readonly Outcome[]): boolean {
  const t = fold(text).replace(/[^\p{L}\d]+/gu, ' ');
  if ((NOT_DELIVERED.test(t) || END_OF_SHIFT.test(t)) && outcomes.some(o =>
    (o.type === 'write' && o.frame.kind === 'arrival') || (o.type === 'unknown' && o.explained))) return true;
  if (outcomes.some(o => o.type === 'write' && o.frame.kind === 'arrival' && (o.frame.split || o.frame.expected !== null))) return true;
  if (/\b(?:arrivat[oaie]|consegnat[oaie]|ricevut[oaie]|mi ha mandato|ci ha mandato|finit[oaie])\b/u.test(t) &&
      outcomes.some(o => (o.type === 'unknown' && o.explained) || o.type === 'choice')) return true;
  if (isYieldWrite(outcomes) || /\b(?:resa\b.*\d|(?:pezz[oi]|pz) per dose)\b/u.test(t)) return true;
  if (NOTIFY_TEAM.test(t.trim()) || SHIFT_TASKS.test(t.trim()) || /\b(?:sposta|anticipa|posticipa) (?:la prenotazione|il ritiro)\b/u.test(t)
      || outcomes.some(o => o.type === 'read' && (o.draft.actionId === 'bookings.coverage' || o.draft.payload.cutoff))
      || OVEN_SEQUENCE.test(t) || (/\b(?:ritir[oi]|prenotazion[ei])\b/u.test(t) && /\b(?:prima delle|prima di|entro|fino alle?)\b/u.test(t))) return true;
  // Un riassunto del modello che omette «in più» cambierebbe l'aggiunta in una sostituzione.
  if (outcomes.some(o => (o.type === 'choice' && o.options.length > 0 && o.options.every(opt => opt.frame.kind === 'plan')) ||
      (o.type === 'unknown' && o.unknownProduct && /\bpiano\b/u.test(t)))) return true;
  const explicitPlan = (frame: Frame) => frame.kind === 'plan' && (frame.stockCount || !frame.items.length || /\bpiano\b/u.test(t) || frame.items.some(item => item.planChange) ||
    PLAN_TOTAL.test(t) || (frame.items.length > 1 && frame.items.every(item => item.unit === 'batches')));
  if (outcomes.some(o => (o.type === 'unknown' && o.said === ASK_PLAN_AMOUNT) ||
      (o.type === 'write' && explicitPlan(o.frame)) || (o.type === 'ask' && explicitPlan(o.pending.frame)) ||
      (o.type === 'choice' && o.options.some(option => explicitPlan(option.frame))))) return true;
  if (outcomes.some(o => o.type === 'unknown' && o.said === UNKNOWN_PERCENTAGE)) return true;
  if (outcomes.some(o => o.type === 'write' && (o.frame.kind === 'counter_close'
      || (o.frame.kind === 'count' && /\bricont\w*/u.test(t))))) return true;
  if (EXCLUDE_EXPIRED.test(t) && outcomes.some(o => o.type === 'read' && o.draft.actionId === COVERAGE)) return true;
  if (PRODUCTION_FIX.test(t) && /\b(?:dos[ei]|infornat[ae])\b/u.test(t) &&
      (PRODUCED_VERB.test(t) || outcomes.some(o => o.type === 'choice' && o.options.some(option => option.frame.kind === 'produced')))) return true;
  if (outcomes.some(o => (o.type === 'write' && o.frame.kind === 'produced' &&
      o.frame.items.every(item => item.unit === 'batches' && (item.obtained != null || item.correctedFrom != null)))
      || (o.type === 'ask' && o.pending.field === 'production_quantities'))) return true;
  if (NO_CHANGE.test(t) || DISTRIBUTION.test(t) || SHIFT_STATUS.test(t) || DUPLICATE_WARNING.test(t) || RECEIPT_QUESTION.test(t)
      || (COUNTED.test(t) && /\b(?:banco|scart\w*|butt\w*|conserv\w*)\b/u.test(t)) || /\b(?:scart\w*|butt\w*) \w+ (?:delle|dei|su)\b/u.test(t)
      || /\b(?:lascia (?:gli )?avanzi|riga \d+|anzi alle|non alle|volevo dire alle|correggo alle)\b/u.test(t)) return true;
  return outcomes.some(o => o.type === 'read' && ((['production.plan_view', 'inventory.movements'].includes(o.draft.actionId) && /\b(?:ieri|altroieri)\b/u.test(t))
    || o.draft.payload.weighing || o.draft.payload.breakdown || o.draft.payload.onlyExpired || o.draft.payload.reviewOnly
    || (o.draft.actionId === 'counter.remaining' && Array.isArray(o.draft.payload.recipeIds))
    || (o.draft.actionId === 'inventory.stock' && /\d+\s*%|\b\p{L}\.\s*\p{L}\./u.test(text))
    || o.draft.payload.reversals || o.draft.actionId === 'production.oven_check'));
}

// ── Risposta breve a una domanda aperta ──────────────────────────────────────
/**
 * Completa SOLO il campo aperto con la risposta (testo o valore di un pulsante).
 * Ritorna null se la risposta non riempie quel campo: il chiamante la tratta
 * come un messaggio nuovo.
 */
/**
 * «sull'ordine», «su quest'ordine», «per l'ordine», «nell'ordine», «dell'ordine»: dove va la quantità detta in risposta
 * alla domanda dell'arrivo. Sul testo ripiegato (apostrofi già spazi). «ordina», «da ordinare», «l'ordine di Bianchi»
 * senza preposizione non lo sono.
 */
const ON_ORDER = /\b(?:su|sul|sull|sullo|sulla|per|nel|nell|nello|all|allo|dell|dello)\s+(?:(?:l|lo|il)\s+)?(?:(?:quest|questo|quell|quello)\s+)?ordine\b/u;

/**
 * «Una quantità alla volta»: la risposta diceva sia l'ordine sia la merce in più. L'esempio usa il residuo effettivo
 * dell'ordine (il valore del pulsante della domanda, che si rilegge uguale) e la merce in più che ne segue (arrivato −
 * residuo, nella stessa unità); se non si conoscono, nessun numero inventato.
 */
function oneQuantityAtATime(pending: Pending, ctx: InterpretContext): string {
  const frame = pending.frame;
  if (frame.kind !== 'arrival') return 'Una quantità alla volta: quanto è arrivato?';
  if (frame.withoutOrder) {
    const ref = frame.ingredientId ? ctx.catalog.ingredients.find((i) => i.id === frame.ingredientId) : undefined;
    return `Una quantità alla volta: ${ref ? `quanti ${ref.unit} di ${ref.name} registro senza ordine?` : 'quanto registro senza ordine?'} La merce dell'ordine scrivimela a parte, aggiungendo «sull'ordine».`;
  }
  const residual = pending.options?.[0]?.value ?? null;
  const [amountText, unit] = residual ? residual.split(' ') : [];
  const left = amountText ? Number(amountText.replace(',', '.')) : NaN;
  const product = frame.ingredientId ? ctx.catalog.ingredients.find((i) => i.id === frame.ingredientId) : undefined;
  const received = frame.received && !frame.received.containerLabel && !frame.received.unitHole && unit && Number.isFinite(left)
    ? convertQty(frame.received.amount, (frame.received.unit ?? product?.unit ?? unit) as UnitOfMeasure, unit as UnitOfMeasure)
    : null;
  const extra = received !== null ? Math.round((received - left) * 10000) / 10000 : 0;
  return [
    residual ? `Una quantità alla volta: quanto registro su quest'ordine (ad esempio «${residual}»)?` : 'Una quantità alla volta: quanto registro sull\'ordine?',
    extra > 0 ? `La merce in più scrivimela a parte, ad esempio «${answerQty(extra)} ${unit} senza ordine».` : 'La merce in più scrivimela a parte, aggiungendo «senza ordine».',
  ].join(' ');
}

/**
 * Parole che in una risposta stanno accanto alla quantità senza essere un prodotto: preposizioni articolate e
 * dimostrativi troncati («4 kg sull'ordine», «su quest'ordine»), il verbo del carico («carica 2 kg») e le parole di
 * contorno («allora 4 kg», «4 kg giusti», «perfetto, 4 kg», «4 kg vanno sull'ordine», «4 kg confermo», «almeno 4 kg»).
 * Il resto delle parole sconosciute resta un prodotto sconosciuto: meglio richiedere che attribuire la merce al prodotto
 * della domanda.
 */
const BESIDE_QUANTITY = new RegExp(String.raw`^(?:sul|sull|sullo|sulla|sui|sugli|sulle|dal|dall|dallo|dalla|dai|dagli|dalle|nel|nell|nello|nella|nei|negli|nelle|` +
  String.raw`col|coi|tra|fra|quest|quell|caric\w*|ricaric\w*|giust[oaie]|tond[oaie]|perfett[oaie]|sicur[oaie]|tutt[oaie]|almeno|massimo|minimo|` +
  String.raw`allora|tipo|diciamo|facciamo|mettiamo|fai|direi|scrivi|segno|bene|okay|conferm\w*|vann\w*|esser\w*|dovrebber\w*|sarebber\w*|potrebber\w*)$`, 'u');

/**
 * La risposta nomina un prodotto che il catalogo non conosce («3 kg di pistacchio», «pistacchio 3 kg»): la stessa
 * lettura di `analyse`, senza le parole che stanno accanto alla quantità (`BESIDE_QUANTITY`).
 */
function namesUnknownProduct(tokens: Token[], ctx: InterpretContext): boolean {
  return analyse(tokens.filter((x) => !(x.kind === 'word' && BESIDE_QUANTITY.test(x.norm))), ctx).strangers.length > 0;
}

/**
 * La domanda dell'arrivo su un ORDINE che un messaggio, senza esserne la risposta, supera: merce senza ordine
 * («registra il pistacchio senza ordine», «2 kg di farina senza ordine»), un prodotto che il catalogo non conosce
 * («3 kg di pistacchio», «da ordinare: 3 kg di pistacchio», «è arrivato il pistacchio»: «Non trovo…») o un messaggio
 * che non capisco («pistacchio», «registra il pistacchio»). Il motore le chiude tutte: né una risposta successiva
 * («3 kg», «3 kg di burro») né i loro pulsanti caricano più merce su un ordine. Un messaggio su altro, capito («quanto
 * burro ho?», «da ordinare: 5 kg di burro», «butto 2 kg di farina senza ordine»), la lascia aperta, e la domanda senza
 * ordine resta aperta per il prodotto giusto.
 */
export function leavesOrderQuestion(pending: Pending, reply: string, ctx: InterpretContext): boolean {
  if (pending.field !== 'arrival_amount' || pending.frame.kind !== 'arrival' || pending.frame.withoutOrder) return false;
  // La risposta a questa domanda («carica 4 kg», «4 kg sull'ordine e il resto senza ordine») non la supera.
  if (answerPending(pending, reply, ctx) !== null) return false;
  const names = [...ctx.catalog.recipes, ...ctx.catalog.ingredients, ...ctx.catalog.suppliers].map((r) => r.name);
  const tokens = tokenize(reply, buildVocabulary(names));
  if (namesUnknownProduct(tokens, ctx)) return true;
  // La lettura del messaggio da solo: «Non trovo…», un messaggio non capito (l'aiuto), oppure un arrivo senza ordine
  // (riepilogo, domanda o scelta). Uno scarto («butto 2 kg di farina senza ordine») o una domanda («… senza ordine?»)
  // non la chiudono.
  return interpret(reply, ctx).some((o) =>
    (o.type === 'unknown' && (!!o.unknownProduct || !o.explained))
    || (o.type === 'write' && o.draft.actionId === 'receipts.record_without_order')
    || (o.type === 'ask' && o.pending.frame.kind === 'arrival' && !!o.pending.frame.withoutOrder)
    || (o.type === 'choice' && o.options.some((x) => x.frame.kind === 'arrival' && !!x.frame.withoutOrder)));
}

/** Le scritture che registrano merce arrivata: una risposta che ne prepara una resta una risposta sull'arrivo. */
const ARRIVAL_ACTIONS: ReadonlySet<string> = new Set(['receipts.record', 'receipts.record_without_order']);

/** Letto da solo, il messaggio non dice nulla d'altro: nessuna operazione, oppure l'arrivo stesso (con o senza ordine). */
const stillArrival = (o: Outcome): boolean =>
  (o.type === 'unknown' && !o.explained)
  || (o.type === 'write' && ARRIVAL_ACTIONS.has(o.draft.actionId))
  || (o.type === 'ask' && o.pending.frame.kind === 'arrival')
  || (o.type === 'choice' && o.options.some((x) => x.frame.kind === 'arrival'));

// Anche lo stesso prodotto può essere l'oggetto di una richiesta diversa. Le risposte
// brevi («2 kg di burro», «3 brioche») da sole sono ambigue e restano valide nel contesto.
function separateRequest(frame: Frame, reply: string, ctx: InterpretContext): boolean {
  if (reply.includes('?')) return true;
  return interpret(reply, { today: ctx.today, catalog: ctx.catalog }).some(o =>
    o.type === 'read' || o.type === 'forbidden' || o.type === 'reported' || o.type === 'ignored'
    || (o.type === 'write' && o.frame.kind !== frame.kind)
    || (o.type === 'ask' && o.pending.frame.kind !== frame.kind));
}

export function answerPending(pending: Pending, reply: string, ctx: InterpretContext): Outcome | null {
  if (pending.field.startsWith('workshop_')) return answerWorkshop(pending, reply, ctx);
  if (pending.field === 'plan_retry' && pending.frame.kind === 'plan' && pending.frame.items.length &&
      /\bdos[ei]\b/iu.test(reply) && !/\b(?:piano|vendut\w*|sfornat\w*|arrivat\w*|non|se)\b|[?]/iu.test(reply)) {
    const changed = amendFrame(pending.frame, reply, ctx);
    if (changed?.type === 'write') return changed;
  }
  if (pending.field.startsWith('plan_')) return planReply(pending, reply, ctx, interpret);
  if (pending.frame.kind === 'commercial') return commercialReply(pending, reply, ctx);
  const names = [...ctx.catalog.recipes, ...ctx.catalog.ingredients, ...ctx.catalog.suppliers].map((r) => r.name);
  const tokens = tokenize(reply, buildVocabulary(names));
  const text = words(tokens);
  const dates = findDates(tokens, ctx.today);
  // Anche nella risposta a «Quanto è arrivato?» lo 00 di Farina 00 fa parte del nome.
  const quantities = findQuantities(tokens, spans(pending.field === 'arrival_amount' || pending.field === 'ingredient_amount'
    ? [...dates, ...findMentions(tokens, ctx.catalog.ingredients).mentions] : dates));
  const first = quantities[0] ?? null;
  const frame = structuredClone(pending.frame) as Frame;
  if ((frame.kind === 'produced' || frame.kind === 'booking' || frame.kind === 'check' || frame.kind === 'oven')
      && negativeAmount(tokens)) return null;
  if (['arrival', 'order', 'count', 'waste'].includes(frame.kind) && negativeAmount(tokens)) return invalidStockQuantity();
  if (pending.field === 'recipe_batches') {
    const yieldProposal = yieldForPlan(frame, pending.index ?? 0, reply, ctx.catalog);
    if (yieldProposal) return yieldProposal;
  }
  if (frame.kind === 'preparation') return preparationReply(frame, analyse(tokens, ctx), ctx, pending.field);
  const rebuild = (f: Frame): Outcome => buildFrame(f, ctx.catalog, []);
  const recipeItems = (f: Frame): RecipeItem[] | null =>
    f.kind === 'plan' || f.kind === 'produced' || f.kind === 'booking' || f.kind === 'check' ? f.items
      : f.kind === 'sale' || f.kind === 'counter_close' ? f.lines
        : f.kind === 'counter_waste' ? [f.item] : null;
  const ingredientItems = (f: Frame): IngredientItem[] | null =>
    f.kind === 'order' ? f.lines : f.kind === 'count' || f.kind === 'waste' ? [f.item] : null;

  // La domanda è su UNA voce («Quante dosi di Crostata?»). Un messaggio che nomina un'altra ricetta o un altro
  // ingrediente («9 dosi di brioche», «ho sfornato 2 crostate e 5 cornetti») è una richiesta nuova, non la risposta:
  // prima il suo primo numero finiva sulla voce chiesta.
  const ITEM_FIELDS = ['recipe_unit', 'recipe_batches', 'recipe_pieces', 'recipe_yield', 'ingredient_amount', 'production_quantities'];
  if (ITEM_FIELDS.includes(pending.field)) {
    if (separateRequest(frame, reply, ctx)) return null;
    const asked = pending.field === 'ingredient_amount'
      ? ingredientItems(frame)?.[pending.index ?? 0]?.ingredientId
      : recipeItems(frame)?.[pending.index ?? 0]?.recipeId;
    const skip = spans(dates);
    const idsOf = (found: { mentions: Mention<Ref>[]; ambiguous: Ambiguity<Ref>[] }) =>
      [...found.mentions.map((m) => [m.ref.id]), ...found.ambiguous.map((a) => a.candidates.map((c) => c.id))];
    const named = [...idsOf(findMentions<Ref>(tokens, ctx.catalog.recipes, skip)), ...idsOf(findMentions<Ref>(tokens, ctx.catalog.ingredients, skip))];
    if (asked && named.some((ids) => !ids.includes(asked))) return null;
  }
  // «0» alla domanda su una ricetta di un elenco: la toglie e tiene le altre.
  const dropRecipe = (f: Frame): Outcome | null => {
    const items = recipeItems(f);
    const index = pending.index ?? 0;
    if (!items || items.length < 2 || (f.kind !== 'plan' && f.kind !== 'produced' && f.kind !== 'booking' && f.kind !== 'check' && f.kind !== 'sale' && f.kind !== 'counter_close')) return null;
    const [gone] = items.splice(index, 1);
    const built = rebuild(f);
    const name = ctx.catalog.recipes.find((r) => r.id === gone.recipeId)?.name;
    if (name && 'notes' in built) built.notes.push(`Tolgo ${name}.`);
    return built;
  };

  switch (pending.field) {
    case 'recipe_unit': {
      const item = recipeItems(frame)?.[pending.index ?? 0];
      if (!item) return null;
      if (/\bpezz[oi]\b|\bpz\b/u.test(text)) item.unit = 'pieces';
      else if (/\b(?:infornat[ae]|dos[ei])\b/u.test(text)) item.unit = 'batches';
      else if (/\bporzion[ei]\b/u.test(text)) item.unit = 'portions';
      else return null;
      return rebuild(frame);
    }
    case 'recipe_yield': {
      // «Quante brioche ottieni da una dose?» → «20»: vale SOLO per la simulazione, la ricetta non cambia.
      if (frame.kind !== 'check') return null;
      const item = frame.items[pending.index ?? 0];
      if (!item || !first || (first.unit?.kind !== 'batch' && !Number.isInteger(first.amount)) || first.amount <= 0 || first.amount > 100_000) return null;
      if (frame.simulationOnly && quantities.length !== 1) return null;
      if (frame.simulationOnly && first.unit?.kind === 'batch') {
        item.amount = first.amount;
        item.unit = 'batches';
        return rebuild(frame);
      }
      if (first.unit && !(first.unit.kind === 'stock' && first.unit.unit === 'pz')) return null;
      frame.yields = { ...(frame.yields ?? {}), [item.recipeId]: first.amount };
      return rebuild(frame);
    }
    case 'oven_value': {
      // «Quanto dura la lievitazione?» → «90 minuti», «un'ora e mezza», «0»: vale SOLO per questa simulazione
      // (il profilo della ricetta non cambia); poi la stessa consultazione, con il dato detto.
      if (frame.kind !== 'oven' || frame.asking === 'recipe' || frame.asking === 'pieces') return null;
      const field = frame.asking;
      const value = OVEN_DURATIONS.includes(field) ? minutesOf(reply)
        : first && Number.isInteger(first.amount) && first.amount > 0 && quantities.length === 1 ? first.amount : null;
      const limits: Record<typeof field, [number, number]> = {
        capacityLoads: [1, 50], piecesPerLoad: [1, 100_000], prepMinutes: [0, 2880], restMinutes: [0, 4320], bakeMinutes: [1, 1440],
      };
      if (value === null || value < limits[field][0] || value > limits[field][1]) return null;
      return {
        type: 'read',
        draft: {
          actionId: 'production.oven_check',
          payload: { recipeId: frame.recipeId, date: frame.date, time: frame.time, pieces: frame.pieces, batches: frame.batches, given: { ...frame.given, [field]: value } },
        },
      };
    }
    case 'production_quantities':
    case 'recipe_batches': {
      const item = recipeItems(frame)?.[pending.index ?? 0];
      if (item && frame.kind === 'produced' && dates.length === 0) {
        const amounts = explicitProduction(quantities, tokens);
        if (amounts && !NO_CHANGE.test(text)) {
          Object.assign(item, amounts);
          return rebuild(frame);
        }
      }
      if (pending.field === 'production_quantities') return null;
      if (item && first?.amount === 0 && quantities.length === 1 && (!first.unit || first.unit.kind === 'batch')) return dropRecipe(frame);
      if (!item || !first || quantities.length !== 1 || first.amount !== Number(first.amount.toFixed(4)) || first.amount <= 0 || (first.unit && first.unit.kind !== 'batch')) return null;
      if (frame.kind === 'produced' && (item.unit === 'pieces' || !item.unit) && item.obtained == null) {
        item.obtained = item.amount;
      }
      if (frame.kind === 'plan') {
        if (tokens[first.start].negative) return null;
        if (PLAN_TOTAL.test(text)) delete item.planChange;
      }
      item.amount = first.amount;
      item.unit = 'batches';
      return rebuild(frame);
    }
    case 'recipe_pieces': {
      const item = recipeItems(frame)?.[pending.index ?? 0];
      if (item && first?.amount === 0 && quantities.length === 1 && !first.unit) return dropRecipe(frame);
      if (!item || !first || first.amount < 0 || (first.unit && !(first.unit.kind === 'stock' && first.unit.unit === 'pz'))) return null;
      item.amount = first.amount;
      item.unit = 'pieces';
      return rebuild(frame);
    }
    case 'ingredient_amount': {
      const item = ingredientItems(frame)?.[pending.index ?? 0];
      if (!item || !first || (first.unit && first.unit.kind !== 'stock')) return null;
      item.amount = first.amount;
      item.unit = first.unit?.unit ?? null;
      item.unitHole = undefined;
      item.containerLabel = undefined;
      return rebuild(frame);
    }
    case 'arrival_amount': {
      if (frame.kind !== 'arrival') return null;
      if (quantities.length > 1 && /\b(?:aspettav\w*|ordinat\w*|dovevano|attes[oi])\b/u.test(text)) return null;
      if (quantities.length > 2 && ON_ORDER.test(text) && /\bsenza\b/u.test(text)) return null;
      // Un prodotto che il catalogo non conosce («3 kg di pistacchio», anche con «senza ordine») non è la risposta e non
      // diventa il prodotto della domanda: si serve da solo («Non trovo…»). La domanda sull'ordine la chiude il motore
      // (`leavesOrderQuestion`); quella senza ordine resta aperta per il prodotto giusto.
      if (namesUnknownProduct(tokens, ctx)) return null;
      // Il fornitore detto nella risposta. Un altro rispetto a quello della domanda («4 kg sull'ordine di Molino» sotto la
      // domanda sull'ordine a Bianchi), più d'uno o un nome che ne vale più d'uno: non è la risposta, la quantità non va
      // sull'ordine della domanda. Se la domanda non ne ha, quello detto vale («burro da Molino»), mai il predefinito.
      const supplierSaid = findMentions(tokens, ctx.catalog.suppliers);
      const supplierIds = new Set(supplierSaid.mentions.map((m) => m.ref.id));
      if (supplierSaid.ambiguous.length > 0 || supplierIds.size > 1) return null;
      const supplierNamed = supplierSaid.mentions[0]?.ref.id ?? null;
      if (supplierNamed && frame.supplierId && supplierNamed !== frame.supplierId) return null;
      // La riga del sito seguita SOTTO la domanda, senza quantità («registra la merce in più in un ricevimento senza
      // ordine»). Decide la lettura a domanda chiusa: se è la domanda dell'arrivo senza ordine, per lo stesso prodotto
      // o per la merce senza nome, e per lo stesso fornitore o nessuno, si tiene il prodotto della domanda, si esce
      // dall'ordine e si richiede la quantità; la domanda sull'ordine è superata. Altrimenti il prodotto si perdeva:
      // a «3 kg» seguiva «Dimmi quale prodotto…», e la domanda sull'ordine, rimasta aperta, prendeva «3 kg di burro».
      // Un altro prodotto, un nome ambiguo o sconosciuto, una ricetta, un altro fornitore, una domanda: la frase si
      // serve da sola.
      if (!first && frame.ingredientId) {
        const alone = interpret(reply, ctx);
        const said = alone.length === 1 && alone[0].type === 'ask' && alone[0].pending.field === 'arrival_amount' ? alone[0].pending.frame : null;
        if (said?.kind === 'arrival' && said.withoutOrder
            && (said.ingredientId === frame.ingredientId || (said.ingredientId === null && GOODS_WITHOUT_NAME.test(text)))
            && (said.supplierId ?? frame.supplierId) === frame.supplierId) {
          return rebuild({ ...frame, orderId: null, received: null, withoutOrder: true });
        }
      }
      if (supplierNamed) frame.supplierId = supplierNamed;
      // La domanda senza ordine che chiede il prodotto («Quale prodotto è arrivato senza ordine?»). Una richiesta per conto
      // suo («quanto burro ho?», «ordina il burro da Bianchi», «butta il burro») non è la risposta: si serve da sola e la
      // domanda resta. Il nome da solo («burro») la completa, se è uno e senza dubbi; poi la quantità, se manca, con la
      // domanda esplicita. Un nome che vale più ingredienti si sceglie fra quelli esistenti, sempre senza ordine.
      if (frame.withoutOrder && !frame.ingredientId) {
        if (interpret(reply, ctx).some((o) => !stillArrival(o))) return null;
        const named = findMentions(tokens, ctx.catalog.ingredients);
        if (named.mentions.length === 0 && named.ambiguous.length === 1 && quantities.length <= 1 && !(first?.unit && first.unit.kind !== 'stock')) {
          const received = first ? { amount: first.amount, unit: first.unit?.unit ?? null } : frame.received;
          const picked = doubt(named.ambiguous, 'ingredient', (ref) => ({ ...frame, ingredientId: ref.id, received }));
          if (picked) return picked;
        }
        if (!first) {
          if (named.mentions.length !== 1 || named.ambiguous.length > 0) return null;
          frame.ingredientId = named.mentions[0].ref.id;
          return rebuild(frame);
        }
      }
      if (!first || (first.unit && first.unit.kind !== 'stock')) return null;
      // Non è la quantità chiesta: un ALTRO prodotto («da ordinare: 2 kg di farina» sotto la domanda sul burro) o
      // una richiesta per conto suo (ordine, conteggio, scarto, consultazione). Si serve da sola, la domanda resta.
      if (frame.ingredientId && findMentions(tokens, ctx.catalog.ingredients).mentions.some((m) => m.ref.id !== frame.ingredientId)) return null;
      // Un arrivo ancora senza prodotto («è arrivata la merce», «registra la merce in più in un ricevimento senza
      // ordine»): il prodotto detto nella risposta («2 kg di farina») è il suo, se è uno solo e senza dubbi. Prima
      // si perdeva, e l'arrivo poteva finire sull'unica riga d'ordine aperta, di un altro prodotto.
      if (!frame.ingredientId) {
        const named = findMentions(tokens, ctx.catalog.ingredients);
        if (named.mentions.length === 1 && named.ambiguous.length === 0) frame.ingredientId = named.mentions[0].ref.id;
        // Due prodotti (o un nome che ne vale più d'uno) sotto la domanda senza ordine che chiede il prodotto: non si
        // sceglie, la frase si serve da sola e la domanda resta.
        else if (frame.withoutOrder && named.mentions.length + named.ambiguous.length > 0) return null;
      }
      // «2 kg senza ordine»: la merce in più fuori dall'ordine (ricevimento senza ordine, come dal sito), mai
      // sull'ordine aperto della domanda. Si decide qui perché la domanda ha già il prodotto e l'ordine.
      if (WITHOUT_ORDER.test(text)) {
        // Due quantità nella stessa risposta, oppure una parte sull'ordine e il resto fuori («4 kg sull'ordine e il
        // resto senza ordine», «4 kg, il resto senza ordine»): la quantità detta non è la merce in più. Non si
        // indovina quale va dove, si richiede una alla volta.
        const split = otherOrderWords(text).length > 0
          || /\b(?:rest[oi]|restant[ei]|rimanen(?:t[ei]|z[ae]))\b/u.test(text); // «rimanente» arriva corretto in «rimanenze»
        if (quantities.length !== 1 || split) {
          return {
            type: 'ask', notes: [], pending: { field: 'arrival_amount', frame: pending.frame, options: pending.options },
            question: oneQuantityAtATime(pending, ctx),
          };
        }
        frame.received = { amount: first.amount, unit: first.unit?.unit ?? null };
        frame.withoutOrder = true;
        frame.orderId = null;
        return rebuild(frame);
      }
      // «4 kg su quest'ordine», «4 kg per l'ordine», «sull'ordine 4 kg»: la quantità SULL'ORDINE. Da sole queste parole
      // sono una domanda sugli ordini (lo stato): qui sono il posto della quantità, e la richiesta per conto suo si
      // cerca nel resto della frase («ordina…», «da ordinare: …» restano fuori).
      const onOrder = ON_ORDER.test(text);
      if (onOrder && frame.withoutOrder) {
        // Sotto la domanda senza ordine, «sull'ordine» non si carica senza ordine: è l'arrivo sull'ordine, con il suo
        // riepilogo e la sua conferma. Senza prodotto, o con più quantità, non si indovina: la frase si serve da sola.
        if (!frame.ingredientId || quantities.length !== 1) return null;
        delete frame.withoutOrder;
        frame.orderId = null;
      }
      const rest = onOrder ? text.replace(new RegExp(ON_ORDER.source, 'gu'), ' ') : reply;
      if (interpret(rest, ctx).some((o) => o.type === 'read' || o.type === 'forbidden' || (o.type === 'write' && !ARRIVAL_ACTIONS.has(o.draft.actionId)))) return null;
      frame.received = { amount: first.amount, unit: first.unit?.unit ?? null };
      return rebuild(frame);
    }
    case 'supplier': {
      if (frame.kind !== 'order') return null;
      // Solo fornitori ESISTENTI e solo se il nome è univoco: mai il «più simile».
      const found = findMentions(tokens, ctx.catalog.suppliers);
      if (found.mentions.length !== 1 || found.ambiguous.length > 0) return null;
      frame.supplierId = found.mentions[0].ref.id;
      return rebuild(frame);
    }
    case 'customer': {
      if (frame.kind !== 'booking') return null;
      const name = reply.trim().replace(/\s+/gu, ' ');
      if (!name || name.length > 80 || /\d/u.test(name) || dates.length || separateRequest(frame, reply, ctx)) return null;
      frame.customer = name;
      return rebuild(frame);
    }
    case 'date': {
      if (frame.kind !== 'booking') return null;
      const [day] = dates;
      if (dates.length !== 1 || day.past || tokens.some(t => t.norm === '?')) return null;
      const used = spans([...dates, ...findClocks(tokens)]);
      const rest = words(tokens.filter((_, i) => !used.has(i)));
      if (rest && !rest.split(' ').every(w => /^(?:il|ritiro|per|e|di|mattina|sera|pomeriggio)$/u.test(w))) return null;
      const clause = analyse(tokens, ctx);
      if (clause.recipes.length || clause.ingredients.length || clause.recipeDoubts.length || clause.ingredientDoubts.length) return null;
      const time = timeOf(clause);
      if (time === 'ambiguous') return null;
      if (time) frame.time = time;
      frame.date = day.iso;
      return rebuild(frame);
    }
    case 'counter_lines': {
      if (frame.kind !== 'counter_close' || frame.date !== ctx.today || tokens.some(t => t.norm === '?')) return null;
      if (/^(?:niente|nulla|zero|nessun[oa]?)(?: avanz[io]| di avanzato| pezzi)?$/u.test(text)) {
        frame.nothingLeft = true;
        return rebuild(frame);
      }
      if (!counterList(tokens, ctx)) return null;
      // Come in una frase sola, contati, scartati e conservati restano distinti.
      const outcomes = interpret('Chiudo il banco: ' + reply, ctx);
      const [result] = outcomes;
      if (outcomes.length !== 1) return null;
      return (result.type === 'ask' && result.pending.frame.kind === 'counter_close' && result.pending.field !== 'counter_lines')
        || (result.type === 'write' && result.frame.kind === 'counter_close') ? result : null;
    }
    case 'counter_destination': {
      if (frame.kind !== 'counter_close' || tokens.some(t => t.norm === '?')) return null;
      const answer = text.replace(/^(?:li|le) /u, '').replace(/ tutt[ei]$/u, '');
      if (/^(?:butto|buttiamo|scarto|scartiamo|invendut[oaie])$/u.test(answer)) frame.destination = 'waste';
      else if (/^(?:(?:conservo|conserviamo|tengo|teniamo|restano)(?: per domani)?|(?:per )?domani)$/u.test(answer)) frame.destination = 'keep';
      else return null;
      return rebuild(frame);
    }
    case 'recipe_dose': {
      if (frame.kind !== 'recipe' || !first || !first.unit || first.unit.kind !== 'stock' || !(first.amount > 0)) return null;
      const line = frame.recipes[0].ingredients[pending.index ?? 0];
      if (!line) return null;
      line.quantity = first.amount;
      line.unit = first.unit.unit!;
      return rebuild(frame);
    }
    case 'recipe_output_pieces':
    case 'recipe_portions': {
      if (frame.kind !== 'recipe' || !importYieldReply(frame.recipes[0], pending.field, reply)) return null;
      return rebuild(frame);
    }
    case 'recipe_name': {
      if (frame.kind !== 'recipe') return null;
      const name = reply.trim().replace(/\s+/gu, ' ');
      if (!name || name.length > 120) return null;
      frame.recipes[0].name = name;
      return rebuild(frame);
    }
    default:
      return null;
  }
}

/**
 * «Correggi»: la risposta cambia SOLO i campi che nomina (data, quantità,
 * fornitore, una riga). Ritorna null se non è chiaro che cosa cambiare.
 */
export function amendFrame(original: Frame, reply: string, ctx: InterpretContext): Outcome | null {
  if (original.kind === 'commercial') return commercialReply({ frame: original, field: 'amend' }, reply, ctx);
  if (['counter_close', 'counter_waste', 'sale', 'count', 'waste', 'produced'].includes(original.kind) && separateRequest(original, reply, ctx)) return null;
  const names = [...ctx.catalog.recipes, ...ctx.catalog.ingredients, ...ctx.catalog.suppliers].map((r) => r.name);
  // «da 12 a 17»: il valore nuovo è il secondo, il primo è quello che si corregge.
  const said = reply.replace(/\bda\s+\d+(?:[.,]\d+)?\s+a\s+(\d+(?:[.,]\d+)?)/giu, '$1');
  const tokens = tokenize(said, buildVocabulary(names));
  const clause = analyse(tokens, ctx);
  const frame = structuredClone(original) as Frame;
  if ((frame.kind === 'produced' || frame.kind === 'booking' || frame.kind === 'check') && negativeAmount(tokens)) return null;
  if (['arrival', 'order', 'count', 'waste'].includes(frame.kind) && negativeAmount(tokens)) return invalidStockQuantity();
  if (frame.kind === 'preparation') return preparationReply(frame, clause, ctx, 'amend');
  const day = clause.dates.find((d) => !d.past);
  const remove = /\b(?:togli|rimuovi|elimina|senza)\b/u.test(clause.text);
  let changed = false;
  // «le brioche sono 60»: un solo nome e un solo numero nella correzione vanno insieme.
  const adopt = <T extends Ref>(pairs: { pairs: Paired<T>[]; loose: Quantity[] }) => {
    if (pairs.pairs.length === 1 && !pairs.pairs[0].quantity && pairs.loose.length === 1) pairs.pairs[0].quantity = pairs.loose.pop()!;
  };

  if (day) {
    if (frame.kind === 'plan' || frame.kind === 'check') { frame.date = day.iso; changed = true; }
    else if (frame.kind === 'booking') { frame.date = day.iso; changed = true; }
    else if (frame.kind === 'order') { frame.expectedDate = day.iso; changed = true; }
  }
  if (frame.kind === 'order' && clause.suppliers.length === 1 && clause.supplierDoubts.length === 0) {
    frame.supplierId = clause.suppliers[0].ref.id;
    changed = true;
  }
  const recipeList = frame.kind === 'plan' || frame.kind === 'produced' || frame.kind === 'booking' || frame.kind === 'check' ? frame.items
    : frame.kind === 'sale' || frame.kind === 'counter_close' ? frame.lines
      : frame.kind === 'counter_waste' ? [frame.item] : null;
  const ingredientList = frame.kind === 'order' ? frame.lines : frame.kind === 'count' || frame.kind === 'waste' ? [frame.item] : null;

  // Il riepilogo non conserva l'ordine in cui erano stati detti i due valori.
  // «52» da solo non basta per cambiare le dosi o i pezzi di una sfornata.
  if (frame.kind === 'produced' && frame.items.length === 1 && clause.quantities.length &&
      clause.recipes.every(m => m.ref.id === frame.items[0].recipeId)) {
    if (clause.ingredients.length || clause.strangers.length || clause.recipeDoubts.length || clause.dates.length || clause.question) return null;
    if (NO_CHANGE.test(clause.text) || clause.quantities.some(q => tokens[q.start].negative)) return null;
    const amounts = explicitProduction(clause.quantities, tokens);
    if (amounts) {
      frame.items[0] = { recipeId: frame.items[0].recipeId, ...amounts };
      return buildFrame(frame, ctx.catalog);
    }
    const item = frame.items[0];
    const [q] = clause.quantities;
    if (item.unit === 'batches' && item.obtained != null && (clause.quantities.length !== 1 ||
        (!q.unit && !clause.recipes.length) || q.unitHole || (q.unit?.kind !== 'batch' && (!pieceLike(q) || !Number.isInteger(q.amount))))) {
      return { type: 'ask', notes: [], question: 'Vuoi correggere le dosi o i pezzi ottenuti? Scrivi la quantità con la sua unità.',
        pending: { field: 'amend', frame } };
    }
  }

  if (frame.kind === 'plan' && (clause.quantities.some(q => tokens[q.start].negative) ||
      (addsToPlan(clause) && PLAN_TOTAL.test(clause.text)))) return explain(ASK_PLAN_AMOUNT);
  const reviseRecipe = (before: RecipeItem, after: RecipeItem): RecipeItem => {
    if (frame.kind === 'plan') {
      if (PLAN_TOTAL.test(clause.text)) return after;
      return { ...after, planChange: addsToPlan(clause) ? 'add' : before.planChange };
    }
    if (frame.kind === 'produced') {
      // «Correggi → 3,5 dosi» lascia intatti i pezzi. «Correggi → 70 pezzi»
      // non modifica la quantità di impasto già dichiarata.
      if (before.unit === 'batches' && (after.unit === 'pieces' || (!after.unit && before.obtained != null))) return { ...before, obtained: after.amount };
      if (after.unit === 'batches') {
        const obtained = before.obtained ?? (before.unit === 'pieces' || !before.unit ? before.amount : null);
        return obtained == null ? after : { ...after, obtained };
      }
    }
    return { ...after, ...(before.waste != null ? { waste: before.waste } : {}), ...(before.obtained != null ? { obtained: before.obtained } : {}) };
  };

  if (recipeList) {
    const pairs = pair(clause, clause.recipes);
    adopt(pairs);
    for (const p of pairs.pairs) {
      const at = recipeList.findIndex((i) => i.recipeId === p.mention.ref.id);
      if (remove && at >= 0 && recipeList.length > 1) { recipeList.splice(at, 1); changed = true; continue; }
      if (!p.quantity) continue;
      const item = recipeItem(p);
      // La correzione cambia la quantità: scartati e ottenuti già detti restano della riga.
      if (at >= 0) recipeList[at] = reviseRecipe(recipeList[at], item);
      else if (frame.kind !== 'counter_waste') recipeList.push(frame.kind === 'plan' && addsToPlan(clause) ? { ...item, planChange: 'add' } : item);
      changed = true;
    }
    // Solo un numero («30 pezzi», «da 12 a 17»): vale se la proposta ha una riga sola.
    const loose = pairs.loose[pairs.loose.length - 1];
    if (!changed && loose && recipeList.length === 1 && clause.recipes.length === 0) {
      const item = recipeItem({ mention: { ref: { id: recipeList[0].recipeId, name: '' } as RecipeRef, start: 0, end: 0, full: true, fuzzy: false, qualifier: null }, quantity: loose });
      recipeList[0] = reviseRecipe(recipeList[0], { ...item, unit: item.unit ?? recipeList[0].unit });
      changed = true;
    }
  }
  if (ingredientList) {
    const pairs = pair(clause, clause.ingredients);
    adopt(pairs);
    for (const p of pairs.pairs) {
      const at = ingredientList.findIndex((i) => i.ingredientId === p.mention.ref.id);
      if (remove && at >= 0 && ingredientList.length > 1) { ingredientList.splice(at, 1); changed = true; continue; }
      if (!p.quantity) continue;
      const item = ingredientItem(p);
      if (at >= 0) ingredientList[at] = item;
      else if (frame.kind === 'order') ingredientList.push(item);
      changed = true;
    }
    const loose = pairs.loose[pairs.loose.length - 1];
    if (!changed && loose && ingredientList.length === 1 && clause.ingredients.length === 0 && (!loose.unit || loose.unit.kind === 'stock')) {
      ingredientList[0] = { ...ingredientList[0], amount: loose.amount, unit: loose.unit?.unit ?? ingredientList[0].unit, unitHole: undefined, containerLabel: undefined };
      changed = true;
    }
  }
  // Le proposte a voce singola tengono la riga in `item`: la lista sopra è una copia.
  if (frame.kind === 'counter_waste' && recipeList) frame.item = recipeList[0];
  if ((frame.kind === 'count' || frame.kind === 'waste') && ingredientList) frame.item = ingredientList[0];
  if (frame.kind === 'arrival') {
    const q = clause.quantities[clause.quantities.length - 1];
    if (q && (!q.unit || q.unit.kind === 'stock')) { frame.received = { amount: q.amount, unit: q.unit?.unit ?? frame.received?.unit ?? null }; changed = true; }
    const lot = clause.tokens.findIndex((x) => /^lott[oi]$/u.test(x.norm));
    const lotToken = lot >= 0 ? clause.tokens.slice(lot + 1).find((x) => x.kind === 'code' || x.kind === 'num') : undefined;
    if (lotToken) { frame.lotNumber = lotToken.raw; changed = true; }
  }
  if (frame.kind === 'booking') {
    const who = customerName(clause);
    if (who) { frame.customer = who; changed = true; }
    const time = timeOf(clause);
    if (time === 'ambiguous') return null;
    if (time) { frame.time = time; changed = true; }
  }
  return changed ? buildFrame(frame, ctx.catalog, []) : null;
}

export type { Option };

// Turno autonomo. Solo il testo originale o il vocale trascritto possono aprirlo.
// Nessuna risposta ad una proposta in corso, correzione del modello o conferma.
type AnalyticsQuestion = { actionId: 'analytics.stock_value' | 'analytics.period_result' | 'analytics.production_need'; payload: Record<string, unknown> } | { reply: string };
const ECONOMICS = /\b(?:utile|profitto|guadagnato|guadagno (?:di |del |lordo|netto|oggi|ieri|questo)|ricavi(?: netti)?|fatturato|risultato (?:economico|gestionale|operativo)|margine operativo|food ?cost|bollett[ae]|elettricita|energia|luce|affitto|cost[oi] (?:total[ei]|complet[oi]|fissi|variabili|operativi|del lavoro|del personale|dei dipendenti|dipendenti|personale|(?:delle )?materie prime)|(?:costano|costa|spendiamo per|speso per) (?:il personale|i dipendenti|le materie prime)|quanto (?:mi|ci) resta (?:a|nel|questo|questa|il mese|dopo|oggi|ieri)|spese (?:fisse|operative|del mese|di gestione))\b/u;
const STOCK_RISK = /\b(?:rischi[oa] di (?:buttare|perdere|sprecare)|valore a rischio|scorte a rischio|valore in scadenza|valore (?:dei|delle) (?:prodotti|lotti|scorte) in scadenza|(?:vale|valgono|costa|costano).*\b(?:scad\w+))\b/u;
const DEMAND = /\b(?:media (?:storica|ponderata|delle vendite)|medie storiche|stim[ae] (?:della domanda|delle vendite|di produzione)|prevision[ei] (?:di vendita|delle vendite|della domanda|di produzione)|domanda prevista|produzione (?:consigliata|suggerita)|(?:quant[ieoa]|cosa)\b.{0,80}\b(?:aggiungo|aggiungiamo|produrre|produco|produciamo|devo preparare|conviene preparare|dovrei preparare|dovrei fare|faccio domani|devo fare domani|fare domani))\b/u;
const ANALYTICS_WRITE = /\b(?:salv\w*|modific\w*|aggiungi(?:mi|ci|lo|la)?|aggiorn\w*|cambi\w*|impost\w*|applic\w*|crea\w*|inseri\w*|segn[ai]\w*|registra(?:re|mi|lo|la)?|ordina\w*|prenot\w*|conferm\w*|annull\w*|corregg\w*|rimuov\w*|cancell\w*|elimin\w*|invia\w*|mett[io]|sfornato|vendi|chiudi|scarica|carica|esport\w*|mandami)\b/u;
const MONTH = /\b(?:gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre)\b/u;

export function interpretAnalytics(body: string, ctx: InterpretContext): AnalyticsQuestion | null {
  const t = fold(body).replace(/[^\p{L}\d]+/gu, ' ').trim();
  const stock = STOCK_VALUE.test(t) || STOCK_RISK.test(t);
  const economics = ECONOMICS.test(t);
  // «Cosa posso produrre?» riguarda le giacenze. «Cosa devo produrre?» chiede il piano.
  const production = DEMAND.test(t) && !/\b(?:posso|possiamo|riesco|riusciamo|potrei|potremmo|cosa devo produrre|cosa dobbiamo produrre)\b/u.test(t);
  if (!stock && !economics && !production && !/\banalytics\b/u.test(t)) return null;
  if (/\b(?:bust[ae] paga|stipendi\w*|retribuzion\w*|compens\w*|dipendente|per persona|singol\w*|nominativ\w*)\b/u.test(t)) {
    return { reply: 'Posso mostrare al titolare solo il totale del personale. I compensi individuali restano esclusi.' };
  }
  if (refusalFor(t) || ANALYTICS_WRITE.test(t)) {
    return { reply: ANALYTICS_READ_ONLY };
  }
  if ([stock, economics, production].filter(Boolean).length !== 1) {
    return { reply: 'Chiedimi un dato alla volta, per esempio «Quanto vale il magazzino?» o «Quanto produrre domani?».' };
  }
  if (stock) return { actionId: 'analytics.stock_value', payload: {} };

  const tokens = tokenize(body, new Set<string>());
  const dates = findDates(tokens, ctx.today);
  if (tokens.some((token, i) => token.kind === 'date' && !dates.some(d => d.start === i))) {
    return { reply: 'Controlla la data. Puoi usare il formato giorno/mese/anno.' };
  }
  if (production) {
    if (dates.length > 1) return { reply: 'Indica un solo giorno di produzione.' };
    const products = findMentions(tokens, ctx.catalog.recipes, spans(dates));
    const recipeIds = [...new Set(products.mentions.map(m => m.ref.id))];
    if (products.ambiguous.length || products.mentions.some(m => m.qualifier) || recipeIds.length > 4
        || (!recipeIds.length && /\bquant[ie]\b/u.test(t) && !/\b(?:pezzi|prodotti)\b/u.test(t))) {
      return { reply: 'Indica il nome completo di una ricetta, fino a quattro prodotti per volta.' };
    }
    const targetDay = dates[0]?.iso ?? ctx.defaultDay ?? addDays(ctx.today, 1);
    return { actionId: 'analytics.production_need', payload: { targetDay, recipeIds } };
  }
  const badPeriod = { reply: 'Indica un periodo di massimo 366 giorni fino a oggi. Puoi scrivere «dal 01/11/2026 al 30/11/2026».' };
  let { from, to } = salesPeriod(t, ctx.today);
  const n = /\bultim[ie] (\d+) giorn[oi]\b/u.exec(t);
  if (n && (Number(n[1]) < 1 || Number(n[1]) > 366)) return badPeriod;
  if (dates.length > 2 || /\b(?:anno|trimestre|semestre|mesi|settimane|prossim[ao]|futur[ao])\b/u.test(t)
    || (!dates.length && !MONTH.test(t) && /\b20\d{2}\b/u.test(t))) return badPeriod;
  if (dates.length === 2) {
    if (!/\b(?:dal|da|tra)\b/u.test(t)) return badPeriod;
    [from, to] = dates.map(d => d.iso);
  } else if (dates.length && !/\b(?:mese|settimana)\b/u.test(t)) {
    from = to = dates[0].iso;
  } else if (MONTH.test(t)) {
    from = vatMonth(t, ctx.today);
    const end = new Date(Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)), 0)).toISOString().slice(0, 10);
    to = end < ctx.today ? end : ctx.today;
  }
  if (to > ctx.today || to < from || to > addDays(from, 365)) return badPeriod;
  return { actionId: 'analytics.period_result', payload: { from, to } };
}
