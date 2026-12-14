// =============================================================================
// modules/goods-receipts/review.ts
// V2 (UX-04, principio 8) — revisione SOLO delle eccezioni prima del carico.
// PURO, unit-testato, usato da UI e service con la stessa semantica.
//
// Una riga è un'eccezione se:
//   • non ha prodotto (associazione da fare);
//   • la sua unità non è convertibile in quella del prodotto (P0212 al carico);
//   • la quantità in bozza è diversa dall'atteso (mancante, in più, non arrivata);
//   • ha il lotto senza scadenza (il lotto non verrebbe tracciato) o viceversa;
//   • ha una discrepanza segnalata.
// Tutte le altre sono "pulite" e si raccolgono in un gruppo.
// Niente qui muove stock: è solo lettura delle righe salvate.
// =============================================================================

import type { UnitOfMeasure } from '@/lib/database.types';
import type { OrderLineItem } from '@/modules/ordering/types';
import type { ReceiptLineView } from './types';
import { formatQuantityFull } from '@/lib/units';
import { UNIT_SHORT } from '@/lib/utils';
import { convertQty, unitConversionFactor } from './units';

const EPS = 1e-6;
/** Quanto può mancare a una riga d'ordine perché il database la chiuda (c_eps, 074). */
const ORDER_LINE_EPS = 0.0001;

/** Anteprima di «Ricevuto tutto». La RPC receive_in_full ripete il controllo sotto lock. */
export function canReceiveOrderInFull(
  lines: readonly Pick<ReceiptLineView, 'productId' | 'orderLineItemId' | 'qtyReceived' | 'qtyPosted' |
    'qtyExpected' | 'unit' | 'offOrder' | 'lotNumber' | 'expiryDate' | 'discrepancyReason' | 'lineStatus' |
    'documentKey' | 'openReason'>[],
  order: readonly Pick<OrderLineItem, 'id' | 'ingredientProductId' | 'quantity' | 'quantityReceived' | 'unitSnapshot'>[],
): boolean {
  const byId = new Map(order.map(l => [l.id, l]));
  const remaining = new Set(order.filter(l => l.quantity > l.quantityReceived).map(l => l.id));
  if (!remaining.size) return false;
  for (const l of lines) {
    const item = l.orderLineItemId && byId.get(l.orderLineItemId);
    if (!item || l.offOrder || l.productId !== item.ingredientProductId || l.unit !== item.unitSnapshot ||
      l.qtyReceived !== l.qtyPosted || l.qtyExpected === null || l.qtyExpected < l.qtyPosted ||
      l.discrepancyReason || l.lineStatus === 'discrepancy') return false;
    const residual = l.qtyExpected - l.qtyPosted;
    if (Math.abs(residual - (item.quantity - item.quantityReceived)) > EPS) return false;
    if (residual > 0 && (l.documentKey || l.openReason || l.lotNumber || l.expiryDate || !remaining.delete(item.id))) return false;
  }
  return remaining.size === 0;
}

export type LineIssue =
  | 'unmatched'
  | 'unit_mismatch'
  | 'not_received'
  | 'short'
  | 'over_expected'
  | 'lot_without_expiry'
  | 'expiry_without_lot'
  | 'discrepancy';

export interface ReviewLineInput {
  id: string;
  productId: string | null;
  orderLineItemId: string | null;
  unit: UnitOfMeasure;
  qtyExpected: number | null;
  qtyReceived: number;
  qtyPosted: number;
  lotNumber: string | null;
  expiryDate: string | null;
  discrepancyReason: string | null;
  lineStatus: string;
}

/** Ordine di gravità: quello che blocca il carico prima di quello che lo cambia. */
const ISSUE_ORDER: LineIssue[] = [
  'unmatched',
  'unit_mismatch',
  'over_expected',
  'discrepancy',
  'short',
  'not_received',
  'lot_without_expiry',
  'expiry_without_lot',
];

