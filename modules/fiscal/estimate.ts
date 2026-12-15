// Calcolo indicativo a partire dagli importi stampati delle righe di fattura.
// Non sostituisce il riepilogo del fornitore e non viene registrato come tale.
import { summaryFromLines, type VatLine } from './document-vat';
import { fromCents, normalizeVatRate, toCents } from './vat';

export interface InvoiceEstimateLine {
  vatRate?: number | null;
  vatSource?: 'explicit' | 'code' | 'ambiguous';
  printed?: { amount: number } | null;
  doubt?: string | null;
  uncertain?: boolean;
  check?: unknown;
  arithmetic?: unknown;
}

export interface InvoiceVatEstimate {
  rows: { vatRate: number; taxable: number; tax: number }[];
  taxable: number;
  tax: number;
  total: number;
}

/**
 * Tutte le righe devono avere importo verificato e aliquota leggibile.
 * Una confezione da convertire in magazzino non cambia l'importo documentato.
 * Il chiamante verifica che il documento sia completo e la lettura non tagliata.
 */
export function estimateInvoiceVat(lines: readonly InvoiceEstimateLine[]): InvoiceVatEstimate | null {
  if (!lines.length) return null;
  const items: VatLine[] = [];
  let taxableCents = 0;
  for (const line of lines) {
    if (line.uncertain || line.check || line.arithmetic || line.vatSource === 'ambiguous'
      || (line.doubt && line.doubt !== 'unit')) return null;
    const rate = normalizeVatRate(line.vatRate);
    const amount = line.printed?.amount;
    if (rate === null || typeof amount !== 'number' || !(amount > 0)) return null;
    const totalCents = toCents(amount);
    if (!Number.isSafeInteger(totalCents) || fromCents(totalCents) !== amount) return null;
    taxableCents += totalCents;
    // Anche il prodotto imponibile × aliquota deve rimanere un intero esatto.
    if (!Number.isSafeInteger(taxableCents * 100)) return null;
    items.push({ vatRate: rate, vatNature: null, totalCents });
  }
  const summary = summaryFromLines(items);
  const taxCents = summary.reduce((total, row) => total + row.taxCents, 0);
  return {
    rows: summary.map(row => ({ vatRate: row.vatRate, taxable: fromCents(row.taxableCents), tax: fromCents(row.taxCents) })),
    taxable: fromCents(taxableCents),
    tax: fromCents(taxCents),
    total: fromCents(taxableCents + taxCents),
  };
}
