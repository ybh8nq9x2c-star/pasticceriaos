// Verifiche per causa (ADR 015). Il dettaglio si apre sul posto, senza ricaricare la coda.
import Link from 'next/link';
import { DocumentQueueFocus } from './DocumentQueueFocus';
import { FACT_LABELS } from '@/lib/fact-state';
import { ChevronDown } from 'lucide-react';
import { SourceStamp } from '@/components/ui/SourceStamp';
import {
  causeItemHref, POS_EVENT_LIMIT, queueTotals, returnIndex,
  type CauseGroup, type QueueReturn,
} from '@/modules/activity/decision-queue';
import type { SectionSource } from '@/lib/source-status';

const fixPrimary = 'bg-primary text-primary-fg hover:bg-primary-hover';
const fixSecondary = 'border border-border bg-surface-2 text-ink hover:border-[color:var(--color-primary-soft)] hover:bg-surface-offset';
const rowLink = 'link inline-flex min-h-11 max-w-full items-center break-words font-semibold text-primary';
const documentsPerPage = 12;

function documentPage(group: CauseGroup, start: number) {
  const params = new URLSearchParams({ coda: 'oggi', causa: group.id, indice: String(start) });
  return `/activity?${params}#cause`;
}

function CauseDetails({ group, canWrite, selected }: {
  group: CauseGroup;
  canWrite: boolean;
  selected: number | null;
}) {
  const documents = group.kind === 'document';
  const multiple = group.items.length > 1;
  const start = documents ? Math.floor((selected ?? 0) / documentsPerPage) * documentsPerPage : 0;
  const items = documents ? group.items.slice(start, start + documentsPerPage) : group.items;
  const end = start + items.length;
  const summary = !multiple ? 'Perché è qui?' : documents ? 'Scegli un documento'
    : group.kind === 'pos_failed' ? 'Mostra gli scontrini'
    : group.kind === 'counter_negative' ? 'Scegli un prodotto' : 'Scegli un ingrediente';

  return (
    <details open={selected !== null && multiple} className="group f0b-label text-ink-muted">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1 font-semibold text-primary [&::-webkit-details-marker]:hidden">
        {summary}
        <ChevronDown size={18} aria-hidden="true" className="shrink-0 group-open:rotate-180" />
      </summary>
      <p className="break-words">{group.why}</p>
      {multiple && (
        <ol className="divide-y divide-divider">
          {items.map((item, i) => {
            const index = start + i;
            // Per gli scontrini c'è un solo elenco di destinazione. Evita decine di link identici.
            const href = group.kind === 'pos_failed' ? null : causeItemHref(group, index, canWrite);
            const current = index === selected;
            return (
              <li key={href ?? index} className={`break-words tnum ${current ? 'rounded-lg bg-primary-light px-2 text-ink' : ''}`}>
                {href ? (
                  <Link prefetch={false} href={href} id={current ? 'cause' : undefined} aria-current={current ? 'step' : undefined}
                    className={`${rowLink} scroll-mt-24`}>
                    <span>{documents && `${index + 1}. `}{item.label}</span>
                  </Link>
                ) : <p className="py-2">{item.label}</p>}
              </li>
            );
          })}
        </ol>
      )}
      {documents && group.items.length > documentsPerPage && (
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          {start > 0 && <Link className={rowLink} prefetch={false} href={documentPage(group, start - documentsPerPage)}>Precedenti</Link>}
          <span className="tnum">{start + 1}–{end} di {group.items.length}</span>
          {end < group.items.length && <Link className={rowLink} prefetch={false} href={documentPage(group, end)}>Successivi</Link>}
        </div>
      )}
      {canWrite && (
        <p data-testid="cause-channel" data-where={group.channel.where} className="mt-1 break-words">
          {group.channel.where === 'site' ? group.channel.reason
            : group.kind === 'counter_negative' ? 'In chat indica il prodotto e la quantità effettivamente sfornata.'
            : group.kind === 'lots_excess' ? 'In chat indica l’ingrediente, la quantità contata e l’unità di misura.'
            : <>In chat puoi scrivere «{group.channel.say}».</>}
        </p>
      )}
    </details>
  );
}

