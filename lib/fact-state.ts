// =============================================================================
// lib/fact-state.ts — etichette uniformi «Registrato / Atteso / Da verificare»
// (V1, benchmark Pillar §5 riga S1 / PB-08). Modulo PURO e testato.
//
// SIGNIFICATO (uguale per scorte e documenti):
//   Registrato    → il fatto è nel sistema ed è confermato: per le scorte è la
//                   quantità che risulta dal registro dei movimenti; per un
//                   documento è il confronto con l'ordine già fatto e senza
//                   differenze aperte.
//   Atteso        → il fatto non è ancora successo ma ha una fonte precisa: la
//                   merce ordinata a un fornitore e non ancora ricevuta (residuo
//                   di un ordine aperto). Non è stock: non si usa in produzione.
//   Da verificare → il dato c'è ma una persona deve guardarlo prima di fidarsi:
//                   scorta sotto zero, documento non ancora confrontato o con
//                   differenze, ordine il cui invio non è attestato.
//
// REGOLA DI ONESTÀ: si assegna uno stato solo quando il dato lo dimostra. Una
// riga d'ordine in un'unità diversa da quella del magazzino NON viene sommata
// all'atteso (servirebbe una conversione che qui non facciamo): la contiamo a
// parte. Un documento archiviato non ha uno dei tre stati.
// =============================================================================

import type { BadgeVariant } from '@/components/ui/Badge';
import type { DocumentStatus, UnitOfMeasure } from '@/lib/database.types';
import { formatQuantityFull } from '@/lib/units';

export type FactState = 'recorded' | 'expected' | 'to_verify';

export const FACT_LABELS: Record<FactState, string> = {
  recorded: 'Registrato',
  expected: 'Atteso',
  to_verify: 'Da verificare',
};

/** Tono di badge per stato: lo stato è sempre anche testo, mai solo colore. */
export const FACT_BADGE: Record<FactState, BadgeVariant> = {
  recorded: 'success',
  expected: 'info',
  to_verify: 'warning',
};

export interface FactLabel {
  state: FactState;
  label: string;
  /** Perché questo stato, in una frase breve (accanto all'etichetta). */
  detail: string;
}

function fact(state: FactState, detail: string): FactLabel {
  return { state, label: FACT_LABELS[state], detail };
}

// ── Scorte ──────────────────────────────────────────────────────────────────

/** Stato della quantità registrata in magazzino. */
export function recordedStockFact(currentQuantity: number): FactLabel {
  if (currentQuantity < 0) {
    return fact('to_verify', 'sotto zero: registrato più consumo che carichi');
  }
  return fact('recorded', 'dal registro dei movimenti');
}

/** Riga d'ordine aperta, così come la legge il magazzino. */
export interface OpenOrderLine {
  orderId: string;
  /** Stato ordine (`purchase_orders.status`). */
  orderStatus: string;
  /** Esito invio (`purchase_orders.dispatch_outcome`), null = legacy/manuale. */
  dispatchOutcome: string | null;
  quantityOrdered: number;
  quantityReceived: number | null;
  unit: UnitOfMeasure;
}

export interface ExpectedStock {
  /** Somma dei residui nell'unità del magazzino. 0 se non c'è niente in arrivo. */
  quantity: number;
  /** Ordini distinti che contribuiscono a `quantity`. */
  orderCount: number;
  /** Ordini con residuo il cui invio non è attestato (pending/failed): da verificare. */
  unconfirmedOrderIds: string[];
  /** Righe con residuo in un'unità diversa: non sommate. */
  otherUnitLines: number;
}

const OPEN_STATUSES = new Set(['sent', 'confirmed', 'partial']);
const EPS = 1e-9;
// Righe d'ordine e di ricevimento hanno 4 decimali: arrotondare lì toglie il rumore dei float
// senza perdere un decimillesimo (prima si arrotondava al millesimo e 0,0004 kg diventava 0).
const round4 = (n: number) => Math.round(n * 10000) / 10000;

/** Invio non attestato che chiede un controllo (stessa regola di DISPATCH_COPY). */
function dispatchUnconfirmed(status: string, outcome: string | null): boolean {
  return status === 'sent' && (outcome === 'pending' || outcome === 'failed');
}

/**
 * Quantità attesa da ordini aperti per un ingrediente. Conta il residuo
 * (ordinato − ricevuto) degli ordini inviati, confermati o parziali. Gli ordini
 * con invio non riuscito o da verificare non sono «attesi»: il fornitore
 * potrebbe non averli, quindi finiscono in `unconfirmedOrderIds`.
 */
