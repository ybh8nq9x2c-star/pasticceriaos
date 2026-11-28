// =============================================================================
// modules/ordering/status-display.ts
// Mapping PURO stato ordine → badge (label + variante) e pipeline visiva.
// Nessun import server: condivisibile fra Server/Client Component e testabile.
//
// ONESTÀ INVIO (UX-08, V1/PB-08): un ordine 'sent' dice "Email inviata" SOLO se
// il recapito automatico è attestato (dispatch_outcome = 'delivered'). Gli altri
// esiti sono distinti, perché chiedono gesti diversi. Il lessico segue il
// pattern effetto · stato · prossimo gesto, con UNA sola fonte (DISPATCH_COPY):
//   delivered → "Email inviata"
//   pending   → "Ordine salvato · invio da verificare"   (esito email non noto)
//   failed    → "Invio non riuscito · riprova o invia a mano" (c'è «Riprova invio», 065)
//   manual    → "Da inviare a mano"                       (nessun canale email)
// `label` è la forma breve per i badge (stato); `detail` la frase intera per
// avvisi, righe di lista e riepiloghi. Mai una finzione di consegna.
//
// HAPPY PATH VISIVO: Bozza → Inviato → Ricevuto. 'confirmed' resta uno stato DB
// valido (ordini legacy) ma NON è un nodo della pipeline: lo si mappa sul passo
// "Inviato" (è comunque "in attesa di consegna").
// =============================================================================

import type { OrderStatus, DispatchOutcome } from './types';

export type BadgeVariant = 'gray' | 'blue' | 'indigo' | 'green' | 'red' | 'amber';

export interface OrderBadge {
  /** Forma breve per il badge (stato). */
  label: string;
  variant: BadgeVariant;
  /**
   * Frase intera «effetto · stato · prossimo gesto», solo per gli ordini inviati
   * (accanto al badge in lista, titolo dell'avviso nel dettaglio).
   */
  detail?: string;
}

export type DispatchState = 'delivered' | 'pending' | 'failed' | 'manual';

export interface DispatchCopy {
  label: string;
  detail: string;
  variant: BadgeVariant;
}

/**
 * Lessico unico dell'invio. «riprova» compare SOLO in `failed`, l'unico esito
 * con un nuovo tentativo guidato (retry_order_dispatch, ADR 004).
 */
export const DISPATCH_COPY: Record<DispatchState, DispatchCopy> = {
  delivered: { label: 'Email inviata', detail: 'Email inviata', variant: 'blue' },
  pending: {
    label: 'Invio da verificare',
    detail: 'Ordine salvato · invio da verificare',
    variant: 'amber',
  },
  failed: {
    label: 'Invio non riuscito',
    detail: 'Invio non riuscito · riprova o invia a mano',
    variant: 'red',
  },
  manual: { label: 'Da inviare a mano', detail: 'Da inviare a mano', variant: 'amber' },
};

/**
 * P2 (Chiusura P0): conteggi del lessico d'invio, per riepiloghi («2 email inviate · 1 da inviare a mano»).
 * Le parole sono quelle di `DISPATCH_COPY`: nessuna frase d'invio vive fuori da questo file.
 */
export function dispatchCountPhrase(state: DispatchState, n: number): string {
  const one: Record<DispatchState, string> = {
    delivered: DISPATCH_COPY.delivered.label.toLowerCase(),
    pending: DISPATCH_COPY.pending.label.toLowerCase(),
    failed: DISPATCH_COPY.failed.label.toLowerCase(),
    manual: DISPATCH_COPY.manual.label.toLowerCase(),
  };
  const many: Record<DispatchState, string> = {
    delivered: 'email inviate',
    pending: 'invii da verificare',
    failed: 'invii non riusciti',
    manual: 'da inviare a mano',
  };
  return `${n} ${n === 1 ? one[state] : many[state]}`;
}

