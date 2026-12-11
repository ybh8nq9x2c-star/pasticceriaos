// =============================================================================
// modules/documents/einvoice.ts — importazione di una fattura elettronica (XML o .p7m).
//
// Il file è la fonte: righe, prezzi, aliquote e riepilogo IVA entrano COME SCRITTI
// (modules/fiscal/fatturapa.ts), niente lettura da foto e niente ricalcolo.
// Garanzie:
//   • la fattura dev'essere intestata a questa attività (partita IVA o codice
//     fiscale del profilo fiscale): altrimenti si rifiuta. Senza partita IVA nel
//     profilo non si importa: prima si indica in Impostazioni → Dati fiscali;
//   • lo stesso file non entra due volte (impronta del contenuto); se in archivio
//     c'è già la stessa fattura (fornitore, numero, data) registrata a mano o da
//     foto, l'XML entra come sua CORREZIONE: nel riepilogo IVA conta solo l'XML;
//   • autofatture/integrazioni (TD16…TD29) e valute diverse dall'euro non si
//     importano;
//   • il file XML non viene archiviato nello storage (i caricamenti accettano solo
//     PDF e immagini): l'originale resta nel cassetto fiscale. Si conserva
//     l'impronta, e tutti i dati letti.
// La firma di un .p7m NON viene verificata: lo dice l'esito.
// =============================================================================

import { createClient } from '@/lib/supabase/server';
import type { Database as GeneratedDatabase, Json } from '@/lib/database.generated';
import type { DocumentType, UnitOfMeasure } from '@/lib/database.types';
import { AuthError, BusinessRuleError, mapSupabaseError } from '@/lib/errors';
import { sha256OfFile } from '@/lib/file-hash';
import { getFiscalProfile, requireSession } from '@/modules/identity/service';
import {
  CREDIT_NOTE_TYPES, EINVOICE_TYPE_LABELS, EInvoiceError, SELF_INVOICE_TYPES, readEInvoice,
  type EInvoiceBody, type EInvoiceFile, type EInvoiceLine,
} from '@/modules/fiscal/fatturapa';
import { checkDocumentVat, vatCheckHeadline, vatIssueText, type VatCheck } from '@/modules/fiscal/document-vat';
import { normalizeVatRate } from '@/modules/fiscal/vat';
import { lineTimestamps } from './line-order';
import { normalizeName } from './matching';
import * as repo from './repository';

export const MAX_EINVOICE_BYTES = 5 * 1024 * 1024;

const UNIT_MAP: Record<string, UnitOfMeasure> = {
  kg: 'kg', kgm: 'kg', chilogrammi: 'kg', g: 'g', gr: 'g', grm: 'g', l: 'l', lt: 'l', ltr: 'l', litri: 'l', ml: 'ml',
  pz: 'pz', pezzi: 'pz', nr: 'pz', n: 'pz', 'n.': 'pz', num: 'pz', pce: 'pz', cad: 'pz',
};
/** Unità del gestionale per l'unità scritta in fattura; ciò che non è peso/volume/pezzi resta «pz» con l'unità originale accanto. */
export function unitOfInvoice(unitSaid: string | null): UnitOfMeasure {
  return UNIT_MAP[(unitSaid ?? '').trim().toLowerCase()] ?? 'pz';
}

export interface EInvoicePreviewBody {
  index: number;
  docType: string;
  docTypeLabel: string;
  documentType: DocumentType;
  number: string;
  date: string;
  total: number | null;
  linesCount: number;
  summary: { vatRate: number; vatNature: string | null; taxable: number; tax: number }[];
  vatHeadline: string;
  vatStatus: VatCheck['status'];
  vatIssues: string[];
  /** Già in archivio: lo stesso file, o la stessa fattura registrata in altro modo. */
  twin: 'same_file' | 'same_identity' | null;
  /** null = si può importare; altrimenti il motivo per cui questa fattura resta fuori. */
  blocked: string | null;
}

export interface EInvoicePreview {
  fileName: string;
  signed: boolean;
  supplier: { name: string | null; vatNumber: string | null };
  /** Fornitore già in anagrafica con questa partita IVA (o con lo stesso nome). */
  supplierMatch: { id: string; name: string; by: 'vat' | 'name' } | null;
  bodies: EInvoicePreviewBody[];
}

async function writerOrg(): Promise<string> {
  const session = await requireSession();
  if (session.role === 'viewer') throw new AuthError('Non hai i permessi per importare una fattura.');
  return session.organizationId;
}

