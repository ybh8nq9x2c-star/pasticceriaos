'use server';

// =============================================================================
// modules/whatsapp/actions.ts — azioni del SITO per il collegamento WhatsApp.
// Sottili: la regola («solo il titolare», «un solo numero attivo») sta nelle RPC.
// =============================================================================
import { revalidatePath } from 'next/cache';
import { getErrorMessage } from '@/lib/errors';
import type { ActionState } from '@/lib/utils';
import { revokeLink, startLink } from './link';

export type LinkActionState = ActionState & { code?: string; expiresAt?: string };

export async function startWhatsappLinkAction(_prev: LinkActionState, _form: FormData): Promise<LinkActionState> {
  try {
    const { code, expiresAt } = await startLink();
    revalidatePath('/settings');
    return { status: 'success', message: 'Codice generato.', code, expiresAt };
  } catch (error) {
    return { status: 'error', error: getErrorMessage(error) };
  }
}

export async function revokeWhatsappLinkAction(_prev: LinkActionState, _form: FormData): Promise<LinkActionState> {
  try {
    await revokeLink();
    revalidatePath('/settings');
    return { status: 'success', message: 'Numero scollegato. Le proposte ancora aperte in chat non valgono più.' };
  } catch (error) {
    return { status: 'error', error: getErrorMessage(error) };
  }
}
