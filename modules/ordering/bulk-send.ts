// =============================================================================
// modules/ordering/bulk-send.ts
// Tipi ed esito ONESTO dell'invio massivo di bozze. La logica di riepilogo è
// pura (nessun I/O) così da poter essere testata: garantisce che un ordine NON
// recapitato non venga mai contato tra gli "inviati".
// =============================================================================

import { dispatchCountPhrase } from './status-display';

export type BulkSendItemOutcome = 'delivered' | 'pending' | 'failed' | 'manual' | 'error';

export interface BulkSendItemResult {
  orderId: string;
  outcome: BulkSendItemOutcome;
  /** Messaggio d'errore quando outcome === 'error'. */
  error?: string;
}

export interface BulkSendSummary {
  delivered: number; // «Email inviata»: recapiti attestati
  pending: number;   // «Ordine salvato · invio da verificare»
  failed: number;    // «Invio non riuscito · riprova o invia a mano»
  manual: number;    // «Da inviare a mano»: nessun canale email
  errored: number;   // non elaborati, restano bozza
  /** Riepilogo onesto pronto da mostrare. */
  message: string;
}

export interface BulkSendResult extends BulkSendSummary {
  results: BulkSendItemResult[];
}

/**
 * Riduce gli esiti per-ordine in un riepilogo onesto, con lo stesso lessico del
 * badge (DISPATCH_COPY, V1). `delivered` conta SOLO i recapiti attestati; gli
 * altri esiti restano distinti perché chiedono gesti diversi (UX-08: `failed`
 * non si riduce a `manual`). Il messaggio non dice mai «inviati» per ordini non
 * recapitati.
 */
export function summarizeBulkSend(results: BulkSendItemResult[]): BulkSendSummary {
  const count = (o: BulkSendItemOutcome) => results.filter((r) => r.outcome === o).length;
  const delivered = count('delivered');
  const pending = count('pending');
  const failed = count('failed');
  const manual = count('manual');
  const errored = count('error');

  const parts: string[] = [];
  if (delivered > 0) parts.push(dispatchCountPhrase('delivered', delivered));
  if (failed > 0) parts.push(dispatchCountPhrase('failed', failed));
  if (manual > 0) parts.push(dispatchCountPhrase('manual', manual));
  if (pending > 0) parts.push(dispatchCountPhrase('pending', pending));
  if (errored > 0) parts.push(`${errored} non elaborat${errored === 1 ? 'o' : 'i'}`);
  const message = parts.length > 0 ? parts.join(' · ') : 'Nessun ordine elaborato.';

  return { delivered, pending, failed, manual, errored, message };
}
