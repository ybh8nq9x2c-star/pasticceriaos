'use client';

// =============================================================================
// <ContextSwitcher> — V7 «Cosa stai facendo adesso?» (tavola Ruoli-telefono).
// Cambia SOLO cosa si vede per primo in Oggi, ricordato su questo dispositivo.
// Non è un permesso: cosa si può fare lo decide il ruolo assegnato dal titolare
// e lo verifica il server (nota vincolante 1). Il fornitore esterno non lo vede.
// =============================================================================

import { useState, useTransition } from 'react';
import { ChevronDown, Check } from 'lucide-react';
import { BottomSheet } from '@/components/ui/BottomSheet';
import { setWorkContextAction } from '@/modules/identity/actions';
import { WORK_CONTEXTS, WORK_CONTEXT_COPY, type WorkContext } from '@/lib/work-context';
import { cn } from '@/lib/utils';

export function ContextSwitcher({ current }: { current: WorkContext }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function choose(ctx: WorkContext) {
    const fd = new FormData();
    fd.set('context', ctx);
    startTransition(async () => {
      await setWorkContextAction(fd);
      setOpen(false);
    });
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-label={`Cambia contesto: ora ${WORK_CONTEXT_COPY[current].label}`}
        data-testid="context-switcher"
        data-context={current}
        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-primary-soft bg-primary-light px-3 text-sm font-semibold text-primary"
      >
        {WORK_CONTEXT_COPY[current].label}
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      <BottomSheet
        open={open}
        onClose={() => setOpen(false)}
        title="Cosa stai facendo adesso?"
        className="md:inset-x-auto md:left-1/2 md:bottom-auto md:top-24 md:w-[440px] md:-translate-x-1/2 md:rounded-xl md:border"
      >
        <div className="space-y-3" data-testid="context-sheet">
          <p className="text-sm text-ink-muted">
            Cambia solo cosa vedi per primo. Cosa puoi fare dipende dal tuo ruolo, deciso dal titolare.
          </p>
          {WORK_CONTEXTS.map((ctx) => (
            <button
              key={ctx}
              type="button"
              disabled={pending}
              onClick={() => choose(ctx)}
              data-testid={`context-option-${ctx}`}
              aria-pressed={ctx === current}
              className={cn(
                'flex w-full min-h-[56px] items-center gap-3 rounded-2xl border px-4 py-3 text-left transition-colors disabled:opacity-60',
                ctx === current ? 'border-primary-soft bg-primary-light' : 'border-border bg-surface-2 hover:bg-surface-offset',
              )}
            >
              <span className="min-w-0 flex-1">
                <span className="block text-md font-semibold text-ink">{WORK_CONTEXT_COPY[ctx].label}</span>
                <span className="block text-sm text-ink-muted">{WORK_CONTEXT_COPY[ctx].hint}</span>
              </span>
              {ctx === current && <Check size={18} aria-hidden="true" className="text-primary" />}
            </button>
          ))}
          <p className="text-xs text-ink-muted">
            Ricordato su questo dispositivo. Il fornitore esterno non vede questo menu: apre il link al singolo ordine.
          </p>
        </div>
      </BottomSheet>
    </>
  );
}
