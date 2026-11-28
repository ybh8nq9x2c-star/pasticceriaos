// modules/work-drafts/actions.ts — boundary per il salvataggio progressivo dal form.
'use server';

import { revalidatePath } from 'next/cache';
import { getErrorMessage } from '@/lib/errors';
import * as service from './service';

export type SaveWorkDraftState =
  | { status: 'saved'; savedAt: string; requestKey: string | null }
  | { status: 'error'; error: string };

export async function saveWorkDraftAction(input: {
  kind: string;
  payload: unknown;
  openRow: string | null;
  requestKey: string | null;
}): Promise<SaveWorkDraftState> {
  try {
    const r = await service.saveWorkDraft(input);
    return { status: 'saved', savedAt: r.updatedAt, requestKey: r.requestKey };
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
}

export async function discardWorkDraftAction(kind: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await service.discardWorkDraft(kind);
    revalidatePath('/dashboard');
    return { ok: true };
  } catch (err) {
    return { ok: false, error: getErrorMessage(err) };
  }
}
