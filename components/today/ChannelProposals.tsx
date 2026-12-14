'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircle2, ChevronDown, Clock3 } from 'lucide-react';
import { Button, ButtonLink } from '@/components/ui/Button';
import { cancelProposalAction, confirmProposalAction, type ProposalActionResult } from '@/modules/whatsapp/site-actions';
import type { SiteProposal } from '@/modules/whatsapp/site';
import { receiptDestination } from '@/modules/whatsapp/site-link';

type Closed = { applied: boolean; lines: string[] };
type Row = { proposal: SiteProposal; closed?: Closed };
type ClosedRow = { proposal: SiteProposal; closed: Closed; at: number };

const button = '!h-auto min-h-11 max-w-full !whitespace-normal py-2 [overflow-wrap:anywhere]';
const clock = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
});

// Prima gli esiti da verificare. A parità di stato precede la proposta in scadenza.
function byPriority(a: SiteProposal, b: SiteProposal) {
  return Number(b.status === 'applying') - Number(a.status === 'applying')
    || Number(!!a.original) - Number(!!b.original)
    || Date.parse(a.expiresAt) - Date.parse(b.expiresAt)
    || Date.parse(a.createdAt) - Date.parse(b.createdAt)
    || a.id.localeCompare(b.id);
}

export function ReceiptLine({ line }: { line: string }) {
  const link = receiptDestination(line);
  return link ? (
    <>{link.prefix && `${link.prefix} `}<Link className="inline-flex min-h-[44px] items-center font-semibold text-primary link" href={link.href}>{link.label}</Link></>
  ) : <>{line}</>;
}

function Summary({ proposal }: { proposal: SiteProposal }) {
  return (
    <>
      {proposal.lines.length > 0 && (
        <ul className="space-y-1">
          {proposal.lines.map((line, i) => <li key={i} className="break-words tabular-nums"><ReceiptLine line={line} /></li>)}
        </ul>
      )}
      {proposal.notes.map((note, i) => <p key={i} className="break-words text-sm text-ink-muted">{note}</p>)}
    </>
  );
}

