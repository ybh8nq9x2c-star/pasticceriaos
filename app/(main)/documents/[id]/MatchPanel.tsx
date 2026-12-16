'use client';

import { useActionState } from 'react';
import { IDLE_STATE, type ActionState } from '@/lib/utils';
import { runMatchingAction } from '@/modules/documents/actions';
import { SubmitButton } from '@/components/ui/SubmitButton';

export function MatchPanel({ documentId, currentOrderId, sharedOrder, orders }: {
  documentId: string;
  currentOrderId: string | null;
  sharedOrder: boolean;
  orders: { id: string; label: string }[];
}) {
  const [state, formAction] = useActionState<ActionState, FormData>(runMatchingAction.bind(null, documentId), IDLE_STATE);
  const automatic = !currentOrderId && sharedOrder;
  const includeCurrent = currentOrderId && !orders.some(o => o.id === currentOrderId);
  return (
    <form action={formAction} className="space-y-3">
      <label className="block text-sm text-ink-muted">
        {orders.length === 30 ? 'Ultimi 30 ordini disponibili' : 'Ordine da confrontare'}
        <select
          name="purchaseOrderId"
          defaultValue={currentOrderId ?? ''}
          required={!automatic}
          className="mt-1 min-h-11 w-full min-w-0 truncate rounded-lg border border-border bg-surface-2 px-3 py-2 text-base text-ink focus:outline-none focus:ring-2 focus:ring-focus-ring sm:text-sm"
        >
          {!currentOrderId && <option value="">{automatic ? 'Ordine condiviso collegato' : 'Scegli un ordine'}</option>}
          {includeCurrent && <option value={currentOrderId}>Ordine collegato #{currentOrderId.slice(0, 8)}</option>}
          {orders.map(o => (
            <option key={o.id} value={o.id}>{o.label}{o.id === currentOrderId ? ' · collegato' : ''}</option>
          ))}
        </select>
      </label>
      <p className="text-xs text-ink-muted">Il confronto segnala le differenze di quantità e prezzo.</p>
      <SubmitButton
        pendingLabel="Verifico…"
        className="min-h-11 w-full rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-fg transition-colors hover:bg-primary-hover"
      >
        {currentOrderId ? 'Rifai il confronto' : 'Associa e verifica'}
      </SubmitButton>
      {state.status === 'error' && <p role="alert" className="text-sm text-danger">{state.error}</p>}
      {state.status === 'success' && <p role="status" className="text-sm text-success-strong">{state.message}</p>}
    </form>
  );
}
