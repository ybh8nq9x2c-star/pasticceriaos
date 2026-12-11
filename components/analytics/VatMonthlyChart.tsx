// =============================================================================
// components/analytics/VatMonthlyChart.tsx — IVA mese per mese (Analisi → Tendenze).
// Barre in CSS, nessuna libreria. Le cifre sono quelle di modules/fiscal/monthly.ts,
// le stesse che l'agente dice in chat. Ogni barra ha accanto la sua cifra e la sua
// etichetta: il colore non è l'unico modo di distinguerle.
// =============================================================================

import Link from 'next/link';
import { vatKeyLabel } from '@/modules/fiscal/document-vat';
import { VAT_ESTIMATE_NOTE, euroCents, monthName, monthlyVatWarnings, type MonthlyVat, type VatSummaryRegime } from '@/modules/fiscal/monthly';
import { vatRateLabel } from '@/modules/fiscal/vat';

const linkClass = 'link inline-flex min-h-[44px] items-center text-sm font-semibold text-primary';

function Bar({ label, cents, max, tone, testid }: { label: string; cents: number; max: number; tone: 'sales' | 'purchases'; testid: string }) {
  const width = max > 0 ? Math.max(0, Math.min(100, (100 * Math.abs(cents)) / max)) : 0;
  return (
    <div className="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)_minmax(0,6.5rem)] items-center gap-x-3" data-testid={testid} data-cents={cents}>
      <span className="text-xs text-ink-muted">{label}</span>
      <div aria-hidden="true" className="h-2.5 rounded-full bg-surface-offset">
        <div className={`h-full rounded-full ${tone === 'sales' ? 'bg-primary' : 'bg-info'}`} style={{ width: `${width}%` }} />
      </div>
      <span className="text-right font-mono text-sm font-semibold text-ink tnum">{euroCents(cents)}</span>
    </div>
  );
}

export function VatMonthlyChart({ months, regime }: { months: MonthlyVat[]; regime: VatSummaryRegime }) {
  if (regime === null) {
    return (
      <div className="space-y-2" data-testid="analytics-vat" data-regime="none">
        <p className="text-sm text-ink">Per vedere l’IVA mese per mese serve sapere il tuo regime IVA: senza, non so se le tue vendite hanno IVA.</p>
        <Link href="/settings" className={linkClass}>Indica il regime in Impostazioni</Link>
      </div>
    );
  }
  const ordinario = regime === 'ordinario';
  const max = Math.max(0, ...months.flatMap((m) => [Math.abs(m.purchases.vatCents), ordinario ? Math.abs(m.sales.vatCents) : 0]));
  const empty = months.every((m) => m.sales.byRate.length === 0 && m.purchases.documents === 0 && m.sales.missingLines === 0);

  return (
    <div className="space-y-4" data-testid="analytics-vat" data-regime={regime}>
      <p className="text-xs text-ink-muted">
        {ordinario
          ? 'IVA sulle vendite (scorporata dagli incassi, per aliquota) e IVA sulle fatture d’acquisto, ultimi sei mesi.'
          : 'Regime forfettario: le vendite non hanno IVA. Qui vedi l’IVA pagata sulle fatture d’acquisto, che per te è un costo.'}
      </p>
      {empty ? (
        <p className="text-sm text-ink-muted" data-testid="analytics-vat-empty">
          Ancora nessuna vendita con aliquota e nessuna fattura d’acquisto con IVA in questi mesi.
        </p>
      ) : (
        <ul className="space-y-4">
          {months.map((m) => {
            const warnings = monthlyVatWarnings(m, regime);
            const balance = m.balanceCents;
            return (
              <li key={m.month} className="space-y-1.5 border-t border-divider pt-3 first:border-t-0 first:pt-0" data-testid="analytics-vat-month" data-month={m.month}>
                <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <h4 className="text-sm font-semibold capitalize text-ink">{monthName(m.month)}</h4>
                  {balance !== null && (m.sales.vatCents !== 0 || m.purchases.vatCents !== 0) && (
                    <span className="text-xs text-ink-muted" data-testid="analytics-vat-balance" data-cents={balance}>
                      Differenza: <span className="font-mono font-semibold text-ink tnum">{euroCents(Math.abs(balance))}</span>{' '}
                      {balance >= 0 ? 'in più sulle vendite' : 'in più sugli acquisti'}
                    </span>
                  )}
                </div>
                {ordinario && <Bar label="IVA vendite" cents={m.sales.vatCents} max={max} tone="sales" testid="analytics-vat-sales" />}
                <Bar label="IVA acquisti" cents={m.purchases.vatCents} max={max} tone="purchases" testid="analytics-vat-purchases" />
                {(m.sales.byRate.length > 0 || m.purchases.byRate.length > 0) && (
                  <details className="text-xs text-ink-muted">
                    <summary className="inline-flex min-h-[44px] cursor-pointer items-center font-semibold text-primary">Dettaglio per aliquota</summary>
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[20rem] text-xs" data-testid="analytics-vat-detail">
                        <thead>
                          <tr className="text-left">
                            <th className="py-1 font-medium">Aliquota</th>
                            <th className="py-1 text-right font-medium">Imponibile</th>
                            <th className="py-1 text-right font-medium">IVA</th>
                          </tr>
                        </thead>
                        <tbody>
                          {ordinario && m.sales.byRate.map((r) => (
                            <tr key={`s-${r.vatRate}`} className="border-t border-divider">
                              <td className="py-1">Vendite · {vatRateLabel(r.vatRate)}</td>
                              <td className="py-1 text-right font-mono tnum">{euroCents(r.taxableCents)}</td>
                              <td className="py-1 text-right font-mono tnum">{euroCents(r.vatCents)}</td>
                            </tr>
                          ))}
                          {m.purchases.byRate.map((r) => (
                            <tr key={`p-${r.vatRate}-${r.vatNature ?? ''}`} className="border-t border-divider">
                              <td className="py-1">Acquisti · {vatKeyLabel(r.vatRate, r.vatNature)}</td>
                              <td className="py-1 text-right font-mono tnum">{euroCents(r.taxableCents)}</td>
                              <td className="py-1 text-right font-mono tnum">{euroCents(r.vatCents)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </details>
                )}
                {warnings.length > 0 && (
                  <ul className="list-disc space-y-1 pl-5 text-xs text-warning-strong" data-testid="analytics-vat-warnings">
                    {warnings.map((w) => <li key={w}>{w}</li>)}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-xs text-ink-muted" data-testid="analytics-vat-note">{VAT_ESTIMATE_NOTE}</p>
      <Link href="/documents" className={linkClass}>Vai ai documenti</Link>
    </div>
  );
}
