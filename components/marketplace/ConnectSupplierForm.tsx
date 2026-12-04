'use client';

import { useEffect, useActionState } from 'react';
import { useRouter } from 'next/navigation';
import { IDLE_STATE } from '@/lib/utils';
import { connectSupplierAction } from '@/modules/marketplace/actions';

export function ConnectSupplierForm() {
  const router = useRouter();
  const [state, action] = useActionState(connectSupplierAction, IDLE_STATE);
  useEffect(() => { if (state.status === 'success') router.refresh(); }, [state, router]);

  return (
    <form action={action} className="bg-surface-2 rounded-xl border border-border p-5 space-y-3">
      <h2 className="font-semibold">Collega un fornitore</h2>
      <p className="text-xs text-ink-muted">Inserisci la chiave che ti ha condiviso il fornitore (formato PSOS-XXXX-XXXX-XXXX).</p>
      <div className="flex flex-col sm:flex-row gap-2">
        <input name="key" required placeholder="PSOS-XXXX-XXXX-XXXX" autoCapitalize="characters" autoCorrect="off" spellCheck={false}
          className="flex-1 rounded-xl border border-border px-3 py-2.5 text-base sm:text-sm font-mono uppercase min-h-[44px]" />
        <button type="submit" className="inline-flex items-center justify-center px-4 py-2.5 rounded-lg border border-border bg-surface-2 text-ink text-sm font-semibold hover:bg-surface-offset min-h-[44px]">Collega</button>
      </div>
      {state.status === 'error' && <p className="text-sm text-danger">{state.error}</p>}
      {state.status === 'success' && <p className="text-sm text-success-strong">{state.message}</p>}
    </form>
  );
}
