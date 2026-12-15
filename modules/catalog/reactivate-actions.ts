'use server';

import { revalidatePath } from 'next/cache';
import { getErrorMessage } from '@/lib/errors';
import type { ActionState } from '@/lib/utils';
import { reactivateIngredient } from './reactivate-service';

export async function reactivateIngredientAction(id: string): Promise<ActionState> {
  try {
    const ingredient = await reactivateIngredient(id);
    revalidatePath('/ingredients');
    revalidatePath('/ingredients/new');
    revalidatePath(`/ingredients/${ingredient.id}`);
    return { status: 'success', message: `«${ingredient.name}» è di nuovo disponibile.` };
  } catch (error) {
    return { status: 'error', error: getErrorMessage(error) };
  }
}
