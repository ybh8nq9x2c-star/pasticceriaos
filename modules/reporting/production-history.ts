import { z } from 'zod';
import { addDays, businessToday } from '@/lib/business-calendar';
import { requireOrgId } from '@/modules/identity/service';
import { readProductionDays } from './production-history-repository';

const range = z.object({
  from: z.string().date(), to: z.string().date(), recipeIds:z.array(z.string().uuid()).min(1).max(8).optional(),
}).strict().refine(p => p.from <= p.to && p.to <= addDays(p.from,365) && p.to <= businessToday());
const rows = z.array(z.object({
  day:z.string().date(), recipeId:z.string().uuid(), produced:z.number(), sold:z.number(), wasted:z.number(),
}));
export async function productionHistory(from:string, to:string, recipeIds?:string[]) {
  const org = await requireOrgId();
  const p = range.parse({ from, to, recipeIds });
  return rows.parse(await readProductionDays(org, p.from, p.to, p.recipeIds));
}
