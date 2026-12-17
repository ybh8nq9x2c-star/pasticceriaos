// Server Actions del sito sulle proposte aperte in chat (vedi site.ts).
'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { getErrorMessage } from '@/lib/errors';
import { cancelFromSite, confirmFromSite, type SiteOutcome } from './site';
import { practicePreview, registerPracticeFromSite, type RegisterOutcome, type PracticePreviewOutcome } from './site-practice';
import { intakeSchema, packChoiceSchema } from '@/modules/goods-receipts/ddt-checks';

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

const previewInput = z.object({
  receiptId: z.string().uuid(), documentId: z.string().uuid().nullable(),
  intake: intakeSchema.optional(), pack: packChoiceSchema.optional(),
}).strict();
const registerInput = previewInput.extend({ seen: z.string().min(1).max(200), requestKey: z.string().uuid() });

export async function previewPracticeAction(raw: z.infer<typeof previewInput>): Promise<PracticePreviewOutcome> {
  try {
    const { receiptId, documentId, intake, pack } = previewInput.parse(raw);
    return await practicePreview(receiptId, documentId, intake, pack);
  } catch (error) {
    return { outcome: 'not_ready', message: getErrorMessage(error) };
  }
}

/** «Registra questo DDT» dal pannello della pratica (site-practice.ts): stessa anteprima e stesso comando della chat. */
export async function registerPracticeAction(raw: z.infer<typeof registerInput>): Promise<RegisterOutcome | { outcome: 'error'; message: string }> {
  try {
    const { receiptId, documentId, seen, requestKey, intake, pack } = registerInput.parse(raw);
    const result = await registerPracticeFromSite(receiptId, documentId, seen, requestKey, intake, pack);
    if (result.outcome === 'applied') revalidatePath('/', 'layout');
    return result;
  } catch (error) {
    return { outcome: 'error', message: getErrorMessage(error) };
  }
}
