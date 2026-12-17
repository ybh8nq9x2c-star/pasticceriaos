// =============================================================================
// modules/documents/repository.ts
// Solo query. Zero logica di matching (vive nel service).
// =============================================================================

import { parseReadingDetail, recordedLine, type ReadingDetail, type RecordedLine } from './reading-detail';
import { displayAmount, type DisplayAmount } from './amounts';
import type { Database as Generated } from '@/lib/database.generated';
import { parseStoredVatCheck } from '@/modules/fiscal/document-vat';
import { usableSupplierName } from '@/modules/goods-receipts/supplier-names';
import { lineTimestamps } from './line-order';
import { createClient } from '@/lib/supabase/server';
import { mapSupabaseError, NotFoundError } from '@/lib/errors';
import { READ_PAGE, chunked, exactCount, readAllPages } from '@/lib/supabase/paging';
import type { DocumentType, DocumentStatus, AnomalyType, UnitOfMeasure, DocumentLineSource, ReadingCoverage, Json } from '@/lib/database.types';
import type { CommercialDocument, DocumentComparison, DocumentListItem, ListedDocument } from './types';

const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** Lettura paginata delle sole righe degli ordini candidati del fornitore. */
export async function orderProducts(orgId: string, supplierId: string, orderIds: readonly string[]) {
  const db = await createClient();
  type Row = { id: string; purchase_order_id: string; ingredient_product_id: string; ingredient_products: { name: string } | null };
  const batches = await Promise.all(chunked(orderIds).map(ids => readAllPages<Row>((from, to) =>
    db.from('order_line_items')
      .select('id,purchase_order_id,ingredient_product_id,ingredient_products(name),purchase_orders!inner(organization_id,supplier_id)')
      .eq('purchase_orders.organization_id', orgId).eq('purchase_orders.supplier_id', supplierId)
      .in('purchase_order_id', ids).order('id').range(from, to).returns<Row[]>()
  )));
  return batches.flatMap(batch => {
    if (batch.error) throw mapSupabaseError(batch.error);
    return (batch.data ?? []).map(l => ({ id: l.id, orderId: l.purchase_order_id,
      ingredientProductId: l.ingredient_product_id, name: l.ingredient_products?.name ?? null }));
  });
}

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
  readingDetail?: ReadingDetail | null;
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
  /** 106 — aliquota IVA della riga; assente/null = non indicata. */
  vatRate?: number | null;
}

export async function insertDocument(doc: InsertDocumentRow, lines: InsertLineRow[]): Promise<string> {
  const documentId = await insertDocumentHeader(doc);
  await insertLines(documentId, lines);
  return documentId;
}

/** Solo la testata: chi la usa scrive le righe dopo e sa riprenderle se mancano. */
export async function insertDocumentHeader(doc: InsertDocumentRow): Promise<string> {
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
      ...(doc.readingDetail ? { reading_detail: doc.readingDetail as Json } : {}),
      twin_document_id:     doc.twinDocumentId ?? null,
      twin_relation:        doc.twinDocumentId ? doc.twinRelation ?? null : null,
    })
    .select('id')
    .single();
  if (error) throw Object.assign(mapSupabaseError(error), { code: error.code });
  return data.id as string;
}

