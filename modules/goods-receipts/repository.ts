// =============================================================================
// modules/goods-receipts/repository.ts
// Solo query tipizzate (RLS-enforced). Zero logica di dominio.
// =============================================================================

import { createClient } from '@/lib/supabase/server';
import { BusinessRuleError, mapSupabaseError, NotFoundError } from '@/lib/errors';
import type { Database, ReceiptStatus } from '@/lib/database.types';
// 094: tabelle, colonne e RPC nuove si leggono dai tipi rigenerati dal database (scripts/db/gen-types.sh).
import type { Database as GeneratedDatabase, Json } from '@/lib/database.generated';
import type { CatalogProductRef } from './matching';
import type { LinkProduct, VerifiedLink } from './item-links';
import type { ReceiptDetail, ReceiptLineView, ReceiptListItem, SupplierType } from './types';

type ReceiptRow = Database['public']['Tables']['purchase_receipts']['Row'];
type ReceiptInsert = Database['public']['Tables']['purchase_receipts']['Insert'];
type LineRow = Database['public']['Tables']['purchase_receipt_lines']['Row'];
type LineInsert = Database['public']['Tables']['purchase_receipt_lines']['Insert'];
type GeneratedLine = GeneratedDatabase['public']['Tables']['purchase_receipt_lines'];
/** Colonne della 094: ciò che riporta il documento, distinto da ciò che è stato dichiarato arrivato. */
type DocumentColumns = Pick<GeneratedLine['Row'], 'qty_documented' | 'document_unit' | 'document_key' | 'open_reason' | 'received_basis' | 'part_of' | 'off_order' | 'document_position'>;
/** Dal sito si scrivono solo motivo e provenienza: ciò che riporta il documento lo scrive la conferma (guard P0051). */
type LineUpdate = Database['public']['Tables']['purchase_receipt_lines']['Update'] & Partial<Pick<GeneratedLine['Update'], 'open_reason' | 'received_basis'>>;
type OrderLineRow = Database['public']['Tables']['order_line_items']['Row'];

const num = (v: unknown): number => (v == null ? 0 : Number(v));
const numOrNull = (v: unknown): number | null => (v == null ? null : Number(v));

function toLineView(l: LineRow, productName: string | null): ReceiptLineView {
  const doc = l as LineRow & Partial<DocumentColumns>;
  return {
    qtyDocumented: numOrNull(doc.qty_documented),
    documentUnit: doc.document_unit ?? null,
    documentKey: doc.document_key ?? null,
    openReason: doc.open_reason ?? null,
    receivedBasis: doc.received_basis === 'as_document' || doc.received_basis === 'stated' ? doc.received_basis : null,
    partOf: doc.part_of ?? null,
    offOrder: doc.off_order === true,
    documentPosition: doc.document_position ?? null,
    id: l.id,
    productId: l.product_id,
    orderLineItemId: l.order_line_item_id ?? null,
    productName,
    rawProductName: l.raw_product_name,
    sku: l.sku,
    barcode: l.barcode,
    qtyExpected: numOrNull(l.qty_expected),
    qtyReceived: num(l.qty_received),
    qtyPosted: num(l.qty_posted),
    unit: l.unit,
    lotNumber: l.lot_number,
    expiryDate: l.expiry_date,
    discrepancyReason: l.discrepancy_reason,
    lineStatus: l.line_status,
    sortOrder: l.sort_order,
    scannedAt: l.scanned_at,
    gtin: l.gtin,
    sscc: l.sscc,
    caseQuantity: numOrNull(l.case_quantity),
    productionDate: l.production_date,
    gs1Raw: l.gs1_raw,
    gs1Ai: l.gs1_ai,
  };
}

export async function insertReceipt(row: ReceiptInsert): Promise<string> {
  const supabase = await createClient<Database>();
  const { data, error } = await supabase
    .from('purchase_receipts')
    .insert(row)
    .select('id')
    .single();
  if (error) throw mapSupabaseError(error);
  return data.id;
}