export const ISSUE_COPY: Record<LineIssue, { label: string; hint: string; blocking: boolean }> = {
  unmatched: {
    label: 'Prodotto da associare',
    hint: 'Scegli il prodotto dal catalogo: senza, la riga non entra in magazzino.',
    blocking: true,
  },
  unit_mismatch: {
    label: 'Unità incompatibile',
    hint: "L'unità della riga non si converte in quella del prodotto: cambia prodotto o rifai la riga nell'unità giusta.",
    blocking: true,
  },
  over_expected: {
    label: "Più dell'atteso",
    hint: "Sull'ordine il carico oltre il residuo viene rifiutato: correggi la quantità o registra la merce in più in un ricevimento senza ordine.",
    blocking: false,
  },
  discrepancy: {
    label: 'Discrepanza segnalata',
    hint: 'Resta tracciata sul ricevimento: entra in magazzino la quantità ricevuta.',
    blocking: false,
  },
  short: {
    label: "Meno dell'atteso",
    hint: 'Se il conteggio è giusto lascia così: il resto rimane da ricevere.',
    blocking: false,
  },
  not_received: {
    label: 'Non ancora arrivata',
    hint: 'Usa «Tutta la riga» se è arrivato tutto, oppure scrivi la quantità contata.',
    blocking: false,
  },
  lot_without_expiry: {
    label: 'Scadenza mancante',
    hint: 'Senza scadenza il lotto non viene registrato tra i lotti: aggiungila se ce l’hai.',
    blocking: false,
  },
  expiry_without_lot: {
    label: 'Lotto mancante',
    hint: 'La scadenza viene registrata, ma senza numero di lotto: aggiungilo se è sull’etichetta.',
    blocking: false,
  },
};

export function lineIssues(line: ReviewLineInput, productUnit: UnitOfMeasure | null, residual?: LineResidual | null): LineIssue[] {
  const issues = new Set<LineIssue>();

  if (!line.productId) issues.add('unmatched');
  else if (productUnit && unitConversionFactor(line.unit, productUnit) === null) issues.add('unit_mismatch');

  if (line.discrepancyReason || line.lineStatus === 'discrepancy') issues.add('discrepancy');

  const expected = line.qtyExpected;
  if (expected !== null && expected > EPS) {
    if (lineShortage(line, residual) > EPS) issues.add(line.qtyReceived <= EPS ? 'not_received' : 'short');
    else if (line.qtyReceived > expected + EPS) issues.add('over_expected');
  } else if (line.qtyReceived <= EPS && line.qtyPosted <= EPS) {
    issues.add('not_received');
  }

  const hasLot = !!(line.lotNumber ?? '').trim();
  const hasExpiry = !!line.expiryDate;
  if (hasLot && !hasExpiry) issues.add('lot_without_expiry');
  if (hasExpiry && !hasLot) issues.add('expiry_without_lot');

  return ISSUE_ORDER.filter((i) => issues.has(i));
}

/** Righe che condividono la stessa riga d'ordine con una riga precedente. */
export function newLotLineIds(lines: ReadonlyArray<Pick<ReviewLineInput, 'id' | 'orderLineItemId'>>): Set<string> {
  const seen = new Set<string>();
  const out = new Set<string>();
  for (const l of lines) {
    if (!l.orderLineItemId) continue;
    if (seen.has(l.orderLineItemId)) out.add(l.id);
    else seen.add(l.orderLineItemId);
  }
  return out;
}

export interface ReviewPartition<T extends ReviewLineInput> {
  exceptions: { line: T; issues: LineIssue[] }[];
  clean: T[];
  blockingCount: number;
}

export function partitionForReview<T extends ReviewLineInput>(
  lines: ReadonlyArray<T>,
  productUnits: ReadonlyMap<string, UnitOfMeasure>,
  residuals?: ReadonlyMap<string, LineResidual | null>,
): ReviewPartition<T> {
  const exceptions: { line: T; issues: LineIssue[] }[] = [];
  const clean: T[] = [];
  let blockingCount = 0;
  for (const line of lines) {
    const residual = line.orderLineItemId ? residuals?.get(line.orderLineItemId) : null;
    const issues = lineIssues(line, line.productId ? productUnits.get(line.productId) ?? null : null, residual);
    if (issues.length === 0) clean.push(line);
    else {
      exceptions.push({ line, issues });
      if (issues.some((i) => ISSUE_COPY[i].blocking)) blockingCount++;
    }
  }
  return { exceptions, clean, blockingCount };
}

/** Campi della consegna corrente. Un carico concluso conserva i suoi dati nel registro dei lotti. */
export function arrivalFields(line: Pick<ReviewLineInput, 'qtyReceived' | 'qtyPosted' | 'lotNumber' | 'expiryDate'>) {
  const amount = Math.round((line.qtyReceived - line.qtyPosted) * 10000) / 10000;
  const fresh = line.qtyPosted > 0 && amount === 0;
  return { qty: String(amount), lot: fresh ? '' : line.lotNumber ?? '', expiry: fresh ? '' : line.expiryDate ?? '' };
}

export interface OrderLineFacts {
  /** Quantità ordinata, nell'unità della riga d'ordine. */
  ordered: number;
  /** Già registrata a magazzino sulla riga d'ordine (tutte le sessioni). */
  received: number;
  unit: UnitOfMeasure;
}

