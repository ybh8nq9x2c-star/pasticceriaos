import { z } from 'zod';
import { displayAmount, invoiceEstimate } from '@/modules/documents/amounts';
import { matchProgress } from '@/modules/documents/matching';
import { getDocument, getDocumentLinks, listDocuments } from '@/modules/documents/service';
import type { CommercialDocument } from '@/modules/documents/types';
import { confirmInvoiceVat, invoiceVatProposal, type InvoiceVatProposal } from '@/modules/documents/vat';
import { READERS, WRITERS, blocked, type ReadAction, type ReadAnswer, type WriteAction } from '../contract';
import { fold } from '../language';
import { siteLink } from '../site-link';

// Un numero di fattura può ripetersi per fornitore e anno. Il pulsante
// seleziona un solo documento. Importi e aliquote non arrivano mai dal testo.
const invoiceRef = z.union([
  z.object({ documentId: z.string().uuid() }).strict(),
  z.object({ number: z.string().trim().min(1).max(100), offset: z.number().int().nonnegative().optional() }).strict(),
]);
type InvoiceRef = z.infer<typeof invoiceRef>;
const eur = (v: number) => v.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
function title(doc: CommercialDocument) {
  return `Fattura ${doc.documentNumber ?? 'senza numero'} · ${doc.supplierName ?? 'fornitore da verificare'} · ${doc.documentDate.split('-').reverse().join('/')}`;
}
function link(id: string) {
  const url = siteLink('/documents/' + id);
  return url ? [url] : ['Apri Magazzino › Documenti nell’app.'];
}

async function resolveInvoice(ref: InvoiceRef) {
  if ('documentId' in ref) {
    const doc = await getDocument(ref.documentId);
    return doc.documentType === 'invoice' ? { doc } : { missing: true };
  }
  const matches = (await listDocuments()).filter(d =>
    d.documentType === 'invoice' && fold(d.documentNumber ?? '') === fold(ref.number));
  if (!matches.length) return { missing: true };
  if (matches.length === 1 && !ref.offset) return { doc: await getDocument(matches[0].id) };
  const start = (ref.offset ?? 0) < matches.length ? (ref.offset ?? 0) : 0;
  const more = matches.length > start + 3;
  const page = matches.slice(start, start + (more ? 2 : 3));
  const options = page.map((d, i) => ({ label: 'Fattura ' + (start + i + 1), payload: { documentId: d.id } as InvoiceRef }));
  if (more) options.push({ label: 'Altre fatture', payload: { number: ref.number, offset: start + 2 } });
  return {
    question: [
      `Quale fattura ${ref.number} vuoi aprire?`,
      ...page.map((d, i) => `${start + i + 1}. ${d.supplierName ?? 'Fornitore da verificare'} · ${d.documentDate.split('-').reverse().join('/')} · ${d.linesCount} righe · ${d.id.slice(0, 6)}`),
    ].join('\n'), options,
  };
}

const missing = 'Non trovo questa fattura in Documenti. Controlla il numero, compresi eventuali prefissi.';
function reason(doc: CommercialDocument) {
  if (doc.fromEInvoice) return 'L’IVA proviene dalla fattura elettronica. Gli importi del file restano invariati.';
  if (doc.vatSummary.length) return 'Il riepilogo IVA è già presente. Puoi controllarlo in Documenti.';
  return 'I dati letti non bastano per confermare l’IVA. Controlla gli importi in Documenti.';
}