/** Righe di un documento. Separata dalla testata: un'acquisizione interrotta fra le due si riprende da qui. */
export async function insertLines(documentId: string, lines: InsertLineRow[]): Promise<void> {
  if (lines.length === 0) return;
  const supabase = await createClient();
  const createdAt = lineTimestamps(lines.length);
  const { error } = await supabase.from('document_line_items').insert(
    lines.map((l, i) => ({
      document_id:           documentId,
      created_at:            createdAt[i],
      order_line_item_id:    l.orderLineItemId,
      ingredient_product_id: l.ingredientProductId,
      description:           l.description,
      quantity:              l.quantity,
      unit:                  l.unit,
      unit_price:            l.unitPrice,
      line_total:            l.unitPrice !== null ? Math.round(l.quantity * l.unitPrice * 100) / 100 : null,
      source:                l.source ?? 'operator',
      vat_rate:              l.vatRate ?? null,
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
    .not('quantity', 'is', null)
    .not('unit', 'is', null)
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

const LIST_COLUMNS = 'id, document_type, document_status, document_number, document_date, total_amount, purchase_order_id, supplier_id, comparison, reading_coverage';
type DocumentListRow = {
  id: string; document_type: DocumentType; document_status: DocumentStatus; document_number: string | null;
  document_date: string; total_amount: number | string | null; purchase_order_id: string | null;
  supplier_id: string | null; supplier_name_read?: string | null; comparison: unknown; reading_coverage: string | null;
};
/** Elenchi `in.(…)` a blocchi e letture a pagine sotto il max_rows: lib/supabase/paging.ts. */

/** Documenti collegati a un ordine (per la scheda dell'ordine): filtro nel DB, non dopo la lettura. */
export async function listDocumentsOfOrder(orgId: string, orderId: string): Promise<DocumentListItem[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('commercial_documents')
    .select(LIST_COLUMNS)
    .eq('organization_id', orgId)
    .eq('purchase_order_id', orderId)
    .order('document_date', { ascending: false })
    .order('created_at', { ascending: false })
    .order('id', { ascending: false });
  if (error) throw mapSupabaseError(error);
  return enrichDocuments(orgId, (data ?? []) as DocumentListRow[]);
}

/**
 * TUTTI i documenti della pasticceria (coda attività, giornata in dettaglio, canale). Letti a
 * pagine con ordinamento stabile fino all'ultima: nessun troncamento silenzioso al max_rows.
 * Per l'elenco a schermo usare listDocumentsPage (filtri e pagina nel DB).
 */
export async function listDocuments(orgId: string): Promise<DocumentListItem[]> {
  const supabase = await createClient();
  const docs: DocumentListRow[] = [];
  for (let from = 0; ; from += READ_PAGE) {
    const { data, error } = await supabase
      .from('commercial_documents')
      .select(LIST_COLUMNS)
      .eq('organization_id', orgId)
      .order('document_date', { ascending: false })
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, from + READ_PAGE - 1);
    if (error) throw mapSupabaseError(error);
    docs.push(...((data ?? []) as DocumentListRow[]));
    if ((data ?? []).length < READ_PAGE) break;
  }
  return enrichDocuments(orgId, docs);
}

export interface DocumentPageFilter {
  /** null = attivi (tutti tranne gli archiviati). */
  status: DocumentStatus | null;
  type: DocumentType | null;
  /** Numero del documento (contiene). */
  numberLike: string | null;
  /**
   * Fornitori che corrispondono alla ricerca, risolti dal chiamante: `ids` (in) oppure, se più
   * corto, l'elenco dei NON corrispondenti (`negate`: not.in). Così l'URL resta sotto il limite.
   */
  suppliers: { ids: string[]; negate: boolean } | null;
  /** Id dei DDT senza anagrafica, risolti dal nome del mittente letto sul foglio. */
  unlinkedDocuments: { ids: string[]; negate: boolean } | null;
  /** Tipi che corrispondono alla ricerca. */
  types: DocumentType[];
  page: number;
  pageSize: number;
}

export interface DocumentPage {
  items: ListedDocument[];
  /** Totale dei documenti che rispettano i filtri (non della pagina). */
  total: number;
  /** Pagina mostrata (l'ultima, se quella chiesta era oltre la fine). */
  page: number;
  /** Conteggi per stato relativi al tipo e al testo cercato. */
  counts: Record<DocumentStatus | 'all' | 'active', number>;
  attention: number;
}

/**
 * Valore tra virgolette nel filtro `or=(…)` di PostgREST: virgole, parentesi e due punti non ne
 * cambiano la forma; si proteggono solo `"` e `\`. `*`, `%` e `_` restano caratteri jolly di
 * ilike: la ricerca può trovare qualcosa in più, mai meno (nessun falso vuoto per «FT_0031»).
 */
const quoted = (q: string) => `"${q.replace(/["\\]/g, (c) => `\\${c}`)}"`;

/** Il complemento degli id vale soltanto tra i DDT senza anagrafica con un nome letto. */
function unlinkedNameCondition(filter: DocumentPageFilter['unlinkedDocuments']) {
  if (!filter || (!filter.negate && !filter.ids.length)) return null;
  const clauses = ['document_type.eq.delivery_note', 'supplier_id.is.null', 'supplier_read->>name.not.is.null'];
  if (filter.ids.length) clauses.push(`id.${filter.negate ? 'not.in' : 'in'}.(${filter.ids.join(',')})`);
  return `and(${clauses.join(',')})`;
}

/** Le quattro viste contano sempre lo stesso insieme di fornitori e tipi.
 * L'attività della scheda Magazzino, invece, riguarda tutta la pasticceria. */
export async function listDocumentsPage(orgId: string, f: DocumentPageFilter): Promise<DocumentPage> {
  const db = await createClient<Generated>();
  const head = () => db.from('commercial_documents').select('id', { count: 'exact', head: true }).eq('organization_id', orgId);
  const search = f.numberLike === null ? null : [
    f.numberLike.trim() ? `document_number.ilike.${quoted(`*${f.numberLike.trim()}*`)}` : null,
    f.suppliers && (f.suppliers.negate || f.suppliers.ids.length)
      ? (f.suppliers.ids.length ? `supplier_id.${f.suppliers.negate ? 'not.in' : 'in'}.(${f.suppliers.ids.join(',')})` : 'supplier_id.not.is.null')
      : null,
    unlinkedNameCondition(f.unlinkedDocuments),
    f.types.length ? `document_type.in.(${f.types.join(',')})` : null,
  ].filter(Boolean).join(',') || 'id.eq.00000000-0000-0000-0000-000000000000';

  const count = async (status: DocumentStatus) => {
    let query = head().eq('document_status', status);
    if (f.type) query = query.eq('document_type', f.type);
    if (search) query = query.or(search);
    const response = await query;
    if (response.error) throw mapSupabaseError(response.error);
    return exactCount(response, 'documenti');
  };

  const rows = (n: number) => {
    // Prima gli ID della pagina. Un join prima dell'ordinamento può
    // contare le righe dell'intero archivio anche con un limite di 50.
    let query = db.from('commercial_documents').select('id').eq('organization_id', orgId);
    query = f.status ? query.eq('document_status', f.status) : query.neq('document_status', 'archived');
    if (f.type) query = query.eq('document_type', f.type);
    if (search) query = query.or(search);
    return query.order('document_date', { ascending: false }).order('created_at', { ascending: false })
      .order('id', { ascending: false }).range((n - 1) * f.pageSize, n * f.pageSize - 1);
  };

  const [first, received, anomaly, matched, archived, attention] = await Promise.all([
    rows(f.page), count('received'), count('anomaly'), count('matched'), count('archived'),
    f.type || search ? head().in('document_status', ['received', 'anomaly']) : null,
  ]);
  if (attention?.error) throw mapSupabaseError(attention.error);
  const active = received + anomaly + matched;
  const counts = { received, anomaly, matched, archived, active, all: active + archived };
  const total = f.status ? counts[f.status] : active;
  const page = Math.min(f.page, Math.max(1, Math.ceil(total / f.pageSize)));
  if (first.error && first.error.code !== 'PGRST103') throw mapSupabaseError(first.error);
  const result = page === f.page ? first : await rows(page);
  if (result.error) throw mapSupabaseError(result.error);
  const ids = (result.data ?? []).map(row => row.id);
  const details = ids.length ? await db.from('commercial_documents')
    .select(`${LIST_COLUMNS}, supplier_name_read:supplier_read->>name, suppliers(name), document_line_items(count), document_anomalies(anomaly_type)`)
    .eq('organization_id', orgId).in('id', ids).eq('document_anomalies.resolved', false)
    .order('document_date', { ascending: false }).order('created_at', { ascending: false }).order('id', { ascending: false })
    : null;
  if (details?.error) throw mapSupabaseError(details.error);
  const docs = details?.data ?? [];
  // Se una singola relazione raggiunge max_rows, rileggi con il percorso
  // paginato: non si può dedurre il numero di differenze da un elenco troncato.
  const items = docs.some(row => row.document_anomalies.length >= READ_PAGE)
    ? enrichDocuments(orgId, docs)
    : docs.map(row => {
      const byType: DocumentListItem['openAnomalyTypes'] = {};
      for (const anomaly of row.document_anomalies) {
        const type = anomaly.anomaly_type as AnomalyType;
        byType[type] = (byType[type] ?? 0) + 1;
      }
      return toDocumentListItem(row, row.suppliers?.name ?? null, row.document_line_items[0]?.count ?? 0,
        row.document_anomalies.length, byType);
    });
  const [pageItems, amounts] = await Promise.all([
    items, invoiceAmountsOnPage(orgId, docs.filter(d => d.document_type === 'invoice' && d.total_amount === null).map(d => d.id)),
  ]);
  return {
    items: pageItems.map(item => ({ ...item, readingAmount: amounts.get(item.id) ?? null })),
    total, page, counts,
    attention: attention ? exactCount(attention, 'documenti da verificare') : received + anomaly,
  };
}

/** Solo fatture fotografate della pagina visibile senza totale dichiarato. Una sola
 * lettura per pagina, nessun dettaglio scaricato per i conteggi o la coda attività. */
async function invoiceAmountsOnPage(orgId: string, ids: string[]) {
  const result = new Map<string, DisplayAmount>();
  if (!ids.length) return result;
  const supabase = await createClient<Generated>();
  const { data, error } = await supabase.from('commercial_documents')
    .select('id, reading_detail, reading_coverage, document_vat_summary(taxable_amount, tax_amount), document_line_items(description, quantity, unit, source, line_total, vat_rate)')
    .eq('organization_id', orgId).in('id', ids).eq('document_type', 'invoice')
    .is('total_amount', null).is('einvoice', null).not('reading_detail', 'is', null);
  if (error) throw mapSupabaseError(error);
  for (const row of data ?? []) {
    const amount = displayAmount({
      documentType: 'invoice', fromEInvoice: false, totalAmount: null,
      readingCoverage: row.reading_coverage === 'complete' ? 'complete' : null,
      readingDetail: parseReadingDetail(row.reading_detail),
      vatSummary: row.document_vat_summary.map(s => ({ taxable: num(s.taxable_amount), tax: num(s.tax_amount) })),
      lines: row.document_line_items.map(l => ({
        description: l.description, quantity: numOrNull(l.quantity), unit: l.unit, source: l.source,
        lineTotal: numOrNull(l.line_total), vatRate: numOrNull(l.vat_rate),
      })),
    });
    if (amount) result.set(row.id, amount);
  }
  return result;
}

/** Solo i nomi sul foglio, mai i recapiti. Si escludono i DDT già collegati a un fornitore. */
export async function listUnlinkedDdtNames(orgId: string) {
  const supabase = await createClient<Generated>();
  const result = await readAllPages<{ id: string; name: string | null }>((from, to) => {
    const docs = supabase.from('commercial_documents').select('id, name:supplier_read->>name')
      .eq('organization_id', orgId).eq('document_type', 'delivery_note')
      .is('supplier_id', null).not('supplier_read->>name', 'is', null);
    return docs.order('id').range(from, to);
  });
  if (result.error) throw mapSupabaseError(result.error);
  return result.data.map(({ id, name }) => ({ id, name: usableSupplierName(name) ?? '' }));
}

/** Fornitori della pasticceria (id e nome), a pagine: la ricerca per nome si risolve in id. */
export async function listSupplierNames(orgId: string): Promise<{ id: string; name: string }[]> {
  const supabase = await createClient();
  const r = await readAllPages<{ id: string; name: string }>((from, to) =>
    supabase.from('suppliers').select('id, name').eq('organization_id', orgId).order('id').range(from, to));
  if (r.error) throw mapSupabaseError(r.error);
  return r.data;
}

/** Un solo elenco per il riconoscimento della fattura e la scelta manuale. */
export async function listInvoiceSuppliers(orgId: string) {
  const db = await createClient<Generated>();
  const r = await readAllPages<{ id: string; name: string; vat_number: string | null }>((from, to) =>
    db.from('suppliers').select('id, name, vat_number').eq('organization_id', orgId)
      .eq('is_active', true).order('name').order('id').range(from, to));
  if (r.error) throw mapSupabaseError(r.error);
  return r.data;
}

async function enrichDocuments(orgId: string, docs: DocumentListRow[]): Promise<DocumentPage['items']> {
  if (docs.length === 0) return [];
  const supabase = await createClient();

  // Fornitori, conteggio righe e anomalie aperte da query separate indicizzate (le relazioni non
  // sono dichiarate nei tipi: nessun embed forzato con cast), a blocchi di id.
  const docIds = docs.map((d) => d.id);
  const supplierIds = [...new Set(docs.map((d) => d.supplier_id).filter((id): id is string => id !== null))];

  const [suppliersRes, linesRes, anomaliesRes] = await Promise.all([
    Promise.all(chunked(supplierIds).map((ids) => supabase.from('suppliers').select('id, name').eq('organization_id', orgId).in('id', ids))),
    // Righe e anomalie: un blocco di 100 documenti può superare il max_rows (1000); si legge a
    // pagine con ordine stabile fino all'ultima, come l'elenco completo.
    Promise.all(chunked(docIds).map((ids) => readAllPages((from, to) => supabase.from('document_line_items').select('id, document_id').in('document_id', ids).order('id').range(from, to)))),
    Promise.all(chunked(docIds).map((ids) => readAllPages((from, to) => supabase.from('document_anomalies').select('id, document_id, resolved, anomaly_type').in('document_id', ids).order('id').range(from, to)))),
  ]);
  for (const r of [...suppliersRes, ...linesRes, ...anomaliesRes]) if (r.error) throw mapSupabaseError(r.error);

  const supplierName = new Map(suppliersRes.flatMap((r) => r.data ?? []).map((s) => [s.id, s.name]));
  const linesCount = new Map<string, number>();
  for (const l of linesRes.flatMap((r) => r.data ?? [])) {
    linesCount.set(l.document_id, (linesCount.get(l.document_id) ?? 0) + 1);
  }
  const openAnomalies = new Map<string, number>();
  const openByType = new Map<string, Partial<Record<AnomalyType, number>>>();
  for (const a of anomaliesRes.flatMap((r) => r.data ?? [])) {
    if (a.resolved) continue;
    openAnomalies.set(a.document_id, (openAnomalies.get(a.document_id) ?? 0) + 1);
    const types = openByType.get(a.document_id) ?? {};
    types[a.anomaly_type] = (types[a.anomaly_type] ?? 0) + 1;
    openByType.set(a.document_id, types);
  }

  return docs.map(d => toDocumentListItem(d, d.supplier_id ? supplierName.get(d.supplier_id) ?? null : null,
    linesCount.get(d.id) ?? 0, openAnomalies.get(d.id) ?? 0, openByType.get(d.id) ?? {}));
}

function toDocumentListItem(d: DocumentListRow, supplierName: string | null, linesCount: number,
  openAnomalies: number, openAnomalyTypes: DocumentListItem['openAnomalyTypes']): DocumentPage['items'][number] {
  return {
    id:              d.id,
    documentType:    d.document_type,
    documentStatus:  d.document_status,
    documentNumber:  d.document_number,
    documentDate:    d.document_date,
    totalAmount:     numOrNull(d.total_amount),
    supplierName,
    supplierNameRead: d.document_type === 'delivery_note' && !d.supplier_id ? usableSupplierName(d.supplier_name_read) : null,
    purchaseOrderId: d.purchase_order_id,
    openAnomalies, openAnomalyTypes, linesCount,
    verificationLimit: toComparison(d.comparison)?.limit ?? null,
  };
}

export async function getDocumentById(id: string): Promise<CommercialDocument> {
  const supabase = await createClient();
  type StoredLine = Generated['public']['Tables']['document_line_items']['Row'] & { source: DocumentLineSource };

  // Documento base + tre query correlate tipizzate (niente embed forzati).
  const { data, error } = await supabase
    .from('commercial_documents')
    .select('*')
    .eq('id', id)
    .single();
  if (error) throw mapSupabaseError(error);
  if (!data) throw new NotFoundError('Documento');

  const [supplierRes, linesRes, anomaliesRes, vatRes] = await Promise.all([
    data.supplier_id
      ? supabase.from('suppliers').select('name').eq('id', data.supplier_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    supabase.from('document_line_items').select('*').eq('document_id', id).order('created_at').order('id').returns<StoredLine[]>(),
    supabase.from('document_anomalies').select('*').eq('document_id', id).order('created_at'),
    supabase.from('document_vat_summary' as never).select('vat_rate, vat_nature, taxable_amount, tax_amount, source').eq('document_id', id).order('vat_rate'),
  ]);
  if (vatRes.error) throw mapSupabaseError(vatRes.error);
  const vatRows = (vatRes.data ?? []) as unknown as { vat_rate: number; vat_nature: string | null; taxable_amount: number; tax_amount: number; source: 'document_read' | 'operator' | 'xml' }[];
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
    readingDetail:      parseReadingDetail(data.reading_detail),
    twinDocumentId:     data.twin_document_id ?? null,
    twinRelation:       data.twin_relation ?? null,
    comparison:         toComparison(data.comparison),
    vatSummary:         vatRows.map((r) => ({ vatRate: num(r.vat_rate), vatNature: r.vat_nature, taxable: num(r.taxable_amount), tax: num(r.tax_amount), source: r.source })),
    fromEInvoice:       data.einvoice !== null && data.einvoice !== undefined,
    vatCheck:           parseStoredVatCheck(data.vat_check),
    lines: (linesRes.data ?? []).map((l) => ({
      id:                  l.id,
      orderLineItemId:     l.order_line_item_id,
      ingredientProductId: l.ingredient_product_id,
      description:         l.description,
      quantity:            numOrNull(l.quantity),
      unit:                l.unit,
      docQuantity:         numOrNull(l.doc_quantity),
      docUnit:             l.doc_unit,
      unitPrice:           numOrNull(l.unit_price),
      lineTotal:           numOrNull(l.line_total),
      quantityVariance:    numOrNull(l.quantity_variance),
      priceVariance:       numOrNull(l.price_variance),
      matchedAt:           l.matched_at,
      source:              l.source ?? 'operator',
      vatRate:             numOrNull(l.vat_rate),
      vatNature:           l.vat_nature ?? null,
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
    limit: c.limit === 'order_copy' || c.limit === 'partial_reading' || c.limit === 'received_differs' || c.limit === 'unmatched_lines' ? c.limit : null,
    notes: c.notes.filter((n): n is string => typeof n === 'string'),
    figures: c.figures,
  };
}

/** L'ultimo foglio con lo stesso codice, anche quando il formato non è più utilizzabile. */
export async function packHistory(supplier: string, codes: string[]): Promise<RecordedLine[]> {
  if (!codes.length) return [];
  const db = await createClient<Generated>();
  const { data, error } = await db.rpc('document_pack_history', { p_supplier: supplier, p_codes: codes });
  if (error) throw mapSupabaseError(error);
  return (data ?? []).flatMap(({ item }) => {
    const row = recordedLine.safeParse(item);
    return row.success ? [row.data] : [];
  });
}

/** 148. L'anteprima e la conferma leggono gli stessi dati sotto la stessa identità. */
export async function ddtPrices(documentId: string, confirmation?: { fingerprint: string; requestKey: string }) {
  const db = await createClient<Generated>();
  const { data, error } = await db.rpc('ddt_prices', {
    p_document_id: documentId,
    ...(confirmation && { p_expected: confirmation.fingerprint, p_request_key: confirmation.requestKey }),
  });
  if (error) throw mapSupabaseError(error);
  return data;
}