export function expectedStock(lines: OpenOrderLine[], stockUnit: UnitOfMeasure): ExpectedStock {
  let quantity = 0;
  let otherUnitLines = 0;
  const orders = new Set<string>();
  const unconfirmed = new Set<string>();

  for (const l of lines) {
    if (!OPEN_STATUSES.has(l.orderStatus)) continue;
    const residual = l.quantityOrdered - (l.quantityReceived ?? 0);
    if (residual <= EPS) continue;
    if (dispatchUnconfirmed(l.orderStatus, l.dispatchOutcome)) {
      unconfirmed.add(l.orderId);
      continue;
    }
    if (l.unit !== stockUnit) {
      otherUnitLines += 1;
      continue;
    }
    quantity += residual;
    orders.add(l.orderId);
  }

  return {
    quantity: round4(quantity),
    orderCount: orders.size,
    unconfirmedOrderIds: [...unconfirmed],
    otherUnitLines,
  };
}

/** Etichetta per l'atteso; null se non c'è niente da mostrare. */
export function expectedStockFact(e: ExpectedStock): FactLabel | null {
  if (e.quantity > 0) {
    return fact('expected', `da ${e.orderCount} ordin${e.orderCount === 1 ? 'e aperto' : 'i aperti'}`);
  }
  return null;
}

/** Etichetta per ciò che blocca l'atteso; null se non c'è niente da verificare. */
export function unconfirmedExpectedFact(e: ExpectedStock): FactLabel | null {
  const n = e.unconfirmedOrderIds.length;
  if (n > 0) {
    return fact('to_verify', `${n} ordin${n === 1 ? 'e' : 'i'} con invio non attestato`);
  }
  if (e.otherUnitLines > 0) {
    return fact(
      'to_verify',
      `${e.otherUnitLines} rig${e.otherUnitLines === 1 ? 'a' : 'he'} d'ordine in un'altra unità`,
    );
  }
  return null;
}

// ── Documenti ───────────────────────────────────────────────────────────────

/**
 * Documento commerciale → stato uniforme. `archived` non ha uno dei tre stati
 * (ritorna null: la UI mostra «Archiviato»).
 */
export function documentFact(status: DocumentStatus, openAnomalies: number): FactLabel | null {
  switch (status) {
    case 'received':
      return fact('to_verify', 'da confrontare con l\'ordine');
    case 'anomaly':
      return fact(
        'to_verify',
        openAnomalies > 0
          ? `${openAnomalies} differenz${openAnomalies === 1 ? 'a' : 'e'} con l'ordine`
          : 'differenze con l\'ordine',
      );
    case 'matched':
      return fact('recorded', 'confrontato con l\'ordine');
    case 'archived':
      return null;
    default:
      return null;
  }
}

// ── Righe di ricevimento ────────────────────────────────────────────────────

export interface ReceiptLineFactsInput {
  qtyExpected: number | null;
  qtyReceived: number;
  qtyPosted: number;
  /** `receipt_lines.line_status`: 'discrepancy' = segnalata dall'operatore. */
  lineStatus: string;
}

export interface ReceiptLineFacts {
  /** Quantità dall'ordine (null se la riga non viene da un ordine). */
  expected: FactLabel | null;
  /** Stato della quantità contata: da verificare se diverge o è segnalata. */
  received: FactLabel | null;
  /** Quanto è già entrato in magazzino con questo ricevimento. */
  posted: FactLabel | null;
  /** Ricevuto − atteso (null se non c'è un atteso o non si è contato niente). */
  difference: number | null;
  /** Ricevuto ma non ancora a magazzino (entra alla conferma). */
  pendingPost: number;
}

/**
 * Lettura di una riga di ricevimento con le etichette uniformi. La quantità
 * ricevuta è salvata nella bozza; diventa «Registrato» solo dopo la conferma
 * (qty_posted), mai prima.
 */
export function receiptLineFacts(l: ReceiptLineFactsInput, shortage?: number): ReceiptLineFacts {
  // Se altri lotti hanno già coperto parte dell'atteso, mostra solo quanto manca ancora sull'ordine.
  const raw = l.qtyExpected !== null && l.qtyReceived > 0 ? round4(l.qtyReceived - l.qtyExpected) : null;
  const difference = raw !== null && shortage != null ? Math.max(raw, 0 - round4(shortage)) : raw;
  let received: FactLabel | null = null;
  if (l.lineStatus === 'discrepancy') {
    received = fact('to_verify', 'differenza segnalata');
  } else if (difference !== null && Math.abs(difference) > EPS) {
    received = fact(
      'to_verify',
      `${difference > 0 ? '+' : '−'}${formatQuantityFull(Math.abs(difference))} rispetto all'atteso`,
    );
  }
  return {
    expected: l.qtyExpected !== null ? fact('expected', "dall'ordine") : null,
    received,
    posted: l.qtyPosted > 0 ? fact('recorded', 'a magazzino') : null,
    difference,
    pendingPost: round4(Math.max(0, l.qtyReceived - l.qtyPosted)),
  };
}