export const invoiceSteps: ReadAction<InvoiceRef> = {
  id: 'documents.invoice_steps', kind: 'read', domain: 'documenti', roles: READERS,
  schema: invoiceRef, service: 'documents.getDocument',
  effects: 'Mostra la fattura già salvata. Ogni passo successivo richiede una conferma distinta.',
  async answer(ref, _ctx, role) {
    const result = await resolveInvoice(ref);
    if (result.options) return {
      lines: [result.question], offers: result.options.map(o => ({ ...o, actionId: 'documents.invoice_steps' })),
    };
    if (!result.doc) return [missing];
    const doc = result.doc;
    const estimate = invoiceEstimate(doc);
    const total = displayAmount(doc);
    const photographed = doc.readingDetail && !doc.fromEInvoice;
    const incomplete = photographed && (!doc.storagePath || !doc.supplierId || doc.readingDetail?.lines.length !== doc.lines.length);
    const receipt = photographed
      ? (await getDocumentLinks(doc.id)).receipts.find(r => r.status !== 'cancelled')
      : undefined;
    const receiptUrl = receipt && siteLink('/receipts/' + receipt.id);
    const requiresReview = photographed && (doc.readingCoverage !== 'complete' || !doc.documentNumber?.trim());
    const offers: ReadAnswer['offers'] = [];
    if (role !== 'viewer') {
      if (estimate) offers.push({ label: 'Verifica IVA', actionId: 'documents.confirm_vat', payload: { documentId: doc.id } });
      if (photographed && !incomplete && !receipt) {
        if (doc.lines.some(l => !l.ingredientProductId)) {
          offers.push({ label: 'Collega ingredienti', actionId: 'catalog.add_from_document', payload: { invoiceId: doc.id } });
        }
        if (!requiresReview && !doc.readingDetail?.deliveryNoteNumber) offers.push({ label: 'Ricevi merce', actionId: 'receipts.receive_document', payload: { invoiceId: doc.id } });
      }
    }
    return {
      lines: [
        title(doc),
        `${doc.lines.length === 1 ? '1 riga' : doc.lines.length + ' righe'} · ${total ? (total.source === 'estimated' ? 'Totale stimato ' : 'Totale ') + eur(total.value) : 'Totale da verificare'}`,
        ...(doc.purchaseOrderId ? ['Ordine · ' + matchProgress(doc.lines)] : []),
        estimate ? `IVA stimata ${eur(estimate.tax)} da verificare sul documento.` : reason(doc),
        ...(receipt ? ['Questa fattura ha già un ricevimento.', receiptUrl ?? 'Aprilo in Magazzino › Ricevimenti.'] : []),
        ...(!receipt && (incomplete || requiresReview)
          ? ['Per ricevere la merce, verifica il numero, il fornitore, il file e la completezza delle righe in Documenti.'] : []),
        ...(doc.readingDetail?.deliveryNoteNumber
          ? [`La fattura richiama il DDT ${doc.readingDetail.deliveryNoteNumber}. Verifica la consegna in Ricevimenti per evitare un doppio carico.`] : []),
        ...link(doc.id),
        ...(offers.length ? ['Ogni operazione richiede una conferma separata.'] : []),
      ], offers,
    };
  },
};

export const confirmVat: WriteAction<InvoiceRef, InvoiceVatProposal> = {
  id: 'documents.confirm_vat', kind: 'write', domain: 'documenti', roles: WRITERS,
  schema: invoiceRef, service: 'documents.confirmInvoiceVat',
  effects: 'Registra il riepilogo IVA verificato dall’operatore. Lascia invariati prezzi, scorte e collegamenti.',
  async preview(ref) {
    const result = await resolveInvoice(ref);
    if (result.options) return { kind: 'choose', question: result.question, options: result.options };
    if (!result.doc) return blocked(missing);
    const doc = result.doc;
    const resolved = invoiceVatProposal(doc);
    if (!resolved) return blocked([reason(doc), ...link(doc.id)].join('\n'));
    const { estimate } = resolved;
    return {
      kind: 'ready', title: title(doc), confirmLabel: 'Ho verificato l’IVA', resolved,
      state: { supplier: doc.supplierName },
      lines: [
        'Stima dagli importi stampati sulle righe.',
        ...(doc.readingDetail?.lines.some(l => l.vatSource === 'code')
          ? ['Le aliquote ricavate dalla colonna C.I. sono indicative.'] : []),
        ...estimate.rows.map(r => `${r.vatRate}% · imponibile ${eur(r.taxable)} · IVA ${eur(r.tax)}`),
        `Imponibile ${eur(estimate.taxable)} · IVA ${eur(estimate.tax)} · totale ${eur(estimate.total)}`,
        ...link(doc.id),
        'Confronta le cifre con il riepilogo del fornitore. Conferma solo se coincidono.',
        'Salverò il riepilogo IVA per il calcolo mensile. Prezzi e scorte restano invariati.',
      ],
    };
  },
  async apply(resolved) {
    const doc = await confirmInvoiceVat(resolved);
    return {
      lines: [title(doc), `Riepilogo IVA salvato · imposta ${eur(resolved.estimate.tax)}. Prezzi e scorte invariati.`],
      next: { actionId: 'documents.invoice_steps', payload: { documentId: doc.id } },
    };
  },
};
