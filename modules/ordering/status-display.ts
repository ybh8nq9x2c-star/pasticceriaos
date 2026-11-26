// =============================================================================
// modules/ordering/status-display.ts
// Mapping PURO stato ordine → badge (label + variante) e pipeline visiva.
// Nessun import server: condivisibile fra Server/Client Component e testabile.
//
// ONESTÀ INVIO (UX-08): un ordine 'sent' mostra "Inviato" SOLO se il recapito
// automatico è attestato (dispatch_outcome = 'delivered'). Gli altri esiti sono
// distinti, perché chiedono azioni diverse:
//   pending → "Invio da verificare"  (esito email non ancora noto)
//   failed  → "Invio non riuscito"   (il canale c'era ma l'email non è partita)
//   manual  → "Da inviare a mano"    (nessun canale email: invio volutamente manuale)
// Mai una finzione di consegna.
//
// HAPPY PATH VISIVO: Bozza → Inviato → Ricevuto. 'confirmed' resta uno stato DB
// valido (ordini legacy) ma NON è un nodo della pipeline: lo si mappa sul passo
// "Inviato" (è comunque "in attesa di consegna").
// =============================================================================

import type { OrderStatus, DispatchOutcome } from './types';

export type BadgeVariant = 'gray' | 'blue' | 'indigo' | 'green' | 'red' | 'amber';

export interface OrderBadge {
  label: string;
  variant: BadgeVariant;
}

/** Badge onesto per lo stato ordine. */
export function orderStatusBadge(
  status: OrderStatus,
  dispatchOutcome: DispatchOutcome | null,
): OrderBadge {
  switch (status) {
    case 'draft':
      return { label: 'Bozza', variant: 'gray' };
    case 'sent':
      if (dispatchOutcome === 'delivered') return { label: 'Inviato', variant: 'blue' };
      // 063: registrato come inviato, esito email non ancora noto (in corso o
      // interrotto). Mai "Inviato" senza attestazione.
      if (dispatchOutcome === 'pending') return { label: 'Invio da verificare', variant: 'amber' };
      if (dispatchOutcome === 'failed') return { label: 'Invio non riuscito', variant: 'red' };
      return { label: 'Da inviare a mano', variant: 'amber' };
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
  if (dispatchOutcome === 'pending') return 'pending';
  if (dispatchOutcome === 'failed') return 'failed';
  return 'manual';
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
