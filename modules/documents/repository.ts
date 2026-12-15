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
import { READ_PAGE, chunked, readAllPages } from '@/lib/supabase/paging';
import type { DocumentType, DocumentStatus, AnomalyType, UnitOfMeasure, DocumentLineSource, ReadingCoverage, Json } from '@/lib/database.types';
import type { CommercialDocument, DocumentComparison, DocumentListItem } from './types';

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
  items: (DocumentListItem & { supplierNameRead: string | null; readingAmount?: DisplayAmount | null })[];
  /** Totale dei documenti che rispettano i filtri (non della pagina). */
  total: number;
  /** Pagina mostrata (l'ultima, se quella chiesta era oltre la fine). */
  page: number;
  /** Conteggi dell'intero archivio della pasticceria, per i filtri di stato. */
  counts: { all: number; active: number; received: number; anomaly: number };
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

/**
 * Una pagina dell'elenco documenti: filtri, ordinamento stabile e conteggi nel DB. Le righe e le
 * anomalie si leggono solo per i documenti della pagina. I conteggi sono `count=exact` in HEAD:
 * nessuna riga scaricata per contare.
 */
export async function listDocumentsPage(orgId: string, f: DocumentPageFilter): Promise<DocumentPage> {
  const supabase = await createClient<Generated>();
  const head = () => supabase.from('commercial_documents').select('id', { count: 'exact', head: true }).eq('organization_id', orgId);

  const filtered = () => {
    let list = supabase.from('commercial_documents').select(`${LIST_COLUMNS}, supplier_name_read:supplier_read->>name`, { count: 'exact' }).eq('organization_id', orgId);
    list = f.status ? list.eq('document_status', f.status) : list.neq('document_status', 'archived');
    if (f.type) list = list.eq('document_type', f.type);
    if (f.numberLike !== null) {
      const needle = f.numberLike.trim();
      const alternatives = [
        needle ? `document_number.ilike.${quoted(`*${needle}*`)}` : null,
        f.suppliers && (f.suppliers.negate || f.suppliers.ids.length)
          ? (f.suppliers.ids.length ? `supplier_id.${f.suppliers.negate ? 'not.in' : 'in'}.(${f.suppliers.ids.join(',')})` : 'supplier_id.not.is.null')
          : null,
        unlinkedNameCondition(f.unlinkedDocuments),
        f.types.length ? `document_type.in.(${f.types.join(',')})` : null,
      ].filter((x): x is string => x !== null);
      // Nessuna alternativa possibile: la ricerca non trova nulla (mai «tutto»).
      if (alternatives.length === 0) list = list.eq('id', '00000000-0000-0000-0000-000000000000');
      else list = list.or(alternatives.join(','));
    }
    return list.order('document_date', { ascending: false }).order('created_at', { ascending: false }).order('id', { ascending: false });
  };
  const rangeOf = (n: number) => [(n - 1) * f.pageSize, n * f.pageSize - 1] as const;
  const [first, all, active, received, anomaly] = await Promise.all([
    filtered().range(...rangeOf(f.page)),
    head(),
    head().neq('document_status', 'archived'),
    head().eq('document_status', 'received'),
    head().eq('document_status', 'anomaly'),
  ]);
  for (const r of [all, active, received, anomaly]) if (r.error) throw mapSupabaseError(r.error);
  let page = first;
  let pageNumber = f.page;
  // Pagina oltre la fine (indirizzo vecchio, documenti archiviati nel frattempo): PostgREST
  // risponde 416 (PGRST103) o una pagina vuota. Si mostra l'ultima pagina, mai un falso vuoto.
  if (f.page > 1 && (first.error?.code === 'PGRST103' || (!first.error && (first.data ?? []).length === 0))) {
    const total = first.count ?? (await filtered().range(0, 0)).count ?? 0;
    pageNumber = Math.max(1, Math.ceil(total / f.pageSize));
    page = await filtered().range(...rangeOf(pageNumber));
  }
  if (page.error) throw mapSupabaseError(page.error);
  const docs = page.data ?? [];
  const [items, amounts] = await Promise.all([
    enrichDocuments(orgId, docs),
    invoiceAmountsOnPage(orgId, docs.filter(d => d.document_type === 'invoice' && d.total_amount === null).map(d => d.id)),
  ]);
  return {
    items: items.map(item => ({ ...item, readingAmount: amounts.get(item.id) ?? null })),
    total: page.count ?? 0,
    page: pageNumber,
    counts: { all: all.count ?? 0, active: active.count ?? 0, received: received.count ?? 0, anomaly: anomaly.count ?? 0 },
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
export async function listUnlinkedDdtNames(orgId: string, status: DocumentStatus | null) {
  const supabase = await createClient<Generated>();
  const result = await readAllPages<{ id: string; name: string | null }>((from, to) => {
    const docs = supabase.from('commercial_documents').select('id, name:supplier_read->>name')
      .eq('organization_id', orgId).eq('document_type', 'delivery_note')
      .is('supplier_id', null).not('supplier_read->>name', 'is', null);
    return (status ? docs.eq('document_status', status) : docs.neq('document_status', 'archived'))
      .order('id').range(from, to);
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

  return docs.map((d) => ({
    id:              d.id,
    documentType:    d.document_type,
    documentStatus:  d.document_status,
    documentNumber:  d.document_number,
    documentDate:    d.document_date,
    totalAmount:     numOrNull(d.total_amount),
    supplierName:    d.supplier_id ? supplierName.get(d.supplier_id) ?? null : null,
    supplierNameRead: d.document_type === 'delivery_note' && !d.supplier_id ? usableSupplierName(d.supplier_name_read) : null,
    purchaseOrderId: d.purchase_order_id,
    openAnomalies:   openAnomalies.get(d.id) ?? 0,
    openAnomalyTypes: openByType.get(d.id) ?? {},
    linesCount:      linesCount.get(d.id) ?? 0,
    verificationLimit: toComparison(d.comparison)?.limit ?? null,
  }));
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
