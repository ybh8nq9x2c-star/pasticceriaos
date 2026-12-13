'use server';

import { revalidatePath } from 'next/cache';
import { getErrorMessage } from '@/lib/errors';
import type { ActionState } from '@/lib/utils';
import { configurePreparation, makePreparation } from './preparation-service';

function refresh() {
  for (const path of ['/production', '/ingredients', '/recipes', '/dashboard', '/inventory']) revalidatePath(path, 'layout');
}

export async function configurePreparationAction(_prev: ActionState, data: FormData): Promise<ActionState> {
  try {
    await configurePreparation(Object.fromEntries(data));
    refresh();
    return { status: 'success', message: 'Semilavorato salvato. Puoi usarlo come ingrediente nelle altre ricette.' };
  } catch (e) {
    return { status: 'error', error: getErrorMessage(e) };
  }
}

export async function makePreparationAction(_prev: ActionState, data: FormData): Promise<ActionState> {
  try {
    const message = await makePreparation(Object.fromEntries(data));
    refresh();
    return { status: 'success', message };
  } catch (e) {
    return { status: 'error', error: getErrorMessage(e) };
  }
}
