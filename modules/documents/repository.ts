// =============================================================================
// modules/documents/repository.ts
// Solo query. Zero logica di matching (vive nel service).
// =============================================================================

import { createClient } from '@/lib/supabase/server';
import { mapSupabaseError, NotFoundError } from '@/lib/errors';
import type { DocumentType, DocumentStatus, AnomalyType, UnitOfMeasure, DocumentLineSource, ReadingCoverage, Json } from '@/lib/database.types';
import type { CommercialDocument, DocumentComparison, DocumentListItem } from './types';

const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export interface InsertDocumentRow {
  organizationId: string;
  supplierId: string | null;
  purchaseOrderId: string | null;
  marketplaceOrderId: string | null;
  documentType: DocumentType;
  documentNumber: string | null;
  documentDate: string;
  dueDate: string | null;
  totalAmount: number | null;
  notes: string | null;
  uploadedByOrgId: string | null;
  storagePath?: string | null;
  /** 091 — identità di acquisizione e copertura della lettura. */
  contentSha256?: string | null;
  readingCoverage?: ReadingCoverage | null;
  twinDocumentId?: string | null;
  twinRelation?: 'correction' | 'distinct' | null;
}

export interface InsertLineRow {
  orderLineItemId: string | null;
  ingredientProductId: string | null;
  description: string;
  quantity: number;
  unit: UnitOfMeasure;
  unitPrice: number | null;
  /** 091 — provenienza della riga; assente = scritta dall'operatore. */
  source?: DocumentLineSource;
}

export async function insertDocument(doc: InsertDocumentRow, lines: InsertLineRow[]): Promise<string> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('commercial_documents')
    .insert({
      organization_id:      doc.organizationId,
      supplier_id:          doc.supplierId,
      purchase_order_id:    doc.purchaseOrderId,
      marketplace_order_id: doc.marketplaceOrderId,
      document_type:        doc.documentType,
      document_number:      doc.documentNumber,
      document_date:        doc.documentDate,
      due_date:             doc.dueDate,
      total_amount:         doc.totalAmount,
      notes:                doc.notes,
      uploaded_by_org_id:   doc.uploadedByOrgId,
      storage_path:         doc.storagePath ?? null,
      content_sha256:       doc.contentSha256 ?? null,
      reading_coverage:     doc.readingCoverage ?? null,
      twin_document_id:     doc.twinDocumentId ?? null,
      twin_relation:        doc.twinDocumentId ? doc.twinRelation ?? null : null,
    })
    .select('id')
    .single();
  if (error) throw mapSupabaseError(error);
  const documentId = data.id as string;
  await insertLines(documentId, lines);
  return documentId;
}

/** Righe di un documento. Separata dalla testata: un'acquisizione interrotta fra le due si riprende da qui. */
export async function insertLines(documentId: string, lines: InsertLineRow[]): Promise<void> {
  if (lines.length === 0) return;
  const supabase = await createClient();
  const { error } = await supabase.from('document_line_items').insert(
    lines.map((l) => ({
      document_id:           documentId,
      order_line_item_id:    l.orderLineItemId,
      ingredient_product_id: l.ingredientProductId,
      description:           l.description,
      quantity:              l.quantity,
      unit:                  l.unit,
      unit_price:            l.unitPrice,
      line_total:            l.unitPrice !== null ? Math.round(l.quantity * l.unitPrice * 100) / 100 : null,
      source:                l.source ?? 'operator',
    })),
  );
  if (error) throw mapSupabaseError(error);
}

// ---------------------------------------------------------------------------
// 091 — identità di acquisizione
// ---------------------------------------------------------------------------

export interface DocumentTwin {
  id: string;
  /** same_file = stessi byte · same_identity = stesso fornitore, tipo, numero e data. */
  relation: 'same_file' | 'same_identity';
  documentType: DocumentType;
  documentStatus: DocumentStatus;
  documentNumber: string | null;
  documentDate: string;
  purchaseOrderId: string | null;
  storagePath: string | null;
  contentSha256: string | null;
  linesCount: number;
}

const normNumber = (n: string | null | undefined) => (n ?? '').trim().toLowerCase();

