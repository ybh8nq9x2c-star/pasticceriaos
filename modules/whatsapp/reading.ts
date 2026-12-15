// =============================================================================
// modules/whatsapp/reading.ts — da una trascrizione (foto, PDF, testo) a un
// documento commerciale o a una ricetta. PURO e deterministico: riusa i parser
// già testati dei moduli (DDT: goods-receipts/ddt-parser; ricette:
// recipe-import/parse). Nessuna chiamata AI.
//
// Regole di leggibilità:
//   • il segnaposto [illeggibile] lascia APERTO il campo che copre (quantità o
//     lotto) e non fa sparire la riga;
//   • una cella vuota non diventa zero;
//   • solo fornitori in anagrafica. Un singolo refuso richiede l'email
//     univoca del mittente. Nomi e recapiti in conflitto restano da scegliere;
//   • una tabella con intestazioni esplicite si legge cella per cella
//     (goods-receipts/ddt-table): Colli non è Quantità, CFZ non è pezzi;
//   • tre cose distinte: QUALITÀ DELLA FONTE (tagli segnalati e dove cadono:
//     `SourceAssessment`), COPERTURA della lettura (`coverage`) e CAPACITÀ del
//     parser (`rows`: un formato non ricostruito non è una foto illeggibile);
//   • un taglio ferma il flusso solo se può nascondere dati operativi: uno slogan
//     interrotto o lo sfondo no, una riga della tabella sì, un taglio che non si
//     sa collocare resta incerto;
//   • conta DOVE cade ciò che l'avviso cita, non la zona che il trascrittore
//     dichiara: una cella vuota del piede detta «tabella» non nasconde righe, e un
//     avviso su una riga già letta, a tabella chiusa dal piede, è un dubbio su
//     quella riga;
//   • una quantità letta che non torna con prezzo, sconto e importo della sua riga
//     non si usa in silenzio: resta aperta e sceglie chi ha il foglio.
// =============================================================================
import type { UnitOfMeasure } from '@/lib/database.types';
import { parseDdtText } from '@/modules/goods-receipts/ddt-parser';
import {
  datesIn, findItemTable, headerWithoutOtherData, readDdtFields, roleOfWord, segmentsOf, toIso,
  type ColumnRole, type DdtFields, type DdtTable, type LineArithmetic, type LineDoubt, type LinePricing,
  type LineVatSource, type PrintedCells,
} from '@/modules/goods-receipts/ddt-table';
import { parseText } from '@/modules/recipe-import/parse';
import { fold } from './language';
import { documentSupplier, senderContactLines, senderName, supplierWarning, unnamedSenderHeader, type SupplierNotice } from '@/modules/goods-receipts/supplier-names';
import type { Catalog, IngredientRef, RecipeDraft } from './frames';
import { resolveExactName, resolveSameName } from './resolve';

export interface TranscriptIssue {
  where: string;
  kind: string;
  /** Parte dell'immagine indicata dal trascrittore, se l'ha indicata (vedi mimo.ts). */
  zone?: string | null;
}
export type { LineDoubt };

const HOLE = /\[\s*(?:illeggibile|inaudibile)\s*\]/giu;
const HAS_HOLE = /\[\s*(?:illeggibile|inaudibile)\s*\]/iu;

// Il modello vero non usa sempre il segnaposto chiesto («[celeratura]», «[coperto]», «[?]») e scrive
// le tabelle con «|». Si riporta tutto alla forma che i parser conoscono, senza inventare nulla:
// una cella fatta solo di un segnaposto fra quadre (con o senza unità) è un campo che non si legge.
const UNIT_WORD = '(?:kg|gr|g|lt|l|ml|pz)';
const HOLE_CELL = new RegExp(`^\\[[^\\]\\n]{1,40}\\](\\s*${UNIT_WORD})?$`, 'iu');
const HOLE_SYNONYM = /\[\s*(?:non\s+(?:si\s+)?legg\w*|illegg?ibil\w*|copert\w*|censur\w*|cancell\w*|macchi\w*|sbavat\w*|celeratura|oscurat\w*|\?+|\.{3}|…)\s*\]/giu;

export function normalizeTranscript(text: string): string {
  return text.split(/\r?\n/u).flatMap((line) => {
    if ((line.match(/\|/gu) ?? []).length < 2) return [line.replace(HOLE_SYNONYM, '[illeggibile]')];
    const cells = line.split('|').map((c) => c.trim());
    while (cells.length && cells[0] === '') cells.shift();
    while (cells.length && cells[cells.length - 1] === '') cells.pop();
    if (cells.length === 0 || cells.every((c) => /^:?-{2,}:?$/u.test(c))) return []; // riga di separazione della tabella
    return [cells.map((cell) => {
      const hole = HOLE_CELL.exec(cell);
      return hole ? `[illeggibile]${hole[1] ? ` ${hole[1].trim()}` : ''}` : cell.replace(HOLE_SYNONYM, '[illeggibile]');
    }).join('   ')];
  }).join('\n');
}

export interface DocumentLine {
  /** Codice articolo del fornitore com'è stampato nella sua colonna; null se il documento non lo riporta. */
  code: string | null;
  description: string;
  cells?: PrintedCells;
  quantity: number | null;
  unit: UnitOfMeasure | null;
  /** L'unità com'è scritta sul documento quando non è una di quelle del gestionale (CFZ, CT…). */
  unitSaid: string | null;
  /** Perché quantità o unità sono rimaste aperte. null = lette. */
  doubt: LineDoubt | null;
  /** Con `doubt: 'arithmetic'`: l'importo atteso, quello stampato e la quantità che farebbe tornare i conti. */
  check: LineArithmetic | null;
  /** Quantità, prezzo netto e importo stampati sulla riga, quando il documento li rende verificabili. */
  printed: LinePricing | null;
  lotNumber: string | null;
  lotUnreadable: boolean;
  ingredientProductId: string | null;
  /** Annotazione a penna sulla riga: fonte distinta, non sostituisce il dato stampato. */
  handwritten: string | null;
  /**
   * 4C — la lettura segnala che non è chiaro a quale riga appartiene una quantità («associazione_incerta»)
   * e l'avviso individua QUESTA riga senza ambiguità. Non cambia quantità né `doubt` (che decidono cosa si
   * chiede in «Merce arrivata»): serve alla pratica del ricevimento, dove la riga resta da verificare.
   */
  uncertain?: true;
  /** 100 — scadenza stampata (gg/mm/aaaa com'è sul foglio), cella illeggibile, più lotti sulla riga, prezzo com'è stampato. */
  expiry?: string | null;
  expiryUnreadable?: boolean;
  lots?: { lot: string | null; expiry: string | null }[];
  listed?: { price: number | null; discount: string | null; factor: number | null; amount: number | null } | null;
  /** 106 — in percento. Un valore della colonna dei codici è solo indicativo. */
  vatRate?: number | null;
  vatSource?: LineVatSource;
}

