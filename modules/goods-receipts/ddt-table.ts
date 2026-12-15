// =============================================================================
// modules/goods-receipts/ddt-table.ts
// Lettura PURA di un DDT (o fattura) trascritto con la tabella a colonne
// esplicite («Codice | Descrizione | Colli | U.M. | Quantità | …»).
//
// A differenza di ddt-parser.ts (testo libero, coppia numero–unità), qui ogni
// cella resta associata alla SUA intestazione fino alla fine:
//   • Quantità, Colli, U.M., formato nel nome, prezzo, sconto, importo, lotto e
//     scadenza sono campi diversi: nessuno sostituisce un altro;
//   • se il trascrittore omette le celle vuote, la riga si riallinea per TIPO di
//     cella (una data sta sotto «Scadenza», non sotto «Quantità»); se più
//     allineamenti sono possibili e cambiano un dato operativo, quel dato resta
//     APERTO: non si sceglie il primo o l'ultimo numero;
//   • un'unità di confezione (CFZ, CT, CONF…) non diventa pezzi né chili;
//   • una riga che non si riesce a leggere resta nell'elenco come problema
//     puntuale, non sparisce;
//   • i campi dell'intestazione si leggono dalla loro etichetta: codice cliente ≠
//     numero del documento, data del documento ≠ data del trasporto;
//   • quando la riga porta prezzo, sconto e importo, i suoi numeri devono tornare
//     fra loro (quantità × prezzo × sconto = importo). Se non tornano la quantità
//     resta APERTA con il valore letto e, se esiste, quello che fa tornare i conti:
//     sceglie chi ha il foglio davanti, non il parser.
// Mai un throw per formato inatteso.
// =============================================================================
import type { UnitOfMeasure } from '@/lib/database.types';
import { normalizeVatRate } from '@/modules/fiscal/vat';

export type ColumnRole =
  | 'code' | 'description' | 'packages' | 'unit' | 'quantity' | 'expiry' | 'lot'
  | 'price' | 'discount' | 'amount' | 'vat' | 'other';

/** Perché un dato operativo della riga è rimasto aperto. */
export type LineDoubt =
  | 'unreadable'    // la cella c'è ma non si legge
  | 'covered'       // la cella è coperta / oscurata
  | 'empty'         // la cella della quantità è vuota
  | 'unit'          // quantità letta, unità assente o non convertibile (confezione)
  | 'alignment'     // più associazioni cella–colonna possibili
  | 'unrecognized'  // la cella non è un numero, o la riga non ha la forma attesa
  | 'arithmetic'    // quantità letta, ma quantità × prezzo × sconto non dà l'importo della riga
  | 'cut';          // quantità letta, ma la lettura segnala un taglio su questa riga e nulla la verifica

/** I numeri della riga che non tornano fra loro. */
export interface LineArithmetic {
  /** quantità letta × prezzo × sconto. */
  expected: number;
  /** Importo stampato sulla riga. */
  amount: number;
  /** La quantità che farebbe tornare i conti, se è un valore plausibile; null se non c'è. */
  implied: number | null;
}

/** I numeri di prezzo di una riga com'è stampata, quando il documento li rende verificabili. */
export interface LinePricing {
  /** Quantità stampata, nell'unità del documento. */
  quantity: number;
  /** Prezzo unitario già scontato (prezzo × sconto). */
  net: number;
  /** Importo stampato sulla riga. */
  amount: number;
}

/** Testo delle singole celle, compresi decimali e segni, prima delle conversioni. */
export type PrintedCells = Partial<Record<'quantity' | 'unit' | 'packages' | 'expiry' | 'price' | 'discount' | 'amount' | 'vat', string>>;
/** Un codice IVA numerico plausibile è utile per una stima, ma il fornitore
 * potrebbe avere una codifica propria. Non equivale a un'aliquota esplicita. */
export type LineVatSource = 'explicit' | 'code' | 'ambiguous';

