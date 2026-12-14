import { ForbiddenError } from '@/lib/errors';
import { requireSession } from '@/modules/identity/service';
import { currentChannelStore } from '@/lib/supabase/channel-context';
import { monthKey, monthSchema } from './model';
import { readHistory, saveMonth } from './repository';

async function ownerOnSite() {
  const session = await requireSession();
  if (session.role !== 'owner' || currentChannelStore())
    throw new ForbiddenError('Solo il titolare può gestire i costi dal sito.');
}

export async function getExpenseHistory(month: string) {
  await ownerOnSite();
  return readHistory(monthKey.parse(month));
}

export async function registerMonth(value: unknown) {
  await ownerOnSite();
  return saveMonth(monthSchema.parse(value));
}