export async function patchReceipt(
  id: string,
  fields: Database['public']['Tables']['purchase_receipts']['Update'],
): Promise<void> {
  const supabase = await createClient<Database>();
  const { error } = await supabase
    .from('purchase_receipts')
    .update({ ...fields, updated_at: new Date().toISOString() })
    .eq('id', id);
  if (error) throw mapSupabaseError(error);
}

/**
 * 096: archiviazione dei gusci in una scrittura condizionata nel DB (righe ricontrollate al
 * momento della modifica). `null` = funzione non ancora presente (deploy prima della migration):
 * il chiamante usa il percorso precedente.
 */
export async function rpcArchiveStaleDraftReceipts(maxAgeDays: number): Promise<number | null> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase.rpc('archive_stale_draft_receipts', { p_max_age_days: maxAgeDays });
  if (error?.code === 'PGRST202') return null;
  if (error) throw mapSupabaseError(error);
  return data ?? 0;
}

/**
 * Archivia (status 'cancelled') le bozze indicate SOLO se al momento della scrittura sono ancora
 * gusci: bozza, senza documento d'origine, nessuna riga registrata dalle RPC (last_line_id),
 * più vecchie del limite. Una sola richiesta per tutte; restituisce gli id davvero archiviati.
 */
export async function archiveDraftShells(orgId: string, ids: string[], createdBefore: string): Promise<string[]> {
  if (ids.length === 0) return [];
  const supabase = await createClient<Database>();
  const { data, error } = await supabase
    .from('purchase_receipts')
    .update({ status: 'cancelled', updated_at: new Date().toISOString() })
    .eq('organization_id', orgId)
    .in('id', ids)
    .eq('status', 'draft')
    .is('source_document_id', null)
    .is('last_line_id', null)
    .lt('created_at', createdBefore)
    .select('id');
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((r) => r.id);
}

export async function insertLines(rows: LineInsert[]): Promise<void> {
  if (rows.length === 0) return;
  const supabase = await createClient<Database>();
  const { error } = await supabase.from('purchase_receipt_lines').insert(rows);
  if (error) throw mapSupabaseError(error);
}

export async function insertLine(row: LineInsert): Promise<string> {
  const supabase = await createClient<Database>();
  const { data, error } = await supabase
    .from('purchase_receipt_lines')
    .insert(row)
    .select('id')
    .single();
  if (error) throw mapSupabaseError(error);
  return data.id;
}

/**
 * 091 — applica una scansione in UNA transazione, sotto il lock del ricevimento:
 * l'incremento è relativo al valore corrente (mai «letto + n»), la chiave rende
 * il retry innocuo. `replayed` = questa scansione era già stata registrata.
 */
export async function applyScan(
  receiptId: string, scanKey: string | null, plan: Record<string, unknown>,
): Promise<{ replayed: boolean; lineId: string | null; link: string }> {
  const supabase = await createClient<Database>();
  const { data, error } = await supabase.rpc('apply_receipt_scan', {
    p_receipt_id: receiptId, p_scan_key: scanKey, p_plan: plan as Database['public']['Functions']['apply_receipt_scan']['Args']['p_plan'],
  });
  if (error) throw mapSupabaseError(error);
  const r = (data ?? {}) as { replayed?: boolean; line_id?: string | null; link?: string };
  return { replayed: r.replayed === true, lineId: r.line_id ?? null, link: r.link ?? 'new_line' };
}

export async function patchLine(lineId: string, fields: LineUpdate, seenPosted?: number): Promise<void> {
  const supabase = await createClient<GeneratedDatabase>();
  const query = supabase.from('purchase_receipt_lines').update(fields).eq('id', lineId);
  // Un altro carico tra la lettura del progressivo e il salvataggio non può ridurre il nuovo arrivo.
  if (seenPosted !== undefined) {
    const { data, error } = await query.eq('qty_posted', seenPosted).select('id').maybeSingle();
    if (error) throw mapSupabaseError(error);
    if (!data) throw new BusinessRuleError('La quantità a magazzino è cambiata. Riapri il ricevimento prima di aggiungere altra merce.');
    return;
  }
  const { error } = await query;
  if (error) throw mapSupabaseError(error);
}