/** Messaggi dopo «Riprova invio» (ADR 004), costruiti sul lessico unico. */
export const DISPATCH_RETRY_COPY = {
  alreadyRunning: 'Un invio è già in corso: attendi l\'esito prima di riprovare.',
  delivered: `${DISPATCH_COPY.delivered.label}: il nuovo tentativo è arrivato al fornitore.`,
  failed: `${DISPATCH_COPY.failed.label} anche al nuovo tentativo. L'ordine resta salvato: invialo tu al fornitore.`,
  pending: `${DISPATCH_COPY.pending.detail}: ricarica tra qualche minuto.`,
} as const;

/** Esito d'invio normalizzato: `null`/legacy = invio manuale. */
export function dispatchState(dispatchOutcome: DispatchOutcome | null): DispatchState {
  if (dispatchOutcome === 'delivered') return 'delivered';
  if (dispatchOutcome === 'pending') return 'pending';
  if (dispatchOutcome === 'failed') return 'failed';
  return 'manual';
}

/** Badge onesto per lo stato ordine. */
export function orderStatusBadge(
  status: OrderStatus,
  dispatchOutcome: DispatchOutcome | null,
): OrderBadge {
  switch (status) {
    case 'draft':
      return { label: 'Bozza', variant: 'gray' };
    case 'sent': {
      // 063: 'pending' = registrato come inviato, esito email non ancora noto
      // (in corso o interrotto). Mai "Email inviata" senza attestazione.
      const c = DISPATCH_COPY[dispatchState(dispatchOutcome)];
      return { label: c.label, variant: c.variant, detail: c.detail };
    }
    case 'confirmed':
      return { label: 'Confermato', variant: 'indigo' };
    case 'partial':
      // Arrivata solo una parte: l'ordine non è "come prima". Ambra = serve azione.
      return { label: 'Parziale', variant: 'amber' };
    case 'received':
      return { label: 'Ricevuto', variant: 'green' };
    case 'cancelled':
      return { label: 'Annullato', variant: 'red' };
    default:
      // Stato non previsto dalla UI (es. 'partial', non supportato end-to-end):
      // nessun crash, badge neutro. Vedi reality-check Sprint 2.
      return { label: 'Stato sconosciuto', variant: 'gray' };
  }
}

/** True se l'ordine è 'sent' ma il recapito automatico NON è attestato. */
export function needsManualSend(
  status: OrderStatus,
  dispatchOutcome: DispatchOutcome | null,
): boolean {
  return status === 'sent' && dispatchOutcome !== 'delivered';
}

export type DispatchNotice = 'pending' | 'failed' | 'manual';

/**
 * Quale avviso mostrare nel dettaglio di un ordine 'sent' non recapitato
 * (null se recapitato o non 'sent'). `null` legacy = invio manuale.
 */
export function dispatchNotice(
  status: OrderStatus,
  dispatchOutcome: DispatchOutcome | null,
): DispatchNotice | null {
  if (!needsManualSend(status, dispatchOutcome)) return null;
  const s = dispatchState(dispatchOutcome);
  return s === 'delivered' ? null : s;
}

// ── Pipeline visiva semplificata (3 nodi) ───────────────────────────────────
export const ORDER_PIPELINE: OrderStatus[] = ['draft', 'sent', 'received'];

/**
 * Indice di avanzamento nella pipeline a 3 nodi.
 * 'confirmed' coincide con 'sent' (passo "Inviato"); 'cancelled' = -1.
 */
export function pipelineIndex(status: OrderStatus): number {
  switch (status) {
    case 'draft':
      return 0;
    case 'sent':
    case 'confirmed':
    case 'partial':
      // partial sta nella tratta Inviato→Ricevuto: non claima "ricevuto" (merce
      // ancora incompleta). Il badge "Parziale" e il residuo raccontano il resto.
      return 1;
    case 'received':
      return 2;
    case 'cancelled':
      return -1;
    default:
      return -1; // stato inatteso → fuori pipeline, nessun crash
  }
}
