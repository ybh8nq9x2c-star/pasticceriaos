// =============================================================================
// <TomorrowCard> — in Oggi: la domanda «Cosa riesco a produrre?», il piano di domani, la simulazione lasciata
// aperta (bozza sul server, 098: chi è stato interrotto la riprende da qui) e l'agente con «Verifica i ritiri di
// domani».
// La domanda va alla simulazione (/production/simula?q=…), letta dall'interprete deterministico della chat:
// nessuna chiamata AI. Il piano di domani salvato da lì (o dalla chat) si ritrova qui, senza passare da
// Produzione.
// =============================================================================

import Link from 'next/link';
import { AgentEntry, type AgentQuestion } from '@/components/agent/AgentEntry';
import { getPlanForDate } from '@/modules/production/service';
import { myOpenSimulation } from '@/modules/whatsapp/site-simulation';
import { formatQuantityFull } from '@/lib/units';
import { cn } from '@/lib/utils';

const STATUS: Record<string, string> = { draft: 'bozza', in_progress: 'in lavorazione', completed: 'completato', cancelled: 'annullato' };

function nextDay(iso: string): string {
  return new Date(new Date(`${iso}T12:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
}

function dayLabel(iso: string): string {
  return new Intl.DateTimeFormat('it-IT', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${iso}T12:00:00Z`));
}

export async function TomorrowCard({ today, className }: { today: string; className?: string }) {
  const tomorrow = nextDay(today);
  const [plan, draft] = await Promise.all([
    getPlanForDate(tomorrow).catch(() => undefined),
    myOpenSimulation(tomorrow).catch(() => null),
  ]);
  const questions: AgentQuestion[] = [
    { label: 'Verifica i ritiri di domani', ask: { question: 'ritiri.domani' } },
    ...(plan && plan.status === 'draft' ? [{ label: 'Verifica cosa manca nel piano', ask: { question: 'piano.manca' as const, planId: plan.id } }] : []),
  ];
  return (
    <section aria-labelledby="tomorrow-title" data-testid="home-tomorrow" className={cn('space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5', className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h2 id="tomorrow-title" className="text-xl font-bold">
          Domani <span className="font-normal text-ink-muted">· {dayLabel(tomorrow)}</span>
        </h2>
        <AgentEntry day={`domani, ${dayLabel(tomorrow)}`} subject="Ritiri e piano di domani" questions={questions} />
      </div>
      {draft && (
        <p className="flex flex-wrap items-center gap-x-3 text-sm text-ink" data-testid="home-tomorrow-draft">
          <span>Simulazione lasciata aperta{draft.where === 'chat' ? ' in chat' : ''}: {draft.title}.</span>
          <Link href={`/production/simula?proposta=${draft.proposalId}`} className="inline-flex min-h-[44px] items-center font-semibold text-primary link">Riprendi</Link>
        </p>
      )}
      {plan === undefined ? (
        <p className="text-sm text-warning-strong">Il piano di domani non si è caricato.</p>
      ) : plan ? (
        <div className="space-y-2" data-testid="home-tomorrow-plan">
          <p className="text-sm text-ink">
            Piano in {STATUS[plan.status] ?? plan.status}:{' '}
            {plan.items.map((i) => `${i.recipeName} ${formatQuantityFull(i.batchCount)} ${i.batchCount === 1 ? 'dose' : 'dosi'}`).join(' · ')}
          </p>
          <div className="flex flex-wrap gap-x-4">
            <Link href={`/production/${plan.id}`} className="inline-flex min-h-[44px] items-center font-semibold text-primary link">Apri il piano di domani</Link>
            {plan.status === 'draft' && (
              <Link href={`/production/simula?piano=${plan.id}`} className="inline-flex min-h-[44px] items-center font-semibold text-primary link">Verifica cosa manca</Link>
            )}
          </div>
        </div>
      ) : (
        <p className="text-sm text-ink-muted">Per domani non c&apos;è ancora un piano.</p>
      )}
      <form action="/production/simula" method="get" className="space-y-2" data-testid="home-question">
        <label htmlFor="home-question-input" className="block text-sm font-semibold text-ink">Cosa riesco a produrre?</label>
        <div className="flex gap-2">
          <input id="home-question-input" name="q" required maxLength={300} autoComplete="off"
            placeholder="Per domani riesco a fare 60 brioche e 3 crostate?"
            className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-border bg-bg px-3 text-base" />
          <button type="submit" className="min-h-[44px] shrink-0 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-fg hover:bg-primary-hover">Verifica</button>
        </div>
      </form>
    </section>
  );
}