export async function getLineById(lineId: string): Promise<LineRow> {
  const supabase = await createClient<Database>();
  const { data, error } = await supabase
    .from('purchase_receipt_lines')
    .select('*')
    .eq('id', lineId)
    .maybeSingle();
  if (error) throw mapSupabaseError(error);
  if (!data) throw new NotFoundError('Riga ricevimento');
  return data;
}

export async function getReceiptRow(id: string): Promise<ReceiptRow> {
  const supabase = await createClient<Database>();
  const { data, error } = await supabase
    .from('purchase_receipts')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  if (error) throw mapSupabaseError(error);
  if (!data) throw new NotFoundError('Ricevimento');
  return data;
}

/** Ricevimento APERTO già collegato a un ordine (per riusarlo, niente doppioni). */
/**
 * Find-or-create atomico della sessione di ricevimento di un ordine (RPC 061).
 * Due chiamate concorrenti sullo stesso ordine ottengono lo STESSO id.
 */
export async function openReceiptForOrder(input: {
  orderId: string;
  mode: 'bakery' | 'supplier';
  ddtNumber: string | null;
  ddtDate: string | null;
  notes: string | null;
}): Promise<string> {
  const supabase = await createClient<Database>();
  const { data, error } = await supabase.rpc('open_receipt_for_order' as never, {
    p_order_id: input.orderId,
    p_mode: input.mode,
    p_ddt_number: input.ddtNumber,
    p_ddt_date: input.ddtDate,
    p_notes: input.notes,
  } as never);
  if (error) throw mapSupabaseError(error);
  return data as unknown as string;
}

export interface ListReceiptsFilter {
  status?: ReceiptStatus[] | null;
  supplierId?: string | null;
  search?: string | null;
  /** R3: i ricevimenti di UN ordine (scheda dell'ordine). */
  purchaseOrderId?: string | null;
}

