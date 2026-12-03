'use client';

// Le proposte aperte in chat, nello stesso stato, confermabili dal sito.
// Chi conferma per primo (qui o in chat) chiude la proposta: l'altro pulsante
// trova l'esito già scritto. Vedi modules/whatsapp/site.ts.
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { cancelProposalAction, confirmProposalAction, type ProposalActionResult } from '@/modules/whatsapp/site-actions';
import type { SiteProposal } from '@/modules/whatsapp/site';

type Closed = { tone: 'done' | 'info' | 'error'; lines: string[] };

function ProposalCard({ initial }: { initial: SiteProposal }) {
  const router = useRouter();
  const [proposal, setProposal] = useState(initial);
  const [closed, setClosed] = useState<Closed | null>(null);
  const [changed, setChanged] = useState(false);
  const [pending, start] = useTransition();

  const settle = (result: ProposalActionResult) => {
    if (result.outcome === 'applied') { setClosed({ tone: 'done', lines: result.lines }); router.refresh(); return; }
    if (result.outcome === 'changed') { setProposal(result.proposal); setChanged(true); return; }
    if (result.outcome === 'error') { setClosed({ tone: 'error', lines: [result.message] }); return; }
    setClosed({ tone: 'info', lines: result.message.split('\n') });
    router.refresh();
  };
  const act = (action: typeof confirmProposalAction) => start(async () => settle(await action({ id: proposal.id, revision: proposal.revision })));

  return (
    <li data-testid="channel-proposal" data-action={proposal.actionId} className="space-y-2 py-4 first:pt-0 last:pb-0">
      <p className="f0b-label font-bold text-primary">{proposal.status === 'applying' ? 'Conferma senza esito' : 'Proposta dalla chat'}</p>
      <p className="break-words font-semibold">{proposal.title}</p>
      <ul className="space-y-1 text-ink-muted">
        {proposal.lines.map((line, i) => <li key={i} className="break-words tabular-nums">{line}</li>)}
      </ul>
      <div role="status" aria-live="polite" className="space-y-1">
        {changed && !closed && <p className="font-semibold text-warning-strong">Il gestionale è cambiato dopo il riepilogo: questo è quello aggiornato.</p>}
        {closed && closed.lines.map((line, i) => (
          <p key={i} data-testid="channel-proposal-outcome" className={closed.tone === 'done' ? 'break-words font-semibold text-success-strong' : closed.tone === 'error' ? 'break-words font-semibold text-danger' : 'break-words text-ink-muted'}>{line}</p>
        ))}
      </div>
      {!closed && (
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={pending} onClick={() => act(confirmProposalAction)}
            className="inline-flex min-h-[44px] items-center rounded-lg bg-primary px-4 py-2 font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-60">
            {proposal.status === 'applying' ? 'Verifica l’esito' : proposal.confirmLabel}
          </button>
          {proposal.status === 'open' && (
            <button type="button" disabled={pending} onClick={() => act(cancelProposalAction)}
              className="inline-flex min-h-[44px] items-center rounded-lg border border-border px-4 py-2 font-semibold hover:bg-surface-offset disabled:opacity-60">
              Annulla
            </button>
          )}
        </div>
      )}
    </li>
  );
}

export function ChannelProposals({ proposals }: { proposals: SiteProposal[] }) {
  if (proposals.length === 0) return null;
  return (
    <section aria-labelledby="channel-proposals-title" data-testid="channel-proposals" className="space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5">
      <h2 id="channel-proposals-title" className="text-xl font-bold">Aperte in chat</h2>
      <p className="text-ink-muted">Le stesse proposte che hai in chat: confermale qui o lì, valgono una volta sola.</p>
      <ul className="divide-y divide-divider">
        {proposals.map((p) => <ProposalCard key={`${p.id}:${p.revision}`} initial={p} />)}
      </ul>
    </section>
  );
}
