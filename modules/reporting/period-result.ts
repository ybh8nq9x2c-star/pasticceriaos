import { z } from 'zod';
import { ForbiddenError, mapSupabaseError, ValidationError } from '@/lib/errors';
import { createClient } from '@/lib/supabase/server';
import type { Database } from '@/lib/database.generated';
import { requireSession } from '@/modules/identity/service';
import { getSalesDaily } from '@/modules/sales/analytics';
import { daysBetween } from '@/modules/sales/coverage';
import { calculateResult, monthData } from './economics';

async function readMonths(from: string, to: string) {
  const db = await createClient<Database>();
  const { data, error } = await db.rpc('analytics_period', { p_from: from, p_to: to });
  if (error) throw mapSupabaseError(error);
  return monthData.array().min(1).max(13).parse(data);
}

export async function getPeriodResult(from: string, to: string) {
  if ((await requireSession()).role !== 'owner')
    throw new ForbiddenError('Il conto del periodo è riservato al titolare.');
  const date = z.string().date();
  if (!date.safeParse(from).success || !date.safeParse(to).success || from > to || daysBetween(from, to) > 366)
    throw new ValidationError('Scegli un intervallo valido fino a 366 giorni.');
  const [days, months] = await Promise.all([getSalesDaily(from, to), readMonths(from, to)]);
  return calculateResult(from, to, days, months);
}
