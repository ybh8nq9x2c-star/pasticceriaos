import { createClient } from '@/lib/supabase/server';
import type { Database } from '@/lib/database.generated';
import { mapSupabaseError, ValidationError } from '@/lib/errors';
import { amountsSchema, type ExpenseMonth } from './model';

export async function readHistory(month: string) {
  const db = await createClient<Database>();
  const { data, error } = await db.rpc('expense_history', { p_month: month + '-01' });
  if (error) throw mapSupabaseError(error);
  return data.map((row) => ({ ...row, amounts: amountsSchema.parse(row.amounts) }));
}

export async function saveMonth(value: ExpenseMonth) {
  const db = await createClient<Database>();
  const { data, error } = await db.rpc('save_expense_month', {
    p_month: value.month + '-01',
    p_revision: value.revision,
    p_amounts: value.amounts,
    p_estimated: value.estimated,
    p_regime: value.regime,
  });
  if (error?.code === 'P0409')
    throw new ValidationError('Qualcuno ha aggiornato il mese. Ricarica la pagina prima di correggere i costi.');
  if (error) throw mapSupabaseError(error);
  return data;
}
