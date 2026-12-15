// =============================================================================
// modules/whatsapp/language.ts — livello linguistico PURO del canale.
//
// L'originale non si tocca mai: qui si costruisce una COPIA normalizzata
// (spazi, accenti, maiuscole, abbreviazioni, refusi) fatta di gettoni tipizzati.
//   • parole    → piegate e, se serve, corrette verso UN solo vocabolo noto;
//   • numeri, decimali, codici, lotti, date → MAI corretti per somiglianza;
//   • parole protette (senza, tranne, già, forse, annulla, invece, non, anzi)
//     → valgono solo scritte esatte e nessun refuso viene «corretto» in esse.
// Nessun accesso a rete o database: tutto testato in __tests__/language.test.ts.
// =============================================================================
import type { UnitOfMeasure } from '@/lib/database.types';

export type TokenKind = 'word' | 'num' | 'code' | 'date' | 'hole' | 'punct';

export interface Token {
  kind: TokenKind;
  /** Testo come scritto dall'utente. */
  raw: string;
  /** Forma normalizzata (minuscolo, senza accenti; parole corrette se univoco). */
  norm: string;
  /** Valore numerico per `num`. */
  value?: number;
  /** true se `norm` è una correzione di refuso di `raw`. */
  corrected?: boolean;
  /** La percentuale può distinguere due varianti dello stesso ingrediente. */
  percent?: true;
  /** Il segno non va perso nel carico di una base. */
  negative?: true;
  /** «alle 10: 12 brioche» introduce un elenco. «alle 10:12» indica i minuti. */
  listSeparator?: true;
}

export function fold(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase('it-IT').replace(/\s+/gu, ' ').trim();
}

/** Parole che cambiano il senso della frase: solo esatte, mai ottenute da un refuso. */
export const PROTECTED_WORDS = new Set(['senza', 'tranne', 'gia', 'forse', 'annulla', 'invece', 'non', 'anzi']);

export const STOPWORDS = new Set([
  'di', 'del', 'dello', 'della', 'dei', 'degli', 'delle', 'd', 'al', 'allo', 'alla', 'ai', 'agli', 'alle',
  'il', 'lo', 'la', 'i', 'gli', 'le', 'l', 'un', 'uno', 'una', 'con', 'e', 'ed', 'in', 'a', 'da', 'per',
]);

// ── Unità ───────────────────────────────────────────────────────────────────
export type UnitKind = 'stock' | 'batch' | 'portion' | 'container';
export interface UnitInfo {
  kind: UnitKind;
  /** Unità del gestionale, solo per kind 'stock'. */
  unit?: UnitOfMeasure;
  /** Come la mostriamo. */
  label: string;
}

const UNIT_WORDS: Record<string, UnitInfo> = {};
function unit(words: string[], info: UnitInfo) {
  for (const w of words) UNIT_WORDS[w] = info;
}
unit(['kg', 'chilo', 'chili', 'kilo', 'kili', 'chilogrammo', 'chilogrammi', 'kilogrammo', 'kilogrammi'], { kind: 'stock', unit: 'kg', label: 'kg' });
unit(['g', 'gr', 'grammo', 'grammi'], { kind: 'stock', unit: 'g', label: 'g' });
unit(['l', 'lt', 'litro', 'litri'], { kind: 'stock', unit: 'l', label: 'l' });
unit(['ml', 'millilitro', 'millilitri'], { kind: 'stock', unit: 'ml', label: 'ml' });
unit(['pz', 'pezzo', 'pezzi'], { kind: 'stock', unit: 'pz', label: 'pezzi' });
unit(['bustina', 'bustine', 'bust'], { kind: 'stock', unit: 'bustina', label: 'bustine' });
unit(['foglio', 'fogli'], { kind: 'stock', unit: 'foglio', label: 'fogli' });
unit(['infornata', 'infornate', 'inf', 'dose', 'dosi'], { kind: 'batch', label: 'dosi' });
unit(['porzione', 'porzioni'], { kind: 'portion', label: 'porzioni' });
// Contenitori: nessun fattore di conversione nel gestionale, quindi non si convertono.
unit(['teglia', 'teglie', 'cartone', 'cartoni', 'confezione', 'confezioni', 'sacco', 'sacchi',
  'cassa', 'casse', 'vassoio', 'vassoi', 'scatola', 'scatole'], { kind: 'container', label: 'contenitori' });