/**
 * Documenti già presenti che potrebbero essere QUESTO: lo stesso file, oppure
 * la stessa identità commerciale (fornitore, tipo, numero, data). Numero e data
 * da soli non bastano a dire che due documenti sono lo stesso: servono tutti e
 * quattro, e resta un candidato su cui decide chi acquisisce.
 */
export async function findTwins(
  orgId: string,
  key: { sha: string | null; supplierId: string | null; documentType: DocumentType; number: string | null; date: string | null },
): Promise<DocumentTwin[]> {
  const supabase = await createClient();
  const cols = 'id, document_type, document_status, document_number, document_date, purchase_order_id, storage_path, content_sha256';
  const found = new Map<string, Omit<DocumentTwin, 'linesCount'>>();

  if (key.sha) {
    const { data, error } = await supabase.from('commercial_documents').select(cols)
      .eq('organization_id', orgId).eq('content_sha256', key.sha);
    if (error) throw mapSupabaseError(error);
    for (const d of data ?? []) found.set(d.id, { ...toTwin(d), relation: 'same_file' });
  }
  if (key.supplierId && key.date && normNumber(key.number) !== '') {
    const { data, error } = await supabase.from('commercial_documents').select(cols)
      .eq('organization_id', orgId).eq('supplier_id', key.supplierId)
      .eq('document_type', key.documentType).eq('document_date', key.date)
      .not('document_number', 'is', null);
    if (error) throw mapSupabaseError(error);
    for (const d of data ?? []) {
      // Numeri: confronto esatto a meno di maiuscole e spazi ai lati, mai per somiglianza.
      if (normNumber(d.document_number) === normNumber(key.number) && !found.has(d.id)) {
        found.set(d.id, { ...toTwin(d), relation: 'same_identity' });
      }
    }
  }
  if (found.size === 0) return [];

  const { data: lines, error: linesErr } = await supabase
    .from('document_line_items').select('document_id').in('document_id', [...found.keys()]);
  if (linesErr) throw mapSupabaseError(linesErr);
  const counts = new Map<string, number>();
  for (const l of lines ?? []) counts.set(l.document_id, (counts.get(l.document_id) ?? 0) + 1);
  return [...found.values()].map((t) => ({ ...t, linesCount: counts.get(t.id) ?? 0 }));
}

function toTwin(d: {
  id: string; document_type: DocumentType; document_status: DocumentStatus; document_number: string | null;
  document_date: string; purchase_order_id: string | null; storage_path: string | null; content_sha256: string | null;
}): Omit<DocumentTwin, 'linesCount' | 'relation'> {
  return {
    id: d.id, documentType: d.document_type, documentStatus: d.document_status, documentNumber: d.document_number,
    documentDate: d.document_date, purchaseOrderId: d.purchase_order_id, storagePath: d.storage_path, contentSha256: d.content_sha256,
  };
}

// ---------------------------------------------------------------------------
// 091 — confronto ordinato · ricevuto · documentato: le letture che servono
// ---------------------------------------------------------------------------

export interface LinkedQuantityRow { orderLineItemId: string; quantity: number; unit: UnitOfMeasure }

/**
 * Righe già associate a una riga d'ordine negli ALTRI documenti dello stesso
 * tipo sullo stesso ordine. Un documento sostituito da una correzione non conta.
 */
export async function listOtherDocumented(
  orgId: string, orderId: string, documentType: DocumentType, excludeDocumentId: string,
): Promise<LinkedQuantityRow[]> {
  const supabase = await createClient();
  const { data: docs, error } = await supabase
    .from('commercial_documents')
    .select('id, twin_document_id, twin_relation')
    .eq('organization_id', orgId).eq('purchase_order_id', orderId).eq('document_type', documentType);
  if (error) throw mapSupabaseError(error);
  const corrected = new Set((docs ?? []).filter((d) => d.twin_relation === 'correction' && d.twin_document_id).map((d) => d.twin_document_id as string));
  const ids = (docs ?? []).map((d) => d.id).filter((id) => id !== excludeDocumentId && !corrected.has(id));
  if (ids.length === 0) return [];
  const { data: lines, error: linesErr } = await supabase
    .from('document_line_items')
    .select('order_line_item_id, quantity, unit')
    .in('document_id', ids)
    .not('order_line_item_id', 'is', null);
  if (linesErr) throw mapSupabaseError(linesErr);
  return (lines ?? []).map((l) => ({ orderLineItemId: l.order_line_item_id as string, quantity: num(l.quantity), unit: l.unit }));
}

