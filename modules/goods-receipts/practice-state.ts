// =============================================================================
// modules/goods-receipts/practice-state.ts — la pratica di un DDT com'è ADESSO nel gestionale (100).
//
// Chat e app leggono la stessa cosa: il ricevimento in bozza, le sue righe (con lotti e parte fuori
// ordine come righe figlie, ADR 006), il documento archiviato con ciò che è stato LETTO (quantità,
// unità, lotti, scadenza, prezzi) e lo stato di ogni riga (`receipt_line_states`): una riga cambiata da un
// collega dopo un riepilogo non si scrive (P0290).
// =============================================================================
import type { Database as GeneratedDatabase } from '@/lib/database.generated';
import type { ReceiptStatus, UnitOfMeasure } from '@/lib/database.types';
import { BusinessRuleError, mapSupabaseError } from '@/lib/errors';
import { createClient } from '@/lib/supabase/server';
import { requireOrgId } from '@/modules/identity/service';
import { getPracticeDocument, type PracticeDocumentView } from '@/modules/documents/practice';
import * as repo from './repository';
import { documentQuantity, type SheetLine } from './ddt-practice';

export type Basis = 'read' | 'confirmed' | 'corrected';

export interface PracticePart {
  id: string; lot: string | null; expiry: string | null; quantity: number; posted: number; offOrder: boolean;
  lotBasis: Basis | null; expiryBasis: Basis | null;
}

export interface PracticeLineState {
  id: string;
  position: number | null;
  key: string | null;
  description: string;
  code: string | null;
  productId: string | null; productName: string | null; productUnit: UnitOfMeasure | null;
  unit: UnitOfMeasure;
  qtyReceived: number; qtyPosted: number; qtyExpected: number | null;
  receivedBasis: 'as_document' | 'stated' | null;
  docQuantity: number | null; docUnit: string | null;
  lot: string | null; expiry: string | null; lotBasis: Basis | null; expiryBasis: Basis | null;
  packSize: number | null; packBasis: 'stated' | 'remembered' | null;
  openReason: string | null;
  orderLineItemId: string | null;
  parts: PracticePart[];
  /** Impronta della riga e delle sue parti: cambia se qualcuno la tocca. */
  state: string;
  /** Ciò che il foglio riporta per questa riga (null se la riga non viene dal documento). */
  read: PracticeDocumentView['lines'][number] | null;
}

/** Una quantità in bozza (ricevuta, non caricata) di un ALTRO documento nella stessa sessione dell'ordine. */
export interface ForeignPending { description: string; quantity: number; unit: UnitOfMeasure; documentNumber: string | null }

export interface PracticeState {
  initialStock?: boolean;
  id: string; status: ReceiptStatus;
  supplierId: string | null; supplierName: string | null;
  number: string | null; date: string | null; orderId: string | null;
  documentId: string | null;
  document: PracticeDocumentView | null;
  lines: PracticeLineState[];
  updatedAt: string;
  /**
   * La sessione dell'ordine porta righe di più DDT (061: un ricevimento aperto per ordine). La pratica è quella
   * del SUO documento: le righe collegate dalle righe di quel documento (`document_line_items.receipt_line_id`).
   */
  shared: boolean;
  /** Bozze di altri DDT della stessa sessione: «Registra carico» le caricherebbe insieme, quindi si dichiarano. */
  foreignPending: ForeignPending[];
}

/** La pratica di QUESTO documento non ha più nulla da fare (in una sessione condivisa il ricevimento può restare aperto per un altro DDT). */
/** 100 — Caricato di una riga del DDT con le sue parti (lotti, fuori ordine): col residuo a zero la riga resta a 0. */
export const loadedOf = (l: Pick<PracticeLineState, 'qtyPosted' | 'parts'>) => l.qtyPosted + l.parts.reduce((t, x) => t + x.posted, 0);
/** Ricevuto di una riga del DDT con le sue parti. */
export const receivedOf = (l: Pick<PracticeLineState, 'qtyReceived' | 'parts'>) => l.qtyReceived + l.parts.reduce((t, x) => t + x.quantity, 0);

