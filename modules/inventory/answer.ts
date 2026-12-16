// =============================================================================
// modules/inventory/answer.ts — scheda risposta «Quanto ho adesso?» (V3).
// Modulo PURO e testato (`__tests__/answer.test.ts`): nessun DB, nessun I/O.
//
// Due regole che questo file rende verificabili:
//
// 1. TRE STATI ONESTI, con tre etichette diverse (UX_AUDIT_REPORT §3.3):
//      «Zero registrato»                    → c'è una storia di movimenti e il saldo è 0;
//      «Inventario ancora da inizializzare» → nessun movimento mai registrato;
//      «Dato non disponibile»               → lettura fallita, oppure la proiezione
//                                              manca o non torna con il registro.
//    Un saldo diverso da zero con una storia è semplicemente «Registrato»
//    (o «Da verificare» se è sotto zero, regola di `lib/fact-state.ts`).
//
// 2. ATTUALE E FUTURO SEPARATI. Il saldo registrato non viene MAI sommato a
//    quello che arriva («In arrivo», ordini aperti) o a quello che i piani futuri
//    consumeranno («Previsto in uso»). Le funzioni restituiscono valori distinti e
//    nessun campo «saldo previsto»: chi vuole una somma deve farla a mano e
//    dichiararla, e la UI non la fa.
// =============================================================================

import { unitConversionFactor } from '@/lib/units';
import { doseSum } from '@/modules/production/doses';
import type { UnitOfMeasure } from '@/lib/database.types';
import { recordedStockFact, type FactLabel } from '@/lib/fact-state';
import { savedLabel } from '@/lib/resume-queue';
import { FACT_LABELS } from '@/lib/fact-state';

const EPS = 1e-9;
// Pezzi dei prodotti finiti (numeric(12,3)): al millesimo.
const round3 = (n: number) => Math.round(n * 1000) / 1000;
// Misure per intero: il saldo ha 4 decimali (NUMERIC(10,4)), il previsto in uso fino a 7 (4 della ricetta + 3
// della conversione g → kg). A 7 decimali sparisce solo il rumore dei float. Al millesimo un saldo di
// −0,0004 kg diventava «0» accanto a «sotto zero», e il conteggio in chat mandava come saldo visto il valore
// arrotondato: con 1,0004 kg in magazzino il server rispondeva «il saldo è cambiato» (P0271).
const round7 = (n: number) => Math.round(n * 1e7) / 1e7;
const TZ = 'Europe/Rome';

// ── 1. Tre stati onesti ─────────────────────────────────────────────────────

export type StockAnswerState =
  | 'recorded'          // saldo ≠ 0 con una storia di movimenti
  | 'zero_recorded'     // storia presente, saldo 0
  | 'not_initialized'   // nessun movimento mai
  | 'unavailable';      // lettura fallita o proiezione assente/incoerente

export const STOCK_ANSWER_LABELS: Record<StockAnswerState, string> = {
  recorded:        FACT_LABELS.recorded,
  zero_recorded:   'Zero registrato',
  not_initialized: 'Inventario ancora da inizializzare',
  unavailable:     'Dato non disponibile',
};

export interface StockAnswerInput {
  /** La lettura del saldo o dei movimenti è fallita. */
  readFailed: boolean;
  /** Saldo della proiezione; null = riga di proiezione assente. */
  currentQuantity: number | null;
  /** Esiste almeno un movimento nel registro per questo prodotto. */
  hasMovements: boolean;
}

export interface StockAnswer {
  state: StockAnswerState;
  label: string;
  /** Perché questo stato, in una frase breve. */
  detail: string;
  /** Il saldo da mostrare. null quando non c'è un numero onesto da dare. */
  quantity: number | null;
  /** Etichetta uniforme V1 (Registrato / Da verificare) quando c'è un saldo. */
  fact: FactLabel | null;
}

/**
 * Classifica il saldo di un prodotto nei tre stati onesti (più «Registrato»).
 * Mai un falso zero: senza storia lo zero della proiezione non è un dato, e
 * senza proiezione (o con un saldo che il registro non spiega) il numero non si
 * mostra.
 */
