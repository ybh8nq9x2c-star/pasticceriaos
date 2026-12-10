// Server Actions del sito sulle proposte aperte in chat (vedi site.ts).
'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { getErrorMessage } from '@/lib/errors';
import { cancelFromSite, confirmFromSite, type SiteOutcome } from './site';
import { registerPracticeFromSite, type RegisterOutcome } from './site-practice';

const input = z.object({ id: z.string().uuid(), revision: z.number().int().min(0) }).strict();

export type ProposalActionResult = SiteOutcome | { outcome: 'error'; message: string };

async function run(raw: unknown, fn: (id: string, revision: number) => Promise<SiteOutcome>): Promise<ProposalActionResult> {
  try {
    const { id, revision } = input.parse(raw);
    const result = await fn(id, revision);
    // L'esito tocca magazzino, produzione, ordini…: le pagine aperte rileggono al prossimo passaggio.
    if (result.outcome === 'applied') revalidatePath('/', 'layout');
    return result;
  } catch (error) {
    return { outcome: 'error', message: getErrorMessage(error) };
  }
}

export async function confirmProposalAction(raw: { id: string; revision: number }): Promise<ProposalActionResult> {
  return run(raw, confirmFromSite);
}

export async function cancelProposalAction(raw: { id: string; revision: number }): Promise<ProposalActionResult> {
  return run(raw, cancelFromSite);
}

const registerInput = z.object({
  receiptId: z.string().uuid(), documentId: z.string().uuid().nullable(), seen: z.string().min(1).max(200), requestKey: z.string().uuid(),
}).strict();

/** «Registra questo DDT» dal pannello della pratica (site-practice.ts): stessa anteprima e stesso comando della chat. */
export async function registerPracticeAction(raw: { receiptId: string; documentId: string | null; seen: string; requestKey: string }): Promise<RegisterOutcome | { outcome: 'error'; message: string }> {
  try {
    const { receiptId, documentId, seen, requestKey } = registerInput.parse(raw);
    const result = await registerPracticeFromSite(receiptId, documentId, seen, requestKey);
    if (result.outcome === 'applied') revalidatePath('/', 'layout');
    return result;
  } catch (error) {
    return { outcome: 'error', message: getErrorMessage(error) };
  }
}