export function practiceClosed(p: PracticeState): boolean {
  if (p.status === 'completed') return true;
  if (!p.shared) return false;
  const read = p.lines.filter((l) => l.read);
  return read.length > 0 && read.every((l) => loadedOf(l) > 0 && !l.openReason && receivedOf(l) <= loadedOf(l) + 1e-9);
}

const n = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const nn = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** Rango di una parte dalla sua chiave: «#fuori-ordine» = lotto 1, «#lotto-N» = N, «…#fuori-ordine» subito dopo il suo lotto. */
function partRank(key: string | null): number {
  const m = /#lotto-(\d+)/.exec(key ?? '');
  return (m ? Number(m[1]) : 1) * 2 + (/#fuori-ordine$/.test(key ?? '') ? 1 : 0);
}

export async function loadPractice(receiptId: string, documentId?: string | null): Promise<PracticeState> {
  const orgId = await requireOrgId();
  const supabase = await createClient<GeneratedDatabase>();
  const { data: r, error } = await supabase.from('purchase_receipts')
    .select('id, organization_id, status, initial_stock, supplier_id, ddt_number, ddt_date, purchase_order_id, source_document_id, updated_at, suppliers!purchase_receipts_supplier_id_fkey(name)')
    .eq('id', receiptId).maybeSingle();
  if (error) throw mapSupabaseError(error);
  if (!r || r.organization_id !== orgId) throw new BusinessRuleError('Pratica non trovata.');
  const { data: rows, error: linesErr } = await supabase.from('purchase_receipt_lines')
    .select('id, part_of, document_position, document_key, raw_product_name, sku, product_id, unit, qty_received, qty_posted, qty_expected, received_basis, qty_documented, document_unit, lot_number, expiry_date, lot_basis, expiry_basis, pack_size, pack_basis, open_reason, order_line_item_id, off_order, sort_order, created_at, ingredient_products(name, unit)')
    .eq('receipt_id', receiptId).order('sort_order').order('created_at');
  if (linesErr) throw mapSupabaseError(linesErr);
  const docId = documentId ?? r.source_document_id;
  const everything = rows ?? [];
  // Di quale documento è ogni riga: lo dicono le righe del documento (scritte dalla RPC, 100).
  const owner = new Map<string, string>();
  if (everything.length > 0) {
    const { data: links, error: linkErr } = await supabase.from('document_line_items').select('document_id, receipt_line_id')
      .in('receipt_line_id', everything.map((l) => l.id));
    if (linkErr) throw mapSupabaseError(linkErr);
    for (const x of links ?? []) if (x.receipt_line_id) owner.set(x.receipt_line_id, x.document_id);
  }
  const docs = new Set(owner.values());
  if (r.source_document_id) docs.add(r.source_document_id);
  const shared = docs.size > 1;
  const mineTop = (l: { id: string }) => (owner.has(l.id) ? owner.get(l.id) === docId : docId === r.source_document_id);
  const topOf = new Map(everything.map((l) => [l.id, l.part_of ?? l.id]));
  const isMine = (l: { id: string }) => {
    const top = everything.find((x) => x.id === topOf.get(l.id));
    return top ? mineTop(top) : false;
  };
  const all = shared ? everything.filter(isMine) : everything;
  const [states, document] = await Promise.all([
    repo.receiptLineStates(receiptId),
    docId ? getPracticeDocument(docId) : Promise.resolve(null),
  ]);
  let foreignPending: ForeignPending[] = [];
  if (shared) {
    const foreign = everything.filter((l) => !isMine(l) && n(l.qty_received) > n(l.qty_posted) + 1e-9);
    const numbers = new Map<string, string | null>();
    const foreignDocs = [...new Set(foreign.map((l) => owner.get(topOf.get(l.id) ?? l.id) ?? r.source_document_id).filter((x): x is string => !!x))];
    if (foreignDocs.length > 0) {
      const { data: ds } = await supabase.from('commercial_documents').select('id, document_number').in('id', foreignDocs);
      for (const d of ds ?? []) numbers.set(d.id, d.document_number);
    }
    foreignPending = foreign.map((l) => {
      const product = l.ingredient_products as { name: string } | null;
      const doc = owner.get(topOf.get(l.id) ?? l.id) ?? r.source_document_id;
      return { description: product?.name ?? l.raw_product_name, quantity: n(l.qty_received) - n(l.qty_posted), unit: l.unit as UnitOfMeasure, documentNumber: doc ? numbers.get(doc) ?? null : null };
    });
  }
  const lines: PracticeLineState[] = all.filter((l) => !l.part_of).map((l) => {
    const product = l.ingredient_products as { name: string; unit: UnitOfMeasure } | null;
    return {
      id: l.id, position: l.document_position, key: l.document_key, description: l.raw_product_name, code: l.sku,
      productId: l.product_id, productName: product?.name ?? null, productUnit: product?.unit ?? null,
      unit: l.unit as UnitOfMeasure, qtyReceived: n(l.qty_received), qtyPosted: n(l.qty_posted), qtyExpected: nn(l.qty_expected),
      receivedBasis: l.received_basis as PracticeLineState['receivedBasis'],
      docQuantity: nn(l.qty_documented), docUnit: l.document_unit,
      lot: l.lot_number, expiry: l.expiry_date, lotBasis: l.lot_basis as Basis | null, expiryBasis: l.expiry_basis as Basis | null,
      packSize: nn(l.pack_size), packBasis: l.pack_basis as PracticeLineState['packBasis'],
      openReason: l.open_reason, orderLineItemId: l.order_line_item_id,
      // Nell'ordine del DDT: lotto 2, 3, … (numerico: «#lotto-10» dopo «#lotto-2»), la parte fuori ordine dopo il suo lotto.
      parts: all.filter((c) => c.part_of === l.id).sort((a, b) => partRank(a.document_key) - partRank(b.document_key)).map((c) => ({
        id: c.id, lot: c.lot_number, expiry: c.expiry_date, quantity: n(c.qty_received), posted: n(c.qty_posted), offOrder: c.off_order,
        lotBasis: c.lot_basis as Basis | null, expiryBasis: c.expiry_basis as Basis | null,
      })),
      state: states.get(l.id) ?? '',
      read: document?.lines.find((d) => d.position === l.document_position) ?? null,
    };
  });
  return {
    id: r.id, status: r.status as ReceiptStatus, initialStock: r.initial_stock,
    supplierId: r.supplier_id, supplierName: (r.suppliers as { name: string } | null)?.name ?? null,
    // Numero e data sono quelli del documento della pratica (nella sessione condivisa il ricevimento porta il primo DDT).
    number: document?.number ?? r.ddt_number, date: document?.date ?? r.ddt_date, orderId: r.purchase_order_id, documentId: docId,
    document, lines, updatedAt: r.updated_at, shared, foreignPending,
  };
}

/** La pratica aperta (non annullata) di un documento archiviato, se c'è: lo stesso file non apre una seconda pratica. */
export async function practiceOfDocument(documentId: string): Promise<{ id: string; status: ReceiptStatus } | null> {
  const orgId = await requireOrgId();
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase.from('purchase_receipts').select('id, status')
    .eq('organization_id', orgId).eq('source_document_id', documentId).neq('status', 'cancelled')
    .order('created_at', { ascending: false }).limit(1);
  if (error) throw mapSupabaseError(error);
  if (data?.[0]) return { id: data[0].id, status: data[0].status as ReceiptStatus };
  // Nella sessione di un ordine il documento non è il `source_document_id`: lo si trova dalle sue righe.
  const { data: linked, error: linkErr } = await supabase.from('document_line_items')
    .select('receipt_line_id, purchase_receipt_lines!document_line_items_receipt_line_id_fkey(receipt_id, purchase_receipts!purchase_receipt_lines_receipt_id_fkey(id, status, organization_id))')
    .eq('document_id', documentId).not('receipt_line_id', 'is', null).limit(1);
  if (linkErr) throw mapSupabaseError(linkErr);
  const line = linked?.[0]?.purchase_receipt_lines as { purchase_receipts: { id: string; status: string; organization_id: string } | null } | null;
  const receipt = line?.purchase_receipts;
  if (!receipt || receipt.organization_id !== orgId || receipt.status === 'cancelled') return null;
  return { id: receipt.id, status: receipt.status as ReceiptStatus };
}

/**
 * La pratica dello stesso DDT (fornitore + numero + data) da un altro file, cercata dal DOCUMENTO archiviato: nella
 * sessione di un ordine il ricevimento porta il numero del primo DDT, non di questo.
 */
export async function practiceByIdentity(supplierId: string, number: string, date: string): Promise<PracticeState | null> {
  const orgId = await requireOrgId();
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase.from('commercial_documents').select('id')
    .eq('organization_id', orgId).eq('document_type', 'delivery_note').eq('supplier_id', supplierId)
    .ilike('document_number', number.trim()).eq('document_date', date).order('created_at').limit(5);
  if (error) throw mapSupabaseError(error);
  for (const d of data ?? []) {
    const practice = await practiceOfDocument(d.id);
    if (practice) return loadPractice(practice.id, d.id);
  }
  return null;
}

/** I documenti di un ricevimento: quello d'origine e quelli delle sue righe (sessione di un ordine con più DDT). */
export async function receiptDocuments(receiptId: string): Promise<string[]> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data: r, error } = await supabase.from('purchase_receipts').select('source_document_id').eq('id', receiptId).maybeSingle();
  if (error) throw mapSupabaseError(error);
  const { data: lines, error: linesErr } = await supabase.from('purchase_receipt_lines').select('id').eq('receipt_id', receiptId);
  if (linesErr) throw mapSupabaseError(linesErr);
  const docs: string[] = r?.source_document_id ? [r.source_document_id] : [];
  if ((lines ?? []).length > 0) {
    const { data: links, error: linkErr } = await supabase.from('document_line_items').select('document_id, created_at')
      .in('receipt_line_id', lines!.map((l) => l.id)).order('created_at');
    if (linkErr) throw mapSupabaseError(linkErr);
    for (const x of links ?? []) if (!docs.includes(x.document_id)) docs.push(x.document_id);
  }
  return docs;
}

