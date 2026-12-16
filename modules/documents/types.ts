// =============================================================================
// modules/documents/types.ts
// Ciclo documentale passivo: DDT, fatture, conferme ordine, note credito.
// =============================================================================

import { FACT_LABELS } from '@/lib/fact-state';

import type {
  UnitOfMeasure,
  DocumentType,
  DocumentStatus,
  AnomalyType,
  DocumentLineSource,
  ReadingCoverage,
} from '@/lib/database.types';
import type { CompareFigure, VerificationLimit } from './compare';

/** Esito dell'ultimo confronto ordinato–ricevuto–documentato (091), come lo conserva il documento. */
import type { StoredVatCheck } from '@/modules/fiscal/document-vat';

export interface DocumentComparison {
  comparedAt: string;
  /** Perché il documento non può dirsi verificato pur senza differenze. */
  limit: VerificationLimit | null;
  notes: string[];
  figures: CompareFigure[];
}

export interface DocumentLine {
  id: string;
  orderLineItemId: string | null;
  ingredientProductId: string | null;
  description: string;
  quantity: number | null;
  unit: UnitOfMeasure | null;
  /** Come sul foglio, anche quando manca la conversione in unità di magazzino. */
  docQuantity?: number | null;
  docUnit?: string | null;
  unitPrice: number | null;
  lineTotal: number | null;
  quantityVariance: number | null;
  priceVariance: number | null;
  matchedAt: string | null;
  /** 091 — letta dal documento, scritta dall'operatore o copiata dall'ordine. */
  source: DocumentLineSource;
  /** 106 — aliquota IVA della riga com'è sul documento; null = non indicata. */
  vatRate: number | null;
  /** 106 — natura dell'operazione senza imposta (N1…N7), solo con aliquota 0. */
  vatNature: string | null;
}

/** 106 — una riga del riepilogo IVA del documento. */
export interface DocumentVatSummaryRow { vatRate: number; vatNature: string | null; taxable: number; tax: number; source: 'document_read' | 'operator' | 'xml' }

export interface DocumentAnomaly {
  id: string;
  anomalyType: AnomalyType;
  description: string;
  expectedValue: string | null;
  actualValue: string | null;
  resolved: boolean;
  resolvedAt: string | null;
}

export interface CommercialDocument {
  id: string;
  organizationId: string;
  supplierId: string | null;
  supplierName: string | null;
  purchaseOrderId: string | null;
  marketplaceOrderId: string | null;
  documentType: DocumentType;
  documentStatus: DocumentStatus;
  documentNumber: string | null;
  documentDate: string;
  dueDate: string | null;
  subtotalAmount: number | null;
  taxAmount: number | null;
  totalAmount: number | null;
  notes: string | null;
  storagePath: string | null;
  uploadedByOrgId: string | null;
  matchedAt: string | null;
  createdAt: string;
  contentSha256: string | null;
  readingCoverage: ReadingCoverage | null;
  readingDetail?: import('./reading-detail').ReadingDetail | null;
  twinDocumentId: string | null;
  twinRelation: 'correction' | 'distinct' | null;
  comparison: DocumentComparison | null;
  /** 106 — riepilogo IVA scritto sul documento (vuoto se non c'è). */
  vatSummary: DocumentVatSummaryRow[];
  /** 106 — importato da una fattura elettronica: i dati sono quelli del file. */
  fromEInvoice: boolean;
  /** 106 — esito della quadratura IVA; null = mai controllata (o non è una fattura). */
  vatCheck: StoredVatCheck | null;
  lines: DocumentLine[];
  anomalies: DocumentAnomaly[];
}

export interface DocumentListItem {
  id: string;
  documentType: DocumentType;
  documentStatus: DocumentStatus;
  documentNumber: string | null;
  documentDate: string;
  totalAmount: number | null;
  supplierName: string | null;
  purchaseOrderId: string | null;
  openAnomalies: number;
  /** Anomalie aperte per tipo: la stessa questione su più righe si legge come una causa sola. */
  openAnomalyTypes: Partial<Record<AnomalyType, number>>;
  linesCount: number;
  /** 091 — senza differenze ma non verificabile: righe copiate dall'ordine o lettura parziale. */
  verificationLimit: VerificationLimit | null;
}

export type ListedDocument = DocumentListItem & {
  supplierNameRead: string | null;
  readingAmount?: import('./amounts').DisplayAmount | null;
};

export const DOCUMENT_TYPE_LABELS: Record<DocumentType, string> = {
  order_confirmation: 'Conferma ordine',
  delivery_note: 'DDT',
  invoice: 'Fattura',
  credit_note: 'Nota di credito',
};

export function documentTitle(type: DocumentType, number: string | null) {
  const title = DOCUMENT_TYPE_LABELS[type];
  if (!number) return title;
  return type === 'delivery_note' && /^DDT(?:$|[- /])/i.test(number) ? number : title + ' ' + number;
}

/** Etichette brevi; in UI usare `documentFact` (lib/fact-state.ts) con il motivo. */
export const DOCUMENT_STATUS_LABELS: Record<DocumentStatus, string> = {
  received: FACT_LABELS.to_verify,
  matched: FACT_LABELS.recorded,
  anomaly: FACT_LABELS.to_verify,
  archived: 'Archiviato',
};

export const ANOMALY_TYPE_LABELS: Record<AnomalyType, string> = {
  quantity_mismatch: 'Differenza quantità',
  price_mismatch: 'Differenza prezzo',
  extra_item: 'Riga non ordinata',
  missing_item: 'Riga ordinata mancante',
  total_mismatch: 'Totale documento incoerente',
  unit_mismatch: 'Unità non confrontabili',
  received_mismatch: 'Diverso dal ricevuto',
};

export const LINE_SOURCE_LABELS: Record<DocumentLineSource, string> = {
  document_read: 'Letta dal documento',
  operator: 'Scritta dall\'operatore',
  order_copy: 'Copiata dall\'ordine',
};
