// =============================================================================
// <CauseQueue> — «Da confermare», eccezioni raggruppate per CAUSA (R5, ADR 015).
// Una causa = una voce = una correzione. Il gruppo dice quante occorrenze ha,
// le elenca (ognuna con il suo link) e dichiara se una sola correzione le chiude
// tutte. Dove la correzione si può dire all'agente, mostra la frase; dove è
// un'impostazione, dice che si fa dal sito. Server component: nessuno stato.
// =============================================================================

import Link from 'next/link';
import { CheckCircle2 } from 'lucide-react';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { queueTotals, type CauseGroup } from '@/modules/activity/decision-queue';
import type { SectionSource } from '@/lib/source-status';

const fixPrimary = 'inline-flex min-h-[44px] items-center rounded-lg bg-primary px-4 py-2 font-semibold text-primary-fg hover:bg-primary-hover';
const fixSecondary = 'inline-flex min-h-[44px] items-center rounded-lg border border-border bg-surface-2 px-4 py-2 font-semibold text-ink hover:border-[color:var(--color-primary-soft)] hover:bg-surface-offset';

export function CauseQueue({ groups, source, canWrite }: { groups: CauseGroup[]; source: SectionSource; canWrite: boolean }) {
  const totals = queueTotals(groups);
  return (
    <section aria-labelledby="cause-queue-title" data-testid="cause-queue" data-causes={totals.causes} className="space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5">
      <h2 id="cause-queue-title" className="text-xl font-bold">Eccezioni, per causa</h2>
      {groups.length > 0 && (
        <p data-testid="cause-queue-summary" className="text-ink-muted">
          <span className="tabular-nums">{totals.occurrences}</span> {totals.occurrences === 1 ? 'cosa da guardare' : 'cose da guardare'},{' '}
          <span className="tabular-nums">{totals.causes}</span> {totals.causes === 1 ? 'causa' : 'cause'}: la stessa causa si corregge una volta.
        </p>
      )}
      {groups.length > 0 && (
        <ol className="divide-y divide-divider">
          {groups.map((g, index) => (
            <li key={g.id} data-testid="cause-group" data-kind={g.kind} data-count={g.count} className="space-y-2 py-4 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                <div className="min-w-0 grow basis-56">
                  <p className="break-words font-semibold">{g.title}</p>
                  <p className="f0b-label text-ink-muted">{g.why}</p>
                </div>
                {/* Al massimo un pieno per schermata: la prima causa; le altre contornate (DESIGN_SYSTEM §4). */}
                <Link href={g.fix.href} data-testid="cause-fix" className={index === 0 ? fixPrimary : fixSecondary}>
                  {canWrite ? g.fix.label : 'Apri'}
                </Link>
              </div>
              {g.fix.resolvesAll && g.count > 1 && (
                <p data-testid="cause-one-fix" className="f0b-label font-semibold text-success-strong">
                  Una sola correzione sistema tutte le <span className="tabular-nums">{g.count}</span> occorrenze.
                </p>
              )}
              <ul className="f0b-label space-y-0.5 text-ink-muted">
                {g.items.map((item, i) => (
                  <li key={i} className="break-words tabular-nums">
                    {item.href
                      ? <Link href={item.href} className="inline-flex min-h-[44px] items-center font-semibold text-primary link fine:sm:min-h-0">{item.label}</Link>
                      : item.label}
                  </li>
                ))}
                {g.more > 0 && <li className="tabular-nums">…e {g.more === 1 ? '1 altra' : `altre ${g.more}`}.</li>}
              </ul>
              <p data-testid="cause-channel" data-where={g.channel.where} className="f0b-label text-ink-muted">
                {g.channel.where === 'chat'
                  ? <>In chat puoi scrivere: <span className="font-semibold text-ink">«{g.channel.say}»</span>.</>
                  : g.channel.reason}
              </p>
            </li>
          ))}
        </ol>
      )}
      {groups.length === 0 && source.state === 'ok' && (
        <p className="flex items-center gap-2 font-semibold text-success-strong">
          <CheckCircle2 size={22} aria-hidden="true" /> Nessuna eccezione aperta
        </p>
      )}
      {groups.length === 0 && source.state !== 'ok' && (
        <p className="text-ink-muted">Non posso dire che non ci siano eccezioni: una fonte non si è letta.</p>
      )}
      <SourceStamp source={source} retryHref="/activity?coda=oggi" section="eccezioni-per-causa" />
    </section>
  );
}