export interface TableLine {
  /** Posizione nella tabella, da 1. */
  row: number;
  /** Indice della riga nel testo trascritto. */
  sourceLine: number;
  code: string | null;
  description: string;
  cells?: PrintedCells;
  /** Colonna Colli: un dato a sé, mai usato come quantità. */
  packages: number | null;
  quantity: number | null;
  unit: UnitOfMeasure | null;
  /** L'unità com'è scritta sul documento quando non è una di quelle del gestionale. */
  unitSaid: string | null;
  lotNumber: string | null;
  lotUnreadable: boolean;
  expiry: string | null;
  doubt: LineDoubt | null;
  /** Annotazione a penna trovata nella riga: fonte distinta, non sostituisce il dato stampato. */
  handwritten: string | null;
  /** Quantità, prezzo, sconto e importo letti tornano fra loro: la riga si verifica da sola. */
  reconciled: boolean;
  /** Valorizzato quando NON tornano (vedi `doubt: 'arithmetic'`). */
  arithmetic: LineArithmetic | null;
  /**
   * Quantità, prezzo netto e importo stampati: solo se ognuno ha la sua cella e il documento mostra
   * che importo = quantità × prezzo × sconto. C'è anche sulle righe che non tornano: se e quale
   * prezzo tenere lo decide `verifiedUnitPrice` con la quantità che si registra davvero.
   */
  printed: LinePricing | null;
  /** 100 — la cella della scadenza c'è ma non si legge: la scadenza resta APERTA (non «senza scadenza»). */
  expiryUnreadable?: boolean;
  /** 100 — più lotti stampati sulla stessa riga («A2611 + B2614», scadenze nello stesso ordine): si chiede la divisione. */
  lots?: { lot: string | null; expiry: string | null }[];
  /**
   * 100 — prezzo, sconto e importo com'erano stampati, anche quando il documento non li rende verificabili
   * (`printed` resta il dato verificato). Il prezzo vale per l'unità del documento (`unitSaid` o `unit`).
   */
  listed?: { price: number | null; discount: string | null; factor: number | null; amount: number | null } | null;
  /** 106 — aliquota in percento, con origine distinta per le colonne di codici. */
  vatRate?: number | null;
  vatSource?: LineVatSource;
}

export interface DdtTable {
  headerLine: number;
  /** Ultima riga del testo che appartiene alla tabella. */
  lastLine: number;
  columns: { role: ColumnRole; label: string }[];
  lines: TableLine[];
  /** Totale scritto in una riga della tabella («Totale | … | 612,35»), com'è stampato. */
  total: string | null;
}

const fold = (value: string): string => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/gu, ' ').trim();

const VAT_CODE_HEADER = /^(?:c\.? ?i\.?|cod(?:ice)?\.? ?i\.? ?v\.? ?a\.?)$/u;
// L'ordine conta: «Codice merce» e «Descrizione merce» sono due campi diversi.
const HEADER_ROLES: readonly (readonly [ColumnRole, RegExp])[] = [
  ['vat', VAT_CODE_HEADER],
  ['code', /^(?:cod(?:ice)?\.?(?: ?(?:art(?:icolo)?|merc[ei](?: o servizio?)?|prod(?:otto)?)\.?)?|art\.|rif(?:erimento)?\.?|sku)$/u],
  ['packages', /^(?:n\.? ?)?(?:colli|cartoni|imballi|confezioni|conf\.?)$/u],
  ['unit', /^(?:u\.? ?m\.?|unita(?: di misura)?|misura)$/u],
  ['quantity', /^(?:q\.? ?t\.? ?a\.?'?|quantita|quant\.)(?: .*)?$/u],
  ['expiry', /scad/u],
  ['lot', /^(?:n\.? ?)?lott[oi]\b/u],
  ['discount', /scont|^sc\.? ?%?$/u],
  ['vat', /^(?:% ?)?i\.? ?v\.? ?a\b|^aliq/u],
  ['price', /prezzo|^p\.? ?unit|costo unit/u],
  ['amount', /importo|^totale|^valore|^netto$/u],
  ['description', /descrizione|articolo|prodotto|merce|denominazione/u],
];

function roleOf(label: string): ColumnRole {
  const folded = fold(label);
  for (const [role, pattern] of HEADER_ROLES) if (pattern.test(folded)) return role;
  return 'other';
}

function lineVat(label: string, value: string): Pick<TableLine, 'vatRate' | 'vatSource'> {
  const isCode = VAT_CODE_HEADER.test(fold(label));
  const match = /^(\d{1,2}(?:[.,]\d{1,2})?)\s*%?$/u.exec(value);
  if (!match || (isCode && match[1].startsWith('0'))) return { vatSource: 'ambiguous' };
  const raw = Number(match[1].replace(',', '.'));
  const vatRate = isCode ? normalizeVatRate(raw) : raw;
  if (!vatRate) return { vatSource: 'ambiguous' };
  return { vatRate, vatSource: isCode ? 'code' : 'explicit' };
}

/** Celle di una riga con «|»: le vuote in mezzo RESTANO (una cella vuota è un dato). */
export function splitCells(line: string): string[] {
  const cells = line.split('|').map((c) => c.trim());
  if (cells.length > 1 && cells[0] === '' && line.trimStart().startsWith('|')) cells.shift();
  if (cells.length > 1 && cells[cells.length - 1] === '' && line.trimEnd().endsWith('|')) cells.pop();
  return cells;
}

const isSeparator = (cells: readonly string[]) => cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/u.test(c));

// ── Celle ────────────────────────────────────────────────────────────────────
// Unità del gestionale. Le unità di confezione (cf, ct, conf, cfz…) NON sono qui:
// senza il contenuto della confezione non si convertono.
const MEASURE: Record<string, UnitOfMeasure> = {
  kg: 'kg', kgm: 'kg', chili: 'kg', g: 'g', gr: 'g', grammi: 'g', l: 'l', lt: 'l', ltr: 'l', litri: 'l', ml: 'ml',
  pz: 'pz', pezzi: 'pz', pezzo: 'pz', nr: 'pz', n: 'pz', num: 'pz', pcs: 'pz',
  bust: 'bustina', bustina: 'bustina', bustine: 'bustina', fg: 'foglio', foglio: 'foglio', fogli: 'foglio',
};
const unitKey = (said: string) => fold(said).replace(/[.\s]/gu, '');

const UNREADABLE = /^\[[^\]\n]{1,40}\]$/u;
const COVERED = /copert|oscurat|censur/iu;
const HANDWRITTEN = /[[(]\s*(?:(?:scritt\w+|aggiunt\w+|corrett\w+|annotat\w+|nota|annotazione)\s+)?a\s+(?:penna|mano|matita|biro)\s*[:\-–]?\s*([^\])]*)[\])]|[[(]\s*manoscritt\w*\s*[:\-–]?\s*([^\])]*)[\])]/iu;
const NUMBER = /^-?\d{1,7}(?:[.,]\d{1,5})?$/u;
const THOUSANDS = /^-?\d{1,3}(?:\.\d{3})+,\d{1,5}$/u;
// Una data ha tre parti, oppure mese/anno con la barra: «5.00» e «1,00» sono numeri, non date.
const DATE_LIKE = /^\d{1,2}[/.\-]\d{1,2}[/.\-]\d{2,4}$|^\d{1,2}[/\-]\d{4}$/u;
const CODE_LIKE = /^[\p{L}\d][\p{L}\d\-./_]{0,24}$/u;
/** 100 — più lotti o più scadenze nella stessa cella, nello stesso ordine: «A2611 + B2614». */
const MULTI = /\s+\+\s+/u;