export interface DocumentReceiptLink { id: string; status: string; purchaseOrderId: string | null; createdAt: string; completedAt: string | null }

/** Ricevimenti nati da questo documento (lettura: il ricevimento resta del goods receipt engine). */
export async function listReceiptsOfDocument(documentId: string): Promise<DocumentReceiptLink[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('purchase_receipts')
    .select('id, status, purchase_order_id, created_at, completed_at')
    .eq('source_document_id', documentId)
    .order('created_at');
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((r) => ({ id: r.id, status: r.status, purchaseOrderId: r.purchase_order_id, createdAt: r.created_at, completedAt: r.completed_at }));
}

/** Quantità GIÀ CONTABILIZZATE dai ricevimenti indicati, per riga d'ordine. */
export async function listPostedOnReceipts(receiptIds: string[]): Promise<LinkedQuantityRow[]> {
  if (receiptIds.length === 0) return [];
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('purchase_receipt_lines')
    .select('order_line_item_id, qty_posted, unit')
    .in('receipt_id', receiptIds)
    .not('order_line_item_id', 'is', null)
    .gt('qty_posted', 0);
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((l) => ({ orderLineItemId: l.order_line_item_id as string, quantity: num(l.qty_posted), unit: l.unit }));
}

/** L'operatore dichiara di aver controllato sul documento le righe copiate dall'ordine. */
export async function markCopiedLinesChecked(documentId: string): Promise<number> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('document_line_items')
    .update({ source: 'operator' })
    .eq('document_id', documentId)
    .eq('source', 'order_copy')
    .select('id');
  if (error) throw mapSupabaseError(error);
  return (data ?? []).length;
}

/** Documenti collegati a un ordine (per la scheda dell'ordine). */
export async function listDocumentsOfOrder(orgId: string, orderId: string): Promise<DocumentListItem[]> {
  return (await listDocuments(orgId)).filter((d) => d.purchaseOrderId === orderId);
}

export async function listDocuments(orgId: string): Promise<DocumentListItem[]> {
  const supabase = await createClient();

  // Query base sui documenti; fornitori, conteggio righe e anomalie aperte
  // arrivano da query separate indicizzate (le relazioni non sono dichiarate
  // nei tipi: nessun embed forzato con cast).
  const { data: docs, error } = await supabase
    .from('commercial_documents')
    .select('id, document_type, document_status, document_number, document_date, total_amount, purchase_order_id, supplier_id, comparison, reading_coverage')
    .eq('organization_id', orgId)
    .order('document_date', { ascending: false })
    .order('created_at', { ascending: false });
  if (error) throw mapSupabaseError(error);
  if (!docs || docs.length === 0) return [];

  const docIds = docs.map((d) => d.id);
  const supplierIds = [...new Set(docs.map((d) => d.supplier_id).filter((id): id is string => id !== null))];

  const [suppliersRes, linesRes, anomaliesRes] = await Promise.all([
    supplierIds.length > 0
      ? supabase.from('suppliers').select('id, name').in('id', supplierIds)
      : Promise.resolve({ data: [], error: null }),
    supabase.from('document_line_items').select('id, document_id').in('document_id', docIds),
    supabase.from('document_anomalies').select('id, document_id, resolved, anomaly_type').in('document_id', docIds),
  ]);
  if (suppliersRes.error) throw mapSupabaseError(suppliersRes.error);
  if (linesRes.error) throw mapSupabaseError(linesRes.error);
  if (anomaliesRes.error) throw mapSupabaseError(anomaliesRes.error);

  const supplierName = new Map((suppliersRes.data ?? []).map((s) => [s.id, s.name]));
  const linesCount = new Map<string, number>();
  for (const l of linesRes.data ?? []) {
    linesCount.set(l.document_id, (linesCount.get(l.document_id) ?? 0) + 1);
  }
  const openAnomalies = new Map<string, number>();
  const openByType = new Map<string, Partial<Record<AnomalyType, number>>>();
  for (const a of anomaliesRes.data ?? []) {
    if (a.resolved) continue;
    openAnomalies.set(a.document_id, (openAnomalies.get(a.document_id) ?? 0) + 1);
    const types = openByType.get(a.document_id) ?? {};
    types[a.anomaly_type] = (types[a.anomaly_type] ?? 0) + 1;
    openByType.set(a.document_id, types);
  }

  return docs.map((d) => ({
    id:              d.id,
    documentType:    d.document_type,
    documentStatus:  d.document_status,
    documentNumber:  d.document_number,
    documentDate:    d.document_date,
    totalAmount:     numOrNull(d.total_amount),
    supplierName:    d.supplier_id ? supplierName.get(d.supplier_id) ?? null : null,
    purchaseOrderId: d.purchase_order_id,
    openAnomalies:   openAnomalies.get(d.id) ?? 0,
    openAnomalyTypes: openByType.get(d.id) ?? {},
    linesCount:      linesCount.get(d.id) ?? 0,
    verificationLimit: toComparison(d.comparison)?.limit ?? null,
  }));
}