export function stockAnswer(i: StockAnswerInput): StockAnswer {
  if (i.readFailed) {
    return {
      state: 'unavailable', label: STOCK_ANSWER_LABELS.unavailable,
      detail: 'la lettura non è riuscita: riprova tra poco', quantity: null, fact: null,
    };
  }
  if (!i.hasMovements) {
    if (i.currentQuantity !== null && Math.abs(i.currentQuantity) > EPS) {
      // Saldo senza nessun movimento che lo spieghi: non è un dato di cui fidarsi.
      return {
        state: 'unavailable', label: STOCK_ANSWER_LABELS.unavailable,
        detail: 'il saldo non corrisponde a nessun movimento registrato', quantity: null, fact: null,
      };
    }
    return {
      state: 'not_initialized', label: STOCK_ANSWER_LABELS.not_initialized,
      detail: 'nessun movimento registrato: fai il carico iniziale o un ricevimento',
      quantity: null, fact: null,
    };
  }
  if (i.currentQuantity === null) {
    return {
      state: 'unavailable', label: STOCK_ANSWER_LABELS.unavailable,
      detail: 'ci sono movimenti ma il saldo calcolato manca', quantity: null, fact: null,
    };
  }
  if (Math.abs(i.currentQuantity) <= EPS) {
    return {
      state: 'zero_recorded', label: STOCK_ANSWER_LABELS.zero_recorded,
      detail: 'i movimenti registrati portano il saldo a 0', quantity: 0,
      fact: recordedStockFact(0),
    };
  }
  const fact = recordedStockFact(i.currentQuantity);
  return {
    state: 'recorded', label: fact.label, detail: fact.detail,
    quantity: round7(i.currentQuantity), fact,
  };
}

// ── Fonte dell'ultimo movimento (testo; il link profondo è V4) ──────────────

/** Tipi di movimento di entrambi i registri (materie prime e finiti). */
const MOVEMENT_SOURCE: Record<string, string> = {
  // materie prime
  purchase_receipt:   'ricevimento',
  production_usage:   'produzione',
  preparation_output: 'carico semilavorato',
  waste:              'scarto',
  manual_adjustment:  'rettifica manuale',
  initial_stock:      'carico iniziale',
  return_to_supplier: 'reso al fornitore',
  sale_deduction:     'vendita',
  sale_reversal:      'storno di una vendita',
  // prodotti finiti
  production_output:  'produzione',
};

/** Nome del tipo di movimento in lingua di bottega («ricevimento», «scarto»…). */
export function movementSourceName(movementType: string): string {
  return MOVEMENT_SOURCE[movementType] ?? 'movimento';
}