async function readFile(file: File): Promise<{ parsed: EInvoiceFile; sha: string }> {
  if (!file || file.size === 0) throw new BusinessRuleError('Scegli il file XML della fattura.');
  if (file.size > MAX_EINVOICE_BYTES) throw new BusinessRuleError('Il file è troppo grande per essere una fattura elettronica (massimo 5 MB).');
  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    return { parsed: readEInvoice(bytes, file.name), sha: await sha256OfFile(file) };
  } catch (err) {
    if (err instanceof EInvoiceError) throw new BusinessRuleError(err.message);
    throw err;
  }
}

/** La fattura è intestata a questa attività? Lancia con il motivo se non lo è (o non si può dire). */
async function assertAddressedToUs(parsed: EInvoiceFile): Promise<void> {
  const profile = await getFiscalProfile();
  const ours = (profile.vatNumber ?? '').replace(/\D/g, '');
  if (ours === '') {
    throw new BusinessRuleError('Per importare una fattura devo sapere che è intestata a te: indica la tua partita IVA in Impostazioni → Dati fiscali.');
  }
  const theirs = [parsed.customer.vatNumber, parsed.customer.fiscalCode].map((v) => (v ?? '').replace(/\s/g, '').toUpperCase());
  if (!theirs.includes(ours)) {
    const who = parsed.customer.name ?? 'un altro soggetto';
    const id = parsed.customer.vatNumber ?? parsed.customer.fiscalCode ?? 'non indicata';
    throw new BusinessRuleError(`Questa fattura è intestata a ${who} (partita IVA ${id}), non alla tua attività (${ours}). Non la importo.`);
  }
}

const documentTypeOf = (docType: string): DocumentType => (CREDIT_NOTE_TYPES.includes(docType) ? 'credit_note' : 'invoice');
const bodySha = (sha: string, index: number) => (index === 0 ? sha : `${sha}#${index}`);

function blockedReason(b: EInvoiceBody): string | null {
  if (SELF_INVOICE_TYPES.includes(b.docType)) return `È un documento di tipo ${b.docType} (autofattura o integrazione): non è un acquisto da registrare qui.`;
  if (b.currency !== 'EUR') return `È in ${b.currency}: si importano solo fatture in euro.`;
  return null;
}

function vatCheckOf(b: EInvoiceBody): VatCheck {
  return checkDocumentVat({ lines: b.lines, summary: b.summary, totalCents: b.totalCents, documentRoundingCents: b.roundingCents });
}

async function findSupplier(orgId: string, parsed: EInvoiceFile): Promise<EInvoicePreview['supplierMatch']> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase.from('suppliers').select('id, name, vat_number').eq('organization_id', orgId).eq('is_active', true);
  if (error) throw mapSupabaseError(error);
  const vat = parsed.supplier.vatCountry === 'IT' || parsed.supplier.vatCountry === null ? parsed.supplier.vatNumber : null;
  const byVat = vat ? (data ?? []).filter((s) => s.vat_number === vat) : [];
  if (byVat.length === 1) return { id: byVat[0].id, name: byVat[0].name, by: 'vat' };
  const name = normalizeName(parsed.supplier.name);
  const byName = name ? (data ?? []).filter((s) => normalizeName(s.name) === name) : [];
  return byName.length === 1 ? { id: byName[0].id, name: byName[0].name, by: 'name' } : null;
}

/** Legge il file e dice che cosa contiene e che cosa succederebbe importandolo. Non scrive nulla. */
export async function previewEInvoice(file: File): Promise<EInvoicePreview> {
  const orgId = await writerOrg();
  const { parsed, sha } = await readFile(file);
  await assertAddressedToUs(parsed);
  const supplierMatch = await findSupplier(orgId, parsed);
  const bodies: EInvoicePreviewBody[] = [];
  for (const [index, b] of parsed.bodies.entries()) {
    const documentType = documentTypeOf(b.docType);
    const twins = await repo.findTwins(orgId, { sha: bodySha(sha, index), supplierId: supplierMatch?.id ?? null, documentType, number: b.number, date: b.date });
    const check = vatCheckOf(b);
    bodies.push({
      index, docType: b.docType, docTypeLabel: EINVOICE_TYPE_LABELS[b.docType] ?? `Documento ${b.docType}`, documentType,
      number: b.number, date: b.date, total: b.totalCents === null ? null : b.totalCents / 100, linesCount: b.lines.length,
      summary: b.summary.map((s) => ({ vatRate: s.vatRate, vatNature: s.vatNature, taxable: s.taxableCents / 100, tax: s.taxCents / 100 })),
      vatHeadline: vatCheckHeadline(check), vatStatus: check.status, vatIssues: check.issues.map(vatIssueText),
      twin: twins.some((t) => t.relation === 'same_file') ? 'same_file' : twins.some((t) => t.relation === 'same_identity') ? 'same_identity' : null,
      blocked: blockedReason(b),
    });
  }
  return { fileName: file.name, signed: parsed.signed, supplier: { name: parsed.supplier.name, vatNumber: parsed.supplier.vatNumber }, supplierMatch, bodies };
}

