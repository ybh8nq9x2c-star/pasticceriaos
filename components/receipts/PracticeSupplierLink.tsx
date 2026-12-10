'use client';

// «Collega a un fornitore esistente» sulla pratica del DDT (100): sotto lock nel database; se un collega l'ha già
// collegata a un altro fornitore, lo si dice e non si cambia.
import { useActionState } from 'react';
import { IDLE_STATE } from '@/lib/utils';
import { linkPracticeSupplierAction } from '@/modules/goods-receipts/actions';
import { SubmitButton } from '@/components/ui/SubmitButton';

export function PracticeSupplierLink({ receiptId, suppliers }: { receiptId: string; suppliers: { id: string; name: string }[] }) {
  const [state, formAction] = useActionState(linkPracticeSupplierAction.bind(null, receiptId), IDLE_STATE);
  return (
    <form action={formAction} className="flex flex-wrap items-end gap-2" data-testid="practice-link-supplier">
      <label className="flex-1 min-w-[12rem] text-sm">
        <span className="block text-ink-muted mb-1">Collega a un fornitore esistente</span>
        <select name="supplierId" required className="min-h-[44px] w-full rounded-lg border border-border bg-surface-2 px-3 text-sm">
          <option value="">Scegli…</option>
          {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>
      <SubmitButton pendingLabel="Collego…" className="min-h-[44px] rounded-lg border border-border px-4 text-sm font-semibold text-ink hover:bg-surface-offset">
        Collega
      </SubmitButton>
      {state.status === 'error' && <p className="w-full text-sm text-danger">{state.error}</p>}
      {state.status === 'success' && <p className="w-full text-sm text-success-strong">{state.message}</p>}
    </form>
  );
}