export async function getDocumentById(id: string): Promise<CommercialDocument> {
  const supabase = await createClient();

  // Documento base + tre query correlate tipizzate (niente embed forzati).
  const { data, error } = await supabase
    .from('commercial_documents')
    .select('*')
    .eq('id', id)
    .single();
  if (error) throw mapSupabaseError(error);
  if (!data) throw new NotFoundError('Documento');

  const [supplierRes, linesRes, anomaliesRes] = await Promise.all([
    data.supplier_id
      ? supabase.from('suppliers').select('name').eq('id', data.supplier_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    supabase.from('document_line_items').select('*').eq('document_id', id).order('created_at'),
    supabase.from('document_anomalies').select('*').eq('document_id', id).order('created_at'),
  ]);
  if (supplierRes.error) throw mapSupabaseError(supplierRes.error);
  if (linesRes.error) throw mapSupabaseError(linesRes.error);
  if (anomaliesRes.error) throw mapSupabaseError(anomaliesRes.error);

  return {
    id:                 data.id,
    organizationId:     data.organization_id,
    supplierId:         data.supplier_id,
    supplierName:       supplierRes.data?.name ?? null,
    purchaseOrderId:    data.purchase_order_id,
    marketplaceOrderId: data.marketplace_order_id,
    documentType:       data.document_type,
    documentStatus:     data.document_status,
    documentNumber:     data.document_number,
    documentDate:       data.document_date,
    dueDate:            data.due_date,
    subtotalAmount:     numOrNull(data.subtotal_amount),
    taxAmount:          numOrNull(data.tax_amount),
    totalAmount:        numOrNull(data.total_amount),
    notes:              data.notes,
    storagePath:        data.storage_path ?? null,
    uploadedByOrgId:    data.uploaded_by_org_id,
    matchedAt:          data.matched_at,
    createdAt:          data.created_at,
    contentSha256:      data.content_sha256 ?? null,
    readingCoverage:    data.reading_coverage ?? null,
    twinDocumentId:     data.twin_document_id ?? null,
    twinRelation:       data.twin_relation ?? null,
    comparison:         toComparison(data.comparison),
    lines: (linesRes.data ?? []).map((l) => ({
      id:                  l.id,
      orderLineItemId:     l.order_line_item_id,
      ingredientProductId: l.ingredient_product_id,
      description:         l.description,
      quantity:            num(l.quantity),
      unit:                l.unit,
      unitPrice:           numOrNull(l.unit_price),
      lineTotal:           numOrNull(l.line_total),
      quantityVariance:    numOrNull(l.quantity_variance),
      priceVariance:       numOrNull(l.price_variance),
      matchedAt:           l.matched_at,
      source:              l.source ?? 'operator',
    })),
    anomalies: (anomaliesRes.data ?? []).map((a) => ({
      id:            a.id,
      anomalyType:   a.anomaly_type,
      description:   a.description,
      expectedValue: a.expected_value,
      actualValue:   a.actual_value,
      resolved:      a.resolved,
      resolvedAt:    a.resolved_at,
    })),
  };
}

export async function patchDocument(
  id: string,
  fields: {
    status?: DocumentStatus;
    purchaseOrderId?: string | null;
    supplierId?: string | null;
    matchedAt?: string | null;
    /** V2: riallegare il file a un documento il cui archivio era fallito. */
    storagePath?: string | null;
    /** 091 */
    contentSha256?: string | null;
    readingCoverage?: ReadingCoverage | null;
    comparison?: DocumentComparison | null;
  },
): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase
    .from('commercial_documents')
    .update({
      document_status:   fields.status,
      purchase_order_id: fields.purchaseOrderId,
      supplier_id:       fields.supplierId,
      matched_at:        fields.matchedAt,
      storage_path:      fields.storagePath,
      content_sha256:    fields.contentSha256,
      reading_coverage:  fields.readingCoverage,
      comparison:        fields.comparison === undefined ? undefined : (fields.comparison as unknown as Json),
    })
    .eq('id', id);
  if (error) throw mapSupabaseError(error);
}

