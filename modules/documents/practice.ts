// =============================================================================
// modules/documents/practice.ts — il DDT di una pratica (100): foto archiviata, righe come
// stampate (anche CFZ o illeggibili), prezzi con la loro provenienza, importi del piede separati.
//
// ADR 007: il prezzo del DDT resta SUL DOCUMENTO (`price_status = 'document_only'`). Il catalogo
// lo cambia solo una fattura verificata applicata dall'utente (`record_ingredient_price`, P0215):
// qui non si registra nessun evento di prezzo.
// =============================================================================
import { z } from 'zod';
import type { Database as GeneratedDatabase } from '@/lib/database.generated';
import { BusinessRuleError, mapSupabaseError } from '@/lib/errors';
import { sha256OfFile } from '@/lib/file-hash';
import { uploadCommercialDocument } from '@/lib/storage';
import { createClient } from '@/lib/supabase/server';
import { requireOrgId } from '@/modules/identity/service';
import { lineTimestamps } from './line-order';

const unit = z.enum(['g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio']);
const money = z.number().min(0).max(10_000_000).nullable();
const lineSchema = z.object({
  position: z.number().int().min(1).max(500),
  code: z.string().trim().min(1).max(100).nullable(),
  description: z.string().trim().min(1).max(300),
  docQuantity: z.number().positive().nullable(),
  docUnit: z.string().trim().min(1).max(20).nullable(),
  /** Quantità nell'unità del gestionale, se l'unità stampata lo è (KG → kg); altrimenti null. */
  quantity: z.number().positive().nullable(),
  unit: unit.nullable(),
  listPrice: money, priceUnit: z.string().trim().min(1).max(20).nullable(), discount: z.string().trim().min(1).max(40).nullable(),
  lineNet: money, normalized: z.number().min(0).nullable(), normalizedUnit: unit.nullable(),
  priceStatus: z.enum(['document_only', 'to_verify', 'unknown']),
  /** Lotti stampati sulla riga (anche più d'uno), scadenza letta o illeggibile: dati LETTI, mai corretti qui. */
  lotsRead: z.array(z.object({ lot: z.string().max(60).nullable(), expiry: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).nullable() }).strict()).max(10).nullable(),
  expiryRead: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).nullable(),
  expiryUnreadable: z.boolean(),
  /** 106 — aliquota IVA stampata sulla riga, in percento, com'è sul documento. */
  vatRate: z.number().positive().max(100).nullable().optional(),
}).strict();
export const practiceDocumentSchema = z.object({
  supplierId: z.string().uuid().nullable(),
  number: z.string().trim().max(100).nullable(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
  deliveryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).nullable(),
  amounts: z.object({ goods: money, vat: money, transport: money, other: money, total: money }).strict(),
  supplierRead: z.object({ name: z.string().max(200).nullable(), vat: z.string().max(20).nullable(), email: z.string().max(200).nullable(), phone: z.string().max(50).nullable() }).strict().nullable(),
  coverage: z.enum(['complete', 'partial']),
  /** L'ordine a cui il DDT risponde (confronto con l'ordine anche dopo, come nella 094). */
  orderId: z.string().uuid().nullable().optional(),
  lines: z.array(lineSchema).min(1).max(200),
}).strict();
export type PracticeDocumentInput = z.infer<typeof practiceDocumentSchema>;
export type PracticeDocumentLine = z.infer<typeof lineSchema>;

/**
 * Archivia il DDT della pratica: lo stesso file (impronta) è sempre lo stesso documento, anche senza
 * fornitore. Ritorna il documento e se il file è salvato. Righe scritte una volta sola.
 */
export async function archivePracticeDocument(raw: unknown, file: File): Promise<{ documentId: string; fileStored: boolean; reused: boolean }> {
  const orgId = await requireOrgId();
  const input = practiceDocumentSchema.parse(raw);
  const supabase = await createClient<GeneratedDatabase>();
  const sha = await sha256OfFile(file);
  const { data: same, error: sameErr } = await supabase.from('commercial_documents')
    .select('id, storage_path').eq('organization_id', orgId).eq('content_sha256', sha).limit(1);
  if (sameErr) throw mapSupabaseError(sameErr);
  let documentId = same?.[0]?.id ?? null;
  let stored = !!same?.[0]?.storage_path;
  const reused = documentId !== null;
  if (!documentId) {
    const storagePath = await uploadCommercialDocument(file, orgId, 'delivery_note');
    const { data, error } = await supabase.from('commercial_documents').insert({
      organization_id: orgId, supplier_id: input.supplierId, document_type: 'delivery_note',
      document_number: input.number, document_date: input.date, delivery_date: input.deliveryDate,
      goods_amount: input.amounts.goods, tax_amount: input.amounts.vat, transport_amount: input.amounts.transport,
      other_amount: input.amounts.other, total_amount: input.amounts.total, supplier_read: input.supplierRead,
      uploaded_by_org_id: orgId, storage_path: storagePath, content_sha256: sha, reading_coverage: input.coverage,
      purchase_order_id: input.orderId ?? null,
      notes: 'Pratica del DDT aperta da una foto in chat.',
    }).select('id').single();
    if (error) {
      // Due aperture simultanee dello stesso file: l'indice unico ne lascia passare una.
      const { data: again } = await supabase.from('commercial_documents').select('id, storage_path').eq('organization_id', orgId).eq('content_sha256', sha).limit(1);
      if (!again?.[0]) throw mapSupabaseError(error);
      documentId = again[0].id; stored = !!again[0].storage_path;
    } else {
      documentId = data.id; stored = true;
    }
  }
  const { count, error: countErr } = await supabase.from('document_line_items').select('id', { count: 'exact', head: true }).eq('document_id', documentId);
  if (countErr) throw mapSupabaseError(countErr);
  if ((count ?? 0) === 0) {
    const at = lineTimestamps(input.lines.length);
    const { error } = await supabase.from('document_line_items').insert(input.lines.map((l, i) => ({
      document_id: documentId!, created_at: at[i], position: l.position, code: l.code, description: l.description,
      lots_read: l.lotsRead, expiry_read: l.expiryRead, expiry_unreadable: l.expiryUnreadable,
      quantity: l.quantity, unit: l.unit, doc_quantity: l.docQuantity, doc_unit: l.docUnit,
      list_price: l.listPrice, price_unit: l.priceUnit, discount: l.discount, line_total: l.lineNet,
      unit_price: l.normalized, normalized_price: l.normalized, normalized_unit: l.normalizedUnit,
      price_status: l.priceStatus, source: 'document_read' as const, vat_rate: l.vatRate ?? null,
    })));
    if (error && error.code !== '23505') throw mapSupabaseError(error);
  }
  return { documentId: documentId!, fileStored: stored, reused };
}