export async function listReceipts(
  orgId: string,
  filter: ListReceiptsFilter = {},
): Promise<ReceiptListItem[]> {
  const supabase = await createClient<GeneratedDatabase>();
  let q = supabase
    .from('purchase_receipts')
    .select('id, mode, status, supplier_id, ddt_number, ddt_date, purchase_order_id, source_document_id, created_by, created_at, updated_at, completed_at, last_line_id, last_line_at, invoice:commercial_documents!purchase_receipts_source_document_id_fkey(document_number)')
    .eq('organization_id', orgId)
    .eq('invoice.document_type', 'invoice')
    .order('created_at', { ascending: false })
    .limit(200);
  if (filter.status && filter.status.length > 0) q = q.in('status', filter.status);
  if (filter.supplierId) q = q.eq('supplier_id', filter.supplierId);
  if (filter.search) {
    // Il numero della fattura appartiene al documento, non alla colonna DDT.
    // Il filtro su invoice è un left join. I DDT possono corrispondere da soli.
    const needle = filter.search.trim().slice(0, 60);
    const quoted = needle.replace(/["\\]/g, c => `\\${c}`);
    q = q.ilike('invoice.document_number', `%${needle}%`).or(`ddt_number.ilike."*${quoted}*",invoice.not.is.null`);
  }
  if (filter.purchaseOrderId) q = q.eq('purchase_order_id', filter.purchaseOrderId);

  const { data: receipts, error } = await q;
  if (error) throw mapSupabaseError(error);
  if (!receipts || receipts.length === 0) return [];

  const ids = receipts.map((r) => r.id);
  const supplierIds = [...new Set(receipts.map((r) => r.supplier_id).filter((s): s is string => !!s))];

  const [linesRes, suppliersRes] = await Promise.all([
    supabase.from('purchase_receipt_lines').select('id, receipt_id, line_status, raw_product_name').in('receipt_id', ids),
    supplierIds.length > 0
      ? supabase.from('suppliers').select('id, name').in('id', supplierIds)
      : Promise.resolve({ data: [] as { id: string; name: string }[], error: null }),
  ]);
  if (linesRes.error) throw mapSupabaseError(linesRes.error);
  if (suppliersRes.error) throw mapSupabaseError(suppliersRes.error);

  const counts = new Map<string, { total: number; received: number }>();
  for (const l of linesRes.data ?? []) {
    const c = counts.get(l.receipt_id) ?? { total: 0, received: 0 };
    c.total++;
    if (l.line_status === 'received') c.received++;
    counts.set(l.receipt_id, c);
  }
  const supplierName = new Map((suppliersRes.data ?? []).map((s) => [s.id, s.name]));
  const lineName = new Map((linesRes.data ?? []).map((l) => [l.id, l.raw_product_name]));

  return receipts.map((r) => ({
    id: r.id,
    mode: r.mode,
    status: r.status,
    supplierName: r.supplier_id ? supplierName.get(r.supplier_id) ?? null : null,
    ddtNumber: r.ddt_number,
    invoiceNumber: r.invoice?.document_number ?? null,
    ddtDate: r.ddt_date,
    purchaseOrderId: r.purchase_order_id,
    linesCount: counts.get(r.id)?.total ?? 0,
    receivedCount: counts.get(r.id)?.received ?? 0,
    createdAt: r.created_at,
    createdBy: r.created_by,
    updatedAt: r.updated_at,
    sourceDocumentId: r.source_document_id,
    completedAt: r.completed_at,
    lastLine: r.last_line_id && lineName.has(r.last_line_id)
      ? { id: r.last_line_id, label: lineName.get(r.last_line_id) as string, at: r.last_line_at }
      : null,
  }));
}

export async function getReceiptDetail(id: string): Promise<ReceiptDetail> {
  const supabase = await createClient<Database>();
  const receipt = await getReceiptRow(id);

  const [linesRes, supplierRes, docRes, orderLinesRes] = await Promise.all([
    supabase
      .from('purchase_receipt_lines')
      .select('*')
      .eq('receipt_id', id)
      .order('sort_order')
      .order('created_at'),
    receipt.supplier_id
      ? supabase
          .from('suppliers')
          .select('id, name, supplier_org_id')
          .eq('id', receipt.supplier_id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    receipt.source_document_id
      ? supabase
          .from('commercial_documents')
          .select('id, document_type, document_number, storage_path, created_at')
          .eq('id', receipt.source_document_id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    receipt.purchase_order_id
      ? supabase
          .from('order_line_items')
          .select('id, quantity_ordered, quantity_received, unit')
          .eq('purchase_order_id', receipt.purchase_order_id)
      : Promise.resolve({ data: [] as { id: string; quantity_ordered: number; quantity_received: number | null; unit: OrderLineRow['unit'] }[], error: null }),
  ]);
  if (linesRes.error) throw mapSupabaseError(linesRes.error);
  if (supplierRes.error) throw mapSupabaseError(supplierRes.error);
  if (docRes.error) throw mapSupabaseError(docRes.error);
  if (orderLinesRes.error) throw mapSupabaseError(orderLinesRes.error);

  const orderLines: ReceiptDetail['orderLines'] = {};
  for (const ol of orderLinesRes.data ?? []) {
    orderLines[ol.id] = {
      id: ol.id,
      ordered: num(ol.quantity_ordered),
      received: num(ol.quantity_received),
      unit: ol.unit,
    };
  }

  const lines = linesRes.data ?? [];
  const productIds = [...new Set(lines.map((l) => l.product_id).filter((p): p is string => !!p))];
  const productName = new Map<string, string>();
  if (productIds.length > 0) {
    const { data: products, error } = await supabase
      .from('ingredient_products')
      .select('id, name')
      .in('id', productIds);
    if (error) throw mapSupabaseError(error);
    for (const p of products ?? []) productName.set(p.id, p.name);
  }

  const supplier = supplierRes.data
    ? {
        id: supplierRes.data.id,
        name: supplierRes.data.name,
        type: (supplierRes.data.supplier_org_id
          ? 'bakeryos_connected'
          : 'external_supplier') as SupplierType,
      }
    : null;

  return {
    id: receipt.id,
    organizationId: receipt.organization_id,
    mode: receipt.mode,
    status: receipt.status,
    supplier,
    purchaseOrderId: receipt.purchase_order_id,
    sourceDocumentId: receipt.source_document_id,
    ddtNumber: receipt.ddt_number,
    ddtDate: receipt.ddt_date,
    notes: receipt.notes,
    createdAt: receipt.created_at,
    createdBy: receipt.created_by,
    lastLineId: receipt.last_line_id ?? null,
    updatedAt: receipt.updated_at,
    completedAt: receipt.completed_at,
    lines: lines.map((l) => toLineView(l, l.product_id ? productName.get(l.product_id) ?? null : null)),
    sourceDocument: docRes.data
      ? {
          id: docRes.data.id,
          documentType: docRes.data.document_type,
          documentNumber: docRes.data.document_number,
          storagePath: docRes.data.storage_path,
          createdAt: docRes.data.created_at,
        }
      : null,
    orderLines,
  };
}

/** Catalogo prodotti dell'org per il matcher (attivi). */
export async function listCatalogRefs(orgId: string): Promise<CatalogProductRef[]> {
  const supabase = await createClient<Database>();
  const { data, error } = await supabase
    .from('ingredient_products')
    .select('id, name, sku, barcode, unit, supplier_id')
    .eq('organization_id', orgId)
    .eq('is_active', true)
    .order('name');
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((p) => ({
    id: p.id,
    name: p.name,
    sku: p.sku,
    barcode: p.barcode,
    unit: p.unit,
    supplierId: p.supplier_id,
  }));
}

// ---------------------------------------------------------------------------
// 094 — DDT → catalogo → ricevimento
// ---------------------------------------------------------------------------

/** Ingredienti attivi con fornitore e codice articolo: il catalogo su cui si propongono i collegamenti. */
export async function listLinkProducts(orgId: string): Promise<LinkProduct[]> {
  const supabase = await createClient<Database>();
  const { data, error } = await supabase
    .from('ingredient_products')
    .select('id, name, unit, supplier_id, sku')
    .eq('organization_id', orgId)
    .eq('is_active', true)
    .order('name');
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((p) => ({ id: p.id, name: p.name, unit: p.unit, supplierId: p.supplier_id, sku: p.sku }));
}

/** Tutti i nomi già usati (anche da ingredienti disattivati): il catalogo ammette un nome una volta sola. */
export async function listProductNames(orgId: string): Promise<string[]> {
  const supabase = await createClient<Database>();
  const { data, error } = await supabase.from('ingredient_products').select('name').eq('organization_id', orgId);
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((p) => p.name);
}

export async function listItemLinks(orgId: string, supplierId: string): Promise<VerifiedLink[]> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase
    .from('supplier_item_links')
    .select('item_key, ingredient_product_id, pack_unit, pack_size, pack_content_unit')
    .eq('organization_id', orgId)
    .eq('supplier_id', supplierId);
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((l) => ({
    itemKey: l.item_key, productId: l.ingredient_product_id,
    pack: l.pack_size !== null ? { unit: l.pack_unit, size: Number(l.pack_size), contentUnit: l.pack_content_unit } : null,
  }));
}

/** Il ricevimento valido di un DDT (stesso fornitore, numero e data), o null. */
export async function findDeliveryNoteReceipt(supplierId: string, number: string, date: string): Promise<string | null> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase.rpc('find_delivery_note_receipt', { p_supplier_id: supplierId, p_number: number, p_date: date });
  if (error) throw mapSupabaseError(error);
  return (data as string | null) ?? null;
}

export async function receiptRepeatPreview(supplier: string | null, date: string, receipt: string | null, number: string | null, lines: Json) {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase.rpc('receipt_repeat_preview', {
    // Anche gli arrivi senza fornitore si confrontano. PostgreSQL ammette null, il generatore omette il caso.
    p_supplier: supplier as string, p_day: date, p_receipt: receipt ?? undefined, p_number: number ?? undefined, p_lines: lines,
  });
  if (error) throw mapSupabaseError(error);
  return data;
}

export async function receiveDeliveryNote(command: Json, requestKey: string | null, review?: string): Promise<Json> {
  const supabase = await createClient<GeneratedDatabase>();
  const args = { p_command: command, ...(requestKey ? { p_request_key: requestKey } : {}) };
  const { data, error } = review
    ? await supabase.rpc('receive_distinct_delivery_note', { ...args, p_review: review })
    : await supabase.rpc('receive_delivery_note', args);
  if (error) throw mapSupabaseError(error);
  return data;
}

export async function receiveInvoiceItems(command: Json, requestKey: string): Promise<Json> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase.rpc('receive_invoice_items', {
    p_command: command, p_request_key: requestKey,
  });
  if (error) throw mapSupabaseError(error);
  return data;
}

export async function attachReceiptDocument(receiptId: string, documentId: string): Promise<boolean> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase.rpc('attach_receipt_document', { p_receipt_id: receiptId, p_document_id: documentId });
  if (error) throw mapSupabaseError(error);
  return data === true;
}