export function unitOf(norm: string): UnitInfo | null {
  return UNIT_WORDS[norm] ?? null;
}

// ── Numeri a parole ─────────────────────────────────────────────────────────
const NUMBER_WORDS: Record<string, number> = {
  zero: 0, un: 1, uno: 1, una: 1, due: 2, tre: 3, quattro: 4, cinque: 5, sei: 6, sette: 7, otto: 8, nove: 9,
  dieci: 10, undici: 11, dodici: 12, tredici: 13, quattordici: 14, quindici: 15, sedici: 16,
  diciassette: 17, diciotto: 18, diciannove: 19, venti: 20, venticinque: 25, trenta: 30, quaranta: 40,
  cinquanta: 50, sessanta: 60, settanta: 70, ottanta: 80, novanta: 90, cento: 100,
};
/** Articoli che sono anche numeri: contano come «1» solo davanti a un'unità o a un prodotto. */
const ARTICLE_NUMBERS = new Set(['un', 'uno', 'una']);

// Il dettato può scrivere il numero per esteso. Solo grafie esatte, mai per somiglianza.
for (const tens of ['venti', 'trenta', 'quaranta', 'cinquanta', 'sessanta', 'settanta', 'ottanta', 'novanta']) {
  for (const digit of ['uno', 'due', 'tre', 'quattro', 'cinque', 'sei', 'sette', 'otto', 'nove']) {
    const root = digit === 'uno' || digit === 'otto' ? tens.slice(0, -1) : tens;
    NUMBER_WORDS[root + digit] = NUMBER_WORDS[tens] + NUMBER_WORDS[digit];
  }
}

export function numberWord(norm: string): number | null {
  return Object.prototype.hasOwnProperty.call(NUMBER_WORDS, norm) ? NUMBER_WORDS[norm] : null;
}
export function isArticleNumber(norm: string): boolean {
  return ARTICLE_NUMBERS.has(norm);
}