function toNumber(raw: string): number | null {
  const value = raw.replace(/[€\s]/gu, '');
  if (THOUSANDS.test(value)) return parseFloat(value.replace(/\./gu, '').replace(',', '.'));
  if (!NUMBER.test(value)) return null;
  return parseFloat(value.replace(',', '.'));
}

const isHole = (cell: string) => UNREADABLE.test(cell) && !HANDWRITTEN.test(cell);

/** La cella può stare sotto questa intestazione? Vuota o illeggibile: sì, sotto qualunque. */
function fits(role: ColumnRole, cell: string): boolean {
  if (cell === '' || isHole(cell)) return true;
  const bare = cell.replace(HANDWRITTEN, ' ').trim();
  if (bare === '') return true;
  switch (role) {
    case 'code': return CODE_LIKE.test(bare);
    case 'description': return /\p{L}{2}/u.test(bare);
    case 'packages': return /^\d{1,4}(?:[.,]0+)?$/u.test(bare);
    case 'unit': return /^[\p{L}.]{1,8}$/u.test(bare);
    case 'quantity': return quantityOf(bare).kind !== 'unrecognized' && !DATE_LIKE.test(bare);
    case 'expiry': return bare.split(MULTI).every((part) => DATE_LIKE.test(part.trim()));
    case 'lot': return bare.split(MULTI).every((part) => CODE_LIKE.test(part.trim())) || /^lotto\b/iu.test(bare);
    case 'price': { const n = toNumber(bare); return n !== null && n >= 0; }
    case 'discount': return /^-?\d{1,3}(?:[.,]\d{1,4})?(?:\s*%)?(?:\s*\+\s*\d{1,3}(?:[.,]\d{1,4})?(?:\s*%)?)*$/u.test(bare);
    case 'amount': return toNumber(bare) !== null;
    case 'vat': return /^\d{1,2}(?:[.,]\d{1,2})?\s*%?$/u.test(bare) || /^[\p{L}\d]{1,4}(?:\.\d{1,2})?$/u.test(bare);
    default: return true;
  }
}

type QuantityCell =
  | { kind: 'number'; amount: number; unitSaid: string | null }
  | { kind: 'hole'; covered: boolean; unitSaid: string | null }
  | { kind: 'empty' }
  | { kind: 'unrecognized' };

/** «40,0» · «10 kg» · «[illeggibile] l» · vuota. Mai una stima. */
function quantityOf(cell: string): QuantityCell {
  const bare = cell.trim();
  if (bare === '') return { kind: 'empty' };
  const hole = /^(\[[^\]\n]{1,40}\])\s*([\p{L}.]{1,8})?$/u.exec(bare);
  if (hole) return { kind: 'hole', covered: COVERED.test(hole[1]), unitSaid: hole[2] ?? null };
  const number = /^(-?[\d.,]+)\s*([\p{L}.]{1,8})?$/u.exec(bare);
  const amount = number ? toNumber(number[1]) : null;
  if (!number || amount === null) return { kind: 'unrecognized' };
  return { kind: 'number', amount, unitSaid: number[2] ?? null };
}

// ── Allineamento celle ↔ colonne ─────────────────────────────────────────────
const OPERATIONAL: readonly ColumnRole[] = ['description', 'packages', 'unit', 'quantity', 'lot'];
const MAX_ASSIGNMENTS = 400;

