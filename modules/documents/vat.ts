// =============================================================================
// modules/documents/vat.ts — quadratura IVA di un documento già salvato.
// Rilegge righe, riepilogo e totale dal database, li passa al controllo puro
// (modules/fiscal/document-vat.ts) e ne salva l'esito su `vat_check`.
// Vale per fatture e note di credito: un DDT non è un documento IVA.
// =============================================================================

import { createClient } from '@/lib/supabase/server';
import type { Database as GeneratedDatabase, Json } from '@/lib/database.generated';
import { z } from 'zod';
import { AuthError, BusinessRuleError, NotFoundError, mapSupabaseError } from '@/lib/errors';
import { requireSession } from '@/modules/identity/service';
import { checkDocumentVat, type StoredVatCheck, type VatCheck } from '@/modules/fiscal/document-vat';
import { VAT_RATES, toCents } from '@/modules/fiscal/vat';
import { invoiceEstimate } from './amounts';
import { getDocumentById } from './repository';
import type { CommercialDocument } from './types';

/** Il riepilogo visto dall'operatore e le sole colonne che ne determinano
 * l'identità e gli importi. La funzione SQL verifica lo stesso stato sotto lock. */
export function invoiceVatProposal(doc: CommercialDocument) {
  const estimate = invoiceEstimate(doc);
  if (!estimate || !doc.readingDetail) return null;
  const expected = {
    header: [doc.supplierId, doc.documentNumber, doc.documentDate, doc.totalAmount],
    reading: doc.readingDetail,
    lines: doc.lines.map(l => [l.id, l.description, l.quantity, l.unit, l.source, l.lineTotal, l.vatRate, l.vatNature]),
  };
  return { documentId: doc.id, estimate, expected };
}
export type InvoiceVatProposal = NonNullable<ReturnType<typeof invoiceVatProposal>>;

/** Una conferma da chat aggiunge il riepilogo solo se ancora assente.
 * La correzione di un riepilogo esistente è un'azione separata del sito. */
export async function confirmInvoiceVat({ documentId, expected, estimate }: InvoiceVatProposal) {
  const session = await requireSession();
  if (session.role === 'viewer') throw new AuthError('Non hai i permessi per confermare l’IVA.');
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase.rpc('confirm_invoice_vat', {
    p_document_id: z.string().uuid().parse(documentId), p_expected: expected, p_rows: estimate.rows,
  });
  if (error) throw mapSupabaseError(error);
  if (!data) throw new BusinessRuleError('La fattura è cambiata o è già stata corretta. Riaprila per controllare l’IVA.');
  const saved = await getDocumentById(documentId);
  if (saved.organizationId !== session.organizationId || saved.vatCheck?.status !== 'ok' ||
      saved.vatCheck.summaryFrom !== 'document' || saved.vatSummary.length !== estimate.rows.length ||
      !saved.vatSummary.every((r, i) => r.source === 'operator' && r.vatRate === estimate.rows[i].vatRate &&
        r.taxable === estimate.rows[i].taxable && r.tax === estimate.rows[i].tax)) {
    throw new BusinessRuleError('Non riesco a verificare il riepilogo IVA appena inviato. Controlla la fattura in Documenti.');
  }
  return saved;
}

/** Ricalcola e salva la quadratura IVA. Ritorna null se il documento non è una fattura o una nota di credito. */
export async function refreshVatCheck(documentId: string): Promise<VatCheck | null> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data: doc, error } = await supabase.from('commercial_documents')
    .select('id, document_type, total_amount, einvoice').eq('id', documentId).single();
  if (error) throw mapSupabaseError(error);
  if (doc.document_type !== 'invoice' && doc.document_type !== 'credit_note') return null;
  const [lines, summary] = await Promise.all([
    supabase.from('document_line_items').select('line_total, vat_rate, vat_nature').eq('document_id', documentId),
    supabase.from('document_vat_summary').select('vat_rate, vat_nature, taxable_amount, tax_amount').eq('document_id', documentId),
  ]);
  if (lines.error) throw mapSupabaseError(lines.error);
  if (summary.error) throw mapSupabaseError(summary.error);
  const rounding = (doc.einvoice as { roundingCents?: number } | null)?.roundingCents ?? 0;
  const check = checkDocumentVat({
    lines: (lines.data ?? []).map((l) => ({
      totalCents: l.line_total === null ? null : toCents(Number(l.line_total)),
      vatRate: l.vat_rate === null ? null : Number(l.vat_rate), vatNature: l.vat_nature,
    })),
    summary: (summary.data ?? []).map((s) => ({
      vatRate: Number(s.vat_rate), vatNature: s.vat_nature, taxableCents: toCents(Number(s.taxable_amount)), taxCents: toCents(Number(s.tax_amount)),
    })),
    totalCents: doc.total_amount === null ? null : toCents(Number(doc.total_amount)),
    documentRoundingCents: rounding,
  });
  const stored: StoredVatCheck = { status: check.status, issues: check.issues, summaryFrom: check.summaryFrom };
  const { error: saveErr } = await supabase.from('commercial_documents').update({ vat_check: stored as unknown as Json }).eq('id', documentId);
  if (saveErr) throw mapSupabaseError(saveErr);
  return check;
}