export interface LineResidual {
  ordered: number;
  alreadyArrived: number;
  inDraft: number;
  stillToReceive: number;
  /**
   * Quanto della bozza va oltre ciò che l'ordine aspetta ancora (0 se nulla): alla conferma il database
   * rifiuta il carico intero (P0046, `complete_purchase_receipt`).
   */
  overResidual: number;
  unit: UnitOfMeasure;
}

/**
 * «Ordinato / già arrivato / ancora da ricevere» per una riga d'ordine.
 * `inDraft` = quantità in bozza non ancora a magazzino, sommata su TUTTE le
 * righe di lotto della stessa riga d'ordine e convertita nella sua unità.
 * null se un'unità non si converte (niente cifra inventata).
 */
export function orderLineResidual(
  order: OrderLineFacts,
  draftLines: ReadonlyArray<Pick<ReviewLineInput, 'qtyReceived' | 'qtyPosted' | 'unit'>>,
): LineResidual | null {
  let inDraft = 0;
  for (const l of draftLines) {
    const pending = Math.max(0, l.qtyReceived - l.qtyPosted);
    const converted = convertQty(pending, l.unit, order.unit);
    if (converted === null) return null;
    inDraft += converted;
  }
  // Per intero, alla scala del database: ordinato e arrivato hanno 4 decimali e convertQty porta la bozza a 4.
  // Al millesimo 0,0004 kg ancora da ricevere diventavano 0. La riga è chiusa quando ne manca al massimo 0,0001,
  // come per il database (c_eps della chiusura dell'ordine, 074): il residuo non contraddice «ordine ricevuto»,
  // e il rumore dei float (1,1 − 0,3 − 0,8) non lascia aperta una riga completa.
  const round = (n: number) => Math.round(n * 10000) / 10000;
  // Ciò che l'ordine aspetta ancora prima di questa bozza: ordinato − già arrivato (tutte le sessioni).
  const residual = Math.max(0, order.ordered - order.received);
  const left = round(Math.max(0, residual - inDraft));
  // Oltre il residuo con la stessa tolleranza del database (c_eps, 074): 0,0001 in più non è un rifiuto.
  const beyond = round(Math.max(0, inDraft - residual));
  return {
    ordered: round(order.ordered),
    alreadyArrived: round(order.received),
    inDraft: round(inDraft),
    stillToReceive: left <= ORDER_LINE_EPS ? 0 : left,
    overResidual: beyond <= ORDER_LINE_EPS ? 0 : beyond,
    unit: order.unit,
  };
}

// Tutti i lotti della stessa riga concorrono al residuo, anche quelli mostrati in un altro gruppo del DDT.
export function orderResiduals(
  lines: readonly Pick<ReviewLineInput, 'orderLineItemId' | 'qtyReceived' | 'qtyPosted' | 'unit'>[],
  orders: Readonly<Record<string, OrderLineFacts>>,
): Map<string, LineResidual | null> {
  return new Map([...orderGroups(lines, orders)].map(([id, group]) => [id, orderLineResidual(orders[id], group)]));
}

function orderGroups<T extends { orderLineItemId: string | null }>(
  lines: readonly T[], orders: Readonly<Record<string, OrderLineFacts>>,
) {
  const groups = new Map<string, T[]>();
  for (const line of lines) {
    const id = line.orderLineItemId;
    if (!id || !orders[id]) continue;
    const group = groups.get(id) ?? [];
    group.push(line);
    groups.set(id, group);
  }
  return groups;
}

/** Un lotto da 6 su 10 non manca di 4 se una seconda riga ha già coperto il residuo dell'ordine. */
export function lineShortage(
  line: Pick<ReviewLineInput, 'qtyExpected' | 'qtyReceived' | 'unit'>, residual?: LineResidual | null,
): number {
  const missing = Math.max(0, (line.qtyExpected ?? 0) - line.qtyReceived);
  if (!residual || !missing) return missing;
  const left = convertQty(residual.stillToReceive, residual.unit, line.unit);
  return Math.min(missing, left ?? missing);
}

/** «Tutta la riga» riempie la quota originaria. Altri lotti potrebbero averne già coperto una parte. */
export function canFillExpected(
  line: Pick<ReviewLineInput, 'qtyExpected' | 'qtyReceived' | 'unit'>, residual?: LineResidual | null,
): boolean {
  const missing = (line.qtyExpected ?? 0) - line.qtyReceived;
  return missing > EPS && lineShortage(line, residual) >= missing - EPS;
}