export interface EInvoiceImportOutcome {
  documents: {
    documentId: string; number: string; documentType: DocumentType;
    /** imported = nuovo · already = lo stesso file era già in archivio · correction = sostituisce una registrazione precedente. */
    result: 'imported' | 'already' | 'correction';
    vatStatus: VatCheck['status'];
  }[];
  skipped: { number: string; reason: string }[];
  supplierVatSaved: boolean;
  ingredientRatesSet: number;
  signed: boolean;
}

function lineRow(l: EInvoiceLine, ingredientId: string | null) {
  const quantity = l.quantity !== null && l.quantity > 0 ? l.quantity : 1;
  const total = l.totalCents / 100;
  // Prezzo unitario NETTO di sconti: importo di riga ÷ quantità. Solo per righe positive con quantità scritta.
  const netUnit = l.quantity !== null && l.quantity > 0 && l.totalCents >= 0 ? Math.round((total / l.quantity) * 10000) / 10000 : null;
  return {
    position: l.number, code: l.code, description: (l.description || 'Riga senza descrizione').slice(0, 300),
    quantity, unit: unitOfInvoice(l.unitSaid),
    doc_quantity: l.quantity, doc_unit: l.unitSaid,
    list_price: l.unitPrice >= 0 ? l.unitPrice : null, discount: l.hasDiscount ? 'sconto di riga' : null,
    unit_price: netUnit, line_total: total,
    vat_rate: l.vatRate, vat_nature: l.vatRate === 0 ? l.vatNature : null,
    ingredient_product_id: ingredientId,
    price_status: 'document_only' as const, source: 'document_read' as const,
  };
}

/**
 * Importa tutte le fatture del file per il fornitore indicato. Una fattura già
 * presente (stesso file) non si riscrive; una fattura bloccata resta fuori con il motivo.
 */
