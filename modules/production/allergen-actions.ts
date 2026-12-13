'use server';

import { revalidatePath } from 'next/cache';
import { businessToday } from '@/lib/business-calendar';
import { getErrorMessage } from '@/lib/errors';
import type { ActionState } from '@/lib/utils';
import { printAllowed, type LotLabel } from './allergens';
import { getLotLabel, saveDeclaration, saveRecipeReview } from './allergen-service';

function refresh() {
  revalidatePath('/ingredients', 'layout');
  revalidatePath('/recipes', 'layout');
}

export async function saveDeclarationAction(_old: ActionState, data: FormData): Promise<ActionState> {
  try {
    await saveDeclaration({ ...Object.fromEntries(data), contains: data.getAll('contains'), traces: data.getAll('traces') });
    refresh();
    return { status: 'success', message: 'Scheda salvata. I lotti già prodotti conservano la composizione registrata.' };
  } catch (e) {
    return { status: 'error', error: getErrorMessage(e) };
  }
}

export async function saveRecipeReviewAction(_old: ActionState, data: FormData): Promise<ActionState> {
  try {
    await saveRecipeReview({ ...Object.fromEntries(data), traces: data.getAll('traces') });
    refresh();
    return { status: 'success', message: 'Verifica salvata per le prossime produzioni.' };
  } catch (e) {
    return { status: 'error', error: getErrorMessage(e) };
  }
}

// La stampa non accetta dati inviati dal browser. Rileggere il lotto protegge anche al cambio di giorno.
export async function checkLotLabelAction(id: string): Promise<LotLabel | null> {
  const label = await getLotLabel(id);
  return label && printAllowed(label, businessToday()) ? label : null;
}
