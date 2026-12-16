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
      try {
        const res = await retryOrderDispatchAction(orderId);
        // Al successo l’azione ha già aggiornato la pagina con revalidatePath.
        if (res.status === 'success') setMsg({ ok: true, text: res.message ?? 'Fatto.' });
        else if (res.status === 'error') {
          setMsg({ ok: false, text: res.error });
          router.refresh();
        }
      } catch {
        setMsg({ ok: false, text: 'Esito non disponibile. Controlla l’invio prima di riprovare.' });
        router.refresh();
      }
    });
  }

  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-ink-muted">Parte una nuova email con lo stesso ordine.</span>
      <button
        type="button"
        onClick={retry}
        disabled={pending}
        aria-busy={pending}
        className="inline-flex min-h-12 items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-60"
      >
        <RefreshCw size={17} className={cn(pending && 'animate-spin motion-reduce:animate-none')} aria-hidden="true" />
        {pending ? 'Invio in corso…' : 'Riprova invio'}
      </button>
      {msg && (
        <p role={msg.ok ? 'status' : 'alert'} className={cn('w-full text-sm', msg.ok ? 'text-success-strong' : 'text-danger-hover')}>
          {msg.text}
        </p>
      )}
    </div>
  );
}