/** Una riga d'ordine che, con la bozza di questo ricevimento, va oltre il residuo dell'ordine. */
export interface OverResidual {
  orderLineItemId: string;
  /** Prima riga del ricevimento collegata a quella riga d'ordine (per «Vai alla riga»). */
  lineId: string;
  name: string;
  /** In bozza su quella riga d'ordine, tutti i lotti, nell'unità della riga d'ordine. */
  received: number;
  /** Quanto eccede ciò che l'ordine aspettava ancora. */
  over: number;
  unit: UnitOfMeasure;
}

/**
 * Prima della conferma: le righe d'ordine la cui bozza supera il residuo EFFETTIVO dell'ordine
 * (`orderLineResidual`: ordinato − già arrivato in tutte le sessioni), non l'atteso salvato sulla riga,
 * che dopo un ricevimento parziale può essere quello di allora. È la regola con cui
 * `complete_purchase_receipt` rifiuta il carico (P0046). Le righe non collegate a una riga d'ordine
 * restano fuori (il database le abbina per prodotto, qui il prodotto della riga d'ordine non c'è).
 */
export function overResidualLines(
  lines: ReadonlyArray<Pick<ReviewLineInput, 'id' | 'orderLineItemId' | 'qtyReceived' | 'qtyPosted' | 'unit'> & {
    productName?: string | null;
    rawProductName: string;
  }>,
  orderLines: Readonly<Record<string, OrderLineFacts>>,
): OverResidual[] {
  const groups = orderGroups(lines, orderLines);
  const out: OverResidual[] = [];
  for (const [orderLineItemId, group] of groups) {
    const residual = orderLineResidual(orderLines[orderLineItemId], group);
    if (!residual || residual.overResidual <= 0) continue;
    out.push({
      orderLineItemId,
      lineId: group[0].id,
      name: group[0].productName ?? group[0].rawProductName,
      received: residual.inDraft,
      over: residual.overResidual,
      unit: residual.unit,
    });
  }
  return out;
}

/** «Ricevuti 10 kg, 2 kg oltre il residuo dell'ordine» — la quantità di questa consegna, non il totale della riga. */
export function overResidualText(o: Pick<OverResidual, 'received' | 'over' | 'unit'>): string {
  const u = UNIT_SHORT[o.unit];
  return `Ricevuti ${formatQuantityFull(o.received)} ${u}, ${formatQuantityFull(o.over)} ${u} oltre il residuo dell'ordine`;
}

/**
 * «Tutta la riga»: la quantità da mettere in bozza perché la riga copra il suo
 * atteso. Ritorna null se la riga non ha un atteso.
 */
export function wholeLineQuantity(line: Pick<ReviewLineInput, 'qtyExpected' | 'qtyPosted'>): number | null {
  if (line.qtyExpected === null) return null;
  return Math.max(line.qtyExpected, line.qtyPosted);
}

// =============================================================================
// 4C — Pratica di un DDT letto (ricevimento per differenze). UNA definizione,
// usata da chat (conteggio e collegamento), pagina (gruppi e prima differenza)
// e servizio («Le altre righe arrivate come sul DDT», ricalcolato sul server):
//   • differenza: la riga del DDT non è sicura (motivo aperto), non ha un
//     ingrediente, la quantità non si legge o non si converte, non è nell'ordine,
//     oppure ciò che riporta il DDT non è ciò che l'ordine aspetta ancora;
//   • come sul DDT: il DDT riporta esattamente ciò che l'ordine aspetta ancora;
//   • le altre (non da DDT, o già toccate da chi riceve): revisione normale.
// Ciò che il documento riporta non è merce arrivata: nessuna riga diventa
// «arrivata» da sola, lo dichiara chi riceve (anche con un tocco per tutte).
// =============================================================================

export interface PracticeLineInput extends ReviewLineInput {
  qtyDocumented: number | null;
  /** Unità com'è scritta sul DDT (null = quella della riga). */
  documentUnit: string | null;
  documentKey: string | null;
  openReason: string | null;
  receivedBasis: 'as_document' | 'stated' | null;
}

const STOCK_UNITS: ReadonlySet<string> = new Set(['g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio']);
const amount = (n: number) => new Intl.NumberFormat('it-IT', { maximumFractionDigits: 4 }).format(n);

/** Ciò che riporta il DDT, nell'unità della riga; null se non c'è o se l'unità del DDT non si converte. */
export function documentedQuantity(line: Pick<PracticeLineInput, 'qtyDocumented' | 'documentUnit' | 'unit'>): number | null {
  if (line.qtyDocumented === null) return null;
  const from = (line.documentUnit ?? line.unit).trim().toLowerCase();
  if (!STOCK_UNITS.has(from)) return null;
  return convertQty(line.qtyDocumented, from as UnitOfMeasure, line.unit);
}

