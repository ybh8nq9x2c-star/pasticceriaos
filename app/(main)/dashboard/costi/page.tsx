// =============================================================================
// app/(main)/dashboard/costi/page.tsx — dettaglio del «Costo ingredienti previsto»
// del piano di oggi. È il punto in cui si VERIFICA il numero della home:
// ingredienti, quantità, prezzi e conversioni (v_recipe_cost_breakdown), con gli
// importi a precisione piena fino alla visualizzazione.
//
// Le analisi estese stanno qui, non sulla home. L'andamento del costo per
// porzione si mostra solo con uno storico confrontabile (cost-trend.ts), con
// periodo e motivo; arriva in <Suspense>: il dettaglio non lo aspetta.
// Dati: solo dell'organizzazione della sessione (service → requireOrgId + RLS).
// =============================================================================

import { Suspense } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { formatUnitPrice } from '@/lib/price-format';
import { sectionSource, settleSources } from '@/lib/source-status';
import { UNIT_SHORT, formatCurrency } from '@/lib/utils';
import { getPriceTimeline } from '@/modules/catalog/service';
import { requireSession } from '@/modules/identity/service';
import { romeToday } from '@/modules/inventory/answer';
import { getPlanForDate } from '@/modules/production/service';
import { costTrend, type TrendEvent } from '@/modules/reporting/cost-trend';
import { PLANNED_COST_LABEL, PLANNED_COST_SCOPE, planCost, rowReason, subtotalLabel, type PlanCostRow } from '@/modules/reporting/plan-cost';
import { getRecipeCostBreakdowns } from '@/modules/reporting/service';
import type { RecipeCostLine } from '@/modules/reporting/types';
import { formatQuantityFull } from '@/lib/units';

export const metadata: Metadata = { title: 'Costo ingredienti previsto' };
export const dynamic = 'force-dynamic';

const TREND_DAYS = 30;
const card = 'rounded-xl border border-border bg-surface-2 p-4 sm:p-5';
const euro = (value: number) => `€${formatCurrency(value)}`;
const qty = (value: number) => value.toLocaleString('it-IT', { maximumFractionDigits: 3 });
const batches = (count: number) => `${qty(count)} ${count === 1 ? 'infornata' : 'infornate'}`;
const day = (iso: string) => new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'long', timeZone: 'Europe/Rome' }).format(new Date(iso));
const action = 'inline-flex min-h-[44px] items-center gap-1 font-semibold text-primary link';

/** Andamento del costo per porzione: solo se lo storico prezzi lo regge, con periodo e motivo. */
async function Trend({ history, lines, basePortions, since }: {
  history: Promise<TrendEvent[] | null>;
  lines: RecipeCostLine[];
  basePortions: number;
  since: string;
}) {
  const events = await history;
  if (!events) return <p data-testid="cost-trend" data-state="unavailable" className="f0b-label text-ink-muted">Andamento non disponibile: lo storico dei prezzi non si è letto.</p>;
  const trend = costTrend({ basePortions, lines, events, since });
  if (trend.kind === 'not_comparable') {
    if (trend.reason === 'cost_incomplete') return null;
    return (
      <p data-testid="cost-trend" data-state="not-comparable" className="f0b-label text-ink-muted">
        Andamento non confrontabile: {trend.reason === 'unit_changed'
          ? 'l’unità di un prezzo è cambiata nel periodo.'
          : `${TREND_DAYS} giorni fa mancava il prezzo di almeno un ingrediente.`}
      </p>
    );
  }
  const period = `Rispetto al ${day(trend.since)} (${TREND_DAYS} giorni fa), con la ricetta di oggi`;
  if (trend.direction === 'same') {
    return <p data-testid="cost-trend" data-state="same" className="f0b-label text-ink-muted">{period}: costo per porzione invariato.</p>;
  }
  const up = trend.direction === 'up';
  return (
    <div data-testid="cost-trend" data-state={trend.direction} className="space-y-1">
      <p className={up ? 'font-semibold text-warning-strong' : 'font-semibold text-success-strong'}>
        Costo per porzione {up ? 'aumentato' : 'diminuito'} di <span className="tnum">{euro(Math.abs(trend.delta))}</span>
        : da <span className="tnum">{euro(trend.previousPerPortion)}</span> a <span className="tnum">{euro(trend.currentPerPortion)}</span>.
      </p>
      <p className="f0b-label text-ink-muted">{period}. Motivo, dal registro dei prezzi:</p>
      <ul className="f0b-label text-ink-muted">
        {trend.changes.map((c) => (
          <li key={c.ingredientProductId}>
            <Link href={`/ingredients/${c.ingredientProductId}`} className="font-semibold text-primary link">{c.ingredientName}</Link>
            {' '}da <span className="tnum">€{formatCurrency(c.from)}</span> a <span className="tnum">€{formatCurrency(c.to)}</span> al {UNIT_SHORT[c.unit as keyof typeof UNIT_SHORT] ?? c.unit}, prezzo registrato il {day(c.changedAt)}.
          </li>
        ))}
      </ul>
    </div>
  );
}