/**
 * Dopo la conferma della confezione (1 CFZ = 180 pz) il prezzo per unità di magazzino diventa
 * calcolabile: netto ÷ (quantità del DOCUMENTO × confezione). Passo accessorio, fuori dal carico.
 */
export async function setNormalizedPrice(documentId: string, position: number, normalized: number | null, normalizedUnit: string | null, quantity: number | null, unitValue: string | null): Promise<void> {
  await requireOrgId();
  const supabase = await createClient<GeneratedDatabase>();
  const { error } = await supabase.from('document_line_items')
    .update({ normalized_price: normalized, unit_price: normalized, normalized_unit: normalizedUnit as never, quantity, unit: unitValue as never })
    .eq('document_id', documentId).eq('position', position);
  if (error) throw mapSupabaseError(error);
}

export interface PracticeDocumentView {
  id: string; supplierId: string | null; number: string | null; date: string; deliveryDate: string | null;
  storagePath: string | null;
  /** Lettura parziale (foto tagliata): il ricevimento non risulta mai completo. */
  coverage: 'complete' | 'partial';
  amounts: { goods: number | null; vat: number | null; transport: number | null; other: number | null; total: number | null };
  supplierRead: { name: string | null; vat: string | null; email: string | null; phone: string | null } | null;
  lines: (PracticeDocumentLine & { id: string; receiptLineId: string | null })[];
}

export async function getPracticeDocument(documentId: string): Promise<PracticeDocumentView> {
  const orgId = await requireOrgId();
  const supabase = await createClient<GeneratedDatabase>();
  const { data: d, error } = await supabase.from('commercial_documents')
    .select('id, organization_id, supplier_id, document_number, document_date, delivery_date, storage_path, goods_amount, tax_amount, transport_amount, other_amount, total_amount, supplier_read, reading_coverage')
    .eq('id', documentId).single();
  if (error) throw mapSupabaseError(error);
  if (d.organization_id !== orgId) throw new BusinessRuleError('Documento non trovato.');
  const { data: rows, error: linesErr } = await supabase.from('document_line_items')
    .select('id, position, code, description, quantity, unit, doc_quantity, doc_unit, list_price, price_unit, discount, line_total, normalized_price, normalized_unit, price_status, receipt_line_id, lots_read, expiry_read, expiry_unreadable')
    .eq('document_id', documentId).order('position', { nullsFirst: false }).order('created_at');
  if (linesErr) throw mapSupabaseError(linesErr);
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return {
    id: d.id, supplierId: d.supplier_id, number: d.document_number, date: d.document_date, deliveryDate: d.delivery_date, storagePath: d.storage_path, coverage: d.reading_coverage === 'partial' ? 'partial' : 'complete',
    amounts: { goods: n(d.goods_amount), vat: n(d.tax_amount), transport: n(d.transport_amount), other: n(d.other_amount), total: n(d.total_amount) },
    supplierRead: (d.supplier_read as PracticeDocumentView['supplierRead']) ?? null,
    lines: (rows ?? []).map((r) => ({
      id: r.id, receiptLineId: r.receipt_line_id, position: r.position ?? 0, code: r.code, description: r.description,
      lotsRead: (r.lots_read as PracticeDocumentLine['lotsRead']) ?? null, expiryRead: r.expiry_read, expiryUnreadable: r.expiry_unreadable,
      docQuantity: n(r.doc_quantity), docUnit: r.doc_unit, quantity: n(r.quantity), unit: r.unit,
      listPrice: n(r.list_price), priceUnit: r.price_unit, discount: r.discount, lineNet: n(r.line_total),
      normalized: n(r.normalized_price), normalizedUnit: r.normalized_unit, priceStatus: (r.price_status ?? 'unknown') as PracticeDocumentLine['priceStatus'],
    })),
  };
}