/** Il documento archiviato con questa impronta, se c'è (lo stesso file rimandato). */
export async function documentBySha(sha: string): Promise<string | null> {
  const orgId = await requireOrgId();
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase.from('commercial_documents').select('id')
    .eq('organization_id', orgId).eq('content_sha256', sha).eq('document_type', 'delivery_note').limit(1);
  if (error) throw mapSupabaseError(error);
  return data?.[0]?.id ?? null;
}

/** Prima le pratiche aperte. Se esiste un unico DDT già chiuso, mostra la ricevuta e gli eventuali prezzi da completare. */
export async function findPracticeByNumber(number: string): Promise<{ receiptId: string; documentId: string | null }[]> {
  const orgId = await requireOrgId();
  const supabase = await createClient<GeneratedDatabase>();
  const { data: docs, error } = await supabase.from('commercial_documents').select('id')
    .eq('organization_id', orgId).eq('document_type', 'delivery_note').ilike('document_number', number.trim()).limit(5);
  if (error) throw mapSupabaseError(error);
  const found: { receiptId: string; documentId: string | null }[] = [];
  let closed: { receiptId: string; documentId: string } | null = null;
  for (const d of docs ?? []) {
    const practice = await practiceOfDocument(d.id);
    if (practice && docs?.length === 1 && practice.status === 'completed') closed = { receiptId: practice.id, documentId: d.id };
    if (practice && ['draft', 'expected', 'partial', 'discrepancy'].includes(practice.status) && !found.some((f) => f.receiptId === practice.id && f.documentId === d.id)) {
      const p = await loadPractice(practice.id, d.id);
      if (!practiceClosed(p)) found.push({ receiptId: practice.id, documentId: d.id });
      else if (docs?.length === 1) closed = { receiptId: practice.id, documentId: d.id };
    }
  }
  if (found.length > 0) return found.slice(0, 3);
  if (closed) return [closed];
  const { data, error: rErr } = await supabase.from('purchase_receipts').select('id')
    .eq('organization_id', orgId).ilike('ddt_number', number.trim()).not('source_document_id', 'is', null)
    .in('status', ['draft', 'expected', 'partial', 'discrepancy']).order('created_at', { ascending: false }).limit(3);
  if (rErr) throw mapSupabaseError(rErr);
  return (data ?? []).map((r) => ({ receiptId: r.id, documentId: null }));
}