// ── Vocabolario del laboratorio (per la sola correzione dei refusi) ──────────
const LEXICON = [
  'allergeni', 'allergene', 'allergia', 'allergie', 'tracce', 'contiene', 'contenere', 'etichetta', 'etichette',
  'semilavorato', 'semilavorati', 'basi', 'base', 'ottenuto', 'ottenuti', 'preparato', 'preparata', 'prodotto',
  'ordina', 'ordine', 'ordini', 'ordinare', 'riordina', 'prepara', 'preparami', 'invita', 'invitare', 'invito', 'invia', 'inviare', 'manda',
  'spedisci', 'archivia', 'archiviare', 'conserva', 'confronta', 'controlla', 'verifica', 'contato', 'contati',
  'conteggio', 'arrivato', 'arrivata', 'arrivati', 'arrivate', 'aspettavo', 'consegnato', 'ricevuto', 'ricevuti',
  'ricevimento', 'infornata', 'infornate', 'sfornato', 'sfornati', 'sfornate', 'prodotto', 'prodotti', 'facciamo',
  'faremo', 'produciamo', 'prepariamo', 'produzione', 'pianifica', 'piano', 'fabbisogno', 'domani', 'dopodomani',
  'stamattina', 'stasera', 'pezzi', 'pezzo', 'porzioni', 'fattura', 'fatture', 'bolla', 'documento', 'documenti',
  'giacenza', 'giacenze', 'restano', 'resta', 'rimangono', 'rimane', 'rimasto', 'rimasti', 'magazzino', 'scorta',
  'scorte', 'scadenza', 'scadenze', 'scade', 'scadono', 'prenotazione', 'prenotazioni', 'prenota', 'ritiro',
  'ritiri', 'ritirato', 'banco', 'chiusura', 'chiudi', 'rimanenze', 'venduto', 'venduti', 'vendute', 'vendita',
  'buttato', 'buttati', 'buttate', 'scartato', 'scartati', 'scarto', 'invenduto', 'invenduti', 'avanzati',
  'avanzate', 'avanzato', 'avanzata', 'rimasta', 'rimaste', 'butto', 'butta', 'buttiamo', 'conservo', 'conserviamo',
  'tengo', 'teniamo', 'previsto', 'previsti', 'prevista', 'previste', 'rispetto', 'ottenuti', 'ottenute', 'usciti',
  'uscite', 'fornitore', 'fornitori', 'soglia', 'impostazioni', 'ricetta', 'ricette', 'importa',
  'ingredienti', 'procedimento', 'completa', 'riepilogo', 'settimana', 'applica', 'bozza', 'correggi',
  'lunedi', 'martedi', 'mercoledi', 'giovedi', 'venerdi', 'sabato', 'domenica', 'quanto', 'quanti', 'quante',
  'cliente', 'clienti', 'lotto', 'lotti', 'aggiungi', 'registra', 'mostra', 'dimmi', 'prezzo', 'prezzi', 'aggiorna',
  // R5: letture su costi, spesa e coda. Fuori dal lessico il correttore le avvicinava ad altre parole.
  'costo', 'costi', 'costa', 'costano', 'cambiato', 'aumentato', 'diminuito', 'speso', 'spesa', 'spese', 'spendiamo',
  'acquisti', 'decidere', 'sistemare', 'risolvere', 'sospeso', 'eccezioni', 'confermare', 'perche', 'mese', 'mesi',
  // «cosa manca?» diventava «cosa manda?» (una lettera da «manda») e non si capiva più.
  'manca', 'mancano', 'quando', 'pieno', 'piena', 'orari', 'accendo', 'turno', 'pesata', 'scarti',
  // Copertura delle ricette: «mi bastano gli ingredienti?», «cosa posso produrre?». «posso» era a una
  // lettera da «posto», «basta» da un nome a catalogo come «Pasta frolla».
  'basta', 'bastano', 'bastare', 'abbastanza', 'sufficienti', 'sufficiente', 'posso', 'possiamo', 'potrei', 'potremmo',
  'riesco', 'riusciamo', 'produrre', 'preparare', 'sfornare', 'infornare', 'serve', 'servono', 'copre', 'coprono', 'dose', 'dosi',
  // Punto 5, forno per le 7:30: la domanda e le risposte sui tempi restano se stesse.
  'consegnare', 'consegna', 'consegne', 'forno', 'lievitazione', 'cottura', 'preparazione', 'minuti', 'quarto', 'quarti',
  // Verbi e temi delle richieste che il canale RIFIUTA: devono restare riconoscibili,
  // mai «corretti» verso un'operazione ammessa («imposta» non diventa «importa»).
  'imposta', 'impostare', 'cambia', 'cambiare', 'modifica', 'modificare', 'crea', 'creare', 'elimina', 'cancella',
  'notifiche', 'listino', 'listini', 'ruolo', 'ruoli', 'permessi', 'utente', 'utenti', 'password', 'integrazione',
  // Parole comuni a una lettera da un termine del canale: restano se stesse
  // («che bella giornata» non parla di una bolla).
  'bella', 'bello', 'belle', 'belli', 'balla', 'bollo', 'bolli', 'porta', 'porto', 'posta', 'posto', 'conto', 'conti',
  'pezza', 'pazzo', 'ordina', 'ordine', 'ordini', 'fatta', 'fatto', 'fatte', 'fatti', 'tutta', 'tutto', 'tutte', 'tutti',
  // IVA (104): termini fiscali che non vanno «corretti» verso altre parole del canale.
  'regime', 'iva', 'fiscale', 'forfettario', 'ordinario', 'liquidazione', 'versare',
];

/** Refuso tipico su parole corte: una doppia mancata («buro» → «burro», «pana» → «panna»). */
function missedDouble(short: string, long: string): boolean {
  if (long.length !== short.length + 1) return false;
  for (let i = 1; i < long.length; i++) {
    if (long[i] === long[i - 1] && long.slice(0, i) + long.slice(i + 1) === short) return true;
  }
  return false;
}

/** Distanza 1 (sostituzione, inserimento, cancellazione, scambio di due lettere vicine). */
export function nearWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1 || a[0] !== b[0]) return false;
  const longer = a.length >= b.length ? a : b;
  const shorter = a.length >= b.length ? b : a;
  let at = 0;
  while (at < shorter.length && longer[at] === shorter[at]) at++;
  if (longer.length !== shorter.length) return longer.slice(at + 1) === shorter.slice(at);
  if (longer.slice(at + 1) === shorter.slice(at + 1)) return true;
  return longer[at] === shorter[at + 1] && longer[at + 1] === shorter[at] && longer.slice(at + 2) === shorter.slice(at + 2);
}

