'use server';

// =============================================================================
// modules/whatsapp/actions.ts — azioni del SITO per il collegamento del PROPRIO
// canale (WhatsApp; Telegram solo dove il banco di prova locale è acceso).
// Sottili: chi collega è l'utente della sessione, e le regole («un collegamento
// per persona e canale», «mai dalla chat») stanno nelle RPC channel_link_*.
// =============================================================================
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { BusinessRuleError, getErrorMessage } from '@/lib/errors';
import type { ActionState } from '@/lib/utils';
import { revokeLink, startLink, type LinkChannel } from './link';
import { isChannelSessionConfigured } from './session';
import { readTelegramBenchConfig } from './telegram';

export type LinkActionState = ActionState & { code?: string; expiresAt?: string };

const channelSchema = z.enum(['whatsapp', 'telegram']);

/** Il canale viene dal modulo ma vale solo se è uno dei due previsti e, per Telegram, se il banco è acceso QUI. */
function channelOf(form: FormData): LinkChannel {
  const channel = channelSchema.parse(form.get('channel') ?? 'whatsapp');
  if (channel === 'telegram' && !(isChannelSessionConfigured() && readTelegramBenchConfig(process.env) !== null)) {
    throw new BusinessRuleError('Telegram di prova non è attivo in questo ambiente.');
  }
  return channel;
}

export async function startChannelLinkAction(_prev: LinkActionState, form: FormData): Promise<LinkActionState> {
  try {
    const { code, expiresAt } = await startLink(channelOf(form));
    revalidatePath('/settings');
    return { status: 'success', message: 'Codice generato.', code, expiresAt };
  } catch (error) {
    return { status: 'error', error: getErrorMessage(error) };
  }
}

export async function revokeChannelLinkAction(_prev: LinkActionState, form: FormData): Promise<LinkActionState> {
  try {
    const channel = channelSchema.parse(form.get('channel') ?? 'whatsapp');
    await revokeLink(channel);
    revalidatePath('/settings');
    return { status: 'success', message: `${channel === 'telegram' ? 'Chat scollegata' : 'Numero scollegato'}. Le proposte ancora aperte in chat non valgono più.` };
  } catch (error) {
    return { status: 'error', error: getErrorMessage(error) };
  }
}
