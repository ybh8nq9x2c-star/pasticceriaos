// =============================================================================
// app/(main)/activity/page.tsx — Da confermare, ricevute e avvisi.
// Feed della tabella `notifications`: conferme e segnalazioni dal portale
// fornitore, documenti allegati, avvisi scadenze, anomalie della riconciliazione
// notturna. La campanella include gli avvisi e le segnalazioni di Magazzino.
// =============================================================================

import type { Metadata } from 'next';
import Link from 'next/link';
import { Activity as ActivityIcon, AlertTriangle, Info, OctagonAlert } from 'lucide-react';
import { getLastNightlyCheck, listActivity, countUnreadActivity } from '@/modules/activity/service';
import { activityCta, activityHref, groupByDay, nightlyCheckText } from '@/modules/activity/display';
import type { ActivityKind } from '@/modules/activity/types';
import { PageHeader } from '@/components/ui/PageHeader';
import { EmptyState } from '@/components/ui/EmptyState';
import { MarkAllReadButton } from './MarkAllReadButton';
import { cn } from '@/lib/utils';
import { readChannel } from '../dashboard/read-channel';
import { myOpenWork, myReceipts } from '@/modules/whatsapp/work-service';
import { requireSession } from '@/modules/identity/service';
import { WaitingQuestions } from '@/components/today/WaitingQuestions';
import { ReadySnapshot } from '@/components/today/ReadyBadge';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { decisionState, splitPendingSales } from '@/modules/activity/decision-state';
import { getHomePulse } from '@/modules/reporting/pulse-service';
import { businessToday } from '@/lib/business-calendar';
import { HomeLive } from '@/components/today/HomeLive';
import { PendingSales } from '@/components/today/Shift';
import { listOrderAccounts } from '@/modules/customers/quote-service';
import { getSalesRegime } from '@/modules/sales/analytics';
import { pendingSales } from '@/modules/reporting/shift';
import { ChannelProposals, ReceiptLine } from '@/components/today/ChannelProposals';
import { listMyProposals, readLinkedProposal } from '@/modules/whatsapp/site';
import { CauseQueue } from '@/components/today/CauseQueue';
import { readDecisionQueue } from '@/modules/activity/queue-service';

type Query = {
  coda?: string; proposta?: string; revisione?: string; vista?: string;
  causa?: string; indice?: string; documento?: string;
};

export async function generateMetadata({ searchParams }: { searchParams: Promise<Query> }): Promise<Metadata> {
  const { coda, proposta, vista } = await searchParams;
  if (coda === 'operazioni') return { title: 'Ordini e documenti' };
  if (coda !== 'oggi') return { title: 'Avvisi' };
  return { title: proposta !== undefined ? 'Proposta dalla chat' : vista === 'ricevute' ? 'Ricevute' : 'Da confermare' };
}

const queueUrl = '/activity?coda=oggi';

function QueueHeader({ history = false }: { history?: boolean }) {
  const tab = (selected: boolean) => cn('inline-flex min-h-11 items-center border-b-2 px-1 font-semibold',
    selected ? 'border-primary text-primary' : 'border-transparent text-ink-muted hover:text-primary');
  return (
    <header id="coda" className="scroll-mt-20 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <h1 className="text-2xl font-bold sm:text-3xl">Da confermare</h1>
        <Link href="/dashboard#attivita" className="link inline-flex min-h-11 items-center font-semibold">Attività del turno</Link>
      </div>
      <nav aria-label="Decisioni e ricevute" className="flex flex-wrap gap-x-6 border-b border-border">
        <Link href={queueUrl} className={tab(!history)} aria-current={!history ? 'page' : undefined}>Aperte</Link>
        <Link prefetch={false} href={queueUrl + '&vista=ricevute'} className={tab(history)} aria-current={history ? 'page' : undefined}>Ricevute</Link>
      </nav>
    </header>
  );
}

async function RecentReceipts() {
  const receipts = await myReceipts().catch(() => null);
  const at = new Date().toISOString();
  return (
    <section className="space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5" data-testid="recent-receipts">
      <h2 className="text-xl font-bold">Le tue ultime 5 ricevute</h2>
      {receipts?.length === 0 && <p className="text-ink-muted">Non hai ancora ricevute.</p>}
      {receipts?.map(r => (
        <details key={r.id} className="break-words border-b border-divider pb-1">
          <summary className="min-h-11 cursor-pointer py-2 font-semibold">{new Date(r.at).toLocaleString('it-IT', { timeZone: 'Europe/Rome', dateStyle: 'short', timeStyle: 'short' })} · {r.lines[0]}</summary>
          {r.lines.slice(1).map((line, i) => <p key={i}><ReceiptLine line={line} /></p>)}
        </details>
      ))}
      <SourceStamp source={receipts ? { state: 'ok', at } : { state: 'unavailable', missing: ['ricevute'], at }}
        retryHref={queueUrl + '&vista=ricevute'} section="ricevute-personali" />
    </section>
  );
}

