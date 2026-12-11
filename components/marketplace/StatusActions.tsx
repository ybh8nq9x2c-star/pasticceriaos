'use client';

// Renders only the status transitions the current side is allowed to perform.
// The DB trigger + service re-enforce this; this is just UX.
// Un comando alla volta: i pulsanti si bloccano finché la risposta non arriva, e un
// comando ripetuto (doppio tocco, collega più svelto) torna come esito, non come errore.

import { useActionState } from 'react';
import { IDLE_STATE, type ActionState } from '@/lib/utils';
import { changeOrderStatusAction } from '@/modules/marketplace/actions';
import {
  ORDER_ACTION_LABELS, canTransition,
  type MarketplaceOrderStatus, type AccountType,
} from '@/modules/marketplace/types';

const ALL: MarketplaceOrderStatus[] = [
  'draft', 'submitted', 'accepted', 'in_preparation', 'shipped', 'delivered', 'cancelled',
];

async function changeStatusSafely(prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    return await changeOrderStatusAction(prev, formData);
  } catch {
    // Rete caduta: la risposta non è arrivata, il cambio può esserci stato o no. Ripetere è
    // sicuro: se l'ordine è già nello stato chiesto il server lo dice senza rifare nulla.
    return { status: 'error', error: 'Connessione interrotta: lo stato potrebbe non essere cambiato. Riprova, un secondo tocco non lo cambia due volte.' };
  }
}

export function StatusActions({
  orderId, status, side,
}: { orderId: string; status: MarketplaceOrderStatus; side: AccountType }) {
  const [state, formAction, pending] = useActionState(changeStatusSafely, IDLE_STATE);
  const nexts = ALL.filter((to) => canTransition(status, to, side));

  const outcome = (
    <>
      {state.status === 'error' && (
        <p role="alert" data-testid="status-error" className="text-sm text-danger">{state.error}</p>
      )}
      {state.status === 'success' && state.message && (
        <p role="status" data-testid="status-done" className="text-sm text-success">{state.message}</p>
      )}
    </>
  );

  if (nexts.length === 0) {
    return (
      <div className="space-y-2">
        {outcome}
        <p className="text-sm text-ink-muted">Nessuna azione disponibile in questo stato.</p>
      </div>
    );
  }

  return (
    <form action={formAction} className="space-y-2" aria-busy={pending}>
      <input type="hidden" name="orderId" value={orderId} />
      {outcome}
      <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2">
        {nexts.map((to) => (
          <button
            key={to}
            type="submit"
            name="toStatus"
            value={to}
            disabled={pending}
            className={
              to === 'cancelled'
                ? 'w-full sm:w-auto px-4 py-3 min-h-[48px] rounded-xl border border-danger-soft text-danger text-sm font-semibold hover:bg-danger-light disabled:opacity-60'
                : 'inline-flex items-center justify-center w-full sm:w-auto px-4 py-3 min-h-[48px] rounded-lg bg-primary text-primary-fg text-sm font-semibold hover:bg-primary-hover disabled:opacity-60'
            }
          >
            {ORDER_ACTION_LABELS[to]}
          </button>
        ))}
      </div>
    </form>
  );
}
