// =============================================================================
// <HomeCosts> — «Quanto mi costa quello che preparo?»
//
// Voce unica: «Costo ingredienti previsto» (modules/reporting/plan-cost.ts).
// Per ogni ricetta in piano: costo per porzione e costo previsto per le
// infornate pianificate. Una ricetta senza un prezzo non mostra un importo:
// dice quale prezzo manca e porta dove lo si inserisce. Il subtotale dichiara
// quante ricette copre; il totale esiste solo con tutte le righe valorizzate.
//
// Server component ASINCRONO, montato in <Suspense>: piano e attività non
// aspettano questa lettura. Se la lettura fallisce lo dice: mai uno zero.
// =============================================================================

import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { Skeleton } from '@/components/ui/Skeleton';
import { settleSources, sectionSource } from '@/lib/source-status';
import { formatCurrency } from '@/lib/utils';
import type { ProductionPlan } from '@/modules/production/types';
import { PLANNED_COST_LABEL, PLANNED_COST_SCOPE, planCost, rowReason, subtotalLabel, type PlanCostRow } from '@/modules/reporting/plan-cost';
import { getRecipeCostBreakdowns } from '@/modules/reporting/service';

const card = 'rounded-xl border border-border bg-surface-2 p-4 sm:p-5';
const heading = <h2 id="costs-title" className="text-xl font-bold">Quanto mi costa quello che preparo?</h2>;
const euro = (value: number) => `€${formatCurrency(value)}`;
const batches = (count: number) => `${count.toLocaleString('it-IT')} ${count === 1 ? 'infornata' : 'infornate'}`;

export const COSTS_DETAIL = '/dashboard/costi';

/** Dove si risolve una riga non valorizzata: il prezzo nel flusso del costo, il resto nella ricetta. */
function fixFor(row: Exclude<PlanCostRow, { state: 'complete' }>, canWrite: boolean): { href: string; label: string } {
  if (!canWrite) return { href: `${COSTS_DETAIL}#r-${row.recipeId}`, label: 'Vedi il dettaglio' };
  if (row.state === 'incomplete' && row.missingPrices.length > 0) {
    return { href: `/recipes/${row.recipeId}/costo?da=oggi`, label: row.missingPrices.length === 1 ? 'Inserisci il prezzo' : 'Inserisci i prezzi' };
  }
  if (row.state === 'invalid_yield') return { href: `/recipes/${row.recipeId}/costo?da=oggi`, label: 'Inserisci la resa' };
  return { href: `/recipes/${row.recipeId}/edit`, label: 'Correggi la ricetta' };
}

export function HomeCostsFallback({ className }: { className?: string }) {
  return (
    <section aria-label="Costo ingredienti previsto: calcolo in corso" aria-busy="true" data-testid="home-costs-pending" className={`${card} space-y-3 ${className ?? ''}`}>
      <h2 className="text-xl font-bold">Quanto mi costa quello che preparo?</h2>
      <p className="f0b-label text-ink-muted">{PLANNED_COST_LABEL} · calcolo in corso…</p>
      <Skeleton className="h-11 w-full" />
      <Skeleton className="h-11 w-full" />
    </section>
  );
}

