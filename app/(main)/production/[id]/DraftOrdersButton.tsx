'use client';

// =============================================================================
// app/(main)/production/[id]/DraftOrdersButton.tsx
// A1: genera bozze d'ordine reali (una per fornitore) dalle shortage del piano.
// =============================================================================

import { useActionState } from 'react';
import Link from 'next/link';
import { ShoppingCart } from 'lucide-react';
import { IDLE_STATE, type ActionState } from '@/lib/utils';
import { createDraftsFromShortageAction } from '@/modules/ordering/actions';
import { SubmitButton } from '@/components/ui/SubmitButton';

export function DraftOrdersButton({ planId }: { planId: string }) {
  const bound = (async (_prev: ActionState, _fd: FormData) =>
    createDraftsFromShortageAction(planId)) as (
    prev: ActionState,
    formData: FormData,
  ) => Promise<ActionState>;
  const [state, formAction] = useActionState(bound, IDLE_STATE);

  if (state.status === 'success') {
    return (
      <div>
        <p role="status" className="text-xs font-semibold text-success-strong">{state.message}</p>
        <Link href="/orders" className="inline-flex min-h-[44px] items-center text-xs font-semibold text-primary link">
          Rivedi le bozze →
        </Link>
      </div>
    );
  }

  return (
    <div>
      {state.status === 'error' && (
        <div className="mb-1">
          <p className="text-xs text-danger-hover">{state.error}</p>
          {/* CTA: il caso più comune è "ingredienti senza fornitore" (BUG-05) */}
          {/fornitore/i.test(state.error) && (
            <Link
              href="/ingredients"
              className="inline-flex min-h-[44px] items-center text-xs font-semibold text-primary link"
            >
              Assegna fornitori →
            </Link>
          )}
        </div>
      )}
      <form action={formAction}>
        <SubmitButton
          pendingLabel="Generazione…"
          className="inline-flex items-center justify-center gap-2 min-h-[44px] rounded-lg border border-border px-3 py-2 text-sm font-semibold text-primary hover:bg-surface-offset"
        >
          <ShoppingCart size={14} aria-hidden="true" /> Genera bozze per fornitore
        </SubmitButton>
      </form>
    </div>
  );
}