/** Radice grezza per singolare/plurale italiano («cornetto»/«cornetti», «crostata»/«crostate»). */
export function stem(word: string): string {
  if (word.length < 4) return word;
  return word.replace(/(?:che|chi)$/u, 'c').replace(/(?:ghe|ghi)$/u, 'g').replace(/[aeio]$/u, '');
}

export function sameWord(a: string, b: string): boolean {
  return a === b || (a.length >= 4 && b.length >= 4 && stem(a) === stem(b));
}

/**
 * Corregge una parola verso il vocabolario SOLO se la corrispondenza è unica.
 * Mai verso una parola protetta, mai per parole corte.
 */
export function correctWord(norm: string, vocabulary: ReadonlySet<string>): { norm: string; corrected: boolean } {
  if (vocabulary.has(norm) || PROTECTED_WORDS.has(norm) || unitOf(norm) || numberWord(norm) !== null || STOPWORDS.has(norm)) {
    return { norm, corrected: false };
  }
  if (norm.length < 4) return { norm, corrected: false };
  for (const word of vocabulary) if (sameWord(word, norm)) return { norm, corrected: false };
  let found: string | null = null;
  for (const word of vocabulary) {
    // Sotto le 5 lettere si corregge solo la doppia mancata: troppe parole corte si somigliano.
    if (norm.length < 5 ? !missedDouble(norm, word) : !nearWord(norm, word)) continue;
    if (found !== null && found !== word) return { norm, corrected: false }; // due candidati: non si corregge
    found = word;
  }
  if (found === null || PROTECTED_WORDS.has(found)) return { norm, corrected: false };
  return { norm: found, corrected: true };
}

export function buildVocabulary(catalogNames: readonly string[]): Set<string> {
  const vocabulary = new Set(LEXICON);
  for (const name of catalogNames) {
    for (const part of fold(name).split(/[^\p{L}\d]+/u)) if (part.length >= 4 && /\p{L}/u.test(part)) vocabulary.add(part);
  }
  return vocabulary;
}

// ── Gettoni ─────────────────────────────────────────────────────────────────
const SCAN = new RegExp([
  String.raw`(?<hole>\[\s*(?:inaudibile|illeggibile|incomprensibile|non udibile)\s*\])`,
  String.raw`(?<iso>\d{4}-\d{2}-\d{2})`,
  String.raw`(?<dmy>\d{1,2}/\d{1,2}(?:/\d{2,4})?)`,
  // In italiano «1.500 g» ha il punto delle migliaia. «0.125 kg» e «1.5 kg» restano decimali.
  String.raw`(?<grouped>[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?(?!\d|[.,]\d))`,
  String.raw`(?<glued>\d+(?:[.,]\d+)?(?=(?:kg|gr|g|lt|l|ml|pz)\b))`,
  String.raw`(?<code>(?=[\p{L}\d\-/]*\d)(?=[\d\-/]*\p{L})[\p{L}\d]+(?:[-/][\p{L}\d]+)*)`,
  String.raw`(?<num>\d+(?:[.,]\d+)?)`,
  String.raw`(?<word>\p{L}+)`,
  String.raw`(?<punct>[.;:?!\n,])`,
].join('|'), 'giu');

