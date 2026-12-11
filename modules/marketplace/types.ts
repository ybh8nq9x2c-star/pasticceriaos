// =============================================================================
// modules/marketplace/types.ts
// Domain types + order lifecycle model for the cross-org marketplace.
// The transition matrix here MIRRORS the DB guard (014_marketplace_orders.sql)
// so the service can reject invalid moves with typed errors before hitting SQL.
// =============================================================================

import type { UnitOfMeasure } from '@/lib/database.types';

export type AccountType = 'customer' | 'supplier';
export type ConnectionStatus = 'active' | 'revoked';

export type MarketplaceOrderStatus =
  | 'draft'
  | 'submitted'
  | 'accepted'
  | 'in_preparation'
  | 'shipped'
  | 'delivered'
  | 'cancelled';

// from -> { to: side allowed to perform it }
export const ORDER_TRANSITIONS: Record<
  MarketplaceOrderStatus,
  Partial<Record<MarketplaceOrderStatus, AccountType>>
> = {
  draft:          { submitted: 'customer', cancelled: 'customer' },
  submitted:      { accepted: 'supplier', cancelled: 'supplier' /* customer may also cancel, see canTransition */ },
  accepted:       { in_preparation: 'supplier', cancelled: 'supplier' },
  in_preparation: { shipped: 'supplier', cancelled: 'supplier' },
  shipped:        { delivered: 'supplier' },
  delivered:      {},
  cancelled:      {},
};

/** The account type permitted to perform a transition, or null if invalid. */
export function actorForTransition(
  from: MarketplaceOrderStatus,
  to: MarketplaceOrderStatus,
): AccountType | null {
  // customer may also cancel a 'submitted' order
  if (from === 'submitted' && to === 'cancelled') return 'customer';
  return ORDER_TRANSITIONS[from]?.[to] ?? null;
}

export function canTransition(
  from: MarketplaceOrderStatus,
  to: MarketplaceOrderStatus,
  actor: AccountType,
): boolean {
  if (from === 'submitted' && to === 'cancelled') return actor === 'customer' || actor === 'supplier';
  return actorForTransition(from, to) === actor;
}

export const ORDER_STATUS_LABELS: Record<MarketplaceOrderStatus, string> = {
  draft: 'Bozza',
  submitted: 'Inviato',
  accepted: 'Accettato',
  in_preparation: 'In preparazione',
  shipped: 'Spedito',
  // UX-03: verbo qualificato dall'attore — è il fornitore che lo dichiara; la
  // merce entra a magazzino solo quando la pasticceria la registra.
  delivered: 'Consegna segnata dal fornitore',
  cancelled: 'Annullato',
};

/** Etichette dei COMANDI di transizione (verbo all'imperativo, chi agisce lo vede). */
export const ORDER_ACTION_LABELS: Record<MarketplaceOrderStatus, string> = {
  draft: 'Torna in bozza',
  submitted: 'Invia ordine',
  accepted: 'Accetta ordine',
  in_preparation: 'Metti in preparazione',
  shipped: 'Segna come spedito',
  delivered: 'Segna come consegnato',
  cancelled: 'Annulla ordine',
};

// ── Read-model shapes returned by the service ────────────────────────────────

export interface ConnectionKeyView {
  id: string;
  label: string | null;
  keyPrefix: string;       // public, e.g. "PSOS-K7Q4"
  isActive: boolean;
  createdAt: string;
  revokedAt: string | null;
}

export interface ConnectedSupplier {
  connectionId: string;
  supplierOrgId: string;
  supplierName: string;
  status: ConnectionStatus;
  connectedAt: string;
}

export interface ConnectedCustomer {
  connectionId: string;
  customerOrgId: string;
  customerName: string;
  status: ConnectionStatus;
  connectedAt: string;
}

export interface CatalogItem {
  id: string;
  supplierOrgId: string;
  name: string;
  sku: string | null;
  unit: UnitOfMeasure;
  unitPrice: number | null;
  isActive: boolean;
}

export interface MarketplaceOrderLine {
  id: string;
  catalogItemId: string | null;
  name: string;
  sku: string | null;
  unit: UnitOfMeasure;
  quantity: number;
  unitPrice: number | null;
  sortOrder: number;
}

export interface MarketplaceOrderSummary {
  id: string;
  customerOrgId: string;
  supplierOrgId: string;
  counterpartyName: string;     // supplier name for customer view, customer name for supplier view
  status: MarketplaceOrderStatus;
  total: number;
  lineCount: number;
  createdAt: string;
  submittedAt: string | null;
}

export interface OrderStatusEvent {
  id: string;
  fromStatus: MarketplaceOrderStatus | null;
  toStatus: MarketplaceOrderStatus;
  note: string | null;
  createdAt: string;
  changedByOrgId: string | null;
}

export interface MarketplaceOrderDetail extends MarketplaceOrderSummary {
  connectionId: string;
  notes: string | null;
  lines: MarketplaceOrderLine[];
  history: OrderStatusEvent[];
}

// ── Code del fornitore: ogni ordine aperto sta in UNA coda, ricavata dallo stato ─────────
// Il nome della coda dice che cosa manca; il comando è quello che fa avanzare l'ordine
// (ORDER_ACTION_LABELS, transizioni del trigger 014). «Spedito» non è né da preparare né
// da spedire: ha una coda sua, «Da consegnare», così ogni ordine aperto è contato una volta.

export type SupplierQueueKey = 'da_accettare' | 'da_preparare' | 'da_spedire' | 'da_consegnare';

export interface SupplierQueue {
  key: SupplierQueueKey;
  label: string;
  /** Stato del marketplace che appartiene a questa coda (uno solo: conteggi esatti). */
  status: MarketplaceOrderStatus;
  /** Stato a cui porta il comando principale. */
  next: MarketplaceOrderStatus;
  /** Che cosa vuol dire essere qui, in breve. */
  hint: string;
}

export const SUPPLIER_QUEUES: readonly SupplierQueue[] = [
  { key: 'da_accettare',  label: 'Da accettare',  status: 'submitted',      next: 'accepted',       hint: 'Ordini nuovi: accettali o annullali.' },
  { key: 'da_preparare',  label: 'Da preparare',  status: 'accepted',       next: 'in_preparation', hint: 'Accettati: mettili in preparazione quando inizi.' },
  { key: 'da_spedire',    label: 'Da spedire',    status: 'in_preparation', next: 'shipped',        hint: 'In preparazione: segnali spediti quando partono.' },
  { key: 'da_consegnare', label: 'Da consegnare', status: 'shipped',        next: 'delivered',      hint: 'Spediti: segna la consegna quando arrivano.' },
];

export const OPEN_ORDER_STATUSES: readonly MarketplaceOrderStatus[] = SUPPLIER_QUEUES.map((q) => q.status);

/** Coda e prossimo comando di un ordine per il fornitore; null se l'ordine è chiuso o in bozza. */
export function supplierNextStep(status: MarketplaceOrderStatus): { queue: SupplierQueue; action: string } | null {
  const queue = SUPPLIER_QUEUES.find((q) => q.status === status);
  return queue ? { queue, action: ORDER_ACTION_LABELS[queue.next] } : null;
}
