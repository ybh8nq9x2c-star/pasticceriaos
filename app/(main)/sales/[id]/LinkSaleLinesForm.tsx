'use client';

// =============================================================================
// <LinkSaleLinesForm> — V5 (vecchio U4): «Collega e aggiorna» sul posto.
// Per ogni riga registrata ma non scalata si sceglie la ricetta; il comando
// collega e scala il banco per la quantità venduta (RPC esistente
// relink_sale_lines). L'esito resta accanto al comando.
// =============================================================================

import { useActionState } from 'react';
import Link from 'next/link';
import { linkSaleLinesAction } from '@/modules/sales/actions';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { IDLE_STATE } from '@/lib/utils';

export function LinkSaleLinesForm({
  saleId,
  lines,
  recipes,
}: {
  saleId: string;
  lines: { id: string; productName: string; quantity: number }[];
  recipes: { id: string; name: string }[];
}) {
  const [state, action] = useActionState(linkSaleLinesAction.bind(null, saleId), IDLE_STATE);
  const guess = (name: string) => recipes.find((r) => r.name.toLowerCase() === name.trim().toLowerCase())?.id ?? '';

  return (
    <form action={action} id="collega" className="scroll-mt-24 rounded-xl border border-warning-soft bg-surface-2 p-4 space-y-3" data-testid="sale-link-form">
      <div>
        <h2 className="text-base font-bold text-ink">Collega e aggiorna il banco</h2>
        <p className="text-xs text-ink-muted">
          Scegli la ricetta di ogni riga: alla conferma il banco scala la quantità venduta. Le righe senza scelta restano da collegare.
        </p>
      </div>
      <ul className="space-y-2">
        {lines.map((l) => (
          <li key={l.id} className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 text-sm text-ink">
              {l.productName} <span className="font-mono text-ink-muted">×{l.quantity}</span>
            </span>
            <label className="sr-only" htmlFor={`recipe_${l.id}`}>Ricetta per {l.productName}</label>
            <select
              id={`recipe_${l.id}`}
              name={`recipe_${l.id}`}
              defaultValue={guess(l.productName)}
              className="h-11 min-w-[12rem] flex-1 rounded-lg border border-border bg-surface-2 px-2 text-sm"
            >
              <option value="">Scegli ricetta…</option>
              {recipes.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton
          pendingLabel="Collego…"
          className="inline-flex items-center justify-center h-11 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-fg hover:bg-primary-hover"
        >
          Collega e aggiorna
        </SubmitButton>
        {state.status === 'success' && <p role="status" className="text-sm text-success-strong">{state.message}</p>}
        {state.status === 'error' && <p role="alert" className="text-sm text-danger">{state.error}</p>}
      </div>
      <p className="text-xs text-ink-muted">
        Per collegare il prodotto anche alle vendite future della cassa usa{' '}
        <Link href="/sales/pos#mappatura" className="text-primary underline">Cassa → Collega i prodotti</Link>.
      </p>
    </form>
  );
}
