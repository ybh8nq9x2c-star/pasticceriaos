import { estimateInvoiceVat, type InvoiceVatEstimate } from '@/modules/fiscal/estimate';
import { fromCents, toCents } from '@/modules/fiscal/vat';
import type { CommercialDocument, DocumentLine, DocumentVatSummaryRow } from './types';

type AmountSource = Pick<CommercialDocument, 'documentType' | 'fromEInvoice' | 'totalAmount' | 'readingDetail' | 'readingCoverage'> & {
  vatSummary: readonly Pick<DocumentVatSummaryRow, 'taxable' | 'tax'>[];
  lines: readonly (Pick<DocumentLine, 'description' | 'quantity' | 'unit' | 'lineTotal' | 'vatRate'> & { source: string })[];
};

/** Un solo criterio per scheda, elenco e conferma in chat. Una lettura interrotta
 * tra testata e righe non basta. Gli abbinamenti possono riordinare le righe,
 * e lo stesso articolo può comparire più volte sul foglio. */
export function invoiceEstimate(doc: AmountSource): InvoiceVatEstimate | null {
  const detail = doc.readingDetail;
  if (doc.documentType !== 'invoice' || doc.fromEInvoice || doc.vatSummary.length ||
      doc.readingCoverage !== 'complete' || !detail?.estimateAllowed || detail.lines.length !== doc.lines.length) return null;
  const estimate = estimateInvoiceVat(detail.lines);
  if (!estimate || (doc.totalAmount !== null && toCents(doc.totalAmount) !== toCents(estimate.total))) return null;

  const available = [...doc.lines];
  for (const printed of detail.lines) {
    const i = available.findIndex(l =>
      l.source === 'document_read' && l.description === printed.description &&
      l.quantity === printed.quantity && l.unit === printed.unit &&
      (l.vatRate === null || l.vatRate === printed.vatRate) &&
      (l.lineTotal === null || l.lineTotal === printed.printed?.amount));
    if (i < 0) return null;
    available.splice(i, 1);
  }
  return estimate;
}

export type DisplayAmount = { value: number; source: 'declared' | 'summary' | 'estimated' };

/** La somma del riepilogo è distinta dal totale dichiarato (spese e arrotondamenti).
 * La stima resta soltanto a video e non sostituisce mai un dato salvato. */
export function displayAmount(doc: AmountSource): DisplayAmount | null {
  if (doc.totalAmount !== null) return { value: doc.totalAmount, source: 'declared' };
  if (doc.documentType !== 'invoice' || doc.fromEInvoice) return null;
  if (doc.vatSummary.length) {
    const cents = doc.vatSummary.reduce((sum, r) => sum + toCents(r.taxable) + toCents(r.tax), 0);
    return Number.isSafeInteger(cents) ? { value: fromCents(cents), source: 'summary' } : null;
  }
  const estimate = invoiceEstimate(doc);
  return estimate ? { value: estimate.total, source: 'estimated' } : null;
}