function RecipeCostCard({ row, lines, canWrite, children }: { row: PlanCostRow; lines: RecipeCostLine[]; canWrite: boolean; children: React.ReactNode }) {
  const reason = rowReason(row);
  return (
    <section id={`r-${row.recipeId}`} aria-labelledby={`t-${row.recipeId}`} data-testid="cost-detail" data-state={row.state} className={`${card} scroll-mt-20 space-y-3`}>
      <div>
        <h2 id={`t-${row.recipeId}`} className="break-words text-xl font-bold">{row.recipeName}</h2>
        <p className="f0b-label tnum text-ink-muted">{batches(row.batchCount)} in piano · {qty(row.portions)} porzioni</p>
      </div>

      {reason && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <p className="font-semibold text-warning-strong">{reason}: il costo non si calcola.</p>
          {canWrite && (
            <Link href={row.state === 'incomplete' && row.missingPrices.length === 0 || row.state === 'empty' ? `/recipes/${row.recipeId}/edit` : `/recipes/${row.recipeId}/costo?da=costi`} className={action}>
              {row.state === 'incomplete' && row.missingPrices.length > 0 ? 'Inserisci ciò che manca' : row.state === 'invalid_yield' ? 'Inserisci la resa' : 'Correggi la ricetta'}
              <ChevronRight size={18} aria-hidden="true" />
            </Link>
          )}
        </div>
      )}

      {lines.length > 0 && (
        <table className="w-full border-y border-divider text-left">
          <thead>
            <tr className="f0b-label text-ink-muted">
              <th scope="col" className="py-2 pr-3 font-medium">Ingrediente</th>
              <th scope="col" className="whitespace-nowrap py-2 pl-3 text-right font-medium">1 infornata</th>
              <th scope="col" className="whitespace-nowrap py-2 pl-3 text-right font-medium">{batches(row.batchCount)}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-divider">
            {lines.map((line) => (
              <tr key={line.recipeIngredientId} data-testid="cost-line">
                <th scope="row" className="py-2 pr-3 font-normal">
                  <span className="block break-words font-semibold">{line.ingredientName}</span>
                  <span className="f0b-label tnum block text-ink-muted">
                    {formatQuantityFull(line.quantity)} {UNIT_SHORT[line.unit]}
                    {line.unitPrice !== null ? ` × ${formatUnitPrice(line.unitPrice, line.priceUnit, { derived: false })}` : ''}
                  </span>
                  {line.unitPrice === null && <span className="f0b-label block font-semibold text-warning-strong">Prezzo mancante</span>}
                  {line.unitPrice !== null && line.lineCost === null && (
                    <span className="f0b-label block font-semibold text-warning-strong">
                      Unità non convertibile: la ricetta usa {UNIT_SHORT[line.unit]}, il prezzo è al {UNIT_SHORT[line.priceUnit]}
                    </span>
                  )}
                </th>
                <td className="tnum whitespace-nowrap py-2 pl-3 text-right align-top font-mono">{line.lineCost !== null ? euro(line.lineCost) : '—'}</td>
                <td className="tnum whitespace-nowrap py-2 pl-3 text-right align-top font-mono">{line.lineCost !== null ? euro(line.lineCost * row.batchCount) : '—'}</td>
              </tr>
            ))}
          </tbody>
          {row.state === 'complete' && (
            <tfoot>
              <tr className="border-t border-border font-semibold">
                <th scope="row" className="py-2 pr-3">Costo ingredienti</th>
                <td className="tnum whitespace-nowrap py-2 pl-3 text-right font-mono">{euro(row.batchCost)}</td>
                <td data-testid="cost-detail-planned" className="tnum whitespace-nowrap py-2 pl-3 text-right font-mono">{euro(row.plannedCost)}</td>
              </tr>
            </tfoot>
          )}
        </table>
      )}

      {row.state === 'complete' && (
        <p className="tnum">
          <span className="font-semibold">{euro(row.costPerPortion)} a porzione</span>
          <span className="f0b-label text-ink-muted"> · {euro(row.batchCost)} ÷ {qty(row.basePortions)} porzioni per infornata</span>
        </p>
      )}
      {children}
    </section>
  );
}