/** Un importo com'è stampato («1.234,56», «545,90», «545.90») → numero; null se non è un importo. */
export function amountOf(text: string | null | undefined): number | null {
  const bare = (text ?? '').replace(/[€\s]/gu, '');
  if (!/^\d[\d.,]*$/u.test(bare)) return null;
  const plain = bare.includes(',') ? bare.replace(/\./gu, '').replace(',', '.') : /^\d{1,3}(?:\.\d{3})+$/u.test(bare) ? bare.replace(/\./gu, '') : bare;
  const value = Number(plain);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Dove la lettura ha segnalato un taglio, per ciò che conta all'operazione:
 *   table        righe o colonne degli articoli: possono mancare dati;
 *   row          una riga già letta, a tabella chiusa dal piede: dubbio su QUELLA riga;
 *   number/date  il campo dell'intestazione resta APERTO e si chiede;
 *   total        il totale non si mostra (non serve a salvare il documento);
 *   elsewhere    un punto del foglio che non porta dati usati (uno slogan, un recapito);
 *   surroundings ciò che sta attorno al foglio;
 *   unknown      non si capisce: resta incerto, e decide chi scrive.
 */
export type CutZone = 'table' | 'row' | 'number' | 'date' | 'total' | 'elsewhere' | 'surroundings' | 'unknown';
export interface SourceAssessment {
  /** `rows`: righe del testo trascritto a cui l'avviso si riferisce (zona `row`); `affects`: può riguardare la quantità. */
  cuts: { where: string; zone: CutZone; rows?: number[]; affects?: boolean }[];
  /** Almeno un taglio può nascondere dati operativi (table | unknown). */
  blocking: boolean;
  numberCut: boolean;
  dateCut: boolean;
}

export interface DocumentReading {
  documentType: 'delivery_note' | 'invoice';
  supplierSaid: string | null;
  supplierId: string | null;
  supplierNotice?: SupplierNotice;
  number: string | null;
  /** Il numero c'è sul foglio ma la foto lo taglia: non si usa ciò che resta, si chiede. */
  numberOpen: boolean;
  date: string | null;
  /** Data del trasporto: un campo a sé, mai usato come data del documento. */
  transportDate: string | null;
  /** Totale del documento com'è stampato, se letto dalla sua etichetta. */
  total: string | null;
  lines: DocumentLine[];
  /**
   * Come sono nate le righe. `columns` = tabella con intestazioni, cella per cella; `text` = testo libero;
   * `unparsed` = la trascrizione ha righe ma l'elaborazione non le ha ricostruite (limite nostro, non della
   * foto); `absent` = nella trascrizione non c'è una tabella di articoli.
   */
  rows: 'columns' | 'text' | 'unparsed' | 'absent';
  source: SourceAssessment;
  /** 4C — avvisi «associazione_incerta» che non si collocano su UNA riga: nessuna riga è sicura «come sul DDT». */
  uncertainUnplaced?: string[];
  /** Un taglio che può nascondere righe o dati: potrebbero mancare. */
  cut: boolean;
  coverage: 'complete' | 'partial';
  /** 100 — la riga del fornitore e i suoi recapiti come stampati, gli importi del piede separati. */
  supplierRead?: SupplierRead | null;
  amounts?: DocumentAmounts;
}

export interface SupplierRead { name: string | null; vat: string | null; email: string | null; phone: string | null }
export interface DocumentAmounts { goods: number | null; vat: number | null; transport: number | null; other: number | null; total: number | null }

const VAT = /(?<![\p{L}])p(?:artita|\.)?\s*i\.?v\.?a\.?\s*[:.]?\s*(?:it\s*)?(\d{11})\b/iu;
const EMAIL = /\b([\w.+-]+@[\w-]+(?:\.[\w-]+)+)\b/u;
const PHONE = /\btel(?:efono|\.)?\s*[:.]?\s*([+\d][\d .\-/]{5,20}\d)/iu;
/**
 * 100 — Fornitore come stampato: il nome dalla prima riga, P. IVA, email e telefono SOLO dal blocco del
 * mittente (le righe prima di «Codice cliente», «Destinatario», «Spett.»: la P. IVA del cliente non è sua).
 */
export function readSupplier(lines: readonly string[], name: string | null): SupplierRead {
  const block = senderContactLines(lines);
  const unique = (re: RegExp) => {
    const values = new Set(block.flatMap(line => [...line.matchAll(new RegExp(re.source, re.flags + 'g'))].map(m => m[1].trim().toLowerCase())));
    return values.size === 1 ? [...values][0] : null;
  };
  return { name, vat: unique(VAT), email: unique(EMAIL), phone: unique(PHONE) };
}

/** Anche le azioni chieste nella didascalia devono spiegare perché manca il collegamento. */
export function supplierQuestionText(text: string, said: string | null, catalog: Catalog): string {
  if (!said) return 'Non leggo il fornitore sul documento.';
  const read = readSupplier(normalizeTranscript(text).split(/\r?\n/u), said);
  const match = documentSupplier(read, catalog.suppliers);
  return supplierWarning(match.notice, said)
    ?? (match.supplier ? `Sul documento leggo «${said}». Conferma il fornitore.` : `Sul documento leggo «${said}», che non è tra i tuoi fornitori.`);
}

const AMOUNT = String.raw`(?:eur(?:o)?|€)?\s*(\d{1,3}(?:[.\s]\d{3})*,\d{1,2}|\d+(?:[.,]\d{1,2})?)`;
const LABELS: [keyof DocumentAmounts, RegExp][] = [
  ['goods', new RegExp(String.raw`(?:totale\s+merce|imponibile)\s*[:.]?\s*${AMOUNT}`, 'iu')],
  ['vat', new RegExp(String.raw`(?<![\p{L}])(?:totale\s+)?iva(?:\s+\d{1,2}\s*%)?\s*[:.]?\s*${AMOUNT}`, 'iu')],
  ['transport', new RegExp(String.raw`(?:spese\s+(?:di\s+)?)?trasporto\s*[:.]?\s*${AMOUNT}`, 'iu')],
  ['other', new RegExp(String.raw`(?:altre\s+spese|spese\s+(?:varie|accessorie|incasso)|contribut\w*)\s*[:.]?\s*${AMOUNT}`, 'iu')],
  ['total', new RegExp(String.raw`totale\s+(?:documento|fattura|d\.?d\.?t\.?|generale|da\s+pagare)\s*[:.]?\s*${AMOUNT}`, 'iu')],
];
/** 106 — una riga del riepilogo IVA letto dal piede del documento (importi in euro, com'erano scritti). */
export interface VatSummaryRead { vatRate: number; taxable: number; tax: number }

const IT_AMOUNT = /(?<![\d.,])(\d{1,3}(?:\.\d{3})+,\d{2}|\d+,\d{2})(?![\d,])/gu;
const VAT_WORDS = /(?<![\p{L}])(?:i\.?v\.?a\.?|aliquota|aliq\.?|imponibile|imposta)(?![\p{L}])/iu;
const itNumber = (raw: string): number => Number(raw.replace(/\./gu, '').replace(',', '.'));

/**
 * 106 — Riepilogo IVA del piede: per ogni aliquota, imponibile e imposta, SOLO quando la riga li porta
 * tutti e tre (aliquota, due importi). Riceve il testo com'è trascritto. Le righe degli articoli lette per
 * intero restano fuori (hanno sconti in % che non sono aliquote). Niente è dedotto: una riga con un solo importo non entra,
 * e se gli importi letti non tornano fra loro lo dice la quadratura, non questa funzione.
 */
export function readVatSummary(text: string): VatSummaryRead[] {
  // La tabella degli articoli si riconosce sul testo com'è trascritto (con «|»); le righe che sono
  // articoli letti per intero non sono mai righe del riepilogo, anche se portano un'aliquota e due importi.
  const raw = text.split(/\r?\n/u);
  const table = findItemTable(raw);
  const itemRows = new Set((table?.lines ?? []).filter((l) => l.quantity !== null).map((l) => l.sourceLine));
  const out: VatSummaryRead[] = [];
  let headerAt = -10;
  for (let i = table ? table.headerLine + 1 : 0; i < raw.length; i++) {
    if (itemRows.has(i)) continue;
    const line = raw[i].replace(/\|/gu, '   ').trim();
    if (line === '' || /^[\s:-]+$/u.test(line)) continue;
    const words = line.match(new RegExp(VAT_WORDS.source, 'giu')) ?? [];
    const hasAmounts = IT_AMOUNT.test(line); IT_AMOUNT.lastIndex = 0;
    if (!hasAmounts && new Set(words.map((w) => w.toLowerCase().replace(/\./gu, ''))).size >= 2) { headerAt = i; continue; }
    const underHeader = i - headerAt <= 6;
    if (words.length === 0 && !underHeader) continue;
    const rateMatch = /(?<![\d,.])(\d{1,2}(?:[.,]\d{1,2})?)\s*%/u.exec(line)
      ?? (underHeader ? /^\s*(\d{1,2}(?:[.,]0{1,2})?)(?=\s{2,}|\s*$)/u.exec(line) : null);
    if (!rateMatch) continue;
    const rate = Number(rateMatch[1].replace(',', '.'));
    if (!(rate > 0 && rate <= 100)) continue;
    const rest = line.slice(0, rateMatch.index) + ' '.repeat(rateMatch[0].length) + line.slice(rateMatch.index + rateMatch[0].length);
    const amounts = [...rest.matchAll(IT_AMOUNT)].map((m) => itNumber(m[1]));
    if (amounts.length !== 2) continue;
    const [taxable, tax] = amounts[0] >= amounts[1] ? amounts : [amounts[1], amounts[0]];
    if (out.some((r) => r.vatRate === rate)) continue;
    out.push({ vatRate: rate, taxable, tax });
  }
  if (out.length === 0) {
    // Piede su righe separate, UNA sola aliquota: «Imponibile 99,00» / «IVA 10% 9,90». Ciascun dato dalla sua
    // etichetta, ciascuno con un solo importo; con più aliquote su righe separate non si abbina nulla.
    const tail = raw.slice(table ? table.headerLine + 1 : 0).filter((_, k) => !itemRows.has(k + (table ? table.headerLine + 1 : 0))).map((l) => l.replace(/\|/gu, '   ').trim());
    const one = (re: RegExp) => tail.filter((l) => re.test(l) && [...l.replace(/\d{1,2}(?:[.,]\d{1,2})?\s*%/gu, ' ').matchAll(IT_AMOUNT)].length === 1);
    const taxLines = one(/(?<![\p{L}])(?:totale\s+)?i\.?v\.?a\.?\s+(?:al\s+)?\d{1,2}(?:[.,]\d{1,2})?\s*%/iu);
    const baseLines = one(/(?<![\p{L}])(?:totale\s+)?imponibile(?![\p{L}])/iu).filter((l) => !taxLines.includes(l));
    const rates = new Set(tail.flatMap((l) => (VAT_WORDS.test(l) ? [...l.matchAll(/(\d{1,2}(?:[.,]\d{1,2})?)\s*%/gu)].map((m) => m[1]) : [])));
    if (taxLines.length === 1 && baseLines.length === 1 && rates.size === 1) {
      const rate = Number([...rates][0].replace(',', '.'));
      const amount = (l: string) => itNumber([...l.replace(/\d{1,2}(?:[.,]\d{1,2})?\s*%/gu, ' ').matchAll(IT_AMOUNT)][0][1]);
      if (rate > 0 && rate <= 100) out.push({ vatRate: rate, taxable: amount(baseLines[0]), tax: amount(taxLines[0]) });
    }
  }
  return out.sort((a, b) => a.vatRate - b.vatRate);
}

/** 100 — Importi del piede, ciascuno dalla SUA etichetta: totale merce ≠ IVA ≠ trasporto ≠ totale documento. */
export function readAmounts(lines: readonly string[]): DocumentAmounts {
  const out: DocumentAmounts = { goods: null, vat: null, transport: null, other: null, total: null };
  for (const line of lines) {
    if (line.includes('|') && !/totale|imponibile|iva|trasporto|spese/iu.test(line)) continue;
    for (const segment of line.split(/\s+[-–·|]\s+|\s{3,}/u)) {
      if (/data\s+(?:del\s+)?trasporto|data\s+(?:di\s+)?consegna/iu.test(segment)) continue;
      for (const [key, re] of LABELS) {
        if (out[key] !== null) continue;
        // «P. IVA 0987…» è la partita IVA, non l'importo dell'IVA.
        if (key === 'vat' && /p(?:artita|\.)?\s*i\.?v\.?a/iu.test(segment)) continue;
        const m = re.exec(segment);
        if (m) { out[key] = amountOf(m[1]); break; }
      }
    }
  }
  return out;
}

export function isCut(issues: readonly TranscriptIssue[]): boolean {
  return issues.some((i) => i.kind === 'fonte_tagliata');
}

export function looksLikeDocument(text: string): boolean {
  // Un'intestazione vera (ragione sociale, recapiti, banche, slogan) può superare le quindici righe.
  const head = text.split('\n').slice(0, 30).join('\n');
  return /\b(?:d\.?\s?d\.?\s?t\.?|documento di trasporto|bolla di (?:consegna|accompagnamento)|fattura|nota di credito)\b/iu.test(head);
}

export function looksLikeRecipe(text: string): boolean {
  if (looksLikeDocument(text)) return false;
  return /\b(?:ingredienti|ricetta|procedimento|preparazione)\b/iu.test(text) || /^\s*(?:importa|salva|nuova)\b[^\n]*\bricett/imu.test(text);
}

/** Ingrediente di una RICETTA: nome esatto o contenuto per intero, solo se univoco. */
function matchIngredient(name: string, ingredients: readonly IngredientRef[]): string | null {
  return resolveExactName(name, ingredients)?.id ?? null;
}

/**
 * Riga di un DOCUMENTO: solo il nome identico e unico. Una parola in comune non collega nulla
 * («Farina 00 per croissant» e «Farina 00 per biscotteria» non sono entrambe «Farina 00»): i
 * collegamenti verificati, i codici articolo e le scelte stanno in goods-receipts/item-links.
 */
function sameIngredient(name: string, ingredients: readonly IngredientRef[]): string | null {
  return resolveSameName(name, ingredients)?.id ?? null;
}

/**
 * Numero del documento quando il parser DDT non lo riconosce (fatture): solo da
 * un'etichetta esplicita («Numero: FT-2026-0090», «Fattura n. 12/A»), preso
 * com'è scritto. Mai dedotto, mai corretto.
 */
function labeledNumber(rawLines: readonly string[]): string | null {
  for (const line of rawLines.slice(0, 25)) {
    if (HAS_HOLE.test(line)) continue;
    const m = /\b(?:numero|fattura\s+n(?:[°.]|r\.?|um\.?)?|n[°.]|nr\.?)\s*:?\s*([A-Za-z0-9][A-Za-z0-9\-/.]{0,29})(?=\s|$)/iu.exec(line);
    if (m && /\d/u.test(m[1]) && !/^\d{1,2}[/.\-]\d{1,2}[/.\-]\d{2,4}$/u.test(m[1])) return m[1].replace(/[.]+$/u, '');
  }
  return null;
}

const HOLE_UNIT: Record<string, UnitOfMeasure> = { kg: 'kg', gr: 'g', g: 'g', lt: 'l', l: 'l', ml: 'ml', pz: 'pz' };

/** «Burro — lotto BU26» → «Burro»: via il lotto e la punteggiatura rimasta in coda. */
const cleanName = (name: string): string => name.replace(/\s*lotto\b.*$/iu, '').replace(/[\s—–\-·:,;]+$/u, '').trim();

// ── Dove cade un taglio segnalato ────────────────────────────────────────────
// Il testo fra virgolette nel «where» è ciò che il trascrittore ha letto nel punto del taglio.
const QUOTED = /(?<![\p{L}\d])['"«“‘]([^\n]{4,160}?)['"»”’](?![\p{L}\d])/gu;
const AROUND_SHEET = /\bsfondo\b|\b(?:dietro|sotto|attorno|intorno|accanto|fuori)\s+(?:a|al|allo|alla|il|lo|la|dal|dallo|dalla|del|dello|della)\s+(?:foglio|documento|pagina|carta|ddt|fattura|bolla)\b|\bnon\s+(?:fa|fanno)\s+parte\s+del\s+(?:foglio|documento)\b/u;
const ABOUT_TABLE = /\btabella\b|\brigh[ea]\b|\barticol[oi]\b|\bcolonn[ae]\b|\bquantita\b|\bimport[oi]\b|\bprodott[oi]\b|\bfondo\b|\bin basso\b|\binferiore\b|\bultim[ae]\b|\bsegue\b|\bpagina successiva\b/u;
const ABOUT_NUMBER = /\bnumero\b[^.;]*\b(?:documento|ddt|bolla|fattura)\b|\b(?:documento|ddt|bolla|fattura)\b[^.;]*\bnumero\b/u;
const ABOUT_DATE = /\bdata\b(?![^.;]*\b(?:trasporto|ritiro|consegna|scadenza)\b)/u;
const COVERED_AREA = /\bcopert\w*|\boscurat\w*|\bcensur\w*/u;
const NUMBER_LABEL = /(?<![\p{L}])(?:numero|num\.|nr\.?|n[°º.])(?![\p{L}])/iu;
const DATE_LABEL = /(?<![\p{L}])data(?![\p{L}])/iu;
const OTHER_DATA = /(?<![\p{L}])(?:cod(?:ice|\.)?\s*(?:cliente|destinatario|fiscale|sdi|univoco)|p(?:artita|\.)?\s*iva|tel(?:efono|\.)?|fax|cell(?:ulare|\.)?|iban|e-?mail|trasporto|ritiro|scad\w*|ordine|via|viale|piazza|corso|cap)(?![\p{L}])|@/iu;

interface DocumentStructure {
  lines: readonly string[];
  table: DdtTable | null;
  fields: DdtFields;
  /** Righe del testo da cui vengono numero e data letti senza etichetta completa. */
  numberLine: number | null;
  dateLine: number | null;
  hasNumber: boolean;
  hasDate: boolean;
}

const WORSE: Record<CutZone, number> = { table: 7, unknown: 6, number: 5, date: 4, row: 3, total: 2, elsewhere: 1, surroundings: 0 };

// Parole che stanno in ogni avviso e in ogni documento: da sole non dicono DOVE cade un taglio.
const GENERIC = new Set(['documento', 'documenti', 'trasporto', 'ddt', 'fattura', 'bolla', 'foglio', 'pagina', 'pag', 'tabella', 'riga', 'righe',
  'colonna', 'colonne', 'intestazione', 'piede', 'bordo', 'margine', 'destro', 'destra', 'sinistro', 'sinistra', 'superiore', 'inferiore',
  'alto', 'basso', 'campo', 'campi', 'cella', 'celle', 'parte', 'zona', 'area', 'testo', 'foto', 'immagine', 'contenuto', 'numero', 'data',
  'codice', 'del', 'della', 'dello', 'dei', 'delle', 'dal', 'dalla', 'alla', 'con', 'per', 'non', 'sul', 'sulla', 'una', 'che']);
const tokensOf = (value: string): string[] => fold(value).split(/[^\p{L}\d]+/u).filter(Boolean);
const specific = (token: string) => !GENERIC.has(token) && (token.length >= 3 || /\d/u.test(token));

/** Il tratto più lungo di parole consecutive comuni alle due sequenze, pesato sulle parole che dicono qualcosa. */
function sharedRun(said: readonly string[], line: readonly string[]): { tokens: string[]; weight: number } {
  let best = { tokens: [] as string[], weight: 0 };
  for (let a = 0; a < said.length; a++) {
    for (let b = 0; b < line.length; b++) {
      let n = 0;
      while (a + n < said.length && b + n < line.length && said[a + n] === line[b + n]) n++;
      if (n === 0) continue;
      const tokens = said.slice(a, a + n);
      const weight = tokens.filter(specific).length;
      if (weight > best.weight || (weight === best.weight && tokens.length > best.tokens.length)) best = { tokens, weight };
    }
  }
  return best;
}

const OPERATIONAL_ROLES: readonly ColumnRole[] = ['quantity', 'unit', 'packages', 'description'];

interface Located { zone: CutZone; row?: number; affects?: boolean }

/** `inSegment` riconosce il segmento della riga in cui cade il punto citato; `rest` sono le parole dell'avviso fuori dalla citazione. */
function zoneAt(index: number, inSegment: (segment: string) => boolean, rest: readonly string[], doc: DocumentStructure): Located {
  if (doc.table && index >= doc.table.headerLine && index <= doc.table.lastLine) {
    // Una riga già letta, con il resto del documento trascritto DOPO la tabella: sotto non mancano righe.
    // Il dubbio è su quella riga, e riguarda la quantità solo se l'avviso non nomina altre colonne.
    const item = doc.table.lines.some((l) => l.sourceLine === index);
    const closed = doc.lines.slice(doc.table.lastLine + 1).some((l) => l.trim() !== '');
    if (!item || !closed) return { zone: 'table' };
    const roles = rest.map(roleOfWord).filter((role) => role !== 'other' && role !== 'code');
    return { zone: 'row', row: index, affects: roles.length === 0 || roles.some((role) => OPERATIONAL_ROLES.includes(role)) };
  }
  const segments = segmentsOf(doc.lines[index]);
  const position = segments.findIndex(inSegment);
  const here = (at: { line: number; segment: number } | undefined) => !!at && at.line === index && (position < 0 || at.segment === position);
  if (here(doc.fields.at.documentNumber)) return { zone: 'number' };
  if (here(doc.fields.at.documentDate)) return { zone: 'date' };
  if (here(doc.fields.at.total)) return { zone: 'total' };
  const segment = position >= 0 ? segments[position] : doc.lines[index];
  if (OTHER_DATA.test(segment)) return { zone: 'elsewhere' };
  // Un'etichetta di numero o data rimasta senza il suo valore: il campo è quello.
  if (NUMBER_LABEL.test(segment) || doc.numberLine === index) return { zone: 'number' };
  if (DATE_LABEL.test(segment) || doc.dateLine === index) return { zone: 'date' };
  // Senza cifre non può essere un numero, una data, una quantità o un importo.
  if (!/\d/u.test(segment)) return { zone: 'elsewhere' };
  // Un punto dell'intestazione con delle cifre, fuori dalla tabella: può nascondere solo il numero o la
  // data del documento. Se entrambi sono stati letti altrove, interi, non nasconde nulla che serva;
  // altrimenti il campo che manca resta aperto e si chiede (non «il foglio è tagliato» in generale).
  if (!doc.hasNumber) return { zone: 'number' };
  if (!doc.hasDate) return { zone: 'date' };
  return { zone: 'elsewhere' };
}

/** Dove cade ciò che l'avviso cita: fra virgolette, oppure come parole consecutive ritrovate nel testo. */
function locate(where: string, doc: DocumentStructure): Located[] {
  const located: Located[] = [];
  const said = tokensOf(where);
  for (const quoted of where.matchAll(QUOTED)) {
    const snippet = fold(quoted[1].replace(/(?:\.{2,}|…)\s*$/u, ''));
    if (snippet.length < 5) continue;
    const cited = new Set(tokensOf(snippet));
    const rest = said.filter((t) => !cited.has(t));
    doc.lines.forEach((line, index) => { if (fold(line).includes(snippet)) located.push(zoneAt(index, (s) => fold(s).includes(snippet), rest, doc)); });
  }
  if (located.length > 0) return located;
  // Senza virgolette: almeno due parole significative consecutive dell'avviso ritrovate in una riga del testo
  // («Peso Netto», il codice e il nome di un articolo). Le parole generiche («documento di trasporto») non bastano.
  const runs = doc.lines.map((line) => sharedRun(said, tokensOf(line)));
  const top = Math.max(0, ...runs.map((r) => r.weight));
  if (top < 2) return [];
  runs.forEach((run, index) => {
    if (run.weight < top) return;
    const joined = ` ${run.tokens.join(' ')} `;
    const cited = new Set(run.tokens);
    located.push(zoneAt(index, (s) => ` ${tokensOf(s).join(' ')} `.includes(joined), said.filter((t) => !cited.has(t)), doc));
  });
  return located;
}

/** `doc` null = foglio di lavoro (piano, conteggi, ricetta): ogni riga è un dato, vale solo «attorno al foglio». */
function assess(issues: readonly TranscriptIssue[], doc: DocumentStructure | null): SourceAssessment {
  const cuts = issues.filter((i) => i.kind === 'fonte_tagliata').map((issue): SourceAssessment['cuts'][number] => {
    const where = issue.where.trim();
    const said = fold(where);
    if (issue.zone === 'fuori_dal_documento') return { where, zone: 'surroundings' };
    if (!doc) return { where, zone: issue.zone !== 'tabella' && AROUND_SHEET.test(said) && !ABOUT_TABLE.test(said) ? 'surroundings' : 'unknown' };
    // Un'area coperta non è un foglio tagliato: i campi che copre restano aperti uno per uno.
    if (COVERED_AREA.test(said) && !/\btagliat\w*|\bfuori\b|\bmanca\w*/u.test(said)) return { where, zone: 'elsewhere' };
    // Prima DOVE cade ciò che l'avviso cita; la zona dichiarata dal trascrittore vale solo se non si riesce a collocarlo.
    const located = locate(where, doc);
    if (located.length > 0) {
      const zone = located.map((l) => l.zone).reduce((a, b) => (WORSE[b] > WORSE[a] ? b : a));
      if (zone !== 'row') return { where, zone };
      const rows = located.filter((l) => l.zone === 'row');
      return { where, zone, rows: [...new Set(rows.map((l) => l.row!))], affects: rows.some((l) => l.affects) };
    }
    if (AROUND_SHEET.test(said) && !ABOUT_TABLE.test(said)) return { where, zone: 'surroundings' };
    if (ABOUT_TABLE.test(said) || issue.zone === 'tabella') return { where, zone: 'table' };
    if (ABOUT_NUMBER.test(said)) return { where, zone: 'number' };
    if (ABOUT_DATE.test(said)) return { where, zone: 'date' };
    return { where, zone: 'unknown' };
  });
  return {
    cuts,
    blocking: cuts.some((c) => c.zone === 'table' || c.zone === 'unknown'),
    numberCut: cuts.some((c) => c.zone === 'number'),
    dateCut: cuts.some((c) => c.zone === 'date'),
  };
}

function structureOf(text: string): DocumentStructure {
  const lines = text.split(/\r?\n/u);
  const table = findItemTable(lines);
  return { lines, table, fields: readDdtFields(lines, table), numberLine: null, dateLine: null, hasNumber: false, hasDate: false };
}

/** Come valutare i tagli segnalati su questa fonte: documento commerciale oppure foglio di lavoro. */
export function assessSource(text: string, issues: readonly TranscriptIssue[]): SourceAssessment {
  if (!looksLikeDocument(text)) return assess(issues, null);
  return readDocument(text, issues, { recipes: [], ingredients: [], suppliers: [] }).source;
}

/** Copertura della lettura: parziale solo se un taglio può nascondere righe o dati, non per uno slogan. */
export function sourceCoverage(text: string, issues: readonly TranscriptIssue[]): 'complete' | 'partial' {
  return assessSource(text, issues).blocking ? 'partial' : 'complete';
}

/** Data dell'intestazione scritta senza l'etichetta completa: mai «la prima che capita». */
function looseDate(header: readonly string[]): { iso: string; line: number } | null {
  const head = header.slice(0, 25);
  // 1. «Data: 02/12/2026»
  for (let i = 0; i < head.length; i++) {
    const m = /(?<![\p{L}])data\s*[:.]?\s*(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})/iu.exec(head[i]);
    const iso = m ? toIso(m[1], m[2], m[3]) : null;
    if (iso) return { iso, line: i };
  }
  // 2. la riga che nomina il documento («DDT n. 12 del 03/12/2026»)
  for (let i = 0; i < head.length; i++) {
    if (!/\b(?:d\.?\s?d\.?\s?t\.?|documento di trasporto|bolla|fattura)\b/iu.test(head[i])) continue;
    const dates = datesIn(head[i]);
    if (dates.length === 1) return { iso: dates[0], line: i };
  }
  // 3. una sola data in tutta l'intestazione
  const all = head.flatMap((line, i) => datesIn(line).map((iso) => ({ iso, line: i })));
  return new Set(all.map((d) => d.iso)).size === 1 ? all[0] : null;
}

/** Righe da testo libero (nessuna tabella con intestazioni): la coppia numero–unità di ddt-parser. */
function textLines(rawLines: readonly string[], sources?: number[]): Omit<DocumentLine, 'ingredientProductId'>[] {
  // Il parser lavora su una copia senza segnaposto; le righe che li contenevano
  // vengono ripassate qui sotto per lasciare aperto il campo giusto.
  const parsed = parseDdtText(rawLines.filter((l) => !HAS_HOLE.test(l)).join('\n'));
  const lines: (Omit<DocumentLine, 'ingredientProductId'> & { order: number })[] = [];
  let cursor = 0;
  for (const line of parsed.lines) {
    const at = rawLines.findIndex((l, i) => i >= cursor && l.includes(line.rawName.split(' ')[0]) && l.includes(line.rawName.slice(-Math.min(6, line.rawName.length))));
    if (at >= 0) cursor = at + 1;
    lines.push({
      code: line.sku ?? null,
      description: cleanName(line.rawName) || line.rawName, quantity: line.qty, unit: line.unit, unitSaid: null, doubt: null, check: null, printed: null,
      lotNumber: line.lotNumber, lotUnreadable: false, handwritten: null, order: at >= 0 ? at : cursor,
    });
  }
  rawLines.forEach((raw, index) => {
    if (!HAS_HOLE.test(raw)) return;
    // «Destinatario: [illeggibile]» è un campo dell'intestazione che non si legge, non un articolo.
    if (/^[^:\d[\]]{2,60}:\s*\[\s*illeggibile\s*\][\s.]*$/iu.test(raw.trim())) return;
    const lotHole = /lotto\s*[:.]?\s*\[\s*illeggibile\s*\]/iu.test(raw);
    if (lotHole) {
      // Quantità leggibile, lotto no: la riga resta, il lotto si chiede.
      const [only] = parseDdtText(raw.replace(/lotto\s*[:.]?\s*\[\s*illeggibile\s*\]/iu, ' ')).lines;
      if (only) { lines.push({ code: null, description: only.rawName, quantity: only.qty, unit: only.unit, unitSaid: null, doubt: null, check: null, printed: null, lotNumber: null, lotUnreadable: true, handwritten: null, order: index }); return; }
    }
    // «[illeggibile] l»: l'unità accanto alla quantità che non si legge non fa parte del nome.
    const description = raw.replace(/\[\s*(?:illeggibile|inaudibile)\s*\]\s*(?:kg|gr|g|lt|l|ml|pz)\b/giu, ' ').replace(HOLE, ' ').replace(/lotto\s*[:.]?\s*\S*/iu, ' ').replace(/\b\d+(?:[.,]\d+)?\s*(?:kg|gr|g|lt|l|ml|pz)?\b/giu, ' ').replace(/\s{2,}/gu, ' ').replace(/^[\s—–\-·:,;]+|[\s—–\-·:,;]+$/gu, '').trim();
    if (description.length < 3 || !/\p{L}{3}/u.test(description)) return; // segnaposto nell'intestazione o in un totale
    const lot = /lotto\s*[:.]?\s*([A-Z0-9][A-Z0-9\-./]{1,24})/iu.exec(raw);
    // L'unità scritta accanto alla quantità che non si legge è un dato letto: resta, e al titolare si chiede solo il numero.
    const holeUnit = /\[\s*(?:illeggibile|inaudibile)\s*\]\s*(kg|gr|g|lt|l|ml|pz)\b/iu.exec(raw);
    lines.push({ code: null, description, quantity: null, unit: holeUnit ? HOLE_UNIT[holeUnit[1].toLowerCase()] : null, unitSaid: null, doubt: 'unreadable', check: null, printed: null, lotNumber: lot ? lot[1] : null, lotUnreadable: lotHole, handwritten: null, order: index });
  });
  lines.sort((a, b) => a.order - b.order);
  return lines.map(({ order, ...line }) => {
    sources?.push(order);
    return line;
  });
}

/**
 * 4C — «associazione_incerta»: su quale riga cade l'avviso. Vale solo un riferimento che individua UNA riga:
 *   • «riga X»: X è la prima cella stampata della riga (il numero di riga o il codice articolo, come lo
 *     cita il trascrittore: «riga 11», «riga 5501», «riga 2SEMOLA02008»), mai una posizione contata da noi;
 *   • altrimenti un testo fra virgolette, o il nome per intero di una sola riga.
 * Ciò che non si colloca resta un avviso del documento (`unplaced`): nessuna riga si sceglie a caso.
 */
export function uncertainRows(
  issues: readonly TranscriptIssue[],
  rows: readonly { description: string; text: string }[],
): { rows: Set<number>; unplaced: string[] } {
  const found = new Set<number>();
  const unplaced: string[] = [];
  const firstCell = (text: string) => fold(text.trim().replace(/^\|\s*/u, '').split(/\s*\|\s*|\s+/u)[0] ?? '');
  for (const issue of issues) {
    if (issue.kind !== 'associazione_incerta') continue;
    const where = issue.where.trim();
    let hits: number[] = [];
    const ref = /\briga\s+([\p{L}\p{N}][\p{L}\p{N}./-]*)/iu.exec(where);
    if (ref) hits = rows.flatMap((r, i) => (firstCell(r.text) === fold(ref[1]) ? [i] : []));
    if (hits.length === 0) {
      const quoted = [...where.matchAll(QUOTED)].map((m) => fold(m[1])).filter((q) => q.length >= 4);
      const said = fold(where);
      hits = rows.flatMap((r, i) => {
        const name = fold(r.description);
        return (quoted.some((q) => fold(r.text).includes(q)) || (name.length >= 4 && said.includes(name))) ? [i] : [];
      });
    }
    if (hits.length === 1) found.add(hits[0]);
    else unplaced.push(where.slice(0, 120));
  }
  return { rows: found, unplaced };
}

/** La trascrizione ha righe che sembrano articoli (celle con lettere e cifre) anche se non le abbiamo ricostruite? */
function hasItemLikeRows(lines: readonly string[]): boolean {
  // Riga con celle: almeno una cella di sole cifre (una quantità) e una con un nome.
  const withCells = lines.some((l) => {
    if (!l.includes('|')) return false;
    const cells = l.split('|').map((c) => c.trim());
    return cells.some((c) => /^\d{1,6}(?:[.,]\d{1,4})?$/u.test(c)) && cells.some((c) => /\p{L}{3}/u.test(c) && !/:\s*\S/u.test(c));
  });
  if (withCells) return true;
  const head = lines.findIndex((l) => /\b(?:descrizione|articolo|prodotto)\b/iu.test(l) && /\b(?:q\.?\s?t\.?\s?[aà]|quantit[aà]|qta)\b/iu.test(l));
  return head >= 0 && lines.slice(head + 1, head + 40).some((l) => /\p{L}{3}/u.test(l) && /\d/u.test(l));
}

export function readDocument(text: string, issues: readonly TranscriptIssue[], catalog: Catalog): DocumentReading {
  const structure = structureOf(text);
  const { table, fields } = structure;
  // Per il testo libero le tabelle senza intestazioni riconoscibili si riportano alla forma che il parser conosce.
  const rawLines = normalizeTranscript(text).split(/\r?\n/u);

  // Intestazione: prima i campi con la loro etichetta, poi ciò che resta tolti i segmenti di ALTRI dati.
  const header = headerWithoutOtherData(structure.lines, table).map((l) => l.replace(HOLE_SYNONYM, '[illeggibile]'));
  const loose = parseDdtText(header.filter((l) => !HAS_HOLE.test(l)).join('\n')).header;
  const invoice = /\bfattura\b/iu.test(rawLines.slice(0, 12).join('\n'));
  // Su una fattura il DDT citato identifica la consegna, non la fattura.
  const ownHeader = invoice ? header.map(line => line.split(/\b(?:rif\.?\s*)?(?:d\.?\s*d\.?\s*t\.?|documento\s+di\s+trasporto)(?![a-z])/iu)[0]) : header;
  const ownFields = invoice ? readDdtFields(ownHeader, table) : fields;
  if (invoice) {
    // Anche gli avvisi di taglio vanno riferiti ai campi della fattura.
    structure.fields.at.documentNumber = ownFields.at.documentNumber;
    structure.fields.at.documentDate = ownFields.at.documentDate;
  }
  let number = invoice
    ? ownFields.documentNumber ?? labeledNumber(ownHeader)
    : fields.documentNumber ?? loose.ddtNumber ?? labeledNumber(header);
  if (number && !ownFields.documentNumber) structure.numberLine = ownHeader.findIndex((l) => l.includes(number!));
  const freeDate = ownFields.documentDate ? null : looseDate(ownHeader);
  let date = ownFields.documentDate ?? freeDate?.iso ?? null;
  if (freeDate) structure.dateLine = freeDate.line;
  structure.hasNumber = number !== null;
  structure.hasDate = date !== null;

  const source = assess(issues, structure);
  // Un campo che la foto taglia non si usa per ciò che ne resta: resta aperto e si chiede.
  if (source.numberCut) number = null;
  if (source.dateCut) date = null;

  const sources: number[] = [];
  const found: Omit<DocumentLine, 'ingredientProductId'>[] = table
    ? table.lines.map((l) => ({
        code: l.code,
        ...(l.cells ? { cells: l.cells } : {}), ...(l.vatSource ? { vatSource: l.vatSource } : {}),
        description: l.description || (l.code ? `Articolo ${l.code}` : `Riga ${l.row} della tabella`),
        quantity: l.doubt === 'alignment' || l.doubt === 'unrecognized' ? null : l.quantity,
        unit: l.unit, unitSaid: l.unitSaid, doubt: l.doubt, check: l.arithmetic, printed: l.printed,
        lotNumber: l.lotNumber, lotUnreadable: l.lotUnreadable, handwritten: l.handwritten,
        ...(l.expiry ? { expiry: l.expiry } : {}), ...(l.expiryUnreadable ? { expiryUnreadable: true } : {}),
        ...(l.lots ? { lots: l.lots } : {}), ...(l.listed ? { listed: l.listed } : {}), ...(l.vatRate ? { vatRate: l.vatRate } : {}),
      }))
    : textLines(rawLines, sources);
  // Un taglio segnalato su una riga letta: se i suoi numeri tornano fra loro la riga è intera;
  // altrimenti la quantità letta va confermata da chi ha il foglio.
  if (table) {
    for (const cut of source.cuts) {
      if (cut.zone !== 'row' || !cut.affects) continue;
      for (const row of cut.rows ?? []) {
        const at = table.lines.findIndex((l) => l.sourceLine === row);
        if (at >= 0 && !table.lines[at].reconciled && found[at].doubt === null && found[at].quantity !== null) found[at].doubt = 'cut';
      }
    }
  }
  // 4C — la riga a cui si riferisce un avviso «associazione_incerta», dal testo trascritto di ciascuna riga.
  const unsure = uncertainRows(issues, found.map((l, i) => ({
    description: l.description,
    text: (table ? structure.lines[table.lines[i].sourceLine] : rawLines[sources[i]]) ?? '',
  })));
  const rows: DocumentReading['rows'] = found.length > 0 ? (table ? 'columns' : 'text')
    : (table ? false : hasItemLikeRows(structure.lines)) ? 'unparsed' : 'absent';

  // Conserva il mittente stampato anche quando il recapito permette di correggere un refuso.
  const sender = senderName(rawLines);
  const supplierRead = readSupplier(rawLines, sender);
  // Se il nome è leggibile, non cercarne un altro nelle colonne del destinatario.
  const top = sender ? [] : unnamedSenderHeader(rawLines).map(l => fold(l));
  const names = sender ? [] : catalog.suppliers.filter(s => top.some(h => h === fold(s.name)));
  const identity = sender ?? (names.length === 1 ? names[0].name : null);
  const { supplier, notice } = documentSupplier({ ...supplierRead, name: identity }, catalog.suppliers);

  return {
    documentType: invoice ? 'invoice' : 'delivery_note',
    supplierSaid: identity,
    supplierId: supplier?.id ?? null,
    ...(notice ? { supplierNotice: notice } : {}),
    number, numberOpen: source.numberCut,
    date, transportDate: fields.transportDate,
    total: source.cuts.some((c) => c.zone === 'total') ? null : fields.total,
    lines: found.map((line, i) => ({
      ...line, ingredientProductId: sameIngredient(line.description, catalog.ingredients),
      ...(unsure.rows.has(i) ? { uncertain: true as const } : {}),
    })),
    rows, source,
    ...(unsure.unplaced.length > 0 ? { uncertainUnplaced: unsure.unplaced } : {}),
    cut: source.blocking,
    coverage: source.blocking ? 'partial' : 'complete',
    supplierRead: { ...supplierRead, name: identity },
    amounts: readAmounts(rawLines),
  };
}

// ── Ciò che si mostra: un riepilogo dei campi estratti, non un pezzo di trascrizione ──
const dmy = (iso: string) => iso.split('-').reverse().join('/');
const rowsWord = (n: number) => `${n} rig${n === 1 ? 'a' : 'he'}`;

/** Ciò che resta da chiedere prima di salvare: una voce per tipo, mai un elenco di celle. */
export function openFields(reading: DocumentReading): string[] {
  const of = (doubts: LineDoubt[]) => reading.lines.filter((l) => l.doubt !== null && doubts.includes(l.doubt) && (l.quantity === null || l.unit === null));
  const mismatched = reading.lines.filter((l) => l.doubt === 'arithmetic').length;
  const maybeCut = reading.lines.filter((l) => l.doubt === 'cut').length;
  const unreadable = of(['unreadable', 'covered', 'empty']);
  const units = of(['unit']);
  const unsure = of(['alignment', 'unrecognized']);
  const said = [...new Set(units.map((l) => l.unitSaid).filter((u): u is string => !!u))];
  return [
    ...(reading.numberOpen ? ['il numero del documento non si legge per intero nella foto'] : []),
    ...(reading.date === null ? [reading.source.dateCut ? 'la data del documento non si legge per intero nella foto' : 'la data del documento non si legge'] : []),
    ...(unreadable.length > 0 ? [`in ${rowsWord(unreadable.length)} la quantità non si legge`] : []),
    ...(units.length > 0 ? [`${rowsWord(units.length)} con un'unità che non converto da solo${said.length > 0 ? ` (${said.join(', ')})` : ''}`] : []),
    ...(unsure.length > 0 ? [`${rowsWord(unsure.length)} della tabella che non sono riuscito a ricostruire`] : []),
    ...(mismatched > 0 ? [`${rowsWord(mismatched)} in cui quantità, prezzo e importo non tornano fra loro`] : []),
    ...(maybeCut > 0 ? [`${rowsWord(maybeCut)} che la foto potrebbe tagliare`] : []),
  ];
}

/**
 * Riepilogo operativo del documento, dai campi realmente estratti: tipo, fornitore, numero,
 * data, righe riconosciute, campi aperti, totale se letto. Niente recapiti, banche o pubblicità.
 */
export function documentSummary(reading: DocumentReading, supplierName: string | null): string[] {
  const warning = supplierWarning(reading.supplierNotice ?? null, reading.supplierSaid);
  if (warning && !reading.supplierId) supplierName = null;
  const invoice = reading.documentType === 'invoice';
  const known = reading.number !== null;
  const what = invoice ? (known ? 'la fattura' : 'una fattura') : (known ? 'il DDT' : 'un DDT');
  const head = `${what}${known ? ` n. ${reading.number}` : ''}${supplierName ? ` di ${supplierName}` : ''}${reading.date ? `${known || supplierName ? ',' : ''} del ${dmy(reading.date)}` : ''}`;
  const total = reading.total ? `il totale indicato è ${reading.total} euro` : null;
  const open = openFields(reading);
  const todo = open.length > 0 ? [`Da completare: ${open.join('; ')}. Te lo chiedo prima di salvare.`] : [];
  const pen = reading.lines.filter((l) => l.handwritten).length;
  const notes = pen > 0 ? [`Sul foglio ci sono annotazioni a penna (${rowsWord(pen)}): uso i dati stampati, le annotazioni non li sostituiscono.`] : [];
  if (reading.lines.length === 0) {
    return [
      reading.rows === 'unparsed'
        ? `Ho riconosciuto ${head}, ma non sono riuscito a ricostruire le righe degli articoli. La foto si legge: è un limite della mia elaborazione, quindi non serve rimandarla.`
        : `Ho riconosciuto ${head}, ma nella lettura non ci sono le righe degli articoli. Se sul foglio ci sono, rimandami la foto con la tabella intera nell'inquadratura.`,
      ...(total ? [`${total[0].toUpperCase()}${total.slice(1)}.`] : []),
      ...(warning ? [warning] : []),
      ...todo.filter(() => reading.numberOpen || reading.date === null),
    ];
  }
  const n = reading.lines.length;
  // Prosa, non un'etichetta di stato: le righe lette vanno ancora controllate da chi conferma.
  const rows = n === 1 ? 'C\'è 1 riga da verificare' : `Ci sono ${n} righe da verificare`;
  return [
    `Ho riconosciuto ${head}. ${rows}${total ? ` e ${total}` : ''}.`,
    ...(warning ? [warning] : []), ...todo, ...notes,
  ];
}

const PRIVATE_LINE = /\biban\b|\bswift\b|\bbic\b|@|\btel(?:efono|\.)?\s*[:.]?\s*[\d+]|\bfax\b|\bcell(?:ulare|\.)?\s*[:.]?\s*[\d+]|\bp(?:artita|\.)?\s*iva\b|\bcodice fiscale\b|\bwww\.|https?:/iu;

/**
 * Un ESTRATTO della lettura, dichiarato come tale: righe intere, mai un campo troncato a metà,
 * e senza le righe di recapiti e coordinate bancarie. `more` = il testo continua oltre l'estratto.
 */
export function excerpt(text: string, max = 280): { text: string; more: boolean } {
  const lines = text.split(/\r?\n/u).map((l) => l.trim()).filter(Boolean);
  const shown: string[] = [];
  let size = 0;
  let more = false;
  for (const line of lines) {
    if (PRIVATE_LINE.test(line)) { more = true; continue; }
    if (size + line.length > max) {
      // La prima riga troppo lunga si accorcia a una parola intera; le successive restano fuori.
      if (shown.length === 0) shown.push(`${line.slice(0, max).replace(/\s+\S*$/u, '')}…`);
      more = true;
      break;
    }
    shown.push(line);
    size += line.length + 1;
  }
  return { text: shown.join('\n'), more };
}

const SENTINEL = 987654321;

export function readRecipes(text: string, catalog: Catalog): RecipeDraft[] {
  // Una riga con una dose illeggibile deve restare una riga ingrediente con la dose aperta.
  const prepared = text.split(/\r?\n/u).map((line) => {
    if (!HAS_HOLE.test(line) || /^\s*(?:resa\b.*\b(?:pezz[oi]|pz)\b|(?:pezz[oi]|pz)\s+per\s+dose\b)/iu.test(line)) return line;
    const name = line.replace(HOLE, ' ').replace(/\b\d+(?:[.,]\d+)?\b/gu, ' ').replace(/\b(?:kg|gr|g|lt|l|ml|pz)\b/giu, ' ').replace(/^[\s\-•*]+/u, '').replace(/\s{2,}/gu, ' ').trim();
    return name.length >= 2 ? `${SENTINEL} g ${name}` : line;
  }).join('\n')
    // «Importa questa ricetta:» è il comando, non il titolo.
    .replace(/^\s*(?:importa|salva|aggiungi|nuova)\b[^\n:]*\bricett\w*\s*:?[ \t]*/imu, '')
    // «Ricetta» da sola in testa al foglio è l'intestazione, non il nome: senza toglierla il nome vero
    // restava nelle note e la ricetta nasceva come «Ricetta 1».
    .replace(/^\s*ricett[ae]\s*:?[ \t]*\r?\n/iu, '');

  return parseText(prepared, { separatePieces: true }).map((recipe) => ({
    name: recipe.name,
    ...(recipe.piecesPerBatch !== undefined ? { piecesPerBatch: recipe.piecesPerBatch } : {}),
    basePortions: recipe.basePortions,
    notes: recipe.notes,
    ingredients: recipe.ingredients.map((line) => {
      const open = line.quantity === SENTINEL;
      return {
        name: line.name, rawText: open ? line.rawText.replace(`${SENTINEL} g `, '') : line.rawText,
        quantity: open ? null : line.quantity, unit: open ? null : line.unit,
        productId: matchIngredient(line.name, catalog.ingredients),
      };
    }),
  }));
}