/** Salva (o, con `productId` null, toglie) il collegamento verificato di un articolo del fornitore. */
export async function setSupplierItemLink(input: {
  supplierId: string; itemKey: string; itemCode: string | null; itemDescription: string; productId: string | null;
}): Promise<void> {
  const supabase = await createClient<GeneratedDatabase>();
  // Il generatore dichiara gli argomenti non nulli; la funzione accetta null per codice e ingrediente.
  const args = {
    p_supplier_id: input.supplierId, p_item_key: input.itemKey, p_item_code: input.itemCode, p_item_description: input.itemDescription,
    p_ingredient_product_id: input.productId,
  } as unknown as GeneratedDatabase['public']['Functions']['set_supplier_item_link']['Args'];
  const { error } = await supabase.rpc('set_supplier_item_link', args);
  if (error) throw mapSupabaseError(error);
}

// ── 100: pratica del DDT ─────────────────────────────────────────────────────
export async function receiptLineStates(receiptId: string): Promise<Map<string, string>> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase.rpc('receipt_line_states', { p_receipt_id: receiptId });
  if (error) throw mapSupabaseError(error);
  return new Map((data ?? []).map((r: { line_id: string; state: string }) => [r.line_id, r.state]));
}

export async function setReceiptSupplier(receiptId: string, supplierId: string): Promise<{ supplierName: string; changed: boolean }> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase.rpc('set_receipt_supplier', { p_receipt_id: receiptId, p_supplier_id: supplierId });
  if (error) throw mapSupabaseError(error);
  const out = data as { supplier_name: string; changed: boolean };
  return { supplierName: out.supplier_name, changed: out.changed };
}

export async function addPracticeSupplier(input: { receiptId: string; name: string; email: string; phone?: string; notes?: string }): Promise<{ supplierId: string; created: boolean; alreadyLinked: boolean }> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase.rpc('add_practice_supplier', {
    p_receipt_id: input.receiptId, p_name: input.name, p_email: input.email, p_phone: input.phone ?? '', p_notes: input.notes ?? '',
  });
  if (error) throw mapSupabaseError(error);
  const out = data as { supplier_id: string; created: boolean; already_linked: boolean };
  return { supplierId: out.supplier_id, created: out.created, alreadyLinked: out.already_linked };
}