function ProposalCard({ initial, closed, onClosed, telegram, canWrite, primary }: {
  initial: SiteProposal;
  closed?: Closed;
  onClosed: (proposal: SiteProposal, result: Closed) => void;
  telegram?: string;
  canWrite: boolean;
  primary: boolean;
}) {
  const router = useRouter();
  const [proposal, setProposal] = useState(initial);
  const [notice, setNotice] = useState('');
  const [interrupted, setInterrupted] = useState(false);
  const [pending, start] = useTransition();
  const [cancelling, setCancelling] = useState(false);
  const checking = proposal.status === 'applying';
  const date = checking ? proposal.createdAt : proposal.expiresAt;
  const origin = proposal.where === 'app' ? 'Bozza nell’app' : proposal.original || 'Dalla chat';

  const settle = (result: ProposalActionResult) => {
    if (result.outcome === 'changed') {
      setProposal(result.proposal);
      setNotice('Il riepilogo è cambiato. Controlla i valori aggiornati prima di confermare.');
      return;
    }
    if (result.outcome === 'pending') {
      setProposal(current => ({ ...current, status: 'applying' }));
      setNotice(result.message);
      router.refresh();
      return;
    }
    if (result.outcome === 'error') setNotice(result.message);
    else onClosed(proposal, result.outcome === 'applied'
      ? { applied: true, lines: result.lines }
      : { applied: false, lines: result.message.split('\n') });
    router.refresh();
  };

  const act = (action: typeof confirmProposalAction) => {
    setCancelling(action === cancelProposalAction);
    start(async () => {
      setNotice('');
      try {
        settle(await action({ id: proposal.id, revision: proposal.revision }));
      } catch {
        // Dopo una risposta persa si rilegge la singola proposta attraverso il link protetto della chat.
        setInterrupted(true);
        setNotice('Connessione interrotta. Controlla l’esito prima di proseguire.');
      }
    });
  };

  return (
    <li data-testid="channel-proposal" data-id={proposal.id} data-action={proposal.actionId} className="min-w-0 space-y-2 py-4 first:pt-0 last:pb-0">
      {!closed && (
        <div className="f0b-label flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-ink-muted">
          <span>{origin}</span>
          <time dateTime={date} className="inline-flex items-center gap-1 tabular-nums">
            <Clock3 size={16} aria-hidden="true" /> {checking ? 'Creata' : 'Scade'} {clock.format(new Date(date))}
          </time>
        </div>
      )}
      <h3 tabIndex={-1} className="scroll-mt-24 break-words text-lg font-bold">{proposal.title}</h3>
      {!closed && <Summary proposal={proposal} />}
      <div role="status" aria-live="polite" aria-atomic="true" className="space-y-1 empty:!mt-0">
        {closed ? (
          <p data-testid="channel-proposal-outcome" className={closed.applied ? 'break-words font-bold text-success-strong' : 'break-words font-semibold'}>
            {closed.applied && <CheckCircle2 className="mr-1 inline-block" size={18} aria-hidden="true" />}
            <ReceiptLine line={closed.lines[0] || (closed.applied ? 'Operazione registrata' : 'Proposta chiusa')} />
          </p>
        ) : (notice || checking) && (
          <p className="break-words font-semibold text-warning-strong">{notice || 'Conferma in corso. Controlla l’esito.'}</p>
        )}
      </div>
      {closed ? (
        <details className="group">
          <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1 font-semibold [&::-webkit-details-marker]:hidden">
            Dettagli <ChevronDown size={18} aria-hidden="true" className="group-open:rotate-180" />
          </summary>
          <div className="space-y-2 break-words pb-1">
            {closed.lines.slice(1).map((line, i) => <p key={i}><ReceiptLine line={line} /></p>)}
            <p className="f0b-label border-t border-divider pt-2 font-bold text-ink-muted">Riepilogo iniziale · {origin}</p>
            <Summary proposal={proposal} />
          </div>
        </details>
      ) : !canWrite ? (
        <p className="text-ink-muted">Sola lettura. Rivolgiti al titolare per confermare.</p>
      ) : interrupted ? (
        <ButtonLink className={button} href={`/activity?coda=oggi&proposta=${proposal.id}&revisione=${proposal.revision}`}>Controlla l’esito</ButtonLink>
      ) : (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {proposal.original ? (
            <p className="break-words font-semibold">
              {checking ? 'Controlla l’esito' : 'Conferma'} in {proposal.original} sul messaggio con il file originale.
              {proposal.original === 'Telegram' && telegram && <a className="ml-2 inline-flex min-h-11 items-center text-primary link" href={telegram} target="_blank" rel="noopener noreferrer">Apri Telegram</a>}
            </p>
          ) : (
            <Button className={`${button} w-full sm:w-auto`} data-next-proposal="" variant={primary ? 'primary' : 'secondary'} disabled={pending} loading={pending && !cancelling} onClick={() => act(confirmProposalAction)}>
              {checking ? 'Verifica l’esito' : proposal.confirmLabel}
            </Button>
          )}
          {proposal.actionId === 'production.plan_check' && !checking && (
            <ButtonLink href={`/production/simula?proposta=${proposal.id}`} className={button}>Apri la simulazione</ButtonLink>
          )}
          {!checking && (
            <Button className={button} variant="ghost" disabled={pending} loading={pending && cancelling} onClick={() => act(cancelProposalAction)}>
              Annulla proposta
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

export function ChannelProposals({ proposals, telegram, canWrite, focused }: { proposals: SiteProposal[]; telegram?: string; canWrite: boolean; focused?: boolean }) {
  // T8: le righe chiuse qui mantengono posto ed esito anche quando router.refresh()
  // le rimuove dalle aperte. Una revisione più recente resta sempre visibile.
  const [closedHere, setClosedHere] = useState<ClosedRow[]>([]);
  const list = useRef<HTMLUListElement>(null);
  const moveFrom = useRef<string | null>(null);
  useEffect(() => {
    const id = moveFrom.current;
    moveFrom.current = null;
    if (!id || !list.current) return;
    const rows = [...list.current.children] as HTMLElement[];
    const index = rows.findIndex(row => row.dataset.id === id);
    if (index < 0) return;
    // Un esito asincrono non deve rubare il focus a chi è già passato ad altro.
    const active = document.activeElement;
    if (active && active !== document.body && !rows[index].contains(active)) return;
    const next = [...rows.slice(index + 1), ...rows.slice(0, index)].find(row => row.querySelector('[data-next-proposal]'));
    // Spostarsi sul titolo, mai sul comando di conferma. Una seconda pressione di Invio resta innocua.
    (next ?? rows[index]).querySelector('h3')?.focus();
  }, [closedHere]);
  const shown: Row[] = [...proposals].sort(byPriority).map(proposal => ({ proposal }));
  for (const row of closedHere) {
    const current = shown.findIndex(({ proposal }) => proposal.id === row.proposal.id);
    if (current < 0) shown.splice(row.at, 0, row);
    else {
      const server = shown[current].proposal;
      if (server.revision <= row.proposal.revision && (server.status === 'open' || row.proposal.status === 'applying' || row.closed.applied)) {
        shown[current] = row;
      }
    }
  }
  if (!shown.length) return null;
  const primary = shown.find(row => !row.closed && !row.proposal.original);

  return (
    <section aria-labelledby="channel-proposals-title" data-testid="channel-proposals" data-open={proposals.length} className="min-w-0 space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5">
      <h2 id="channel-proposals-title" className={focused ? 'sr-only' : 'text-xl font-bold'}>{focused ? 'Riepilogo' : 'Le tue proposte'}</h2>
      <ul ref={list} className="divide-y divide-divider">
        {shown.map((row, at) => (
          <ProposalCard key={`${row.proposal.id}:${row.proposal.revision}:${row.proposal.status}`} initial={row.proposal}
            telegram={telegram} canWrite={canWrite} primary={row === primary} closed={row.closed}
            onClosed={(proposal, closed) => {
              moveFrom.current = proposal.id;
              setClosedHere(current => [
                ...current.filter(item => item.proposal.id !== proposal.id),
                { proposal, closed, at },
              ]);
            }} />
        ))}
      </ul>
    </section>
  );
}
