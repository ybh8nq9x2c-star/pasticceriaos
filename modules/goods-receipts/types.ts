// =============================================================================
// modules/goods-receipts/types.ts
// Read-model e label del goods receipt engine (condivisi UI bakery/supplier).
// =============================================================================

import { FACT_LABELS } from '@/lib/fact-state';

import type {
  DocumentType,
  ReceiptMode,
  ReceiptStatus,
  ReceiptLineStatus,
  UnitOfMeasure,
} from '@/lib/database.types';

export type { ReceiptMode, ReceiptStatus, ReceiptLineStatus };

/** Derivato (niente colonna dedicata): connesso ⇔ suppliers.supplier_org_id. */
export type SupplierType = 'bakeryos_connected' | 'external_supplier';

export interface ReceiptSupplierRef {
  id: string;
  name: string;
  type: SupplierType;
}

export interface ReceiptListItem {
  id: string;
  mode: ReceiptMode;
  status: ReceiptStatus;
  supplierName: string | null;
  ddtNumber: string | null;
  invoiceNumber?: string | null;
  ddtDate: string | null;
  purchaseOrderId: string | null;
  linesCount: number;
  receivedCount: number;
  createdAt: string;
  /** V7: chi ha aperto il ricevimento (auth.uid). La UI dice «da te» / «da un altro utente»: i nomi non esistono. */
  createdBy: string;
  /** V2: ultimo salvataggio della bozza (testata toccata a ogni modifica di riga). */
  updatedAt: string;
  sourceDocumentId: string | null;
  completedAt: string | null;
  /** ADR 011 D4 (073): ultima riga modificata, letta dal server (qualsiasi dispositivo). */
  lastLine?: { id: string; label: string; at: string | null } | null;
}

export interface ReceiptLineView {
  id: string;
  productId: string | null;
  /** 061: riga d'ordine evasa da questa riga (più righe di lotto possono condividerla). */
  orderLineItemId: string | null;
  productName: string | null;
  rawProductName: string;
  sku: string | null;
  barcode: string | null;
  qtyExpected: number | null;
  qtyReceived: number;
  qtyPosted: number;
  unit: UnitOfMeasure;
  lotNumber: string | null;
  expiryDate: string | null;
  discrepancyReason: string | null;
  lineStatus: ReceiptLineStatus;
  sortOrder: number;
  scannedAt: string | null;
  // ── Tracciabilità GS1 (migration 039) — null sui ricevimenti senza GS1 ──────
  gtin: string | null;
  sscc: string | null;
  caseQuantity: number | null;
  productionDate: string | null;
  gs1Raw: string | null;
  gs1Ai: Record<string, string> | null;
  // ── Riga nata da un DDT confermato (094) — null sulle righe compilate a mano ──
  /** Quantità riportata dal documento, nell'unità scritta sul documento (`documentUnit`). */
  qtyDocumented: number | null;
  /** Unità com'è scritta sul documento (KG, CFZ, CT…). */
  documentUnit: string | null;
  /** Chiave della riga dentro il documento: la ritrova quando il DDT torna. */
  documentKey: string | null;
  /** Perché la riga è ancora aperta (prodotto da collegare, unità non convertibile…). null = risolta. */
  openReason: string | null;
  /** `as_document` = dichiarata arrivata come da documento; `stated` = quantità detta da chi ha ricevuto. */
  receivedBasis: 'as_document' | 'stated' | null;
  // ── 100: parte derivata di una riga del DDT (lotto successivo o parte fuori ordine) ──
  /** Riga del ricevimento da cui viene (la riga del DDT); null = riga principale. */
  partOf?: string | null;
  /** La parte che entra senza avanzare l'ordine. */
  offOrder?: boolean;
  /** Posizione della riga sul foglio del DDT (r.N). */
  documentPosition?: number | null;
}

export interface ReceiptDetail {
  id: string;
  organizationId: string;
  mode: ReceiptMode;
  status: ReceiptStatus;
  supplier: ReceiptSupplierRef | null;
  purchaseOrderId: string | null;
  sourceDocumentId: string | null;
  ddtNumber: string | null;
  ddtDate: string | null;
  notes: string | null;
  createdAt: string;
  /** V7: chi ha aperto il ricevimento (proprietario della bozza). */
  createdBy: string;
  /** ADR 011 D4 (073): ultima riga modificata. */
  lastLineId: string | null;
  updatedAt: string;
  completedAt: string | null;
  lines: ReceiptLineView[];
  /** V2: documento d'origine (DDT foto/PDF) con esito di archiviazione separato. */
  sourceDocument: ReceiptSourceDocument | null;
  /** V2: righe dell'ordine collegato (ordinato / già arrivato), per id riga d'ordine. */
  orderLines: Record<string, ReceiptOrderLine>;
}

