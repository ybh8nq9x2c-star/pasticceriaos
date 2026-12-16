// =============================================================================
// modules/ordering/types.ts
// Tipi dominio: ordini d'acquisto.
// =============================================================================

import type { UnitOfMeasure, DispatchOutcome as DbDispatchOutcome } from '@/lib/database.types';

export type OrderStatus = 'draft' | 'sent' | 'confirmed' | 'partial' | 'received' | 'cancelled';
/**
 * Esito dell'invio al fornitore. 'pending' (063): ordine registrato come inviato,
 * email in corso o interrotta prima dell'esito — mai mostrato come consegnato.
 * (lib/database.types.ts non è rigenerato: il valore DB è un superset.)
 */
export type DispatchOutcome = DbDispatchOutcome | 'pending';

export interface PendingDeliveryOrder {
  orderId: string;
  marketplaceOrderId?: string;
  orderStatus: 'sent' | 'confirmed' | 'partial';
  dispatchOutcome: DispatchOutcome | null;
  expectedDate: string | null;
  supplierName: string | null;
}

export interface OrderLineItem {
  id: string;
  orderId: string;
  ingredientProductId: string;
  ingredientName: string;          // snapshot al momento dell'ordine
  quantity: number;                // ordinata
  quantityReceived: number;        // ricevuta finora (mantenuta dal goods receipt engine)
  unitSnapshot: UnitOfMeasure;     // snapshot
  unitPriceSnapshot: number | null; // snapshot
  lineTotal: number | null;        // computed: quantity * unitPriceSnapshot
}

export interface PurchaseOrder {
  id: string;
  organizationId: string;
  supplierId: string;
  supplierName: string;  // join
  supplierEmail: string; // join
  status: OrderStatus;
  orderDate: string;
  expectedDate: string | null;
  notes: string | null;
  emailMessageId: string | null;
  /** Esito invio: 'delivered' = recapito attestato; altrimenti da inviare a mano. */
  dispatchOutcome: DispatchOutcome | null;
  /** Se valorizzato, questo PO è lo specchio interno di un ordine marketplace (canale BakeryOS). */
  marketplaceOrderId: string | null;
  sentAt: string | null;
  createdAt: string;
  updatedAt: string;
  lineItems: OrderLineItem[];
  totalAmount: number | null; // computed
}

export interface PurchaseOrderListItem {
  id: string;
  supplierId: string;
  supplierName: string;
  status: OrderStatus;
  orderDate: string;
  expectedDate: string | null;
  lineItemsCount: number;
  totalAmount: number | null;
  sentAt: string | null;
  dispatchOutcome: DispatchOutcome | null;
  /** Se valorizzato, l'ordine è lo specchio interno di un ordine marketplace. */
  marketplaceOrderId: string | null;
  createdAt: string;
}

export interface OrderStatusEvent {
  id: string;
  orderId: string;
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  notes: string | null;
  changedBy: string | null;
  createdAt: string;
}
