'use client';

// =============================================================================
// app/(main)/documents/[id]/ConfirmCopiedLines.tsx — Reduction System R3.
// Le righe di questo documento sono copiate dall'ordine: confrontarle con
// l'ordine non verifica nulla. Un solo gesto, dopo aver guardato il documento,
// le trasforma in una dichiarazione dell'operatore e rifà il confronto.
// =============================================================================

import { useActionState } from 'react';
import { IDLE_STATE, type ActionState } from '@/lib/utils';
import { confirmCopiedLinesAction } from '@/modules/documents/actions';
import { SubmitButton } from '@/components/ui/SubmitButton';

export function ConfirmCopiedLines({ documentId, canWrite }: { documentId: string; canWrite: boolean }) {
  const bound = confirmCopiedLinesAction.bind(null, documentId) as (prev: ActionState, formData: FormData) => Promise<ActionState>;
  const [state, formAction] = useActionState(bound, IDLE_STATE);
  if (!canWrite) return null;
  return (
    <form action={formAction} className="mt-3" data-testid="doc-confirm-copied">
      {state.status === 'error' && <p className="mb-2 text-xs text-danger" role="alert">{state.error}</p>}
      {state.status === 'success' && <p className="mb-2 text-xs text-success-strong" role="status">{state.message}</p>}
      <SubmitButton
        pendingLabel="Confermo…"
        className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover transition-colors"
      >
        Ho controllato le righe sul documento
      </SubmitButton>
    </form>
  );
}
