'use client';

import Link from 'next/link';

// Le proposte aperte in chat, nello stesso stato, confermabili dal sito.
// Chi conferma per primo (qui o in chat) chiude la proposta: l'altro pulsante
// trova l'esito già scritto. Vedi modules/whatsapp/site.ts.
// Esito visibile (T8): dopo la conferma `router.refresh()` rilegge le proposte aperte e quella appena chiusa
// non c'è più. Prima la scheda spariva con il suo esito dopo 50–70 ms; ora resta, chiusa e con l'esito, finché
// non si lascia la pagina. Le proposte chiuse qui sono tenute nello stato del client, nella stessa posizione.
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { cancelProposalAction, confirmProposalAction, type ProposalActionResult } from '@/modules/whatsapp/site-actions';
import type { SiteProposal } from '@/modules/whatsapp/site';

type Closed = { tone: 'done' | 'info' | 'error'; lines: string[] };

function ProposalCard({ initial, onClosed }: { initial: SiteProposal; onClosed: () => void }) {
  const router = useRouter();
  const [proposal, setProposal] = useState(initial);
  const [closed, setClosed] = useState<Closed | null>(null);
  const [changed, setChanged] = useState(false);
  const [pending, start] = useTransition();

  const settle = (result: ProposalActionResult) => {
    if (result.outcome === 'applied') { setClosed({ tone: 'done', lines: result.lines }); onClosed(); router.refresh(); return; }
    if (result.outcome === 'changed') { setProposal(result.proposal); setChanged(true); return; }
    if (result.outcome === 'error') { setClosed({ tone: 'error', lines: [result.message] }); return; }
    setClosed({ tone: 'info', lines: result.message.split('\n') });
    onClosed();
    router.refresh();
  };
  const act = (action: typeof confirmProposalAction) => start(async () => settle(await action({ id: proposal.id, revision: proposal.revision })));

  return (
    <li data-testid="channel-proposal" data-action={proposal.actionId} className="space-y-2 py-4 first:pt-0 last:pb-0">
      <p className="f0b-label font-bold text-primary">{proposal.status === 'applying' ? 'Conferma senza esito' : proposal.where === 'app' ? 'Bozza aperta nell’app' : 'Proposta dalla chat'}</p>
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
          {proposal.actionId === 'production.plan_check' && proposal.status === 'open' && (
            // Simulazione del piano: si apre la pagina con le stesse quantità (e lì si corregge).
            <Link href={`/production/simula?proposta=${proposal.id}`}
              className="inline-flex min-h-[44px] items-center rounded-lg border border-border px-4 py-2 font-semibold text-primary hover:bg-surface-offset">
              Apri la simulazione
            </Link>
          )}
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
  // Proposte chiuse da questa pagina: restano in elenco (con l'esito) anche quando la rilettura non le porta più,
  // nella posizione che avevano (stessa chiave → stesso componente, stesso esito).
  const [closedHere, setClosedHere] = useState<{ p: SiteProposal; at: number }[]>([]);
  const shown = [...proposals];
  for (const c of closedHere) if (!shown.some((x) => x.id === c.p.id)) shown.splice(Math.min(c.at, shown.length), 0, c.p);
  const closer = (p: SiteProposal, at: number) => () =>
    setClosedHere((cur) => (cur.some((c) => c.p.id === p.id) ? cur : [...cur, { p, at }]));
  if (shown.length === 0) return null;
  return (
    // data-open: proposte aperte nell'ultima lettura del server (dopo una conferma scende quando arriva la rilettura).
    <section aria-labelledby="channel-proposals-title" data-testid="channel-proposals" data-open={proposals.length} className="space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5">
      <h2 id="channel-proposals-title" className="text-xl font-bold">Aperte in chat</h2>
      <p className="text-ink-muted">Le stesse proposte che hai in chat: confermale qui o lì, valgono una volta sola.</p>
      <ul className="divide-y divide-divider">
        {shown.map((p, i) => <ProposalCard key={`${p.id}:${p.revision}`} initial={p} onClosed={closer(p, i)} />)}
      </ul>
    </section>
  );
}
