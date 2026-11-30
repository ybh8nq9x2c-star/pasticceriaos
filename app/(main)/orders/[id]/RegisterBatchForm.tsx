'use client';

// =============================================================================
// app/(main)/orders/[id]/RegisterBatchForm.tsx
// Registra lotto + scadenza per una riga di un ordine ricevuto (HACCP-lite).
// =============================================================================

import { useActionState } from 'react';
import { IDLE_STATE } from '@/lib/utils';
import { recordBatchAction } from '@/modules/inventory/actions';
import { SubmitButton } from '@/components/ui/SubmitButton';

export function RegisterBatchForm({
  orderId,
  ingredientProductId,
  defaultQuantity,
  unit,
}: {
  orderId: string;
  ingredientProductId: string;
  defaultQuantity: number;
  unit: string;
}) {
  const [state, formAction] = useActionState(recordBatchAction, IDLE_STATE);

  if (state.status === 'success') {
    return <p role="status" className="text-xs font-semibold text-success-strong">Lotto registrato</p>;
  }

  return (
    // Mobile: griglia 2×2 con campi comodi da toccare; da sm: riga compatta.
    <form action={formAction} className="order-batch-form grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
      <input type="hidden" name="purchaseOrderId" value={orderId} />
      <input type="hidden" name="ingredientProductId" value={ingredientProductId} />
      <input type="hidden" name="unit" value={unit} />
      <input
        name="lotNumber"
        type="text"
        aria-label="Numero di lotto"
        placeholder="N° lotto"
        maxLength={100}
        className="col-span-2 min-h-[44px] min-w-0 w-full sm:w-36 rounded-lg border border-border px-2.5 py-2.5 sm:py-1.5 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary-ring"
      />
      <input
        name="expiryDate"
        aria-label="Scadenza"
        type="date"
        required
        className="min-h-[44px] min-w-0 w-full sm:w-40 rounded-lg border border-border px-2.5 py-2.5 sm:py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary-ring"
      />
      <input
        name="quantity"
        type="number"
        step="0.001"
        min="0.001"
        required
        inputMode="decimal"
        aria-label="Quantità"
        defaultValue={defaultQuantity}
        className="min-h-[44px] min-w-0 w-full sm:w-24 rounded-lg border border-border px-2.5 py-2.5 sm:py-1.5 text-sm text-center font-mono focus:outline-none focus:ring-2 focus:ring-primary-ring"
      />
      <SubmitButton className="col-span-2 min-h-[44px] w-full sm:w-auto px-3 py-2.5 sm:py-1.5 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover">
        Registra
      </SubmitButton>
      {state.status === 'error' && (
        <span className="text-xs text-danger-hover col-span-2 sm:basis-full">{state.error}</span>
      )}
    </form>
  );
}
