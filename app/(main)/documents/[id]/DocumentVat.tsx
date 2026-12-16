import type { CommercialDocument } from '@/modules/documents/types';
import type { InvoiceVatEstimate } from '@/modules/fiscal/estimate';
import { summaryFromLines, vatCheckHeadline, vatIssueText, vatKeyLabel } from '@/modules/fiscal/document-vat';
import { toCents } from '@/modules/fiscal/vat';
import { formatCurrency } from '@/lib/utils';
import { VatSummaryEditor } from './VatSummaryEditor';

export function DocumentVat({ doc, estimate, canWrite }: {
  doc: CommercialDocument; estimate: InvoiceVatEstimate | null; canWrite: boolean;
}) {
  const invoiceReading = doc.documentType === 'invoice' && !doc.fromEInvoice && doc.readingDetail;
  return (
    <section id="iva" aria-labelledby="titolo-iva" className="min-w-0 scroll-mt-24 space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5" data-testid="doc-vat" data-vat-status={doc.vatCheck?.status ?? 'none'}>
      <h2 id="titolo-iva" className="text-lg font-bold text-ink">IVA del documento</h2>
      {(() => {
        // Una lettura incompleta o incoerente non deve produrre una seconda stima dalle sole righe leggibili.
        const rows = doc.vatSummary.length > 0 ? doc.vatSummary
          : invoiceReading ? (estimate?.rows ?? []).map(r => ({ ...r, vatNature: null }))
          : summaryFromLines(doc.lines.map((l) => ({ totalCents: l.lineTotal === null ? null : toCents(l.lineTotal), vatRate: l.vatRate, vatNature: l.vatNature })))
              .map((r) => ({ vatRate: r.vatRate, vatNature: r.vatNature, taxable: r.taxableCents / 100, tax: r.taxCents / 100 }));
        return rows.length === 0 ? (
          <p className="text-sm text-ink-muted">
            {invoiceReading ? 'Riepilogo IVA da verificare. Controlla imponibile e imposta sul documento originale.'
              : 'Mancano le aliquote delle righe. Il documento resta fuori dal riepilogo IVA.'}
          </p>
        ) : (
          <>
            {estimate && (
              <div className="rounded-lg bg-warning-light p-3 text-sm text-ink" data-testid="doc-vat-estimate">
                <p className="font-semibold">Stima IVA da verificare</p>
                <p className="mt-1">Calcolata sugli importi delle righe lette.
                  {doc.readingDetail?.lines.some(line => line.vatSource === 'code') && ' Le aliquote ricavate dal codice C.I. sono indicative.'}
                  {' '}Queste cifre restano fuori dal riepilogo mensile finché non verifichi e salvi gli importi.</p>
              </div>
            )}
            <div className="overflow-x-auto">
            <table className="w-full text-sm" aria-label={estimate ? 'Stima dell’IVA per aliquota' : 'Riepilogo IVA per aliquota'} data-testid={estimate ? 'doc-vat-estimate-table' : 'doc-vat-summary'}>
              {estimate && <caption className="sr-only">Stima dell’IVA per aliquota</caption>}
              <thead><tr className="text-left text-xs text-ink-muted"><th scope="col" className="py-1 font-semibold">IVA</th><th scope="col" className="py-1 text-right font-semibold">Imponibile</th><th scope="col" className="py-1 text-right font-semibold">Imposta</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.vatRate}-${r.vatNature ?? ''}`} className="border-t border-divider">
                    <td className="py-1.5">{vatKeyLabel(r.vatRate, r.vatNature)}</td>
                    <td className="py-1.5 text-right tnum">€{formatCurrency(r.taxable)}</td>
                    <td className="py-1.5 text-right tnum">€{formatCurrency(r.tax)}</td>
                  </tr>
                ))}
              </tbody>
              {estimate && (
                <tfoot className="border-t border-divider font-semibold">
                  <tr>
                    <th scope="row" className="py-2 text-left">Totali</th>
                    <td className="py-2 text-right tnum">€{formatCurrency(estimate.taxable)}</td>
                    <td className="py-2 text-right tnum">€{formatCurrency(estimate.tax)}</td>
                  </tr>
                  <tr>
                    <th scope="row" colSpan={2} className="text-left">Totale stimato con IVA</th>
                    <td className="text-right tnum">€{formatCurrency(estimate.total)}</td>
                  </tr>
                </tfoot>
              )}
            </table>
            </div>
            {!estimate && (
              <p className="text-xs text-ink-muted">
                {doc.vatSummary.some(row => row.source === 'operator') ? 'Riepilogo salvato manualmente.'
                  : doc.vatSummary.length > 0 ? 'Riepilogo com’è scritto sul documento.' : 'Riepilogo ricavato dalle righe del documento.'}
                {doc.fromEInvoice ? ' Importato dalla fattura elettronica.' : ''}
              </p>
            )}
          </>
        );
      })()}
      {doc.vatCheck && (!estimate || doc.vatCheck.status === 'mismatch') && (
        <div className={doc.vatCheck.status === 'ok' ? 'text-sm text-success-strong' : 'text-sm text-warning-strong'} data-testid="doc-vat-check">
          <p className="font-semibold">{vatCheckHeadline(doc.vatCheck)}</p>
          {doc.vatCheck.issues.length > 0 && (
            <ul className="mt-1 list-disc space-y-1 pl-5 text-ink">{doc.vatCheck.issues.map((i, k) => <li key={k}>{vatIssueText(i)}</li>)}</ul>
          )}
        </div>
      )}
      {canWrite && !doc.fromEInvoice && (
        <VatSummaryEditor documentId={doc.id} hasSummary={doc.vatSummary.length > 0} estimated={!!estimate}
          initial={estimate?.rows ?? doc.vatSummary.filter((r) => r.vatNature === null && [4, 5, 10, 22].includes(r.vatRate)).map((r) => ({ vatRate: r.vatRate, taxable: r.taxable, tax: r.tax }))} />
      )}
    </section>
  );
}
