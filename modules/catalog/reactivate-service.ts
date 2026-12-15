import { z } from 'zod';
import { ForbiddenError, NotFoundError } from '@/lib/errors';
import { requireSession } from '@/modules/identity/service';
import { getAccountType } from '@/modules/identity/workspace';
import { getIngredientById, patchIngredient } from './repository';

export async function reactivateIngredient(rawId: unknown) {
  const [session, workspace] = await Promise.all([requireSession(), getAccountType()]);
  if (workspace !== 'customer' || session.role === 'viewer') {
    throw new ForbiddenError('Non hai i permessi per riattivare gli ingredienti.');
  }
  const id = z.string().uuid('Ingrediente non valido.').parse(rawId);
  const ingredient = await getIngredientById(id);
  if (ingredient.organizationId !== session.organizationId) throw new NotFoundError('Ingrediente');
  // Se si ripete la conferma, preserva anche la versione della scheda già attiva.
  if (ingredient.isActive) return ingredient;
  return patchIngredient(id, { isActive: true });
}
