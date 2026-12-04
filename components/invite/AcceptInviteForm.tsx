'use client';

// =============================================================================
// <AcceptInviteForm> — il tap con cui la persona invitata accetta, con la
// propria sessione. Chi accetta lo stabilisce il server dalla sessione.
// =============================================================================

import { useActionState } from 'react';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { IDLE_STATE } from '@/lib/utils';
import { acceptInviteAction } from '@/modules/identity/team-actions';

export function AcceptInviteForm({ token }: { token: string }) {
  const [state, action] = useActionState(acceptInviteAction, IDLE_STATE);
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="token" value={token} />
      {state.status === 'error' && <p role="alert" className="text-sm text-danger" data-testid="invite-error">{state.error}</p>}
      <SubmitButton pendingLabel="Accetto…" className="inline-flex items-center justify-center gap-2 min-h-[44px] w-full rounded-lg px-4 py-2.5 text-sm font-semibold bg-primary text-primary-fg hover:opacity-90">
        Accetta l&apos;invito
      </SubmitButton>
    </form>
  );
}
