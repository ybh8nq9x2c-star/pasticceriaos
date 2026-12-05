// =============================================================================
// modules/ordering/list-views.ts
// Viste per stato dell'elenco ordini (/orders). Un ordine sta in una sola vista.
// «In arrivo» = inviato e non ancora tutto ricevuto.
// =============================================================================

import type { OrderStatus } from './types';

export const ORDER_LIST_STATES = [
  { key: 'bozze', label: 'Bozze', statuses: ['draft'] },
  { key: 'in_arrivo', label: 'In arrivo', statuses: ['sent', 'confirmed', 'partial'] },
  { key: 'ricevuti', label: 'Ricevuti', statuses: ['received'] },
  { key: 'annullati', label: 'Annullati', statuses: ['cancelled'] },
] as const satisfies readonly { key: string; label: string; statuses: readonly OrderStatus[] }[];

export type OrderListStateKey = (typeof ORDER_LIST_STATES)[number]['key'];

/** Da gestire (in evidenza) e storico, nell'ordine in cui l'elenco li mostra. */
export const OPEN_ORDER_STATUSES: readonly OrderStatus[] = ['draft', 'sent', 'confirmed', 'partial'];
export const CLOSED_ORDER_STATUSES: readonly OrderStatus[] = ['received', 'cancelled'];
