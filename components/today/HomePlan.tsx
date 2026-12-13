// =============================================================================
// <HomePlan> — «Cosa prepariamo oggi?»: il piano del giorno, in primo piano.
//
// Ogni riga distingue il PREVISTO (dosi del piano e ciò che ne esce: pezzi e porzioni distinti) da ciò che
// risulta REGISTRATO a magazzino («2 di 3 registrate»: dosi contabilizzate, 063). Tutta la
// scheda si apre con un tocco: un solo link, esteso sull'intera superficie.
// Tre stati onesti: piano letto · «Nessun piano per oggi» · «Piano non
// disponibile» (lettura fallita: non si confonde con l'assenza del piano).
// Server component.
// =============================================================================

import Link from 'next/link';
import { Check, ChevronRight } from 'lucide-react';
import { Badge, type BadgeVariant } from '@/components/ui/Badge';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { sectionSource, type SourceRead } from '@/lib/source-status';
import type { PlanStatus, ProductionPlan } from '@/modules/production/types';
import type { FinishedGoodTheoretical } from '@/modules/reporting/types';
import { posted } from '@/modules/reporting/shift';
import { doseOutputText } from '@/modules/production/simulation';

const STATUS: Record<PlanStatus, { label: string; variant: BadgeVariant }> = {
  draft: { label: 'Bozza', variant: 'neutral' },
  in_progress: { label: 'In corso', variant: 'info' },
  completed: { label: 'Completato', variant: 'success' },
  cancelled: { label: 'Annullato', variant: 'neutral' },
};

/** Oltre queste righe la home rimanda al piano: la prossima azione deve restare a portata. */
const MAX_ROWS = 6;

const n = (value: number) => value.toLocaleString('it-IT', { maximumFractionDigits: 4 });

const card = 'rounded-xl border border-border bg-surface-2 p-4 sm:p-5';
const primary = 'inline-flex min-h-[44px] items-center rounded-lg bg-primary px-4 py-2 font-semibold text-primary-fg hover:bg-primary-hover';

export function HomePlan({ plan, read, canWrite, today, counter, confirmedZeros, className }: {
  /** undefined = lettura fallita; null = letto, nessun piano. */
  plan: ProductionPlan | null | undefined;
  read: SourceRead;
  counter?: FinishedGoodTheoretical[];
  confirmedZeros?: string[];
  canWrite: boolean;
  today: string;
  className?: string;
}) {
  const source = sectionSource([read]);
  const heading = <h2 id="plan-title" className="text-xl font-bold">Cosa prepariamo oggi?</h2>;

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

  const status = posted(plan) && (plan.status === 'draft' || plan.status === 'in_progress')
    ? { label: 'Dosi registrate, da chiudere', variant: 'info' as const } : STATUS[plan.status];
  const output = new Map(counter?.map(row => [row.sellableProductId, row.producedQty]));
  const rows = plan.items.slice(0, MAX_ROWS);
  const hidden = plan.items.length - rows.length;

  return (
    <section aria-labelledby="plan-title" data-testid="home-plan" data-state={plan.status} className={`relative ${card} space-y-2 ${className ?? ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        {heading}
        <Badge variant={status.variant}>{status.label}</Badge>
      </div>

      {plan.items.length === 0 ? (
        <p className="text-ink-muted">Il piano di oggi non ha ancora ricette.</p>
      ) : (
        <>
          <ul className="divide-y divide-divider border-y border-divider">
            {rows.map((item) => {
              const produced = output.get(item.recipeId) ?? (counter && confirmedZeros?.includes(item.recipeId) ? 0 : null);
              const done = item.postedBatchCount >= item.batchCount;
              return (
                <li key={item.id} data-testid="home-plan-row" className="flex items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0">
                    <p className="break-words font-semibold">{item.recipeEmoji ? `${item.recipeEmoji} ` : ''}{item.recipeName}</p>
                    <p className="f0b-label tnum text-ink-muted">{item.postedBatchCount > 0 && 'Previsti · '}{doseOutputText({ recipeName: item.recipeName, batches: item.batchCount, piecesPerBatch: item.piecesPerBatch, portionsPerBatch: item.basePortions })}</p>
                    {item.postedBatchCount > 0 && <p className="f0b-label tnum font-semibold">{produced == null ? 'Resa da verificare' : `Prodotti oggi · ${n(produced)} pz`}</p>}
                  </div>
                  <p className={`shrink-0 text-right ${done ? 'text-success-strong' : 'text-ink'}`}>
                    <span className="tnum inline-flex items-center gap-1 whitespace-nowrap font-semibold">
                      {done && <Check size={16} aria-hidden="true" />}
                      {n(item.postedBatchCount)} di {n(item.batchCount)}
                    </span>
                    <span className="f0b-label block text-ink-muted">registrate</span>
                  </p>
                </li>
              );
            })}
          </ul>
          {hidden > 0 && <p className="f0b-label text-ink-muted">e {hidden === 1 ? 'un’altra ricetta' : `altre ${hidden} ricette`} nel piano</p>}
        </>
      )}

      <div className="flex flex-wrap items-center justify-between gap-x-4">
        {/* Link esteso: tutta la scheda apre il piano, con un solo punto di tabulazione. */}
        <Link href={`/production/${plan.id}`} data-testid="home-plan-open" className="inline-flex min-h-[44px] items-center gap-1 font-semibold text-primary after:absolute after:inset-0 after:rounded-xl link">
          Apri il piano <ChevronRight size={18} aria-hidden="true" />
        </Link>
        <SourceStamp source={source} section="piano" />
      </div>
    </section>
  );
}