export interface ReceiptSourceDocument {
  id: string;
  documentType?: DocumentType;
  documentNumber: string | null;
  /** Path nel bucket; null = il ricevimento esiste ma il file NON è archiviato. */
  storagePath: string | null;
  createdAt: string;
}

export interface ReceiptOrderLine {
  id: string;
  ordered: number;
  /** quantity_received della riga d'ordine: già registrato a magazzino. */
  received: number;
  unit: UnitOfMeasure;
}

export const RECEIPT_STATUS_LABELS: Record<ReceiptStatus, string> = {
  draft: 'Bozza',
  expected: FACT_LABELS.expected,
  partial: 'Parziale',
  completed: 'Completato',
  discrepancy: 'Con discrepanze',
  cancelled: 'Annullato',
};

export const RECEIPT_STATUS_BADGE: Record<
  ReceiptStatus,
  'neutral' | 'info' | 'warning' | 'success' | 'danger'
> = {
  draft: 'neutral',
  expected: 'info',
  partial: 'warning',
  completed: 'success',
  discrepancy: 'danger',
  cancelled: 'neutral',
};

export const LINE_STATUS_LABELS: Record<ReceiptLineStatus, string> = {
  pending: 'Da riconoscere',
  matched: 'Riconosciuto',
  received: 'Ricevuto',
  partial: 'Parziale',
  discrepancy: 'Discrepanza',
};

/**
 * Delta contabilizzabile di una riga: qty ricevuta non ancora registrata a
 * stock. Stessa semantica della RPC (qty_received - qty_posted, mai negativo
 * lato chiamante: il negativo è errore bloccante in RPC). È la garanzia pura
 * di idempotenza: dopo il post, qtyPosted == qtyReceived ⇒ delta 0.
 */
export function linePostableDelta(line: Pick<ReceiptLineView, 'qtyReceived' | 'qtyPosted'>): number {
  return Math.max(0, line.qtyReceived - line.qtyPosted);
}

/**
 * Stato aggregato CALCOLATO delle righe (pure, unit-testato): stessa semantica
 * della RPC complete_purchase_receipt — usato dalla UI per anteprime coerenti.
 * ADR 006 (068): le righe con `orderLineItemId` si valutano PER RIGA D'ORDINE
 * (ricevuto del gruppo ≥ atteso del gruppo ⇒ completa), le altre riga per riga.
 * Le righe di lotto di un gruppo nascono con l'unità della riga principale.
 */
export function computeReceiptStatus(
  lines: ReadonlyArray<
    Pick<ReceiptLineView, 'lineStatus' | 'discrepancyReason' | 'qtyExpected' | 'qtyReceived'> & {
      orderLineItemId?: string | null;
    }
  >,
): Extract<ReceiptStatus, 'completed' | 'partial' | 'discrepancy'> {
  let hasDiscrepancy = false;
  let hasPartial = false;
  let hasPending = false;
  const groups = new Map<string, { received: number; expected: number }>();
  for (const l of lines) {
    if (l.lineStatus === 'discrepancy' || l.discrepancyReason) hasDiscrepancy = true;
    if (l.orderLineItemId) {
      const g = groups.get(l.orderLineItemId) ?? { received: 0, expected: 0 };
      g.received += l.qtyReceived;
      g.expected += l.qtyExpected ?? 0;
      groups.set(l.orderLineItemId, g);
      continue;
    }
    if (l.lineStatus === 'discrepancy' || l.discrepancyReason) continue;
    if (l.lineStatus === 'partial') hasPartial = true;
    else if (
      (l.lineStatus === 'pending' || l.lineStatus === 'matched') &&
      (l.qtyExpected ?? 0) > 0 &&
      l.qtyReceived < (l.qtyExpected ?? 0)
    ) {
      hasPending = true;
    }
  }
  for (const g of groups.values()) {
    if (g.received < g.expected - 0.0001) hasPartial = true;
  }
  if (hasDiscrepancy) return 'discrepancy';
  if (hasPartial || hasPending) return 'partial';
  return 'completed';
}