export type PracticeCheck =
  | { kind: 'difference'; why: string[]; documented: number | null; ordered: number | null; left: number | null; unit: UnitOfMeasure }
  | { kind: 'as_document'; quantity: number; ordered: number; left: number; unit: UnitOfMeasure };

/**
 * Una riga della pratica: differenza o «come sul DDT». null = la riga non viene da un DDT,
 * oppure chi riceve l'ha già toccata (quantità scritta, «come sul DDT», carico): revisione normale.
 * `siblings`: le altre righe della stessa riga d'ordine (lotti), per il residuo.
 */
export function practiceCheck(
  line: PracticeLineInput,
  order: OrderLineFacts | null,
  productUnit: UnitOfMeasure | null,
  siblings: ReadonlyArray<Pick<ReviewLineInput, 'qtyReceived' | 'qtyPosted' | 'unit'>> = [],
): PracticeCheck | null {
  if (!line.documentKey) return null;
  if (line.receivedBasis !== null || line.qtyReceived > EPS || line.qtyPosted > EPS) return null;
  const why: string[] = [];
  const reason = line.openReason?.trim() || null;
  if (reason) why.push(reason);
  if (!line.productId) {
    if (!reason) why.push('da collegare a un ingrediente del catalogo');
  } else if (productUnit && unitConversionFactor(line.unit, productUnit) === null) {
    why.push(`la riga è in ${line.unit}, l'ingrediente in ${productUnit}: nessuna conversione`);
  }
  const documented = documentedQuantity(line);
  const residual = order ? orderLineResidual(order, siblings) : null;
  const left = residual ? convertQty(residual.stillToReceive, residual.unit, line.unit) : null;
  const ordered = order ? convertQty(order.ordered, order.unit, line.unit) : null;
  if (line.qtyDocumented === null) {
    if (!reason) why.push('sul DDT la quantità non si legge');
  } else if (documented === null) {
    why.push(`sul DDT ${amount(line.qtyDocumented)}${line.documentUnit ? ` ${line.documentUnit}` : ''}: unità che non si converte in ${line.unit}`);
  } else if (!order) {
    why.push(`sul DDT ${amount(documented)} ${line.unit}, ma non è nell'ordine`);
  } else if (left === null || ordered === null) {
    why.push(`l'ordine è in ${order.unit}: nessuna conversione in ${line.unit}`);
  } else if (Math.abs(documented - left) > EPS) {
    why.push(`sul DDT ${amount(documented)} ${line.unit}, ${order.received > EPS ? 'ancora da ricevere' : 'ordinati'} ${amount(left)} ${line.unit}`);
  }
  if (why.length > 0 || documented === null || left === null || ordered === null) {
    return { kind: 'difference', why, documented, ordered, left, unit: line.unit };
  }
  return { kind: 'as_document', quantity: documented, ordered, left, unit: line.unit };
}

export interface PracticePartition<T> {
  differences: { line: T; check: Extract<PracticeCheck, { kind: 'difference' }> }[];
  asDocument: { line: T; check: Extract<PracticeCheck, { kind: 'as_document' }> }[];
  /** Righe fuori dalla pratica (non da DDT, o già toccate): vale `partitionForReview`. */
  others: T[];
}

/** Il ricevimento porta righe di un DDT letto? (null da `partitionPractice` altrimenti). */
export function isDocumentPractice(lines: ReadonlyArray<Pick<PracticeLineInput, 'documentKey'>>): boolean {
  return lines.some((l) => !!l.documentKey);
}

export function partitionPractice<T extends PracticeLineInput>(
  lines: ReadonlyArray<T>,
  orderLines: Readonly<Record<string, OrderLineFacts>>,
  productUnits: ReadonlyMap<string, UnitOfMeasure>,
): PracticePartition<T> | null {
  if (!isDocumentPractice(lines)) return null;
  const out: PracticePartition<T> = { differences: [], asDocument: [], others: [] };
  for (const line of lines) {
    const order = line.orderLineItemId ? orderLines[line.orderLineItemId] ?? null : null;
    const siblings = order ? lines.filter((x) => x.orderLineItemId === line.orderLineItemId && x.id !== line.id) : [];
    const check = practiceCheck(line, order, line.productId ? productUnits.get(line.productId) ?? null : null, siblings);
    if (!check) out.others.push(line);
    else if (check.kind === 'difference') out.differences.push({ line, check });
    else out.asDocument.push({ line, check });
  }
  return out;
}