/**
 * Per ogni colonna l'indice della cella, o null se la colonna è rimasta senza cella.
 * `agreed` = tutti gli allineamenti possibili danno le stesse celle ai dati operativi.
 */
function align(cells: readonly string[], roles: readonly ColumnRole[]): { byColumn: (number | null)[]; agreed: boolean } | null {
  if (cells.length === roles.length) return { byColumn: cells.map((_, i) => i), agreed: true };
  if (cells.length > roles.length) return null;
  const found: number[][] = [];
  const walk = (cell: number, column: number, picked: number[]) => {
    if (found.length >= MAX_ASSIGNMENTS) return;
    if (cell === cells.length) { found.push([...picked]); return; }
    // Devono restare abbastanza colonne per le celle che mancano.
    for (let c = column; c <= roles.length - (cells.length - cell); c++) {
      if (!fits(roles[c], cells[cell])) continue;
      picked.push(c);
      walk(cell + 1, c + 1, picked);
      picked.pop();
    }
  };
  walk(0, 0, []);
  // Una riga articolo ha sempre la sua descrizione.
  const descriptionColumn = roles.indexOf('description');
  const valid = found.filter((columns) => columns.includes(descriptionColumn));
  if (valid.length === 0) return null;
  const project = (columns: number[]) => OPERATIONAL.map((role) => {
    const column = roles.indexOf(role);
    return column < 0 ? -1 : columns.indexOf(column);
  }).join(',');
  const first = project(valid[0]);
  const agreed = found.length < MAX_ASSIGNMENTS && valid.every((columns) => project(columns) === first);
  const byColumn: (number | null)[] = roles.map(() => null);
  valid[0].forEach((column, cell) => { byColumn[column] = cell; });
  if (agreed && valid.length > 1) {
    // Le colonne su cui gli allineamenti NON concordano (prezzo, sconto, importo…) restano senza cella.
    roles.forEach((role, column) => {
      if (OPERATIONAL.includes(role)) return;
      const cell = valid[0].indexOf(column);
      if (!valid.every((columns) => columns.indexOf(column) === cell)) byColumn[column] = null;
    });
  }
  return { byColumn, agreed };
}

// ── Controllo aritmetico ─────────────────────────────────────────────────────
const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;
/** Tolleranza sull'importo: arrotondamenti di stampa e prezzi a cinque decimali. */
const tolerance = (amount: number) => Math.max(0.02, Math.abs(amount) * 0.005);

/** «-10.00» · «10%» · «10+5» → fattore moltiplicativo. Cella vuota = nessuno sconto. null = non è uno sconto. */
function discountFactor(cell: string): number | null {
  const bare = cell.trim();
  if (bare === '') return 1;
  const parts = bare.split('+').map((part) => toNumber(part.replace(/%/gu, '').trim()));
  if (parts.some((p) => p === null || Math.abs(p) > 100)) return null;
  return (parts as number[]).reduce((factor, p) => factor * (1 - Math.abs(p) / 100), 1);
}

interface Priced { line: TableLine; unitNet: number; amount: number }

/**
 * Applica il controllo SOLO se il documento stesso mostra che la formula lo descrive: almeno tre
 * righe tornano e sono la maggioranza netta di quelle verificabili. Altrimenti (importi lordi,
 * prezzi con IVA, colonne di altro significato) non si apre nulla.
 */
function reconcile(priced: readonly Priced[]): void {
  const holds = (p: Priced, quantity: number) => Math.abs(quantity * p.unitNet - p.amount) <= tolerance(p.amount);
  const ok = priced.filter((p) => holds(p, p.line.quantity!));
  if (ok.length < 3 || ok.length < priced.length * 0.6) return;
  for (const p of priced) {
    p.line.printed = { quantity: p.line.quantity!, net: round(p.unitNet, 8), amount: p.amount };
    if (holds(p, p.line.quantity!)) { p.line.reconciled = true; continue; }
    const exact = p.unitNet > 0 ? p.amount / p.unitNet : null;
    // Una quantità plausibile: intera o con un decimale, che dà l'importo al centesimo. Con più
    // decimali o più tolleranza un valore «che torna» si trova quasi sempre, e non direbbe nulla.
    const candidate = exact === null ? null : [round(exact, 0), round(exact, 1)].find((q) => q > 0 && Math.abs(q * p.unitNet - p.amount) <= 0.011) ?? null;
    p.line.arithmetic = { expected: round(p.line.quantity! * p.unitNet, 2), amount: p.amount, implied: candidate !== null && candidate !== p.line.quantity ? candidate : null };
    // L'unità non convertibile si chiede comunque: una domanda sola per riga.
    if (p.line.doubt === null) p.line.doubt = 'arithmetic';
  }
}

