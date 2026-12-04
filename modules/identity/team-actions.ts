// =============================================================================
// modules/identity/team-actions.ts — Server Actions di «Persone e accessi».
// Sottili: Zod e regole stanno in team.ts e nelle RPC team_* (095).
// =============================================================================
'use server';

import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { INVITE_COOKIE } from '@/lib/invite-link';
import { getErrorMessage } from '@/lib/errors';
import type { ActionState } from '@/lib/utils';
import * as team from './team';

export type InviteActionState = ActionState & { invite?: team.CreatedInvite };

export async function inviteMemberAction(_prev: InviteActionState, form: FormData): Promise<InviteActionState> {
  try {
    const invite = await team.inviteMember({ email: form.get('email'), role: form.get('role') });
    revalidatePath('/settings');
    return { status: 'success', message: 'Invito creato.', invite };
  } catch (error) {
    return { status: 'error', error: getErrorMessage(error) };
  }
}

async function run(fn: () => Promise<void>, message: string): Promise<ActionState> {
  try {
    await fn();
    revalidatePath('/settings');
    return { status: 'success', message };
  } catch (error) {
    return { status: 'error', error: getErrorMessage(error) };
  }
}

export async function revokeInviteAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(() => team.revokeInvite({ inviteId: form.get('inviteId') }), 'Invito annullato: il link non vale più.');
}

export async function setMemberRoleAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(() => team.setMemberRole({ userId: form.get('userId'), role: form.get('role') }), 'Ruolo aggiornato: vale dal prossimo messaggio e dalla prossima pagina.');
}

export async function removeMemberAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(() => team.removeMember({ userId: form.get('userId') }), 'Persona rimossa: i suoi collegamenti sono stati chiusi.');
}

export async function revokeMemberLinkAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(() => team.revokeMemberLink({ linkId: form.get('linkId') }), 'Collegamento chiuso. La persona può ricollegarsi da sé, dal proprio account.');
}

/** Accettazione dell'invito: chi accetta è l'utente della sessione, mai un valore del modulo. */
export async function acceptInviteAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let outcome: team.InviteAcceptOutcome;
  try {
    outcome = await team.acceptInvite(form.get('token'));
  } catch (error) {
    return { status: 'error', error: getErrorMessage(error) };
  }
  if (outcome === 'accepted' || outcome === 'already_accepted' || outcome === 'already_member') {
    (await cookies()).delete(INVITE_COOKIE);
    revalidatePath('/', 'layout');
    redirect('/dashboard');
  }
  return { status: 'error', error: team.INVITE_MESSAGES[outcome] };
}

/** «Non mi serve più»: toglie il promemoria dell'invito da questo dispositivo e torna alla pagina iniziale. */
export async function dismissInviteAction(): Promise<void> {
  (await cookies()).delete(INVITE_COOKIE);
  redirect('/');
}
