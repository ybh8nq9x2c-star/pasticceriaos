// =============================================================================
// <HomePlan> — «Piano di produzione»: il piano del giorno, in primo piano.
//
// Ogni riga distingue il PREVISTO (dosi del piano e ciò che ne esce: pezzi e porzioni distinti) da ciò che
// risulta REGISTRATO a magazzino («2 di 3 registrate»: dosi contabilizzate, 063). Le righe ancora aperte
// hanno una scorciatoia al modulo di produzione, con la sola quantità residua.
// Tre stati onesti: piano letto · «Nessun piano per oggi» · «Piano non
// disponibile» (lettura fallita: non si confonde con l'assenza del piano).
// Server component.
// =============================================================================

import Link from 'next/link';
import { Check } from 'lucide-react';
import { ButtonLink } from '@/components/ui/Button';
import { formatQuantityFull as n } from '@/lib/units';
import { doseSum } from '@/modules/production/doses';
import { Badge, type BadgeVariant } from '@/components/ui/Badge';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { sectionSource, type SourceRead } from '@/lib/source-status';
import type { PlanStatus, ProductionPlan } from '@/modules/production/types';
import type { FinishedGoodTheoretical } from '@/modules/reporting/types';
import { posted } from '@/modules/reporting/shift';
import { doseOutputText } from '@/modules/production/simulation';
import { HomePlanRows } from './HomePlanRows';

const STATUS: Record<PlanStatus, { label: string; variant: BadgeVariant }> = {
  draft: { label: 'Bozza', variant: 'neutral' },
  in_progress: { label: 'In corso', variant: 'info' },
  completed: { label: 'Completato', variant: 'success' },
  cancelled: { label: 'Annullato', variant: 'neutral' },
};

const card = 'rounded-xl border border-border bg-surface-2 p-4 sm:p-5';
const primary = 'inline-flex min-h-[44px] items-center rounded-lg bg-primary px-4 py-2 font-semibold text-primary-fg hover:bg-primary-hover';

export function HomePlan({ plan, read, canWrite, today, counter, confirmedZeros, priorityRecipeId, className }: {
  /** undefined = lettura fallita; null = letto, nessun piano. */
  plan: ProductionPlan | null | undefined;
  read: SourceRead;
  counter?: FinishedGoodTheoretical[];
  confirmedZeros?: string[];
  /** Ricetta del primo ritiro scoperto, se conosciuta. */
  priorityRecipeId?: string;
  canWrite: boolean;
  today: string;
  className?: string;
}) {
  const source = sectionSource([read]);
  const heading = <h2 id="plan-title" className="text-xl font-bold">Piano di produzione</h2>;

  if (!read.ok || plan === undefined) {
    return (
      <section aria-labelledby="plan-title" data-testid="home-plan" data-state="unavailable" className={`${card} space-y-3 ${className ?? ''}`}>
        {heading}
        <p className="font-semibold">Piano non disponibile</p>
        <p className="text-ink-muted">La lettura del piano non è riuscita: non sappiamo se per oggi ce n’è uno.</p>
        <a href="/dashboard" className={primary}>Riprova</a>
        <SourceStamp source={source} section="piano" />
      </section>
    );
  }

  if (plan === null) {
    return (
      <section aria-labelledby="plan-title" data-testid="home-plan" data-state="empty" className={`${card} space-y-3 ${className ?? ''}`}>
        {heading}
        <p className="font-semibold">Nessun piano per oggi</p>
        {canWrite && <Link href={`/production/new?data=${today}`} className={primary}>Prepara il piano</Link>}
        <SourceStamp source={source} section="piano" />
      </section>
    );
  }

  const open = plan.status === 'draft' || plan.status === 'in_progress';
  const status = open && posted(plan)
    ? { label: 'Dosi registrate, da chiudere', variant: 'info' as const } : STATUS[plan.status];
  const output = new Map(counter?.map(row => [row.sellableProductId, row.producedQty]));
  const total = doseSum(plan.items.reduce((sum, item) => sum + item.batchCount, 0));
  const registered = doseSum(plan.items.reduce((sum, item) => sum + item.postedBatchCount, 0));

  // Prima la ricetta utile al ritiro, poi le altre ancora da registrare in ordine di piano.
  const remaining = plan.items.filter(item => item.postedBatchCount < item.batchCount);
  const priority = remaining.find(item => item.recipeId === priorityRecipeId);
  const rows = open ? [
    ...(priority ? [priority] : []),
    ...remaining.filter(item => item !== priority),
    ...plan.items.filter(item => item.postedBatchCount >= item.batchCount),
  ] : plan.items;

  return (
    <section aria-labelledby="plan-title" data-testid="home-plan" data-state={plan.status} className={`${card} pb-2 sm:pb-3 ${className ?? ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        {heading}
        <Badge variant={status.variant}>{status.label}</Badge>
      </div>

      <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-3">
        {total > 0 && (
          <p data-testid="home-plan-progress" className="f0b-label tnum font-semibold">
            Dosi registrate · {n(registered)} di {n(total)}
          </p>
        )}
        <SourceStamp source={source} section="piano" />
      </div>
      {total > 0 && (
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-offset" aria-hidden="true">
          <div className="h-full rounded-full bg-success" style={{ width: `${Math.min(100, 100 * registered / total)}%` }} />
        </div>
      )}

      <HomePlanRows key={plan.id} planId={plan.id} count={rows.length}>
        {rows.map(item => {
          const produced = output.get(item.recipeId) ?? (counter && confirmedZeros?.includes(item.recipeId) ? 0 : null);
          const residual = doseSum(item.batchCount - item.postedBatchCount);
          const done = residual <= 0;
          return (
            <li key={item.id} data-testid="home-plan-row" className="flex items-center justify-between gap-2 py-2.5 bigtext:flex-wrap">
              <div className="min-w-0 break-words">
                <p className="font-semibold">{item.recipeEmoji ? `${item.recipeEmoji} ` : ''}{item.recipeName}</p>
                <p className="f0b-label tnum text-ink-muted">
                  {item.postedBatchCount > 0 && 'Previsti · '}
                  {doseOutputText({ recipeName: item.recipeName, batches: item.batchCount, piecesPerBatch: item.piecesPerBatch, portionsPerBatch: item.basePortions })}
                </p>
                <p className={`f0b-label tnum font-semibold ${done ? 'text-success-strong' : 'text-ink'}`}>
                  {done && <Check size={16} aria-hidden="true" className="mr-1 inline" />}
                  {n(item.postedBatchCount)} di {n(item.batchCount)} registrate
                </p>
                {item.postedBatchCount > 0 && (
                  <p className="f0b-label tnum">{produced == null ? 'Resa da verificare' : `Prodotti oggi · ${n(produced)} pz`}</p>
                )}
              </div>
              {canWrite && open && plan.planDate === today && residual > 0 && (
                <ButtonLink
                  href={`/production?registra=1&recipe=${encodeURIComponent(item.recipeId)}&dosi=${residual}#registra`}
                  prefetch={false}
                  size="sm"
                  data-testid="home-plan-register"
                  aria-label={`Registra ${item.recipeName} · ${n(residual)} ${residual === 1 ? 'dose residua' : 'dosi residue'}`}
                  className="min-h-11 shrink-0"
                >
                  Registra
                </ButtonLink>
              )}
            </li>
          );
        })}
      </HomePlanRows>
    </section>
  );
}
