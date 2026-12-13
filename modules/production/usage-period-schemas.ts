import { doses } from './doses';
import { z } from 'zod';
import { addDays, businessToday } from '@/lib/business-calendar';

const day = z.string().date().refine(d => d >= '0001-01-01' && d < '9999-12-31');
const search = z.object({
  giorni: z.enum(['7', '30', '90']).optional(),
  dal: day.optional(),
  al: day.optional(),
  plan_id: z.string().uuid().optional(),
  pagina: z.string().regex(/^[1-9]\d{0,7}$/).default('1'),
}).refine(({ giorni, dal, al, plan_id }) => {
  if (plan_id) return !giorni && !dal && !al;
  if (!dal && !al) return true;
  return !giorni && !!dal && !!al && dal <= al && Date.parse(al) - Date.parse(dal) <= 365 * 86400000;
});

/** Le date del confronto sono entrambe incluse. Un piano comprende tutti i suoi scarichi. */
export function parseUsageFilter(raw: unknown, now = new Date()) {
  const { giorni, dal, al, plan_id, pagina } = search.parse(raw);
  const to = al ?? businessToday(now);
  return {
    planId: plan_id ?? null,
    period: plan_id ? null : { from: dal ?? addDays(to, 1 - Number(giorni ?? 30)), to },
    page: Number(pagina),
  };
}
export type UsageFilter = ReturnType<typeof parseUsageFilter>;

const amount = z.number().finite().nonnegative();
const unit = z.enum(['g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio']);
const summaryRow = z.object({
  id: z.string().uuid(), name: z.string(), unit,
  expected: amount, posted: amount, entries: z.number().int().positive(),
}).and(z.union([
  z.object({
    declared: z.literal(0), compared: z.null(), actual: z.null(), absolute_difference: z.null(),
  }),
  z.object({
    declared: z.number().int().positive(), compared: amount, actual: amount, absolute_difference: amount,
  }),
])).refine(r => r.declared <= r.entries).transform(r => ({
  id: r.id, name: r.name, unit: r.unit, expected: r.expected, posted: r.posted,
  entries: r.entries, declared: r.declared, estimated: r.posted - (r.actual ?? 0),
  comparison: r.actual === null ? null : {
    expected: r.compared, actual: r.actual, net: r.actual - r.compared, absolute: r.absolute_difference,
  },
}));
export const usageSummarySchema = z.array(summaryRow);
export type UsageSummaryRow = z.infer<typeof summaryRow>;

const version = z.object({
  name: z.string(), fingerprint: z.string().min(1), output: amount.nullable(), outputUnit: z.string().nullish(),
  lines: z.array(z.object({
    id: z.string().uuid(), name: z.string(), quantity: amount, unit,
  })).min(1),
});
const usageLine = z.object({
  original_id: z.string().uuid(), original_name: z.string(), original_unit: unit, expected: amount,
  lot_number: z.string().nullish(), product_id: z.string().uuid(), product_name: z.string(), unit, used: amount, measured: z.boolean(),
}).transform(l => ({
  ...(l.lot_number ? { lotNumber: l.lot_number } : {}),
  originalId: l.original_id, originalName: l.original_name, originalUnit: l.original_unit, expected: l.expected,
  productId: l.product_id, productName: l.product_name, unit: l.unit, used: l.used, measured: l.measured,
}));

export const usageHistorySchema = z.array(z.object({
  id: z.string().uuid(), plan_id: z.string().uuid().nullable(), posted_at: z.string().datetime({ offset: true }),
  batches: doses, version_used: version, usage_lines: z.array(usageLine).min(1),
}).transform(row => ({
  id: row.id, planId: row.plan_id, postedAt: row.posted_at, batches: row.batches,
  version: row.version_used, lines: row.usage_lines,
})));
export type UsageHistoryRow = z.infer<typeof usageHistorySchema>[number];
