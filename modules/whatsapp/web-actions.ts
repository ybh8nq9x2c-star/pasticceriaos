// Server Actions della chat dell'agente nel sito (web.ts). Sottili: identità, ruolo e contesto si verificano nel
// servizio; qui solo l'errore in parole e la rilettura delle pagine dopo una conferma.
'use server';

import { revalidatePath } from 'next/cache';
import { ZodError } from 'zod';
import { getErrorMessage } from '@/lib/errors';
import { openWebThread, retryWebMessage, sendWebMessage, uploadWebMedia, verifyWebOutcome } from './web';
import type { WebQuestionRef, WebResult, WebSend } from './web-types';

const failure = (error: unknown): WebResult => ({
  ok: false, reason: 'error',
  message: error instanceof ZodError ? 'Messaggio non valido: riscrivilo.' : getErrorMessage(error),
});

export async function openAgentThreadAction(target?: WebQuestionRef): Promise<WebResult> {
  try {
    return { ok: true, thread: await openWebThread(target) };
  } catch (error) {
    return failure(error);
  }
}

export async function sendAgentMessageAction(raw: WebSend): Promise<WebResult> {
  try {
    const result = await sendWebMessage(raw);
    // Un tocco può aver confermato una scrittura (piano, ricevimento, ordine…): le pagine aperte rileggono.
    if (result.ok && raw.kind === 'button' && /:confirm$/u.test(raw.buttonId)) revalidatePath('/', 'layout');
    if (result.ok && raw.replyTo && !result.thread.question) revalidatePath('/activity');
    return result;
  } catch (error) {
    return failure(error);
  }
}

export async function uploadAgentMediaAction(form: FormData): Promise<WebResult> {
  try {
    return await uploadWebMedia(form);
  } catch (error) {
    return failure(error);
  }
}

/** «Riprova» su un messaggio già acquisito: riparte lo stesso evento, senza riscrivere né ricaricare. */
export async function retryAgentMessageAction(clientId: string, viewer?: string | null): Promise<WebResult> {
  try {
    return await retryWebMessage(clientId, {}, viewer);
  } catch (error) {
    return failure(error);
  }
}

/** Verifica dell'esito di una conferma rimasta senza risposta: mai una seconda scrittura. */
export async function verifyAgentOutcomeAction(proposalId: string, viewer?: string | null): Promise<WebResult> {
  try {
    const result = await verifyWebOutcome(proposalId, viewer);
    if (result.ok) revalidatePath('/', 'layout');
    return result;
  } catch (error) {
    return failure(error);
  }
}