const LOT_IN_TEXT = /lotto\s*[:.]?\s*([A-Z0-9][A-Z0-9\-./]{1,24})/iu;
const LOT_HOLE = /lotto\s*[:.]?\s*\[[^\]\n]{1,40}\]/iu;
const NOT_AN_ITEM = /^(?:totale|tot\.|imponibile|iva\b|sconto|spese|trasporto|riporto|a riportare|segue|netto a pagare)/u;
const cleanDescription = (value: string) => value.replace(HANDWRITTEN, ' ').replace(/\s*lotto\b.*$/iu, '').replace(/\s{2,}/gu, ' ').replace(/[\s—–\-·:,;]+$/u, '').trim();

/** La tabella degli articoli, se il testo ne ha una con intestazioni esplicite (descrizione + quantità). */
/**
 * Prezzo netto per unità REGISTRATA, o null. Si tiene solo se l'importo stampato è verificato dai
 * numeri della riga: quantità registrata × prezzo netto = importo. Se l'unità stampata non era
 * convertibile e la quantità è stata riscritta da chi ha il foglio (`restated`: 1 CFZ → 0,25 kg),
 * la verifica è sulla quantità stampata. Il prezzo è importo ÷ quantità registrata: ridà l'importo
 * stampato al centesimo anche quando il prezzo di listino ha più decimali di quelli stampati.
 */
export function verifiedUnitPrice(printed: LinePricing | null | undefined, quantity: number, restated: boolean): number | null {
  if (!printed || !(quantity > 0)) return null;
  const checked = restated ? printed.quantity : quantity;
  if (Math.abs(checked * printed.net - printed.amount) > tolerance(printed.amount)) return null;
  return round(printed.amount / quantity, 8);
}

