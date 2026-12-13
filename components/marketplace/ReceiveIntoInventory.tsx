'use client';

// =============================================================================
// components/marketplace/ReceiveIntoInventory.tsx
// CTA lato cliente: registra il carico a magazzino di un ordine marketplace
// consegnato. Idempotente lato DB (nessun doppio movimento al retry).
// =============================================================================

import { useActionState } from 'react';
import Link from 'next/link';
import { IDLE_STATE } from '@/lib/utils';
import { receiveMarketplaceOrderAction } from '@/modules/marketplace/actions';
import { SubmitButton } from '@/components/ui/SubmitButton';

export function ReceiveIntoInventory({
  orderId,
  linkedPurchaseOrderId,
  hasOriginal = false,
}: {
  orderId: string;
  linkedPurchaseOrderId: string | null;
  /** Il fornitore ha inviato il DDT col file: si confronta lì, senza ricaricarlo. */
  hasOriginal?: boolean;
}) {
  const [state, formAction] = useActionState(receiveMarketplaceOrderAction, IDLE_STATE);
  const review = state.status === 'error' ? state.fieldErrors?.repeatReview?.[0] : undefined;

  if (linkedPurchaseOrderId) {
    return (
      <div className="bg-success-light rounded-xl border border-success-soft p-4 sm:p-5">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-full bg-success-light flex items-center justify-center shrink-0">
            <span className="text-success-strong font-bold">✓</span>
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-success-strong">Carico registrato a magazzino</p>
            <p className="text-xs text-ink-muted mt-0.5">
              Movimenti e prezzi ingredienti aggiornati dagli snapshot dell'ordine.
            </p>
          </div>
          <Link
            href={`/orders/${linkedPurchaseOrderId}`}
            className="shrink-0 text-xs font-semibold text-success-strong hover:underline"
          >
            Vedi ricezione →
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-surface-2 rounded-xl border border-border p-4 sm:p-5">
      <h2 className="font-semibold mb-1">Ricezione merce</h2>
      <p className="text-xs text-ink-muted mb-3">
        Il fornitore ha segnato la consegna. Registra il carico: crea i movimenti di
        magazzino e aggiorna i prezzi degli ingredienti con i prezzi reali dell'ordine.
      </p>
      {hasOriginal && (
        <p className="text-xs text-ink mb-3">Prima di registrare, confronta la merce col DDT originale qui sopra.</p>
      )}
      {state.status === 'error' && (
        <div role="alert" className="mb-3 rounded-xl bg-danger-light border border-danger-soft p-3 text-sm text-danger">
          {state.error}
        </div>
      )}
      <form action={formAction}>
        <input type="hidden" name="orderId" value={orderId} />
        {review && <input type="hidden" name="repeatReview" value={review} />}
        <SubmitButton
          pendingLabel="Registrazione…"
          className="inline-flex items-center justify-center gap-2 min-h-[44px] w-full py-3 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover transition-colors"
        >
          {review ? 'È un’altra consegna, registra il carico' : 'Registra carico a magazzino'}
        </SubmitButton>
      </form>
    </div>
  );
}
