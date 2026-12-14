// =============================================================================
// app/(main)/inventory/cerca/page.tsx — «Quanto ho adesso?» (V3, T12).
// Ricerca server-side per materia prima, prodotto finito (ricetta) o lotto.
// Ogni risultato porta già la risposta: quantità + unità + stato onesto +
// «aggiornato … · da <fonte> del …». Un solo risultato → si apre la scheda.
// =============================================================================

import { QuickCount } from '@/components/inventory/QuickCount';
import { requireSession } from '@/modules/identity/service';
import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ZodError } from 'zod';
import { searchStock } from '@/modules/inventory/service';
import { PageHeader } from '@/components/ui/PageHeader';
import { StockSearchForm } from '@/components/inventory/StockSearchForm';
import { StockAnswerSource, StockAnswerValue } from '@/components/inventory/StockAnswerLine';
import { QuantityFact } from '@/components/ui/QuantityFact';
import { UNIT_SHORT } from '@/lib/utils';
import { romeToday } from '@/modules/inventory/answer';
import type { StockSearchResult } from '@/modules/inventory/types';
import { FACT_LABELS } from '@/lib/fact-state';

export const metadata: Metadata = { title: 'Quanto ho adesso?' };

function dateIt(iso: string) {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

export default async function StockSearchPage(props: { searchParams: Promise<{ q?: string; elenco?: string }> }) {
  const { q, elenco } = await props.searchParams;
  const canWrite = (await requireSession()).role !== 'viewer';
  const now = new Date();
  const today = romeToday(now);

  let result: StockSearchResult | null = null;
  let invalid: string | null = null;
  if (q !== undefined) {
    try {
      result = await searchStock({ q });
    } catch (e) {
      if (e instanceof ZodError) invalid = e.issues[0]?.message ?? 'Ricerca non valida';
      else throw e;
    }
  }

  // Una sola corrispondenza: la risposta si apre subito (principio 5).
  if (elenco !== '1' && result && result.rows.length + result.lots.length === 1 && !result.partial) {
    const only = result.rows[0];
    if (only) redirect(`/inventory/scheda/${only.kind}/${only.id}?q=${encodeURIComponent(result.q)}`);
    const lot = result.lots[0];
    redirect(`/inventory/scheda/materia/${lot.ingredientProductId}?q=${encodeURIComponent(result.q)}&lotto=${lot.batchId}`);
  }

  const total = result ? result.rows.length + result.lots.length : 0;

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-3xl mx-auto space-y-6">
      <PageHeader
        title="Quanto ho adesso?"
        subtitle="Saldo registrato, ora e fonte dell'ultimo movimento. Quello che arriva o servirà resta a parte."
        backHref="/inventory"
        backLabel="Magazzino"
      />

      {/* `key`: con la navigazione interna la pagina resta montata; il campo deve ripartire dal termine
          dell'indirizzo (nuova ricerca, indietro, avanti), non da quello della ricerca precedente. */}
      <StockSearchForm key={q ?? ''} defaultValue={q} autoFocus={!q} />

      {invalid && (
        <p role="alert" className="text-sm text-warning-strong">
          {invalid}
        </p>
      )}

      {result?.partial && (
        <p role="status" className="rounded-xl border border-warning-soft bg-warning-light/50 px-4 py-2.5 text-sm text-ink-muted">
          Dato non disponibile per una parte della ricerca: i risultati possono essere incompleti. Riprova tra poco.
        </p>
      )}

      {result && total === 0 && !result.partial && (
        <div className="rounded-xl border border-border bg-surface-2 p-5 text-sm text-ink-muted" data-testid="stock-search-empty">
          Nessun prodotto, ricetta o lotto contiene «{result.q}». Controlla il nome.
          {canWrite && <Link href="/ingredients/new" className="font-semibold text-primary link"> Aggiungi ingrediente</Link>}
        </div>
      )}

      {result && result.rows.length > 0 && (
        <section aria-labelledby="res-prodotti">
          <h2 id="res-prodotti" className="mb-2 text-sm font-semibold text-ink-muted">
            {result.rows.length} prodott{result.rows.length === 1 ? 'o' : 'i'} per «{result.q}»
          </h2>
          <ul className="divide-y divide-divider overflow-hidden rounded-xl border border-border bg-surface-2" data-testid="stock-search-results">
            {result.rows.map((r) => (
              <li key={`${r.kind}-${r.id}`} className="flex flex-wrap items-center gap-1 pr-3 pb-2">
                <Link
                  href={`/inventory/scheda/${r.kind}/${r.id}?q=${encodeURIComponent(result.q)}`}
                  className="flex min-w-0 grow basis-64 items-start gap-3 px-4 py-3.5 hover:bg-surface-offset transition-colors min-h-[56px]"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold text-ink">{r.name}</p>
                    <p className="text-xs text-ink-muted">
                      {r.kind === 'materia' ? 'Materia prima' : 'Prodotto finito · banco'}
                      {!r.isActive && ' · disattivato'}
                    </p>
                    <StockAnswerSource answer={r.answer} lastMovement={r.lastMovement} now={now} className="mt-0.5" />
                  </div>
                  <StockAnswerValue answer={r.answer} unit={r.unit === 'pz' ? 'pz' : UNIT_SHORT[r.unit]} />
                </Link>
                {canWrite && r.kind === 'materia' && r.answer.state !== 'unavailable' &&
                  <div className="pl-4"><QuickCount item={{ ingredientProductId: r.id, ingredientName: r.name,
                    currentQuantity: r.answer.quantity ?? 0, unit: r.unit }} /></div>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {result && result.lots.length > 0 && (
        <section aria-labelledby="res-lotti">
          <h2 id="res-lotti" className="mb-2 text-sm font-semibold text-ink-muted">
            Lotti per «{result.q}»
          </h2>
          <ul className="divide-y divide-divider overflow-hidden rounded-xl border border-border bg-surface-2">
            {result.lots.map((l) => {
              const expired = l.expiryDate < today;
              return (
                <li key={l.batchId}>
                  <Link
                    href={`/inventory/scheda/materia/${l.ingredientProductId}?q=${encodeURIComponent(result.q)}&lotto=${l.batchId}`}
                    className="flex items-start gap-3 px-4 py-3.5 hover:bg-surface-offset transition-colors min-h-[56px]"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-ink">Lotto {l.lotNumber}</p>
                      <p className="text-xs text-ink-muted">
                        {l.ingredientName} ·{' '}
                        {expired ? (
                          <span className="font-semibold text-danger">Scaduto il {dateIt(l.expiryDate)} · verifica</span>
                        ) : (
                          <>scade il {dateIt(l.expiryDate)}</>
                        )}
                      </p>
                    </div>
                    <QuantityFact quantity={l.quantityRemaining} unit={UNIT_SHORT[l.unit]} caption="Residuo del lotto" size="sm" />
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <p className="text-xs text-ink-muted">
        <strong>{FACT_LABELS.recorded}</strong> = quanto risulta dai movimenti. «Zero registrato», «Inventario ancora da
        inizializzare» e «Dato non disponibile» sono tre casi diversi: solo il primo è uno zero vero.
      </p>
    </div>
  );
}