export function findItemTable(lines: readonly string[]): DdtTable | null {
  let headerLine = -1;
  let columns: DdtTable['columns'] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes('|')) continue;
    const cells = splitCells(lines[i]);
    if (cells.length < 2 || isSeparator(cells)) continue;
    const seen = new Set<ColumnRole>();
    // Se il foglio riporta sia «C.I.» sia «Aliquota IVA», prevale sempre
    // l'aliquota, anche se vuota. Due colonne di pari ruolo restano dubbie.
    const explicitVat = cells.findIndex(label => roleOf(label) === 'vat' && !VAT_CODE_HEADER.test(fold(label)));
    const mapped = cells.map((label, index) => {
      const role = roleOf(label);
      if (role === 'vat' && explicitVat >= 0 && index !== explicitVat) return { role: 'other' as const, label };
      // Due colonne con lo stesso ruolo: vale la prima, l'altra resta una colonna qualsiasi.
      if (role !== 'other' && seen.has(role)) return { role: 'other' as const, label };
      seen.add(role);
      return { role, label };
    });
    if (seen.has('description') && seen.has('quantity')) { headerLine = i; columns = mapped; break; }
  }
  if (headerLine < 0) return null;

  const roles = columns.map((c) => c.role);
  const at = (role: ColumnRole) => roles.indexOf(role);
  const vatLabel = columns[at('vat')]?.label;
  const duplicateVat = vatLabel && columns.filter(c => roleOf(c.label) === 'vat'
    && VAT_CODE_HEADER.test(fold(c.label)) === VAT_CODE_HEADER.test(fold(vatLabel))).length > 1;
  const minCells = Math.max(2, roles.length - 4);
  const isRow = (line: string | undefined) => !!line && line.includes('|') && splitCells(line).length >= minCells;
  const nextContent = (from: number) => { let j = from; while (j < lines.length && lines[j].trim() === '') j++; return j; };

  const table: DdtTable = { headerLine, lastLine: headerLine, columns, lines: [], total: null };
  const priced: Priced[] = [];
  for (let i = headerLine + 1; i < lines.length; i++) {
    const raw = lines[i];
    if (raw.trim() === '') {
      // Una riga vuota chiude la tabella, a meno che subito dopo riprenda una riga che è davvero un
      // articolo (celle allineate e una quantità al suo posto): il piede del documento non lo è.
      const next = nextContent(i);
      if (next - i > 2 || !isRow(lines[next])) break;
      const cells = splitCells(lines[next]);
      const aligned = align(cells, roles);
      const column = aligned?.agreed ? aligned.byColumn[at('quantity')] : null;
      const kind = column === null || column === undefined ? 'unrecognized' : quantityOf(cells[column].replace(HANDWRITTEN, ' ').trim()).kind;
      if (kind !== 'number' && kind !== 'hole') break;
      continue;
    }
    const previous = table.lines[table.lines.length - 1];
    if (!raw.includes('|')) {
      // Riga di testo sotto un articolo: il suo lotto, oppure una nota che lo riguarda.
      if (previous && (LOT_IN_TEXT.test(raw) || LOT_HOLE.test(raw))) {
        if (LOT_HOLE.test(raw)) previous.lotUnreadable = true;
        else if (!previous.lotNumber) previous.lotNumber = LOT_IN_TEXT.exec(raw)![1];
        table.lastLine = i;
        continue;
      }
      if (previous && isRow(lines[nextContent(i + 1)]) && nextContent(i + 1) === i + 1) { table.lastLine = i; continue; }
      break;
    }
    const cells = splitCells(raw);
    if (isSeparator(cells)) { table.lastLine = i; continue; }
    if (cells.length === columns.length && cells.every((c, j) => fold(c) === fold(columns[j].label))) {
      table.lastLine = i;
      continue;
    }
    if (cells.length < minCells) break;

    const aligned = align(cells, roles);
    const cell = (role: ColumnRole): string => {
      const column = at(role);
      const index = aligned && column >= 0 ? aligned.byColumn[column] : null;
      return index === null || index === undefined ? '' : cells[index];
    };
    const descriptionRaw = aligned ? cell('description') : (cells.find((c) => /\p{L}{3}/u.test(c) && !isHole(c)) ?? '');
    if (NOT_AN_ITEM.test(fold(descriptionRaw)) || NOT_AN_ITEM.test(fold(cells[0]))) {
      // Riga di totale dentro la tabella: non è un articolo. L'importo si tiene com'è stampato.
      if (/^tot/u.test(fold(descriptionRaw) || fold(cells[0]))) {
        const amount = [...cells].reverse().find((c) => toNumber(c) !== null);
        if (amount) table.total = amount.replace(/[€\s]/gu, '');
      }
      table.lastLine = i;
      continue;
    }

    const handwritten = cells.map((c) => HANDWRITTEN.exec(c)).find(Boolean);
    const line: TableLine = {
      row: table.lines.length + 1, sourceLine: i,
      code: aligned?.agreed && cell('code') && !isHole(cell('code')) ? cell('code') : null,
      description: isHole(descriptionRaw) ? '' : cleanDescription(descriptionRaw),
      packages: null, quantity: null, unit: null, unitSaid: null,
      lotNumber: null, lotUnreadable: false, expiry: null, doubt: null,
      handwritten: handwritten ? (handwritten[1] ?? handwritten[2] ?? '').trim() || 'annotazione' : null,
      reconciled: false, arithmetic: null, printed: null,
    };
    table.lines.push(line);
    table.lastLine = i;
    if (!aligned || !aligned.agreed) { line.doubt = aligned ? 'alignment' : 'unrecognized'; continue; }

    const original: PrintedCells = {};
    for (const role of ['quantity', 'unit', 'packages', 'expiry', 'price', 'discount', 'amount', 'vat'] as const) {
      const value = cell(role);
      if (value) original[role] = value;
    }
    if (Object.keys(original).length) line.cells = original;
    if (vatLabel) {
      if (duplicateVat || !original.vat) line.vatSource = 'ambiguous';
      else Object.assign(line, lineVat(vatLabel, original.vat));
    }

    const packages = toNumber(cell('packages').replace(HANDWRITTEN, ' ').trim());
    line.packages = packages !== null && Number.isInteger(packages) ? packages : null;
    const expiry = cell('expiry').replace(HANDWRITTEN, ' ').trim();
    const expiries = expiry.split(MULTI).map((e) => e.trim());
    line.expiry = DATE_LIKE.test(expiries[0]) ? expiries[0] : null;
    if (at('expiry') >= 0 && expiry !== '' && isHole(expiry)) line.expiryUnreadable = true;

    const lotCell = at('lot') >= 0 ? cell('lot').replace(HANDWRITTEN, ' ').trim() : '';
    const lotParts = lotCell.split(MULTI).map((l) => l.trim()).filter(Boolean);
    if (lotCell && isHole(lotCell)) line.lotUnreadable = true;
    else if (lotParts.length > 1) {
      line.lots = lotParts.map((lot, k) => ({ lot, expiry: expiries[k] && DATE_LIKE.test(expiries[k]) ? expiries[k] : null }));
      line.lotNumber = lotParts[0];
    } else if (lotCell) line.lotNumber = lotCell.replace(/^lotto\s*[:.]?\s*/iu, '');
    else if (LOT_HOLE.test(descriptionRaw)) line.lotUnreadable = true;
    else line.lotNumber = LOT_IN_TEXT.exec(descriptionRaw)?.[1] ?? null;

    const quantity = quantityOf(cell('quantity').replace(HANDWRITTEN, ' ').trim());
    const unitCell = at('unit') >= 0 ? cell('unit').replace(HANDWRITTEN, ' ').trim() : '';
    const unitSaid = (unitCell && !isHole(unitCell) ? unitCell : null) ?? ('unitSaid' in quantity ? quantity.unitSaid : null);
    const unit = unitSaid ? MEASURE[unitKey(unitSaid)] ?? null : null;
    line.unit = unit;
    line.unitSaid = unit ? null : unitSaid;
    if (quantity.kind === 'number' && quantity.amount > 0) {
      line.quantity = quantity.amount;
      if (!unit) line.doubt = 'unit';
      // Prezzo, sconto e importo: solo se ciascuno ha la SUA cella (nessun allineamento indovinato).
      const placed = (role: ColumnRole) => at(role) >= 0 && aligned.byColumn[at(role)] !== null;
      if (placed('price') || placed('amount')) {
        const discountCell = placed('discount') ? cell('discount').replace(HANDWRITTEN, ' ').trim() : '';
        line.listed = {
          price: placed('price') ? toNumber(cell('price').replace(HANDWRITTEN, ' ').trim()) : null,
          discount: discountCell || null,
          factor: at('discount') < 0 || placed('discount') ? discountFactor(discountCell) : null,
          amount: placed('amount') ? toNumber(cell('amount').replace(HANDWRITTEN, ' ').trim()) : null,
        };
      }
      if (placed('price') && placed('amount') && (at('discount') < 0 || placed('discount'))) {
        const price = toNumber(cell('price').replace(HANDWRITTEN, ' ').trim());
        const amount = toNumber(cell('amount').replace(HANDWRITTEN, ' ').trim());
        const factor = at('discount') < 0 ? 1 : discountFactor(cell('discount').replace(HANDWRITTEN, ' '));
        if (price !== null && price > 0 && amount !== null && amount > 0 && factor !== null) priced.push({ line, unitNet: price * factor, amount });
      }
    } else {
      line.doubt = quantity.kind === 'hole' ? (quantity.covered ? 'covered' : 'unreadable') : quantity.kind === 'empty' ? 'empty' : 'unrecognized';
    }
  }
  reconcile(priced);
  return table;
}

