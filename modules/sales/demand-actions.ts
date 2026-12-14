'use server';

import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { getErrorMessage } from '@/lib/errors';
import { saveObservation } from './demand';

export type DemandFormState = { key: string; success?: boolean; message?: string };

export async function recordAvailabilityAction(previous: DemandFormState, data: FormData): Promise<DemandFormState> {
  try {
    const to = data.getAll('to');
    const count = await saveObservation({
      day: data.get('day'), recipeIds: data.getAll('recipe'), state: data.get('state'), key: previous.key,
      gaps: data.getAll('from').map((from, i) => ({ from, to: to[i] || null })),
    });
    revalidatePath('/analytics');
    revalidatePath('/banco/chiusura');
    return { key: randomUUID(), success: true, message: count ? `Disponibilità registrata per ${count === 1 ? 'un prodotto' : count + ' prodotti'}.` : 'Turno già registrato.' };
  } catch (error) {
    return { key: previous.key, success: false, message: getErrorMessage(error) };
  }
}