export async function importEInvoice(file: File, supplierId: string): Promise<EInvoiceImportOutcome> {
  const orgId = await writerOrg();
  const { parsed, sha } = await readFile(file);
  await assertAddressedToUs(parsed);
  const supabase = await createClient<GeneratedDatabase>();

  const { data: supplier, error: supplierErr } = await supabase.from('suppliers').select('id, name, vat_number, organization_id').eq('id', supplierId).maybeSingle();
  if (supplierErr) throw mapSupabaseError(supplierErr);
  if (!supplier || supplier.organization_id !== orgId) throw new BusinessRuleError('Fornitore non trovato.');
  const invoiceVat = parsed.supplier.vatCountry === 'IT' && /^\d{11}$/.test(parsed.supplier.vatNumber ?? '') ? parsed.supplier.vatNumber : null;
  if (supplier.vat_number && invoiceVat && supplier.vat_number !== invoiceVat) {
    throw new BusinessRuleError(`La fattura è di ${parsed.supplier.name ?? 'un altro fornitore'} (partita IVA ${invoiceVat}), ma ${supplier.name} ha la partita IVA ${supplier.vat_number}. Scegli il fornitore giusto.`);
  }

  const { data: ingredients, error: ingErr } = await supabase.from('ingredient_products').select('id, name, vat_rate').eq('organization_id', orgId).eq('is_active', true);
  if (ingErr) throw mapSupabaseError(ingErr);
  const byName = new Map<string, { id: string; vat_rate: number | null }[]>();
  for (const i of ingredients ?? []) byName.set(normalizeName(i.name), [...(byName.get(normalizeName(i.name)) ?? []), i]);
  const ingredientOf = (description: string) => { const hit = byName.get(normalizeName(description)); return hit?.length === 1 ? hit[0] : null; };

  const outcome: EInvoiceImportOutcome = { documents: [], skipped: [], supplierVatSaved: false, ingredientRatesSet: 0, signed: parsed.signed };
  const ratesToSet = new Map<string, number>();

  for (const [index, b] of parsed.bodies.entries()) {
    const blocked = blockedReason(b);
    if (blocked) { outcome.skipped.push({ number: b.number, reason: blocked }); continue; }
    const documentType = documentTypeOf(b.docType);
    const check = vatCheckOf(b);
    const twins = await repo.findTwins(orgId, { sha: bodySha(sha, index), supplierId, documentType, number: b.number, date: b.date });
    const sameFile = twins.find((t) => t.relation === 'same_file');
    if (sameFile) { outcome.documents.push({ documentId: sameFile.id, number: b.number, documentType, result: 'already', vatStatus: check.status }); continue; }
    const earlier = twins.find((t) => t.relation === 'same_identity') ?? null;

    const taxable = b.summary.reduce((s, r) => s + r.taxableCents, 0) / 100;
    const tax = b.summary.reduce((s, r) => s + r.taxCents, 0) / 100;
    const { data: doc, error } = await supabase.from('commercial_documents').insert({
      organization_id: orgId, supplier_id: supplierId, document_type: documentType,
      document_number: b.number, document_date: b.date, due_date: b.dueDate,
      subtotal_amount: Math.abs(taxable), tax_amount: Math.abs(tax), total_amount: b.totalCents === null ? null : Math.abs(b.totalCents) / 100,
      uploaded_by_org_id: orgId, content_sha256: bodySha(sha, index), reading_coverage: 'complete',
      twin_document_id: earlier?.id ?? null, twin_relation: earlier ? 'correction' : null,
      notes: `Importata dalla fattura elettronica ${file.name}${parsed.signed ? ' (firmata: contenuto estratto, firma non verificata)' : ''}.${b.causale ? ` Causale: ${b.causale.slice(0, 300)}` : ''}`,
      vat_check: { status: check.status, issues: check.issues, summaryFrom: check.summaryFrom } as unknown as Json,
      einvoice: {
        docType: b.docType, format: parsed.format, fileName: file.name, signed: parsed.signed,
        supplier: parsed.supplier, stampDutyCents: b.stampDutyCents, roundingCents: b.roundingCents,
        withholdingCents: b.withholdingCents, ddt: b.ddt,
      } as unknown as Json,
    }).select('id').single();
    if (error) {
      // Due importazioni simultanee dello stesso file: l'indice unico ne lascia passare una.
      const again = (await repo.findTwins(orgId, { sha: bodySha(sha, index), supplierId: null, documentType, number: null, date: null }))[0];
      if (again) { outcome.documents.push({ documentId: again.id, number: b.number, documentType, result: 'already', vatStatus: check.status }); continue; }
      throw mapSupabaseError(error);
    }

    const at = lineTimestamps(b.lines.length);
    const rows = b.lines.map((l, i) => {
      const ingredient = l.kind === null && l.totalCents >= 0 ? ingredientOf(l.description) : null;
      const rate = normalizeVatRate(l.vatRate);
      if (ingredient && ingredient.vat_rate === null && rate !== null) ratesToSet.set(ingredient.id, rate);
      return { document_id: doc.id, created_at: at[i], ...lineRow(l, ingredient?.id ?? null) };
    });
    const { error: linesErr } = await supabase.from('document_line_items').insert(rows);
    if (linesErr) throw mapSupabaseError(linesErr);
    const { error: sumErr } = await supabase.from('document_vat_summary').insert(b.summary.map((s) => ({
      document_id: doc.id, vat_rate: s.vatRate, vat_nature: s.vatRate === 0 ? s.vatNature : null,
      taxable_amount: s.taxableCents / 100, tax_amount: s.taxCents / 100, exigibility: s.exigibility, source: 'xml' as const,
    })));
    if (sumErr) throw mapSupabaseError(sumErr);
    outcome.documents.push({ documentId: doc.id, number: b.number, documentType, result: earlier ? 'correction' : 'imported', vatStatus: check.status });
  }

  const wrote = outcome.documents.some((d) => d.result !== 'already');
  if (wrote && !supplier.vat_number && invoiceVat) {
    const { error } = await supabase.from('suppliers').update({ vat_number: invoiceVat }).eq('id', supplierId);
    if (!error) outcome.supplierVatSaved = true;
  }
  if (wrote) {
    // L'aliquota d'acquisto dell'ingrediente, se non c'era, è quella scritta in fattura (un dato letto, non presunto).
    for (const [id, rate] of ratesToSet) {
      const { error } = await supabase.from('ingredient_products').update({ vat_rate: rate }).eq('id', id).is('vat_rate', null);
      if (!error) outcome.ingredientRatesSet++;
    }
  }
  return outcome;
}