/** Il ruolo di colonna che una parola nomina («scadenza», «quantità», «importo»), se ne nomina uno. */
export function roleOfWord(word: string): ColumnRole {
  return roleOf(word);
}

// ── Campi dell'intestazione, ciascuno dalla sua etichetta ────────────────────
export interface DdtFields {
  documentNumber: string | null;
  /** ISO yyyy-mm-dd. */
  documentDate: string | null;
  transportDate: string | null;
  customerCode: string | null;
  /** Totale del documento com'è stampato («612,35»). */
  total: string | null;
  /** Dove sono stati letti (indice di riga e segmento), per capire se un taglio li riguarda. */
  at: Partial<Record<'documentNumber' | 'documentDate' | 'transportDate' | 'total', { line: number; segment: number }>>;
}

const DATE = String.raw`(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})`;
const TOKEN = String.raw`([A-Za-z0-9][A-Za-z0-9\-/.]{0,29})`;
const DOC_WORD = String.raw`(?:documento(?:\s+di\s+trasporto)?|doc\.?|d\.?\s?d\.?\s?t\.?|bolla(?:\s+di\s+(?:consegna|accompagnamento))?|fattura)`;
const NUM_WORD = String.raw`(?:numero|num\.?|nr\.?|n\.?\s?[°º]?)`;
const NUMBER_AFTER_LABEL = new RegExp(String.raw`(?<![\p{L}\d])${NUM_WORD}\s*(?:del\s+)?${DOC_WORD}(?![\p{L}])\s*[:.]?\s*${TOKEN}`, 'iu');
const NUMBER_AFTER_DOC = new RegExp(String.raw`(?<![\p{L}\d])${DOC_WORD}\s*(?:\([^)]*\)\s*)?${NUM_WORD}\s*[:.]?\s*${TOKEN}`, 'iu');
const DOCUMENT_DATE = new RegExp(String.raw`(?<![\p{L}\d])data\s+(?:del\s+)?(?:${DOC_WORD}|emissione)(?![\p{L}])\s*[:.]?\s*${DATE}`, 'iu');
const DOCUMENT_DEL = new RegExp(String.raw`(?<![\p{L}\d])${DOC_WORD}(?![\p{L}])[^|\n]{0,60}?\bdel\s+${DATE}`, 'iu');
const TRANSPORT_DATE = new RegExp(String.raw`(?<![\p{L}\d])data(?:\s+e\s+ora)?\s+(?:del\s+|di\s+|dell[’']\s*)?(?:inizio\s+)?(?:trasporto|ritiro|consegna|partenza|spedizione)(?![\p{L}])\s*[:.]?\s*${DATE}`, 'iu');
const CUSTOMER_CODE = /(?<![\p{L}\d])cod(?:ice|\.)?\s*cliente\s*[:.]?\s*([A-Za-z0-9][\w\-/.]*)/iu;
const TOTAL = /(?<![\p{L}\d])totale\s+(?:documento|d\.?d\.?t\.?|fattura|generale|merce|complessivo|da\s+pagare)\s*[:.]?\s*(?:eur(?:o)?|€)?\s*(\d{1,3}(?:[.\s]\d{3})*,\d{1,2}|\d+(?:[.,]\d{1,2})?)/iu;

