'use client';

import { useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { RefreshCw } from 'lucide-react';

export function RefreshStock() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return <button type="button" className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-ink-muted hover:bg-surface-offset"
    title="Aggiorna i dati" aria-label="Aggiorna i dati" disabled={pending} aria-busy={pending}
    onClick={() => start(() => router.refresh())}>
    <RefreshCw size={17} aria-hidden="true" className={pending ? 'animate-spin motion-reduce:animate-none' : ''} />
    <span className="sr-only" role="status">{pending && 'Aggiornamento in corso'}</span>
  </button>;
}
