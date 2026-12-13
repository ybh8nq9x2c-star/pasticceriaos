import { z } from 'zod';
import type { LotReviewRow } from './schemas';

/** Se i lotti non tornano, la quota senza lotto è solo una differenza da verificare. */
export function lotPriority(row: LotReviewRow) {
  if (row.incompatible || row.balance < 0 || row.excess > 0) return 0;
  if (row.expired > 0) return 1;
  if (row.missingCount > 0) return 2;
  if (row.untracked > 0) return 3;
  return 4;
}

export function lotsToReview(rows: LotReviewRow[], includeAll: boolean) {
  return rows.filter((row) => includeAll || lotPriority(row) < 4)
    .sort((a, b) => lotPriority(a) - lotPriority(b));
}

const planLine = z.object({
  production_plan_id: z.string().uuid(),
  production_plans: z.object({ plan_date: z.string().date() }),
  batch_count: z.number().positive().multipleOf(0.0001),
  posted_batch_count: z.number().nonnegative().multipleOf(0.0001),
});

/** Una produzione rapida può coprire tutte le dosi di un piano ancora in bozza. */
export function plansToCheck(lines: unknown) {
  const plans = new Map<string, { id: string; date: string; batches: number }>();
  for (const line of planLine.array().parse(lines)) {
    const remaining = line.batch_count - line.posted_batch_count;
    if (remaining <= 0) continue;
    const id = line.production_plan_id;
    const plan = plans.get(id) ?? { id, date: line.production_plans.plan_date, batches: 0 };
    plan.batches = Number((plan.batches + remaining).toFixed(4));
    plans.set(id, plan);
  }
  return [...plans.values()].sort((a, b) => b.date.localeCompare(a.date));
}