export function tokenize(text: string, vocabulary: ReadonlySet<string> = new Set(LEXICON)): Token[] {
  const tokens: Token[] = [];
  const source = text.replace(/[’'`]/gu, ' ');
  for (const match of source.matchAll(SCAN)) {
    const g = match.groups!;
    const raw = match[0];
    if (g.hole) tokens.push({ kind: 'hole', raw, norm: '[?]' });
    else if (g.iso || g.dmy) tokens.push({ kind: 'date', raw, norm: raw });
    else if (g.grouped || g.glued || g.num) {
      const digits = g.grouped ? raw.replaceAll('.', '') : raw;
      tokens.push({ kind: 'num', raw, norm: raw, value: Number(digits.replace(',', '.')),
        ...(/^\s*%/u.test(source.slice(match.index + raw.length)) ? { percent: true as const } : {}),
        ...(/[-−]\s*$/u.test(source.slice(0, match.index)) ? { negative: true as const } : {}) });
    } else if (g.code) tokens.push({ kind: 'code', raw, norm: fold(raw) });
    else if (g.word) {
      const folded = fold(raw);
      const { norm, corrected } = correctWord(folded, vocabulary);
      tokens.push({ kind: 'word', raw, norm, corrected: corrected || undefined });
    } else tokens.push({ kind: 'punct', raw, norm: raw === '\n' ? '.' : raw,
      ...(raw === ':' && !/\d/u.test(source[match.index + 1] ?? '') ? { listSeparator: true as const } : {}) });
  }
  return tokens;
}

export function words(tokens: readonly Token[]): string {
  return tokens.filter((t) => t.kind !== 'punct').map((t) => t.norm).join(' ');
}

/** Un meno davanti al numero non deve sparire quando si passa dalla frase al movimento. */
export function negativeAmount(tokens: readonly Token[]): boolean {
  return tokens.some((token, i) => token.negative ||
    (tokens[i - 1]?.norm === 'meno' && (token.kind === 'num' || numberWord(token.norm) !== null)));
}

// ── Date ────────────────────────────────────────────────────────────────────
const WEEKDAYS = ['domenica', 'lunedi', 'martedi', 'mercoledi', 'giovedi', 'venerdi', 'sabato'];
const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];

export interface DateMention {
  iso: string;
  /** Riferimento al passato («ieri», «sabato scorso»): mai un'operazione. */
  past: boolean;
  start: number;
  end: number;
  label: string;
}

function shift(today: string, days: number): string {
  const day = new Date(`${today}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

function validDate(year: number, month: number, day: number): string | null {
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const value = new Date(`${iso}T12:00:00Z`);
  return Number.isFinite(value.getTime()) && value.toISOString().slice(0, 10) === iso ? iso : null;
}

/** Trova le date nominate. I gettoni `date` e le cifre di una data scritta non sono quantità. */
export function findDates(tokens: readonly Token[], today: string): DateMention[] {
  const out: DateMention[] = [];
  const year = Number(today.slice(0, 4));
  const todayDow = new Date(`${today}T12:00:00Z`).getUTCDay();
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const next = tokens[i + 1];
    const prev = tokens[i - 1];
    if (t.kind === 'date') {
      let iso: string | null = null;
      const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(t.raw);
      const dmy = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/u.exec(t.raw);
      if (isoMatch) iso = validDate(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
      else if (dmy) {
        const y = dmy[3] ? (dmy[3].length === 2 ? 2000 + Number(dmy[3]) : Number(dmy[3])) : year;
        iso = validDate(y, Number(dmy[2]), Number(dmy[1]));
        if (iso && !dmy[3] && iso < shift(today, -180)) iso = validDate(y + 1, Number(dmy[2]), Number(dmy[1]));
      }
      if (iso) out.push({ iso, past: iso < today, start: i, end: i + 1, label: t.raw });
      continue;
    }
    if (t.kind === 'num' && next?.kind === 'word' && MONTHS.includes(next.norm) && Number.isInteger(t.value)) {
      let iso = validDate(year, MONTHS.indexOf(next.norm) + 1, t.value!);
      if (iso && iso < shift(today, -180)) iso = validDate(year + 1, MONTHS.indexOf(next.norm) + 1, t.value!);
      if (iso) out.push({ iso, past: iso < today, start: i, end: i + 2, label: `${t.raw} ${next.raw}` });
      i++;
      continue;
    }
    if (t.kind !== 'word') continue;
    const relative: Record<string, number> = {
      oggi: 0, stamattina: 0, stamani: 0, stasera: 0, stanotte: 0, domani: 1, domattina: 1, dopodomani: 2, ieri: -1, altroieri: -2,
    };
    if (t.norm in relative) {
      let delta = relative[t.norm];
      let start = i;
      // «l'altro ieri»
      if (t.norm === 'ieri' && prev?.norm === 'altro') { delta = -2; start = i - 1; }
      out.push({ iso: shift(today, delta), past: delta < 0, start, end: i + 1, label: t.raw });
      continue;
    }
    const dow = WEEKDAYS.indexOf(t.norm);
    if (dow >= 0) {
      const lastWord = next?.kind === 'word' && /^scors[oa]$/u.test(next.norm);
      if (lastWord) {
        const back = ((todayDow - dow + 7) % 7) || 7;
        out.push({ iso: shift(today, -back), past: true, start: i, end: i + 2, label: `${t.raw} ${next!.raw}` });
        i++;
      } else {
        // Un giorno della settimana è la prossima occorrenza strettamente futura.
        const ahead = ((dow - todayDow + 7) % 7) || 7;
        const withNext = next?.kind === 'word' && /^prossim[oa]$/u.test(next.norm);
        out.push({ iso: shift(today, ahead), past: false, start: i, end: i + (withNext ? 2 : 1), label: t.raw });
        if (withNext) i++;
      }
      continue;
    }
    if ((t.norm === 'settimana' || t.norm === 'mese' || t.norm === 'anno' || t.norm === 'volta') && next?.kind === 'word' && /^scors[oa]$/u.test(next.norm)) {
      out.push({ iso: shift(today, -7), past: true, start: i, end: i + 2, label: `${t.raw} ${next.raw}` });
      i++;
    }
  }
  return out;
}

export function formatDate(iso: string, today?: string): string {
  const label = new Intl.DateTimeFormat('it-IT', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' })
    .format(new Date(`${iso}T12:00:00Z`));
  if (today && iso === today) return `oggi, ${label}`;
  if (today && iso === shift(today, 1)) return `domani, ${label}`;
  return label;
}

/** «di oggi, mercoledì 2 dicembre» / «del lunedì 30 novembre»: mai «del oggi». */
export function ofDate(iso: string, today?: string): string {
  const label = formatDate(iso, today);
  return /^(?:oggi|domani),/u.test(label) ? `di ${label}` : `del ${label}`;
}

/** «oggi, mercoledì 2 dicembre» / «il lunedì 30 novembre»: mai «il oggi». */
export function onDate(iso: string, today?: string): string {
  const label = formatDate(iso, today);
  return /^(?:oggi|domani),/u.test(label) ? label : `il ${label}`;
}

/**
 * La risposta di un pulsante torna per intero, senza separatori delle migliaia.
 */
export function answerQty(value: number): string {
  return new Intl.NumberFormat('it-IT', { maximumFractionDigits: 7, useGrouping: false }).format(value);
}

export function formatQty(value: number): string {
  return new Intl.NumberFormat('it-IT', { maximumFractionDigits: 3 }).format(value);
}

/** I conti del banco mantengono le unità della riga anche per una stessa ricetta. */
export function soldQuantity(value: number, unit: string): string {
  const label = unit === 'pz' ? (value === 1 ? 'pezzo' : 'pezzi') : unit === 'porzioni' && value === 1 ? 'porzione' : unit;
  return `${formatQty(value)} ${label}`;
}

/** «6650 g» → «6,65 kg», «1500 ml» → «1,5 l»: la quantità come la si dice al banco. Le altre unità restano. */
export function amountText(value: number, unit: string): string {
  if (unit === 'g' && Math.abs(value) >= 1000) return `${formatQty(Math.round(value) / 1000)} kg`;
  if (unit === 'ml' && Math.abs(value) >= 1000) return `${formatQty(Math.round(value) / 1000)} l`;
  return `${formatQty(value)} ${unit}`;
}

/** Giorno di calendario a Roma. */
export { businessToday as romeDay } from '@/lib/business-calendar';

// ── Quantità ────────────────────────────────────────────────────────────────
export interface Quantity {
  amount: number;
  unit: UnitInfo | null;
  /** L'unità era un punto [inaudibile]/[illeggibile]: resta aperta. */
  unitHole: boolean;
  start: number;
  end: number;
  raw: string;
}

/** Anche un orario non valido è distinto da un numero di pezzi. */
export interface ClockMention {
  start: number;
  end: number;
  time: string | null;
}

export function findClocks(tokens: readonly Token[]): ClockMention[] {
  const found: ClockMention[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const lead = tokens[i].norm;
    if (tokens[i - 1]?.norm === 'rispetto') continue;
    const bare = tokens[i].kind === 'num' && /^\d{1,2}$/u.test(lead)
      && tokens[i + 1]?.norm === ':' && !tokens[i + 1].listSeparator && /^\d{2}$/u.test(tokens[i + 2]?.norm ?? '')
      && !unitOf(tokens[i + 3]?.norm ?? '') && !referenceNumber(tokens, i);
    const withArticle = (lead === 'per' || lead === 'entro') && tokens[i + 1]?.norm === 'le';
    const direct = lead === 'alle' || lead === 'ore' || (lead === 'all' && tokens[i + 1]?.norm === 'una');
    const at = bare ? i : withArticle ? i + 2 : direct ? i + 1 : -1;
    if (at < 0 || !tokens[at]) continue;
    const token = tokens[at];
    if (withArticle && unitOf(tokens[at + 1]?.norm ?? '')) continue;
    const joined = /^(\d{1,2})[.,](\d{2})$/u.exec(token.raw);
    const numeric = /^\d{1,2}$/u.test(token.raw) ? token.value! : NaN;
    const hour = joined ? Number(joined[1]) : token.kind === 'num' ? numeric : numberWord(token.norm);
    if (hour === null || /^(?:previst\w*|attes[ei]|pianificat\w*|programmat\w*)$/u.test(tokens[at + 1]?.norm ?? '')) continue;
    let end = at + 1;
    let minute = joined ? Number(joined[2]) : 0;
    if (!joined && tokens[end]?.norm === ':' && !tokens[end].listSeparator) {
      minute = /^\d{2}$/u.test(tokens[end + 1]?.raw ?? '') ? tokens[end + 1].value! : NaN;
      end += tokens[end + 1]?.kind === 'num' ? 2 : 1;
    } else if (!joined && tokens[end]?.norm === 'e') {
      const after = tokens[end + 1];
      const tail = tokens[end + 2];
      if (/^mezz[oa]$/u.test(after?.norm ?? '')) {
        minute = 30;
        end += 2;
      } else if (after?.norm === 'un' && tail?.norm === 'quarto') {
        minute = 15;
        end += 3;
      } else if (after?.norm === 'tre' && tail?.norm === 'quarti') {
        minute = 45;
        end += 3;
      } else if (after && (!tail || tail.kind === 'punct' || tail.norm === 'minuti')) {
        const said = after.kind === 'num' ? after.value : numberWord(after.norm);
        if (said != null && Number.isInteger(said)) { minute = said; end += 2; }
      }
    }
    const time = hour < 24 && minute < 60 && !token.negative
      ? String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0') : null;
    found.push({ start: i, end, time });
    i = end - 1;
  }
  return found;
}

// «Riga 2 del DDT 35, lotto 41» identifica tre riferimenti, nessuno dei quali è il peso.
function referenceNumber(tokens: readonly Token[], at: number): boolean {
  let i = at - 1;
  // «Alle 10 invece delle 11» contiene un secondo orario escluso dalla richiesta.
  if (tokens[i]?.norm === 'delle' && /^(?:invece|posto|anziche)$/u.test(tokens[i - 1]?.norm ?? '')) return true;
  if (tokens[i]?.norm === ':') i--;
  if (tokens[i]?.norm === '.') i--;
  if (/^(?:n|nr|numero|num)$/u.test(tokens[i]?.norm ?? '')) i--;
  if (!/^(?:riga|articolo|art|codice|cod|lotto|ddt|fattura|bolla|documento|pagina|pag)$/u.test(tokens[i]?.norm ?? '')) return false;
  // «DDT 5 kg di burro» può iniziare dalla quantità, senza numero di documento.
  return !unitOf(tokens[at + 1]?.norm ?? '');
}

/**
 * Quantità = numero (cifre o parole) + unità facoltativa. «e mezzo» aggiunge 0,5;
 * «mezzo chilo» vale 0,5. `skip` = indici già usati da date o nomi di catalogo.
 */
export function findQuantities(tokens: readonly Token[], skip: ReadonlySet<number>): Quantity[] {
  const out: Quantity[] = [];
  const clocks = new Set<number>();
  for (const clock of findClocks(tokens)) for (let i = clock.start; i < clock.end; i++) clocks.add(i);
  for (let i = 0; i < tokens.length; i++) {
    if (skip.has(i) || clocks.has(i)) continue;
    const t = tokens[i];
    let amount: number | null = null;
    if (t.kind === 'num') amount = t.value!;
    else if (t.kind === 'word') {
      if (t.norm === 'mezzo' || t.norm === 'mezza') amount = 0.5;
      else {
        const n = numberWord(t.norm);
        if (n !== null && !isArticleNumber(t.norm)) amount = n;
        else if (n !== null) {
          // «un chilo», «una infornata»: articolo-numero solo davanti a un'unità.
          const after = tokens[i + 1];
          if (after && !skip.has(i + 1) && after.kind === 'word' && unitOf(after.norm)) amount = 1;
        }
      }
    }
    if (amount === null || referenceNumber(tokens, i)) continue;
    let end = i + 1;
    let info: UnitInfo | null = null;
    let unitHole = false;
    const after = tokens[end];
    if (after && !skip.has(end)) {
      if (after.kind === 'hole') { unitHole = true; end++; }
      else if (after.kind === 'word' && unitOf(after.norm)) { info = unitOf(after.norm); end++; }
    }
    const before = tokens[i - 1]?.norm === ':' ? i - 2 : i - 1;
    if (!info && !unitHole && /^dos[ei]$/u.test(tokens[before - 1]?.norm ?? '')
        && /^(?:usat[ae]|impastat[ae])$/u.test(tokens[before]?.norm ?? '')) info = unitOf('dosi');
    // «un chilo e mezzo», «2 kg e mezzo»
    if (tokens[end]?.norm === 'e' && /^mezz[oa]$/u.test(tokens[end + 1]?.norm ?? '') && !skip.has(end + 1)) {
      amount += 0.5;
      end += 2;
      // «Tre e mezza dosi» ha l'unità dopo la frazione.
      if (!info && !unitHole && !skip.has(end) && /^dos[ei]$/u.test(tokens[end]?.norm ?? '')) {
        info = unitOf(tokens[end].norm);
        end++;
      }
    }
    if (!Number.isFinite(amount) || amount < 0) continue;
    out.push({ amount, unit: info, unitHole, start: i, end, raw: tokens.slice(i, end).map((x) => x.raw).join(' ') });
    i = end - 1;
  }
  return out;
}

// ── Durate dette in chat (punto 5, forno) ────────────────────────────────────
const DURATION_WORDS: Record<string, number> = {
  un: 1, uno: 1, una: 1, due: 2, tre: 3, quattro: 4, cinque: 5, sei: 6, sette: 7, otto: 8, nove: 9, dieci: 10,
  undici: 11, dodici: 12, quindici: 15, venti: 20, trenta: 30, quaranta: 40, quarantacinque: 45, cinquanta: 50, novanta: 90,
};

/**
 * Una durata in minuti: «90», «90 minuti», «90'», «1h30», «1 ora e mezza», «un'ora e un quarto», «2 ore»,
 * «mezz'ora», «0», «nessuna», «niente». null se la risposta non è una durata (resta un messaggio nuovo).
 */
export function minutesOf(reply: string): number | null {
  let t = reply.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/gu, '').replace(/[’'`]/gu, ' ')
    .replace(/,/gu, '.').replace(/[!?]+/gu, ' ').replace(/\.$/u, '').replace(/\s+/gu, ' ').trim();
  t = t.replace(/^(?:sono|servono|ci vogliono|ci vuole|circa|direi|piu o meno|tipo)\s+/u, '')
    .replace(/\s+(?:circa|piu o meno)$/u, '').replace(/\s+di (?:riposo|lievitazione|preparazione|cottura|forno)$/u, '').trim();
  if (/^(?:0|zero|nessun[oa]?|niente|non c e|non ce|no)(?: (?:minuti|min|riposo|lievitazione))?$/u.test(t)) return 0;
  if (/^(?:una )?mezz ?ora$/u.test(t)) return 30;
  t = t.replace(/\b[a-z]+\b/gu, (w) => (w in DURATION_WORDS ? String(DURATION_WORDS[w]) : w));
  const part = (s: string | undefined) => (s === 'mezza' || s === 'mezzo' ? 30 : s === '1 quarto' ? 15 : s === '3 quarti' ? 45 : 0);
  const hours = /^(\d+(?:\.\d+)?) ?(?:h|ora|ore)(?: ?e? ?(\d{1,2}) ?(?:minuti|minuto|min|m)?| e (mezza|mezzo|1 quarto|3 quarti))?$/u.exec(t);
  if (hours) {
    const minutes = Math.round(Number(hours[1]) * 60 + (hours[2] ? Number(hours[2]) : part(hours[3])));
    return Number.isFinite(minutes) ? minutes : null;
  }
  const plain = /^(\d+) ?(?:minuti|minuto|min|m|')?$/u.exec(t);
  return plain ? Number(plain[1]) : null;
}