/** Gli ALTRI DDT di un ricevimento (oltre a quello d'origine), per mostrarli e aprirli nell'app. */
export async function otherReceiptDocuments(receiptId: string): Promise<{ id: string; number: string | null; stored: boolean }[]> {
  const ids = await receiptDocuments(receiptId);
  const supabase = await createClient<GeneratedDatabase>();
  const { data: r } = await supabase.from('purchase_receipts').select('source_document_id').eq('id', receiptId).maybeSingle();
  const others = ids.filter((id) => id !== r?.source_document_id);
  if (others.length === 0) return [];
  const { data, error } = await supabase.from('commercial_documents').select('id, document_number, storage_path').in('id', others);
  if (error) throw mapSupabaseError(error);
  return others.flatMap((id) => {
    const d = (data ?? []).find((x) => x.id === id);
    return d ? [{ id: d.id, number: d.document_number, stored: !!d.storage_path }] : [];
  });
}

const STOCK_UNITS = new Set(['g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio']);

/**
 * Ciò che il foglio riporta per la riga, come `SheetLine` (eccezioni e prezzi). L'unità è quella DEL FOGLIO:
 * `unit` della riga del documento, dopo il carico, è quella di magazzino (180 pz), non del DDT (1 CFZ).
 */
export function sheetOf(l: PracticeLineState): SheetLine | null {
  const r = l.read;
  if (!r) return null;
  const lots = r.lotsRead && r.lotsRead.length > 1 ? r.lotsRead : null;
  const docUnit = r.docUnit?.trim().toLowerCase() ?? null;
  const sameUnit = docUnit !== null && STOCK_UNITS.has(docUnit);
  return {
    position: r.position, code: r.code, description: r.description,
    quantity: r.docQuantity, unit: sameUnit ? (docUnit as UnitOfMeasure) : null, unitSaid: sameUnit ? null : r.docUnit,
    doubt: r.docQuantity === null ? 'unreadable' : null,
    lot: lots ? null : r.lotsRead?.[0]?.lot ?? null, lotUnreadable: false,
    expiry: r.expiryRead, expiryUnreadable: r.expiryUnreadable, lots,
    listed: r.listPrice === null && r.lineNet === null ? null : { price: r.listPrice, discount: r.discount, factor: null, amount: r.lineNet },
  };
}

/** Il formato può richiedere ancora una scelta prima di determinare il totale. */
export function canReviewInitialStock(p: PracticeState): boolean {
  return !!p.documentId && p.document?.coverage === 'complete' && !p.orderId && !p.shared
    && (p.status === 'draft' || p.status === 'expected') && p.lines.length > 0
    && p.lines.every(l => l.read && l.position && !l.orderLineItemId && !l.qtyPosted && !l.parts.length
      && !l.openReason?.startsWith('Lasciata aperta') && l.read.docQuantity !== null
      && !l.read.expiryUnreadable && (l.read.lotsRead?.length ?? 0) < 2);
}

export function canInitialize(p: PracticeState): boolean {
  return canReviewInitialStock(p) && p.lines.every(l => documentQuantity(sheetOf(l)!, l.unit, l.packSize) !== null);
}