/**
 * Salva il riepilogo IVA LETTO da un documento (foto in chat) e ne rifà la quadratura.
 * Non tocca un riepilogo che viene da una fattura elettronica (quello è la fonte).
 * Il totale del documento si salva solo se manca.
 */
export async function saveReadVatSummary(
  documentId: string,
  rows: { vatRate: number; taxable: number; tax: number }[],
  totalAmount: number | null,
): Promise<VatCheck | null> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data: doc, error } = await supabase.from('commercial_documents')
    .select('id, document_type, total_amount, einvoice').eq('id', documentId).single();
  if (error) throw mapSupabaseError(error);
  if (doc.document_type !== 'invoice' && doc.document_type !== 'credit_note') return null;
  if (doc.einvoice === null && rows.length > 0) {
    const { error: delErr } = await supabase.from('document_vat_summary').delete().eq('document_id', documentId).neq('source', 'xml');
    if (delErr) throw mapSupabaseError(delErr);
    const { error: insErr } = await supabase.from('document_vat_summary').insert(rows.map((r) => ({
      document_id: documentId, vat_rate: r.vatRate, taxable_amount: r.taxable, tax_amount: r.tax, source: 'document_read' as const,
    })));
    if (insErr) throw mapSupabaseError(insErr);
    if (doc.total_amount === null && totalAmount !== null) {
      const { error: totErr } = await supabase.from('commercial_documents').update({ total_amount: totalAmount }).eq('id', documentId);
      if (totErr) throw mapSupabaseError(totErr);
    }
  }
  return refreshVatCheck(documentId);
}

const operatorRow = z.object({
  vatRate: z.coerce.number().refine((n) => (VAT_RATES as readonly number[]).includes(n), 'Aliquota IVA non valida: scegli 4, 5, 10 o 22%.'),
  taxable: z.string().trim().regex(/^-?\d{1,9}(?:[.,]\d{1,2})?$/u, 'Imponibile non valido: scrivi un importo, ad esempio 99,00.'),
  tax: z.string().trim().regex(/^-?\d{1,9}(?:[.,]\d{1,2})?$/u, 'Imposta non valida: scrivi un importo, ad esempio 9,90.'),
});
export const operatorVatSummarySchema = z.array(operatorRow).max(8)
  .refine((rows) => new Set(rows.map((r) => r.vatRate)).size === rows.length, 'Ogni aliquota va scritta una volta sola.');

/**
 * Riepilogo IVA scritto dall'operatore sul sito, guardando il documento: sostituisce quello letto da una
 * foto (o lo aggiunge se mancava) e rifà la quadratura. Elenco vuoto = il documento resta senza riepilogo.
 * Una fattura elettronica non si corregge a mano: i suoi dati sono quelli del file.
 */
export async function setOperatorVatSummary(documentId: string, input: unknown): Promise<VatCheck | null> {
  const session = await requireSession();
  if (session.role === 'viewer') throw new AuthError('Non hai i permessi per correggere l’IVA di un documento.');
  const rows = operatorVatSummarySchema.parse(input);
  const supabase = await createClient<GeneratedDatabase>();
  const { data: doc, error } = await supabase.from('commercial_documents')
    .select('id, organization_id, document_type, einvoice').eq('id', documentId).maybeSingle();
  if (error) throw mapSupabaseError(error);
  if (!doc || doc.organization_id !== session.organizationId) throw new NotFoundError('Documento');
  if (doc.document_type !== 'invoice' && doc.document_type !== 'credit_note') throw new BusinessRuleError('Il riepilogo IVA si indica solo su fatture e note di credito.');
  if (doc.einvoice !== null) throw new BusinessRuleError('Questa fattura viene dal file XML: i suoi importi IVA sono quelli del file e non si correggono a mano.');
  const euro = (v: string) => Number(v.replace(',', '.'));
  const { error: delErr } = await supabase.from('document_vat_summary').delete().eq('document_id', documentId);
  if (delErr) throw mapSupabaseError(delErr);
  if (rows.length > 0) {
    const { error: insErr } = await supabase.from('document_vat_summary').insert(rows.map((r) => ({
      document_id: documentId, vat_rate: r.vatRate, taxable_amount: euro(r.taxable), tax_amount: euro(r.tax), source: 'operator' as const,
    })));
    if (insErr) throw mapSupabaseError(insErr);
  }
  return refreshVatCheck(documentId);
}
