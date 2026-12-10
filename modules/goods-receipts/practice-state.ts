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
import type { SheetLine } from './ddt-practice';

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

export interface PracticeState {
  id: string; status: ReceiptStatus;
  supplierId: string | null; supplierName: string | null;
  number: string | null; date: string | null; orderId: string | null;
  documentId: string | null;
  document: PracticeDocumentView | null;
  lines: PracticeLineState[];
  updatedAt: string;
}

const n = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const nn = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export async function loadPractice(receiptId: string): Promise<PracticeState> {
  const orgId = await requireOrgId();
  const supabase = await createClient<GeneratedDatabase>();
  const { data: r, error } = await supabase.from('purchase_receipts')
    .select('id, organization_id, status, supplier_id, ddt_number, ddt_date, purchase_order_id, source_document_id, updated_at, suppliers!purchase_receipts_supplier_id_fkey(name)')
    .eq('id', receiptId).maybeSingle();
  if (error) throw mapSupabaseError(error);
  if (!r || r.organization_id !== orgId) throw new BusinessRuleError('Pratica non trovata.');
  const { data: rows, error: linesErr } = await supabase.from('purchase_receipt_lines')
    .select('id, part_of, document_position, document_key, raw_product_name, sku, product_id, unit, qty_received, qty_posted, qty_expected, received_basis, qty_documented, document_unit, lot_number, expiry_date, lot_basis, expiry_basis, pack_size, pack_basis, open_reason, order_line_item_id, off_order, sort_order, created_at, ingredient_products(name, unit)')
    .eq('receipt_id', receiptId).order('sort_order').order('created_at');
  if (linesErr) throw mapSupabaseError(linesErr);
  const [states, document] = await Promise.all([
    repo.receiptLineStates(receiptId),
    r.source_document_id ? getPracticeDocument(r.source_document_id) : Promise.resolve(null),
  ]);
  const all = rows ?? [];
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
      parts: all.filter((c) => c.part_of === l.id).map((c) => ({
        id: c.id, lot: c.lot_number, expiry: c.expiry_date, quantity: n(c.qty_received), posted: n(c.qty_posted), offOrder: c.off_order,
        lotBasis: c.lot_basis as Basis | null, expiryBasis: c.expiry_basis as Basis | null,
      })),
      state: states.get(l.id) ?? '',
      read: document?.lines.find((d) => d.position === l.document_position) ?? null,
    };
  });
  return {
    id: r.id, status: r.status as ReceiptStatus,
    supplierId: r.supplier_id, supplierName: (r.suppliers as { name: string } | null)?.name ?? null,
    number: r.ddt_number, date: r.ddt_date, orderId: r.purchase_order_id, documentId: r.source_document_id,
    document, lines, updatedAt: r.updated_at,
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
  return data?.[0] ? { id: data[0].id, status: data[0].status as ReceiptStatus } : null;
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

/** Le pratiche ancora aperte con questo numero di DDT («riprendi DDT 3304»). */
export async function findPracticeByNumber(number: string): Promise<string[]> {
  const orgId = await requireOrgId();
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase.from('purchase_receipts').select('id')
    .eq('organization_id', orgId).ilike('ddt_number', number.trim()).not('source_document_id', 'is', null)
    .in('status', ['draft', 'expected', 'partial', 'discrepancy']).order('created_at', { ascending: false }).limit(3);
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((r) => r.id);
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