export default async function PlanCostsPage() {
  const session = await requireSession();
  const canWrite = session.role !== 'viewer';
  const now = new Date();
  const today = romeToday(now);
  const since = new Date(now.getTime() - TREND_DAYS * 86_400_000).toISOString();

  const first = await settleSources({ plan: getPlanForDate(today) }, { plan: 'piano di oggi' });
  const plan = first.values.plan;
  const ids = plan ? [...new Set(plan.items.map((item) => item.recipeId))] : [];
  const second = await settleSources({ costs: getRecipeCostBreakdowns(ids) }, { costs: 'costi delle ricette' });
  const costs = second.values.costs;
  const source = sectionSource([first.reads.plan, second.reads.costs]);

  const back = (
    <Link href="/dashboard" className="inline-flex min-h-[44px] items-center text-ink-muted hover:text-ink">← Oggi</Link>
  );
  const head = (
    <header>
      {back}
      <h1 className="text-2xl font-bold sm:text-3xl">{PLANNED_COST_LABEL}</h1>
      <p className="f0b-label text-ink-muted">Piano di oggi · {PLANNED_COST_SCOPE}</p>
    </header>
  );

  if (!plan || !costs || plan.items.length === 0) {
    return (
      <div className="f0b-page mx-auto max-w-3xl space-y-4 px-4 py-4 sm:px-6 lg:px-8 lg:py-6">
        {head}
        <section className={`${card} space-y-2`} data-testid="cost-detail-empty">
          <p className="font-semibold">
            {plan === undefined ? 'Piano non disponibile' : !plan || plan.items.length === 0 ? 'Nessun piano per oggi' : 'Costi non disponibili'}
          </p>
          <p className="text-ink-muted">
            {plan === undefined || (plan && !costs)
              ? 'La lettura non è riuscita: nessun importo viene mostrato al suo posto.'
              : 'Il costo previsto si calcola sulle ricette del piano di oggi.'}
          </p>
          <SourceStamp source={source} retryHref="/dashboard/costi" section="costi" />
        </section>
      </div>
    );
  }

  const summary = planCost(
    plan.items.map((item) => ({ recipeId: item.recipeId, recipeName: item.recipeName, batchCount: item.batchCount, basePortions: item.basePortions })),
    costs,
  );
  const partial = subtotalLabel(summary);
  const ingredientIds = [...new Set([...costs.values()].flat().map((line) => line.ingredientProductId))];
  // Lo storico parte subito ma non blocca il dettaglio: gli andamenti arrivano in <Suspense>.
  const history: Promise<TrendEvent[] | null> = getPriceTimeline(ingredientIds).catch(() => null);

  return (
    <div className="f0b-page mx-auto max-w-3xl space-y-4 px-4 py-4 sm:px-6 lg:px-8 lg:py-6">
      {head}

      <section aria-label="Riepilogo" data-testid="cost-detail-summary" className={`${card} space-y-1`}>
        {summary.total !== null ? (
          <p className="flex items-baseline justify-between gap-3 font-semibold">
            <span>Totale del piano</span>
            <span className="tnum font-mono text-2xl">{euro(summary.total)}</span>
          </p>
        ) : partial && summary.subtotal !== null ? (
          <>
            <p className="flex items-baseline justify-between gap-3">
              <span>{partial}</span>
              <span className="tnum font-mono text-2xl font-semibold">{euro(summary.subtotal)}</span>
            </p>
            <p className="f0b-label text-ink-muted">Il totale del piano compare quando ogni ricetta ha un costo completo.</p>
          </>
        ) : (
          <p className="text-ink-muted">Nessuna ricetta del piano ha ancora un costo completo.</p>
        )}
        <SourceStamp source={source} section="costi" />
      </section>

      {summary.rows.map((row) => {
        const lines = costs.get(row.recipeId) ?? [];
        return (
          <RecipeCostCard key={row.recipeId} row={row} lines={lines} canWrite={canWrite}>
            {row.state === 'complete' && (
              <Suspense fallback={null}>
                <Trend history={history} lines={lines} basePortions={row.basePortions} since={since} />
              </Suspense>
            )}
          </RecipeCostCard>
        );
      })}
    </div>
  );
}
