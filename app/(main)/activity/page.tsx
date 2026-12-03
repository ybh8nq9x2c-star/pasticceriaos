// =============================================================================
// app/(main)/activity/page.tsx — «Attività» (UX-21, U1.7).
// Feed della tabella `notifications`: conferme e segnalazioni dal portale
// fornitore, documenti allegati, avvisi scadenze, anomalie della riconciliazione
// notturna. La campanella resta l'indicatore delle scorte sotto soglia.
// =============================================================================

import type { Metadata } from 'next';
import Link from 'next/link';
import { Activity as ActivityIcon, AlertTriangle, Info, OctagonAlert } from 'lucide-react';
import { getLastNightlyCheck, listActivity } from '@/modules/activity/service';
import { activityCta, activityHref, groupByDay, nightlyCheckText } from '@/modules/activity/display';
import type { ActivityKind } from '@/modules/activity/types';
import { PageHeader } from '@/components/ui/PageHeader';
import { EmptyState } from '@/components/ui/EmptyState';
import { MarkAllReadButton } from './MarkAllReadButton';
import { cn } from '@/lib/utils';
import { TodayFocusBlock } from '@/components/today/TodayFocusBlock';
import { readTodayFocus } from '../dashboard/read-today-focus';
import { ChannelProposals } from '@/components/today/ChannelProposals';
import { listMyProposals } from '@/modules/whatsapp/site';
import { CauseQueue } from '@/components/today/CauseQueue';
import { readDecisionQueue } from '@/modules/activity/queue-service';

export const metadata: Metadata = { title: 'Attività' };

const KIND_UI: Record<ActivityKind, { icon: typeof Info; tone: string; label: string }> = {
  info:  { icon: Info,          tone: 'text-info-strong',    label: 'Informazione' },
  warn:  { icon: AlertTriangle, tone: 'text-warning-strong', label: 'Da controllare' },
  error: { icon: OctagonAlert,  tone: 'text-danger',         label: 'Urgente' },
};

function fmtTime(iso: string) {
  return new Date(iso).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
}

export default async function ActivityPage({ searchParams }: { searchParams: Promise<{ coda?: string }> }) {
  const { coda } = await searchParams;
  if (coda === 'oggi') {
    // Le proposte della chat non sono un requisito della coda: se il canale non risponde, la coda resta.
    // R5: le eccezioni arrivano raggruppate per causa (una causa, una correzione), dopo le proposte aperte.
    const [{ focus, orgId, userId, canWrite }, proposals, queue] = await Promise.all([readTodayFocus(), listMyProposals().catch(() => []), readDecisionQueue()]);
    return (
      <div className="f0b-page mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
        <PageHeader title="Da confermare" subtitle="Proposte aperte ed eccezioni che aspettano una decisione, raggruppate per causa." />
        <ChannelProposals proposals={proposals} />
        <CauseQueue groups={queue.groups} source={queue.source} canWrite={canWrite} />
        <TodayFocusBlock focus={focus} orgId={orgId} userId={userId} queue coveredByQueue={queue.groups.map((g) => g.kind)} />
        <Link href="/activity" className="inline-flex min-h-[44px] items-center font-semibold text-primary hover:underline">Vedi attività</Link>
      </div>
    );
  }
  if (coda === 'operazioni') {
    return (
      <div className="f0b-page mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
        <PageHeader title="Ordini e documenti" />
        <ul className="divide-y divide-divider rounded-xl border border-border bg-surface-2 px-5">
          <li><Link href="/orders" className="inline-flex min-h-[44px] items-center font-semibold text-primary hover:underline">Ordini in corso</Link></li>
          <li><Link href="/documents" className="inline-flex min-h-[44px] items-center font-semibold text-primary hover:underline">Documenti da verificare</Link></li>
          <li><Link href="/dashboard/dettaglio" className="inline-flex min-h-[44px] items-center font-semibold text-primary hover:underline">Dettaglio di oggi e primi passi</Link></li>
        </ul>
      </div>
    );
  }

  const [items, nightly] = await Promise.all([
    listActivity(50),
    // best-effort: senza 065 applicata la pagina resta utilizzabile
    getLastNightlyCheck().catch(() => undefined),
  ]);
  const check = nightly === undefined ? null : nightlyCheckText(nightly, new Date());
  const unread = items.filter((i) => !i.read).length;
  const groups = groupByDay(items, new Date());
  const latest = items[0]?.createdAt ?? null;

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-3xl mx-auto space-y-6">
      <PageHeader
        title="Attività"
        subtitle="Cosa è successo fuori dalle tue mani: fornitori, documenti, scadenze e controlli notturni."
        action={unread > 0 ? <MarkAllReadButton /> : undefined}
      />

      <div className="flex flex-wrap gap-x-4">
        <Link href="/activity?coda=oggi#coda" className="inline-flex min-h-[44px] items-center font-semibold text-primary hover:underline">Cose da fare oggi</Link>
        <Link href="/dashboard/dettaglio#da-riprendere" className="inline-flex min-h-[44px] items-center font-semibold text-primary hover:underline">Bozze e dettaglio di oggi</Link>
      </div>

      {check && (
        <p
          role="status"
          className={cn(
            'rounded-xl border px-4 py-2.5 text-sm',
            check.tone === 'ok' && 'border-success-soft bg-success-light text-success-strong',
            check.tone === 'warn' && 'border-warning-soft bg-warning-light text-warning-strong',
            (check.tone === 'stale' || check.tone === 'none') && 'border-border bg-surface-2 text-ink',
          )}
        >
          {check.text}
        </p>
      )}

      <p className="text-sm text-ink-muted">
        {latest
          ? <>Ultimo avviso ricevuto: <strong className="text-ink">{new Date(latest).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</strong>{unread > 0 ? <> · {unread} da leggere</> : null}.</>
          : 'Nessun avviso ricevuto finora.'}
        {' '}Le scorte sotto soglia restano sulla campanella.
      </p>

      {items.length === 0 ? (
        <EmptyState
          icon={ActivityIcon}
          title="Nessuna attività"
          description="Qui compariranno conferme e segnalazioni dei fornitori dal portale, documenti allegati, avvisi sui lotti in scadenza e anomalie dei controlli notturni."
        />
      ) : (
        groups.map((g) => (
          <section key={g.label} aria-label={g.label} className="space-y-2">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-ink-muted first-letter:uppercase">{g.label}</h2>
            <ul className="bg-surface-2 rounded-2xl border border-border divide-y divide-divider overflow-hidden">
              {g.items.map((it) => {
                const ui = KIND_UI[it.kind] ?? KIND_UI.info;
                const Icon = ui.icon;
                const href = activityHref(it);
                const cta = activityCta(href);
                return (
                  <li key={it.id} className={cn('px-4 py-3.5 flex gap-3', !it.read && 'bg-primary-light/30')}>
                    <Icon size={18} className={cn('mt-0.5 shrink-0', ui.tone)} aria-label={ui.label} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-3">
                        <p className={cn('text-sm text-ink', !it.read && 'font-semibold')}>
                          {!it.read && <span className="sr-only">Da leggere: </span>}
                          {it.title}
                        </p>
                        <span className="shrink-0 text-xs font-mono text-ink-muted">{fmtTime(it.createdAt)}</span>
                      </div>
                      {it.message && (
                        <p className="mt-1 whitespace-pre-line text-sm text-ink-muted">{it.message}</p>
                      )}
                      {href && cta && (
                        <Link
                          href={href}
                          className="mt-1.5 inline-flex min-h-[44px] items-center text-sm font-semibold text-primary hover:underline"
                        >
                          {cta} →
                        </Link>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}
