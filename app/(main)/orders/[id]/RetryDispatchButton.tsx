'use client';

// =============================================================================
// <RetryDispatchButton> — «Riprova invio» (ADR 004) con esito accanto al
// comando. È un NUOVO invio dello stesso ordine: lo diciamo prima del tap.
// =============================================================================

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { RefreshCw } from 'lucide-react';
import { retryOrderDispatchAction } from '@/modules/ordering/actions';
import { cn } from '@/lib/utils';

export function RetryDispatchButton({ orderId }: { orderId: string }) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  function retry() {
    setMsg(null);
    startTransition(async () => {
      const res = await retryOrderDispatchAction(orderId);
      if (res.status === 'success') setMsg({ ok: true, text: res.message ?? 'Fatto.' });
      else if (res.status === 'error') setMsg({ ok: false, text: res.error });
      router.refresh();
    });
  }

  return (
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <button
        type="button"
        onClick={retry}
        disabled={pending}
        className="inline-flex items-center gap-1.5 min-h-[44px] px-4 rounded-xl bg-primary text-primary-fg text-sm font-semibold hover:bg-primary-hover disabled:opacity-60"
      >
        <RefreshCw size={15} className={cn(pending && 'animate-spin')} aria-hidden="true" />
        {pending ? 'Invio in corso…' : 'Riprova invio'}
      </button>
      <span className="text-xs text-ink-muted">Parte una nuova email con lo stesso ordine.</span>
      {msg && (
        <p role={msg.ok ? 'status' : 'alert'} className={cn('w-full text-sm', msg.ok ? 'text-success-strong' : 'text-danger-hover')}>
          {msg.text}
        </p>
      )}
    </div>
  );
}