export async function patchLineMatch(
  lineId: string,
  fields: {
    orderLineItemId: string | null;
    ingredientProductId: string | null;
    quantityVariance: number | null;
    priceVariance: number | null;
    matchedAt: string | null;
  },
): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase
    .from('document_line_items')
    .update({
      order_line_item_id:    fields.orderLineItemId,
      ingredient_product_id: fields.ingredientProductId,
      quantity_variance:     fields.quantityVariance,
      price_variance:        fields.priceVariance,
      matched_at:            fields.matchedAt,
    })
    .eq('id', lineId);
  if (error) throw mapSupabaseError(error);
}

export async function deleteAnomalies(documentId: string): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase
    .from('document_anomalies')
    .delete()
    .eq('document_id', documentId)
    .eq('resolved', false);
  if (error) throw mapSupabaseError(error);
}

export async function insertAnomalies(
  documentId: string,
  anomalies: { anomalyType: AnomalyType; description: string; expectedValue: string | null; actualValue: string | null }[],
): Promise<void> {
  if (anomalies.length === 0) return;
  const supabase = await createClient();
  const { error } = await supabase.from('document_anomalies').insert(
    anomalies.map((a) => ({
      document_id:    documentId,
      anomaly_type:   a.anomalyType,
      description:    a.description,
      expected_value: a.expectedValue,
      actual_value:   a.actualValue,
    })),
  );
  if (error) throw mapSupabaseError(error);
}

export async function resolveAnomaly(anomalyId: string, userId: string): Promise<string> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('document_anomalies')
    .update({ resolved: true, resolved_at: new Date().toISOString(), resolved_by: userId })
    .eq('id', anomalyId)
    .select('document_id')
    .single();
  if (error) throw mapSupabaseError(error);
  return data.document_id as string;
}

export async function countOpenAnomalies(documentId: string): Promise<number> {
  const supabase = await createClient();
  const { count, error } = await supabase
    .from('document_anomalies')
    .select('id', { count: 'exact', head: true })
    .eq('document_id', documentId)
    .eq('resolved', false);
  if (error) throw mapSupabaseError(error);
  return count ?? 0;
}

/** `comparison` è scritto solo dal service: se la forma non è quella attesa vale come assente. */
function toComparison(raw: unknown): DocumentComparison | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const c = raw as Partial<DocumentComparison>;
  if (typeof c.comparedAt !== 'string' || !Array.isArray(c.notes) || !Array.isArray(c.figures)) return null;
  return {
    comparedAt: c.comparedAt,
    limit: c.limit === 'order_copy' || c.limit === 'partial_reading' || c.limit === 'received_differs' ? c.limit : null,
    notes: c.notes.filter((n): n is string => typeof n === 'string'),
    figures: c.figures,
  };
}