const KIND_UI: Record<ActivityKind, { icon: typeof Info; tone: string; label: string }> = {
  info:  { icon: Info,          tone: 'text-info-strong',    label: 'Informazione' },
  warn:  { icon: AlertTriangle, tone: 'text-warning-strong', label: 'Da controllare' },
  error: { icon: OctagonAlert,  tone: 'text-danger',         label: 'Urgente' },
};

function fmtTime(iso: string) {
  return new Date(iso).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
}

export default async function ActivityPage({ searchParams }: { searchParams: Promise<Query> }) {
  const { coda, proposta, revisione, vista, causa, indice, documento } = await searchParams;
  if (coda === 'oggi') {
    // Prima l’impronta, poi le righe. Così un cambio durante la lettura verrà rilevato da HomeLive.
    const today = businessToday();
    const inQueue = proposta === undefined && vista !== 'ricevute';
    const pulse = await getHomePulse(today, { decisions: inQueue, reuseOpenWork: inQueue }).catch(() => null);
    // Nel passaggio dalla chat non affiancare mai un altro pulsante di conferma,
    // nemmeno se la riga indicata nel link non è più disponibile.
    if (proposta !== undefined) {
      const selected = await readLinkedProposal(proposta, revisione).catch(() => null);
      return (
        <div className="f0b-page mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
          <PageHeader title={selected?.kind === 'receipt' ? 'Ricevuta' : 'Proposta dalla chat'} />
          <HomeLive pulse={pulse} />
          {!selected ? <p role="alert">Non riesco a leggere la proposta. Controlla l’esito in chat prima di riprovare.</p>
            : selected.kind === 'open' ? (
              <>
                {selected.changed && <p role="alert" className="font-semibold text-warning-strong">Il riepilogo è cambiato da quando hai ricevuto il link. Controlla i dati aggiornati.</p>}
                <ChannelProposals key={selected.proposal.id} proposals={[selected.proposal]} canWrite={selected.canWrite} focused />
              </>
            ) : (
              <section role="status" className="space-y-2 break-words rounded-xl border border-border bg-surface-2 p-4">
                {selected.lines.map((line, i) => <p key={i}><ReceiptLine line={line} /></p>)}
              </section>
            )}
          <Link href="/activity?coda=oggi" className="inline-flex min-h-[44px] items-center font-semibold text-primary link">Tutte le proposte e le ricevute</Link>
        </div>
      );
    }
    if (!inQueue) {
      return (
        <div className="f0b-page mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
          <HomeLive pulse={pulse} />
          <QueueHeader history />
          <RecentReceipts />
          <Link className="link inline-flex min-h-11 items-center" href="/activity">Avvisi della pasticceria</Link>
        </div>
      );
    }

    // Nessuna lettura del piano, dei costi o dello storico in questa vista.
    const { userId, organizationId, role } = await requireSession();
    const canWrite = role !== 'viewer';
    const [channel, proposals, queue, work, sales] = await Promise.all([
      readChannel(organizationId, role).catch(() => null),
      listMyProposals().catch(() => null),
      readDecisionQueue({ site: true }),
      myOpenWork().catch(() => null),
      getSalesRegime().then(async r => r.regime === 'manual'
        ? pendingSales(await listOrderAccounts(undefined, 'delivered'), true).reverse() : []).catch(() => null),
    ]);
    const telegram = channel?.kind === 'telegram_active' ? channel.href : undefined;
    const groups = splitPendingSales(sales ?? [], today);
    const status = decisionState({ canWrite, proposals, work, sales, queue });
    const twoColumns = (!!proposals?.length || !!work?.questions.length || !!sales?.length) && !!queue.groups.length;
    return (
      <div className={cn('f0b-page mx-auto space-y-4 p-4 sm:p-6', twoColumns ? 'max-w-6xl' : 'max-w-3xl')}>
        <HomeLive pulse={pulse} decisions />
        <ReadySnapshot count={status.ready} />
        <QueueHeader />
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <p role="status" className="font-semibold">{status.label}</p>
          <SourceStamp source={status.source} retryHref={queueUrl} section="decisioni" />
        </div>
        {status.source.state !== 'ok' && <p role="alert" className="text-warning-strong">Elenco incompleto. Verifica gli esiti prima di ripetere un’operazione.</p>}
        <div className={twoColumns ? 'grid items-start gap-4 lg:grid-cols-2' : 'space-y-4'}>
          <div className="min-w-0 space-y-4 empty:hidden">
            <ChannelProposals key={`${organizationId}:${userId}`} proposals={proposals ?? []} telegram={telegram} canWrite={canWrite} />
            <WaitingQuestions questions={work?.questions ?? []} telegram={telegram} key={`domande:${organizationId}:${userId}`} />
            <PendingSales accounts={groups.today} canWrite={canWrite} heading={`Ritiri di oggi · ${groups.today.length === 1 ? '1 vendita da verificare' : `${groups.today.length} vendite da verificare`}`} />
            {groups.past.length > 0 && (
              <details className="rounded-xl border border-border bg-surface-2 p-4">
                <summary className="min-h-11 cursor-pointer py-2 font-bold">Vendite dei ritiri arretrati · {groups.past.length}</summary>
                <PendingSales accounts={groups.past} canWrite={canWrite} />
              </details>
            )}
            <PendingSales accounts={groups.future} canWrite={canWrite} heading="Ritiri di altri giorni · vendite da verificare" />
          </div>
          {(queue.groups.length > 0 || queue.source.state !== 'ok' || documento || causa) && (
            <CauseQueue groups={queue.groups} source={queue.source} canWrite={canWrite}
              primary={!proposals?.some(p => !p.original)} ritorno={{ causa, indice, documento }} />
          )}
        </div>
        <Link href="/activity" className="inline-flex min-h-11 items-center font-semibold text-primary link">Avvisi della pasticceria</Link>
      </div>
    );
  }
  if (coda === 'operazioni') {
    return (
      <div className="f0b-page mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
        <PageHeader title="Ordini e documenti" />
        <ul className="divide-y divide-divider rounded-xl border border-border bg-surface-2 px-5">
          <li><Link href="/orders" className="inline-flex min-h-[44px] items-center font-semibold text-primary link">Ordini in corso</Link></li>
          <li><Link href="/documents" className="inline-flex min-h-[44px] items-center font-semibold text-primary link">Documenti da verificare</Link></li>
          <li><Link href="/dashboard/dettaglio" className="inline-flex min-h-[44px] items-center font-semibold text-primary link">Dettaglio di oggi e primi passi</Link></li>
        </ul>
      </div>
    );
  }

  const [outstanding, items, nightly] = await Promise.all([
    countUnreadActivity().catch(() => undefined),
    listActivity(50),
    // best-effort: senza 065 applicata la pagina resta utilizzabile
    getLastNightlyCheck().catch(() => undefined),
  ]);
  const check = nightly === undefined ? null : nightlyCheckText(nightly, new Date());
  const unread = outstanding ?? items.filter((i) => !i.read).length;
  const groups = groupByDay(items, new Date());
  const latest = items[0]?.createdAt ?? null;

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-3xl mx-auto space-y-6">
      <PageHeader
        title="Avvisi"
        subtitle="Aggiornamenti su fornitori, documenti, scadenze e controlli notturni."
        action={<MarkAllReadButton unread={unread} />}
      />

      <div className="flex flex-wrap gap-x-4">
        <Link href="/activity?coda=oggi" className="inline-flex min-h-[44px] items-center font-semibold text-primary link">Da confermare</Link>
        <Link href="/dashboard/dettaglio#da-riprendere" className="inline-flex min-h-[44px] items-center font-semibold text-primary link">Bozze e dettaglio di oggi</Link>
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
        {' '}Le scorte da controllare restano in Magazzino.
      </p>

      {items.length === 0 ? (
        <EmptyState
          icon={ActivityIcon}
          title="Nessun avviso"
          description="Qui compariranno conferme e segnalazioni dei fornitori dal portale, documenti allegati, avvisi sui lotti in scadenza e anomalie dei controlli notturni."
        />
      ) : (
        groups.map((g) => (
          <section key={g.label} aria-label={g.label} className="space-y-2">
            <h2 className="text-xs font-semibold text-ink-muted first-letter:uppercase">{g.label}</h2>
            <ul className="bg-surface-2 rounded-xl border border-border divide-y divide-divider overflow-hidden">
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
                          className="mt-1.5 inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link"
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
