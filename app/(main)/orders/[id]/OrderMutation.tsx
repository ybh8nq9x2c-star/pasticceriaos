'use client';

import { useActionState } from 'react';
import { Send } from 'lucide-react';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { IDLE_STATE, type ActionState } from '@/lib/utils';

// Le due azioni restituiscono l’errore senza cambiare pagina. Mostralo accanto al comando.
export function OrderMutation({ action, mode }: {
  action: (previous: ActionState, data: FormData) => Promise<ActionState>;
  mode: 'send' | 'cancel';
}) {
  const sending = mode === 'send';
  const [state, submit] = useActionState(action, IDLE_STATE);

  return (
    <form action={submit} className="min-w-0">
      {sending && <input type="hidden" name="status" value="sent" />}
      <SubmitButton
        pendingLabel={sending ? 'Invio in corso…' : 'Annullamento…'}
        className={sending
          ? 'min-h-12 w-full rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-fg hover:bg-primary-hover'
          : 'min-h-11 rounded-lg border border-danger-soft px-4 py-2 text-sm font-semibold text-danger-hover hover:bg-danger-light'}
      >
        {sending ? <><Send size={17} aria-hidden />Invia ordine</> : 'Annulla ordine'}
      </SubmitButton>
      {state.status === 'error' && <p role="alert" className="mt-2 text-xs text-danger-hover">{state.error}</p>}
    </form>
  );
}