export async function HomeCosts({ plan, canWrite, className }: {
  /** undefined = piano non letto; null = nessun piano. */
  plan: ProductionPlan | null | undefined;
  canWrite: boolean;
  className?: string;
}) {
  const wrap = `${card} space-y-3 ${className ?? ''}`;
  if (!plan || plan.items.length === 0) {
    return (
      <section aria-labelledby="costs-title" data-testid="home-costs" data-state="no-plan" className={wrap}>
        {heading}
        <p className="text-ink-muted">
          {plan === undefined
            ? 'Senza il piano di oggi il costo previsto non si può calcolare.'
            : 'Il costo previsto compare quando il piano di oggi ha almeno una ricetta.'}
        </p>
      </section>
    );
  }

  const { reads, values } = await settleSources(
    { costs: getRecipeCostBreakdowns(plan.items.map((item) => item.recipeId)) },
    { costs: 'costi delle ricette' },
  );
  const source = sectionSource([reads.costs]);
  if (!values.costs) {
    return (
      <section aria-labelledby="costs-title" data-testid="home-costs" data-state="unavailable" className={wrap}>
        {heading}
        <p className="font-semibold">Costi non disponibili</p>
        <p className="text-ink-muted">La lettura dei prezzi non è riuscita: nessun importo viene mostrato al suo posto.</p>
        <SourceStamp source={source} retryHref="/dashboard" section="costi" />
      </section>
    );
  }

  const summary = planCost(
    plan.items.map((item) => ({ recipeId: item.recipeId, recipeName: item.recipeName, batchCount: item.batchCount, basePortions: item.basePortions })),
    values.costs,
  );
  const partial = subtotalLabel(summary);

  return (
    <section aria-labelledby="costs-title" data-testid="home-costs" data-state={summary.total !== null ? 'complete' : 'partial'} className={wrap}>
      {heading}
      <p className="f0b-label text-ink-muted">{PLANNED_COST_LABEL}</p>
      <ul className="divide-y divide-divider border-y border-divider">
        {summary.rows.map((row) => {
          if (row.state === 'complete') {
            return (
              <li key={row.recipeId} data-testid="home-cost-row" data-state="complete" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5">
                <div className="min-w-0 grow basis-40">
                  <p className="break-words font-semibold">{row.recipeName}</p>
                  <p className="f0b-label tnum text-ink-muted">{euro(row.costPerPortion)} a porzione</p>
                </div>
                <Link
                  href={`${COSTS_DETAIL}#r-${row.recipeId}`}
                  data-testid="home-cost-value"
                  aria-label={`${row.recipeName}: ${euro(row.plannedCost)} per ${batches(row.batchCount)}. Apri il dettaglio`}
                  className="inline-flex min-h-[44px] shrink-0 items-center gap-1 text-right text-primary hover:underline"
                >
                  <span>
                    <span className="tnum block font-mono text-lg font-semibold">{euro(row.plannedCost)}</span>
                    <span className="f0b-label block text-ink-muted">per {batches(row.batchCount)}</span>
                  </span>
                  <ChevronRight size={18} aria-hidden="true" />
                </Link>
              </li>
            );
          }
          const fix = fixFor(row, canWrite);
          return (
            <li key={row.recipeId} data-testid="home-cost-row" data-state={row.state} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5">
              <div className="min-w-0 grow basis-40">
                <p className="break-words font-semibold">{row.recipeName}</p>
                <p className="f0b-label font-semibold text-warning-strong">{rowReason(row)}</p>
              </div>
              <Link href={fix.href} data-testid="home-cost-missing" aria-label={`${row.recipeName}: ${rowReason(row)}. ${fix.label}`} className="inline-flex min-h-[44px] shrink-0 items-center gap-1 font-semibold text-primary hover:underline">
                {fix.label} <ChevronRight size={18} aria-hidden="true" />
              </Link>
            </li>
          );
        })}
      </ul>

      {summary.total !== null ? (
        <p data-testid="home-cost-total" className="flex items-baseline justify-between gap-3 font-semibold">
          <span>Totale del piano</span>
          <span className="tnum font-mono text-lg">{euro(summary.total)}</span>
        </p>
      ) : partial && summary.subtotal !== null ? (
        <p data-testid="home-cost-subtotal" className="flex items-baseline justify-between gap-3">
          <span>{partial}</span>
          <span className="tnum font-mono text-lg font-semibold">{euro(summary.subtotal)}</span>
        </p>
      ) : (
        <p data-testid="home-cost-subtotal" className="text-ink-muted">Nessuna ricetta del piano ha ancora un costo completo.</p>
      )}
      <p className="f0b-label text-ink-muted">{PLANNED_COST_SCOPE}</p>
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <Link href={COSTS_DETAIL} className="inline-flex min-h-[44px] items-center gap-1 font-semibold text-primary hover:underline">
          Dettaglio dei costi <ChevronRight size={18} aria-hidden="true" />
        </Link>
        <SourceStamp source={source} section="costi" />
      </div>
    </section>
  );
}