/** Etichetta di colonna per la lista movimenti (maiuscola iniziale). */
export function movementTypeLabel(movementType: string): string {
  const s = movementSourceName(movementType);
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function dateShort(iso: string): string {
  return new Intl.DateTimeFormat('it-IT', { timeZone: TZ, day: '2-digit', month: '2-digit' }).format(new Date(iso));
}

export interface LastMovementInfo {
  movementType: string;
  createdAt: string;
}

/**
 * «aggiornato oggi alle 07:43 · da ricevimento del 25/11». null se non c'è un
 * movimento (in quel caso parla lo stato, non una fonte inventata).
 */
export function lastMovementSource(m: LastMovementInfo | null, now: Date): { updated: string; source: string } | null {
  if (!m) return null;
  return {
    updated: `aggiornato ${savedLabel(m.createdAt, now)}`,
    source: `da ${movementSourceName(m.movementType)} del ${dateShort(m.createdAt)}`,
  };
}

// ── Lotti attivi: validi separati dagli scaduti ─────────────────────────────

export interface BatchInput {
  id: string;
  lotNumber: string | null;
  expiryDate: string; // YYYY-MM-DD
  quantityRemaining: number;
  unit: UnitOfMeasure;
}

export interface SplitBatches<T extends BatchInput> {
  /** Validi (scadenza ≥ oggi), primo in scadenza prima. */
  valid: T[];
  /** Scaduti ancora con residuo: «Scaduto · verifica», mai «usalo». */
  expired: T[];
}

/** Divide i lotti con residuo in validi e scaduti rispetto a `today` (YYYY-MM-DD, ora di Roma). */
export function splitBatches<T extends BatchInput>(batches: ReadonlyArray<T>, today: string): SplitBatches<T> {
  const withStock = batches.filter((b) => b.quantityRemaining > EPS);
  const byExpiry = (a: T, b: T) => a.expiryDate.localeCompare(b.expiryDate);
  return {
    valid: withStock.filter((b) => b.expiryDate >= today).sort(byExpiry),
    expired: withStock.filter((b) => b.expiryDate < today).sort(byExpiry),
  };
}

// ── 2. Futuro separato dal saldo: «Previsto in uso» ─────────────────────────

export interface PlannedBatches {
  planId: string;
  planDate: string;   // YYYY-MM-DD
  planStatus: string; // draft | in_progress | completed | cancelled
  batchCount: number;
  postedBatchCount: number;
}

/** Una riga di piano futuro che usa l'ingrediente (dalla BOM della ricetta). */
export interface PlannedUseLine extends PlannedBatches {
  /** Quantità dell'ingrediente per UN impasto della ricetta. */
  quantityPerBatch: number;
  unit: UnitOfMeasure;
}

export interface PlannedUse {
  /** Fabbisogno nell'unità di magazzino. 0 se non c'è niente di pianificato. */
  quantity: number;
  /** Piani distinti che contribuiscono. */
  planCount: number;
  /** Primo giorno pianificato (YYYY-MM-DD) o null. */
  firstDate: string | null;
  /** Righe in un'unità non convertibile: NON sommate (come la chiusura piano 043). */
  otherUnitLines: number;
}

const OPEN_PLAN = new Set(['draft', 'in_progress']);

/** La produzione rapida può consumare anche tutte le dosi di un piano ancora aperto. */
function remainingBatches(line: PlannedBatches, today: string): number {
  if (!OPEN_PLAN.has(line.planStatus) || line.planDate < today) return 0;
  return Math.max(0, doseSum(line.batchCount - line.postedBatchCount));
}

/**
 * Fabbisogno dei piani da oggi in poi non ancora completati né annullati, nella
 * stessa matematica della chiusura piano (quantità × impasti × fattore unità).
 * Le righe non convertibili si contano a parte invece di sommarle «a 1».
 */
export function plannedUse(lines: ReadonlyArray<PlannedUseLine>, stockUnit: UnitOfMeasure, today: string): PlannedUse {
  let quantity = 0;
  let otherUnitLines = 0;
  const plans = new Set<string>();
  let firstDate: string | null = null;
  for (const l of lines) {
    const remaining = remainingBatches(l, today);
    if (remaining <= 0 || l.quantityPerBatch <= 0) continue;
    const factor = unitConversionFactor(l.unit, stockUnit);
    if (factor === null) {
      otherUnitLines += 1;
      continue;
    }
    quantity += l.quantityPerBatch * remaining * factor;
    plans.add(l.planId);
    if (firstDate === null || l.planDate < firstDate) firstDate = l.planDate;
  }
  return { quantity: round7(quantity), planCount: plans.size, firstDate, otherUnitLines };
}

// ── Prodotti finiti: prenotato e produzione pianificata, mai nel saldo ──────

export interface FinishedReservationLine {
  customerOrderId: string;
  pickupDate: string;
  status: string; // CustomerOrderStatus
  quantity: number;
}

export interface FinishedPlannedLine extends PlannedBatches {
  /** Pezzi per impasto: `yield_quantity` con fallback `base_portions` (come 050). */
  piecesPerBatch: number;
}

export interface FinishedFuture {
  /** Pezzi prenotati da clienti da oggi in poi, non consegnati né annullati. */
  reserved: number;
  reservedOrders: number;
  /** Pezzi che i piani futuri non completati produrranno. */
  plannedOutput: number;
  plannedPlans: number;
}

const CLOSED_CUSTOMER = new Set(['delivered', 'cancelled']);

export function finishedFuture(
  reservations: ReadonlyArray<FinishedReservationLine>,
  planned: ReadonlyArray<FinishedPlannedLine>,
  today: string,
): FinishedFuture {
  let reserved = 0;
  const orders = new Set<string>();
  for (const r of reservations) {
    if (CLOSED_CUSTOMER.has(r.status) || r.pickupDate < today || r.quantity <= 0) continue;
    reserved += r.quantity;
    orders.add(r.customerOrderId);
  }
  let plannedOutput = 0;
  const plans = new Set<string>();
  for (const p of planned) {
    const remaining = remainingBatches(p, today);
    if (remaining <= 0 || p.piecesPerBatch <= 0) continue;
    plannedOutput += remaining * p.piecesPerBatch;
    plans.add(p.planId);
  }
  return {
    reserved: round3(reserved), reservedOrders: orders.size,
    plannedOutput: round3(plannedOutput), plannedPlans: plans.size,
  };
}

// ── Utilità date (ora di Roma) ──────────────────────────────────────────────

/** YYYY-MM-DD del giorno corrente a Roma. */
export { businessToday as romeToday } from '@/lib/business-calendar';

// ── V4: confini di giorno a Roma per i filtri «dal/al» ──────────────────────

/** Inizio del giorno `YYYY-MM-DD` a Roma, come istante ISO (gestisce l'ora legale). */
export function romeDayStartIso(day: string): string {
  // Sonda a 00:00Z = 01:00/02:00 di Roma, prima del cambio d'ora (02:00/03:00):
  // l'offset letto è quello della mezzanotte locale anche nei due giorni di cambio.
  const probe = new Date(`${day}T00:00:00Z`);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Rome', timeZoneName: 'shortOffset' })
    .formatToParts(probe).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT+1';
  const m = /GMT([+-]\d+)/.exec(parts);
  const offset = m ? Number(m[1]) : 1;
  return new Date(Date.parse(`${day}T00:00:00Z`) - offset * 3600_000).toISOString();
}

export function nextIsoDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
