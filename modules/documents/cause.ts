// =============================================================================
// modules/documents/cause.ts — PERCHÉ un documento è ancora da guardare.
// Puro: lo usano la lista Documenti del sito e la risposta dell'agente
// («fatture da verificare»), con le stesse parole. La stessa questione su più
// righe è UNA causa: «prezzo diverso dall'ordine su 3 righe».
// =============================================================================

import type { AnomalyType } from '@/lib/database.types';
import type { DocumentListItem } from './types';

const CAUSE: Record<AnomalyType, string> = {
  quantity_mismatch: 'quantità diversa dall\'ordine',
  price_mismatch: 'prezzo diverso dall\'ordine',
  extra_item: 'riga non ordinata',
  missing_item: 'riga ordinata che manca',
  total_mismatch: 'totale del documento incoerente',
  unit_mismatch: 'unità non confrontabile con l\'ordine',
  received_mismatch: 'quantità diversa dal ricevuto',
};

export type DocumentCauseInput = Pick<DocumentListItem, 'documentStatus' | 'openAnomalyTypes' | 'verificationLimit' | 'purchaseOrderId'>;

/** null = niente da guardare (documento verificato o archiviato). */
export function documentCause(d: DocumentCauseInput): string | null {
  if (d.documentStatus === 'matched' || d.documentStatus === 'archived') return null;
  const types = Object.entries(d.openAnomalyTypes) as [AnomalyType, number][];
  if (types.length > 0) {
    return types.sort((a, b) => b[1] - a[1]).map(([type, n]) => `${CAUSE[type]}${n > 1 ? ` su ${n} righe` : ''}`).join('; ');
  }
  if (d.verificationLimit === 'unmatched_lines') return 'righe ancora da abbinare all’ordine';
  if (d.verificationLimit === 'order_copy') return 'righe copiate dall\'ordine, non ancora controllate sul documento';
  if (d.verificationLimit === 'partial_reading') return 'lettura parziale del documento';
  if (d.verificationLimit === 'received_differs') return 'i DDT non coincidono con il ricevuto a magazzino (merce non ancora registrata, o un DDT che manca)';
  if (!d.purchaseOrderId) return 'non ancora confrontato con un ordine';
  return 'da confrontare con l\'ordine';
}
