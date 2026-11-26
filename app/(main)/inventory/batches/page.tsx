// =============================================================================
// app/(main)/inventory/batches/page.tsx
// Lotti e scadenze — scaduti da verificare a parte; vista FEFO dei lotti in
// scadenza con le ricette che li usano.
// =============================================================================

import type { Metadata } from 'next';
import Link from 'next/link';
import { getExpiringBatches } from '@/modules/inventory/service';
import { PageHeader } from '@/components/ui/PageHeader';
import { UNIT_SHORT } from '@/lib/utils';
import { partitionByExpiry, expiryPhrase } from '@/lib/expiry';
import { QuantityFact } from '@/components/ui/QuantityFact';

export const metadata: Metadata = { title: 'Lotti e scadenze' };

function fmtDate(iso: string) {
  return new Date(iso + 'T00:00:00').toLocaleDateString('it-IT', { day: '2-digit', month: 'short', year: 'numeric' });
}

function urgencyStyle(days: number): { badge: string; label: string } {
  if (days <= 1) return { badge: 'bg-danger-light text-danger', label: days === 0 ? 'scade oggi' : 'scade domani' };
  if (days <= 3) return { badge: 'bg-warning-light text-warning-strong', label: `${days} giorni` };
  return { badge: 'bg-primary-light text-primary-hover', label: `${days} giorni` };
}

export default async function BatchesPage() {
  // Finestra ampia: 30 giorni; l'urgenza è evidenziata per fascia.
  const batches = await getExpiringBatches(30);
  // UX-19: gli scaduti non sono "in scadenza" e non si "usano": coda a parte,
  // senza suggerimento ricette.
  const { expired, upcoming } = partitionByExpiry(batches);
  const urgent = upcoming.filter((b) => b.daysToExpiry <= 3);

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-4xl mx-auto space-y-6">
      <PageHeader
        title="Lotti e scadenze"
        subtitle="Tracciabilità HACCP: lotti registrati alla ricezione, consumati in FEFO dalla produzione"
      />

      {batches.length === 0 ? (
        <div className="bg-surface-2 rounded-2xl border border-border p-10 text-center">
          <div className="w-10 h-10 rounded-full bg-success-light flex items-center justify-center mx-auto mb-3">
            <span className="text-success-strong text-lg font-bold">✓</span>
          </div>
          <p className="text-lg font-bold text-ink">Nessun lotto in scadenza nei prossimi 30 giorni</p>
          <p className="text-sm text-ink-muted mt-1 max-w-md mx-auto">
            I lotti si registrano alla ricezione di un ordine, dalla pagina dell'ordine ricevuto.
          </p>
          <Link href="/orders" className="inline-block mt-3 text-sm font-semibold text-primary hover:underline">
            Vai agli ordini →
          </Link>
        </div>
      ) : (
        <>
          {expired.length > 0 && (
            <section id="scaduti" className="rounded-2xl border border-danger-soft bg-surface-2 overflow-hidden">
              <div className="px-4 py-3 bg-danger-light border-b border-danger-soft">
                <p className="text-sm font-semibold text-danger">
                  Scaduto · verifica — {expired.length} {expired.length === 1 ? 'lotto' : 'lotti'} ancora in magazzino
                </p>
                <p className="text-xs text-ink mt-0.5">
                  Non vanno usati in produzione: controlla la data sull'etichetta e, se è corretta, smaltiscili.
                </p>
              </div>
              <ul className="divide-y divide-divider">
                {expired.map((b) => (
                  <li key={b.batchId} className="px-4 py-3 flex flex-wrap items-baseline justify-between gap-2">
                    <div>
                      <p className="font-medium text-ink">{b.ingredientName}</p>
                      <p className="text-xs text-ink-muted">
                        Lotto <span className="font-mono">{b.lotNumber ?? '—'}</span>
                        {b.supplierName ? ` · ${b.supplierName}` : ''}
                      </p>
                    </div>
                    {/* V1: residuo + unità + stato testuale nello stesso gruppo. */}
                    <div className="flex flex-col items-end gap-0.5">
                      <QuantityFact quantity={b.quantityRemaining} unit={UNIT_SHORT[b.unit]} size="sm" />
                      <p className="text-xs font-semibold text-danger">
                        {expiryPhrase(b.daysToExpiry)} ({fmtDate(b.expiryDate)})
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {urgent.length > 0 && (
            <div className="rounded-2xl border border-danger-soft bg-danger-light p-4">
              <p className="text-sm font-semibold text-danger">
                ⚠️ {urgent.length} {urgent.length === 1 ? 'lotto scade' : 'lotti scadono'} entro 3 giorni
              </p>
            </div>
          )}

          {upcoming.length > 0 && (
          <div className="bg-surface-2 rounded-2xl border border-border overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-bg border-b border-border">
                <tr>
                  <th className="text-left px-6 py-3 font-semibold text-ink-muted text-xs uppercase tracking-wide">Ingrediente</th>
                  <th className="text-left px-6 py-3 font-semibold text-ink-muted text-xs uppercase tracking-wide">Lotto</th>
                  <th className="text-right px-6 py-3 font-semibold text-ink-muted text-xs uppercase tracking-wide">Residuo</th>
                  <th className="text-left px-6 py-3 font-semibold text-ink-muted text-xs uppercase tracking-wide">Scadenza</th>
                  <th className="text-left px-6 py-3 font-semibold text-ink-muted text-xs uppercase tracking-wide">Usalo in</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-divider">
                {upcoming.map((b) => {
                  const u = urgencyStyle(b.daysToExpiry);
                  return (
                    <tr key={b.batchId} className={b.daysToExpiry <= 1 ? 'bg-danger-light' : ''}>
                      <td className="px-6 py-3.5">
                        <p className="font-medium text-ink">{b.ingredientName}</p>
                        {b.supplierName && <p className="text-xs text-ink-muted">{b.supplierName}</p>}
                      </td>
                      <td className="px-6 py-3.5 font-mono text-xs text-ink-muted">{b.lotNumber ?? '—'}</td>
                      <td className="px-6 py-3.5 text-right">
                        <QuantityFact quantity={b.quantityRemaining} unit={UNIT_SHORT[b.unit]} size="sm" />
                      </td>
                      <td className="px-6 py-3.5">
                        <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold ${u.badge}`}>
                          {u.label}
                        </span>
                        <p className="text-xs font-mono text-ink-muted mt-0.5">{fmtDate(b.expiryDate)}</p>
                      </td>
                      <td className="px-6 py-3.5 text-xs text-ink-muted">
                        {b.suggestedRecipes.length > 0
                          ? b.suggestedRecipes.slice(0, 3).join(', ')
                          : 'nessuna ricetta lo usa'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          )}
        </>
      )}
    </div>
  );
}
