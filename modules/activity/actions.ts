'use server';

import { revalidatePath } from 'next/cache';
import { getErrorMessage } from '@/lib/errors';
import type { ActionState } from '@/lib/utils';
import * as service from './service';

export async function markAllActivityReadAction(_prev: ActionState, _fd: FormData): Promise<ActionState> {
  try {
    await service.markAllActivityRead();
  } catch (err) {
    return { status: 'error', error: getErrorMessage(err) };
  }
  revalidatePath('/', 'layout');
  return { status: 'success', message: 'Tutte le attività segnate come lette.' };
}