// Etichette di dati che NON sono il numero o la data del documento: codici, recapiti,
// coordinate bancarie, riferimenti d'ordine, trasporto, scadenze.
const NOT_DOCUMENT_DATA = new RegExp([
  String.raw`cod(?:ice|\.)?\s*(?:cliente|destinatario|fornitore|agente|fiscale|sdi|univoco)`,
  String.raw`p(?:artita|\.)?\s*iva`, String.raw`c\.\s?f\.`, String.raw`tel(?:efono|\.)?`, 'fax', String.raw`cell(?:ulare|\.)?`,
  'iban', 'swift', 'bic', String.raw`sdi`, String.raw`r\.?e\.?a\.?`, String.raw`cap(?:itale|\.)\s+soc`,
  String.raw`(?:vs\.?|ns\.?|vostro|nostro|rif\.?)?\s*(?:ordine|ord\.)`, String.raw`pag(?:ina|\.)`,
  String.raw`data(?:\s+e\s+ora)?\s+(?:del\s+|di\s+|dell[’']\s*)?(?:inizio\s+)?(?:trasporto|ritiro|consegna|partenza|spedizione)`,
  String.raw`scad\w*`, String.raw`n\.?\s*colli`,
].map((p) => String.raw`(?<![\p{L}\d])(?:${p})(?![\p{L}])`).join('|'), 'iu');

export function toIso(day: string, month: string, year: string): string | null {
  const d = parseInt(day, 10);
  const m = parseInt(month, 10);
  let y = parseInt(year, 10);
  if (y < 100) y += 2000;
  if (d < 1 || d > 31 || m < 1 || m > 12 || y < 2000 || y > 2100) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const cleanToken = (token: string) => token.replace(/[.]+$/u, '');
const isNumberToken = (token: string) => /\d/u.test(token) && !new RegExp(`^${DATE}$`, 'u').test(token);

/** I segmenti di una riga: le celle con «|», oppure le parti separate da « - » o « · ». */
export function segmentsOf(line: string): string[] {
  return line.includes('|') ? line.split('|') : line.split(/\s+[-–·]\s+|\s{3,}/u);
}

export function readDdtFields(lines: readonly string[], table: DdtTable | null): DdtFields {
  const fields: DdtFields = { documentNumber: null, documentDate: null, transportDate: null, customerCode: null, total: table?.total ?? null, at: {} };
  lines.forEach((line, index) => {
    if (table && index >= table.headerLine && index <= table.lastLine) return;
    segmentsOf(line).forEach((segment, position) => {
      const where = { line: index, segment: position };
      const transport = TRANSPORT_DATE.exec(segment);
      if (transport && !fields.transportDate) {
        const iso = toIso(transport[1], transport[2], transport[3]);
        if (iso) { fields.transportDate = iso; fields.at.transportDate = where; }
      }
      const customer = CUSTOMER_CODE.exec(segment);
      if (customer && !fields.customerCode) fields.customerCode = cleanToken(customer[1]);
      const total = TOTAL.exec(segment);
      if (total && !fields.total) { fields.total = total[1].replace(/\s/gu, ''); fields.at.total = where; }
      // Il resto vale solo se il segmento non è di un altro dato (codice cliente, trasporto, recapiti…).
      if (NOT_DOCUMENT_DATA.test(segment)) return;
      if (!fields.documentNumber) {
        const number = NUMBER_AFTER_LABEL.exec(segment) ?? NUMBER_AFTER_DOC.exec(segment);
        if (number && isNumberToken(number[1])) { fields.documentNumber = cleanToken(number[1]); fields.at.documentNumber = where; }
      }
      if (!fields.documentDate) {
        const date = DOCUMENT_DATE.exec(segment) ?? DOCUMENT_DEL.exec(segment);
        const iso = date ? toIso(date[1], date[2], date[3]) : null;
        if (iso) { fields.documentDate = iso; fields.at.documentDate = where; }
      }
    });
  });
  return fields;
}

/**
 * Il testo dell'intestazione senza i segmenti che portano ALTRI dati (codice cliente,
 * recapiti, IBAN, trasporto, scadenze) e senza la tabella: è ciò che può ancora
 * contenere numero e data scritti senza un'etichetta completa («DDT n. 12 del 3/12»).
 */
export function headerWithoutOtherData(lines: readonly string[], table: DdtTable | null): string[] {
  return lines.map((line, index) => {
    if (table && index >= table.headerLine && index <= table.lastLine) return '';
    const separator = line.includes('|') ? ' | ' : ' - ';
    return segmentsOf(line).map((segment) => {
      const other = NOT_DOCUMENT_DATA.exec(segment);
      return other ? segment.slice(0, other.index) : segment;
    }).join(separator);
  });
}

const ANY_DATE = new RegExp(String.raw`(?<![\d/.\-])${DATE}(?![\d/.\-])`, 'gu');

/** Le date valide e distinte di una riga (ISO). */
export function datesIn(line: string): string[] {
  const found = new Set<string>();
  for (const m of line.matchAll(ANY_DATE)) {
    const iso = toIso(m[1], m[2], m[3]);
    if (iso) found.add(iso);
  }
  return [...found];
}