export function CauseQueue({ groups, source, canWrite, primary = true, ritorno }: {
  groups: CauseGroup[];
  source: SectionSource;
  canWrite: boolean;
  primary?: boolean;
  ritorno?: QueueReturn;
}) {
  const totals = queueTotals(groups);
  const posCount = groups.reduce((n, g) => n + (g.kind === 'pos_failed' ? g.count : 0), 0);
  const returning = groups.some(g => g.kind === 'document' && g.id === ritorno?.causa);
  return (
    <section id={returning ? undefined : 'cause'} aria-labelledby="cause-queue-title" data-testid="cause-queue"
      data-causes={totals.causes} className="scroll-mt-24 space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <h2 id="cause-queue-title" className="text-xl font-bold">{FACT_LABELS.to_verify}</h2>
        {groups.length > 0 && (
          <p data-testid="cause-queue-summary" className="f0b-label tnum text-ink-muted">
            {totals.causes} {totals.causes === 1 ? 'causa' : 'cause'} · {totals.occurrences} {totals.occurrences === 1 ? 'elemento' : 'elementi'}
          </p>
        )}
      </div>
      {!canWrite && groups.length > 0 && <p className="f0b-label text-ink-muted">Sola lettura. Per le correzioni rivolgiti al titolare.</p>}
      {posCount >= POS_EVENT_LIMIT && (
        <p className="f0b-label text-warning-strong">Il conteggio include solo gli ultimi {POS_EVENT_LIMIT} scontrini con problemi.</p>
      )}
      {ritorno?.documento && !returning && source.state === 'ok' && (
        <p role="status" className="text-ink-muted">Il gruppo di documenti non compare più tra le verifiche aperte.</p>
      )}
      {groups.length > 0 && (
        <ol className="divide-y divide-divider">
          {groups.map((g, index) => {
            const selected = returnIndex(g, ritorno);
            const multiple = g.items.length > 1;
            const target = g.kind === 'document' || !canWrite
              ? causeItemHref(g, selected ?? 0, canWrite)
              : g.fix.href;
            const label = g.kind === 'document' && selected !== null && multiple
              ? `Apri documento ${selected + 1} di ${g.count}`
              : canWrite || g.kind === 'document' ? g.fix.label
              : multiple ? 'Apri la prima scheda' : 'Apri la scheda';
            return (
              <li key={g.id} data-testid="cause-group" data-kind={g.kind} data-count={g.count} className="pt-3 first:pt-0">
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                  <div className="min-w-0 grow basis-56">
                    <h3 className="break-words font-semibold">{g.title}</h3>
                    {!multiple && <p className="f0b-label break-words tnum text-ink-muted">{g.items[0]?.label}</p>}
                    {g.fix.resolvesAll && g.count > 1 && (
                      <p data-testid="cause-one-fix" className="f0b-label font-semibold text-success-strong">
                        Un collegamento sblocca tutte le {g.count} righe.
                      </p>
                    )}
                  </div>
                  {target && (
                    <Link href={target} prefetch={false} id={selected !== null && !multiple ? 'cause' : undefined}
                      data-testid="cause-fix" className={`inline-flex min-h-11 max-w-full scroll-mt-24 items-center rounded-lg px-4 py-2 font-semibold ${primary && index === 0 && canWrite ? fixPrimary : fixSecondary}`}>
                      <span className="min-w-0 break-words">{label}</span>
                    </Link>
                  )}
                </div>
                <CauseDetails group={g} canWrite={canWrite} selected={selected} />
              </li>
            );
          })}
        </ol>
      )}
      {!groups.length && <p className="text-ink-muted">{source.state === 'ok' ? 'Nessuna eccezione aperta.' : 'Verifiche incomplete. Riprova a leggere le fonti mancanti.'}</p>}
      {returning && ritorno?.documento && <DocumentQueueFocus key={ritorno.documento} />}
      <SourceStamp source={source} retryHref="/activity?coda=oggi#cause" section="eccezioni-per-causa" />
    </section>
  );
}
