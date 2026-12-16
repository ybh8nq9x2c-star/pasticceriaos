'use client';

import { useActionState } from 'react';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { UnitOfMeasure } from '@/lib/database.types';
import { IDLE_STATE, UNIT_SHORT } from '@/lib/utils';
import { recordBatchAction } from '@/modules/inventory/actions';

const label = 'flex min-w-0 flex-col gap-1 text-xs font-semibold';
const input = 'min-h-11 w-full min-w-0 rounded-lg border border-border bg-bg px-2 py-2 text-sm font-normal';

export function RegisterBatchForm({
  orderId, ingredientProductId, defaultQuantity, unit,
}: {
  orderId: string;
  ingredientProductId: string;
  defaultQuantity: number;
  unit: UnitOfMeasure;
}) {
  const [state, formAction] = useActionState(recordBatchAction, IDLE_STATE);
  if (state.status === 'success') {
    return <p role="status" className="text-xs font-semibold text-success-strong">Lotto registrato</p>;
  }

  return (
    <form action={formAction} className="order-batch-form grid min-w-0 gap-3 sm:grid-cols-2 sm:items-end lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
      <input type="hidden" name="purchaseOrderId" value={orderId} />
      <input type="hidden" name="ingredientProductId" value={ingredientProductId} />
      <input type="hidden" name="unit" value={unit} />
      <label className={label}>
        Numero di lotto
        <input name="lotNumber" type="text" placeholder="Facoltativo" maxLength={100} className={input} />
      </label>
      <label className={label}>
        Scadenza
        <input name="expiryDate" type="date" required className={input} />
      </label>
      <label className={label}>
        Quantità ({UNIT_SHORT[unit]})
        <input name="quantity" type="number" step="0.0001" min="0.0001" required inputMode="decimal" aria-label="Quantità"
          defaultValue={Number(defaultQuantity.toFixed(4))} className={input} />
      </label>
      <SubmitButton pendingLabel="Registro…" className="min-h-11 rounded-lg border border-border px-4 py-2 text-sm font-semibold hover:bg-surface-offset">
        Registra
      </SubmitButton>
      {state.status === 'error' && <p role="alert" className="col-span-full text-xs text-danger-hover">{state.error}</p>}
    </form>
  );
}
