// Server Actions del sito sulle proposte aperte in chat (vedi site.ts).
'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { getErrorMessage } from '@/lib/errors';
import { cancelFromSite, confirmFromSite, type SiteOutcome } from './site';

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
