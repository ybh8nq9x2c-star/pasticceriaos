'use server';

import { revalidatePath } from 'next/cache';
import { getErrorMessage } from '@/lib/errors';
import { categories, parseAmount } from '@/modules/expenses/model';
import { registerMonth } from '@/modules/expenses/service';

export async function saveCosts(previous: { revision: number; error?: string; saved?: boolean }, form: FormData) {
  try {
    if (!categories.every((k) => typeof form.get(k) === 'string')) {
      return { revision: previous.revision, error: 'Controlla le voci e riprova.' };
    }
    const amounts = Object.fromEntries(categories.map((k) => [k, parseAmount(String(form.get(k)))]));
    const revision = await registerMonth({
      month: form.get('month'),
      revision: previous.revision,
      regime: form.get('regime'),
      estimated: form.get('status') === 'estimate',
      amounts,
    });
    revalidatePath('/settings/costi');
    revalidatePath('/analytics');
    return { revision, saved: true };
  } catch (error) {
    return { revision: previous.revision, error: getErrorMessage(error) };
  }
}
