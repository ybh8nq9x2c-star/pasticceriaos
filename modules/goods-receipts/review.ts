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
import { convertQty, unitConversionFactor } from './units';

const EPS = 1e-6;
/** Quanto può mancare a una riga d'ordine perché il database la chiuda (c_eps, 074). */
const ORDER_LINE_EPS = 0.0001;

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

export function lineIssues(line: ReviewLineInput, productUnit: UnitOfMeasure | null): LineIssue[] {
  const issues = new Set<LineIssue>();

  if (!line.productId) issues.add('unmatched');
  else if (productUnit && unitConversionFactor(line.unit, productUnit) === null) issues.add('unit_mismatch');

  if (line.discrepancyReason || line.lineStatus === 'discrepancy') issues.add('discrepancy');

  const expected = line.qtyExpected;
  if (expected !== null && expected > EPS) {
    if (line.qtyReceived <= EPS) issues.add('not_received');
    else if (line.qtyReceived < expected - EPS) issues.add('short');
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
): ReviewPartition<T> {
  const exceptions: { line: T; issues: LineIssue[] }[] = [];
  const clean: T[] = [];
  let blockingCount = 0;
  for (const line of lines) {
    const issues = lineIssues(line, line.productId ? productUnits.get(line.productId) ?? null : null);
    if (issues.length === 0) clean.push(line);
    else {
      exceptions.push({ line, issues });
      if (issues.some((i) => ISSUE_COPY[i].blocking)) blockingCount++;
    }
  }
  return { exceptions, clean, blockingCount };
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
  const left = round(Math.max(0, order.ordered - order.received - inDraft));
  return {
    ordered: round(order.ordered),
    alreadyArrived: round(order.received),
    inDraft: round(inDraft),
    stillToReceive: left <= ORDER_LINE_EPS ? 0 : left,
    unit: order.unit,
  };
}

/**
 * «Tutta la riga»: la quantità da mettere in bozza perché la riga copra il suo
 * atteso. Ritorna null se la riga non ha un atteso.
 */
export function wholeLineQuantity(line: Pick<ReviewLineInput, 'qtyExpected' | 'qtyPosted'>): number | null {
  if (line.qtyExpected === null) return null;
  return Math.max(line.qtyExpected, line.qtyPosted);
}
