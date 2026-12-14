import { z } from 'zod';
import { addDays } from '@/lib/business-calendar';
import { daysBetween } from './coverage';

const day = z.string().date();
const states = z.enum(['available', 'closed', 'not_offered', 'special', 'stockout', 'planned']);
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const gaps = z.array(z.object({ from: clock, to: clock.nullable() }).strict()).max(12);

export const observationInput = z.object({
  day, recipeIds: z.array(z.string().uuid()).min(1).max(500), state: states, gaps,
  key: z.string().uuid(),
}).strict().refine(row => (row.state === 'stockout') === (row.gaps.length > 0) &&
  row.gaps.every((g, i) => (!g.to || g.from < g.to) && (!i || g.from >= (row.gaps[i - 1].to ?? '24:00'))),
'Controlla l’ordine degli orari di esaurimento e reintegro.');

export const demandInput = (today: string) => z.object({ from: day, to: day, targetDay: day }).strict()
  .refine(q => q.from <= q.to && q.to <= today && daysBetween(q.from, q.to) <= 366
    && q.targetDay >= today && q.targetDay <= addDays(today, 31), 'Verifica le date della richiesta.');

const count = z.number().finite().nonnegative();
const sample = z.object({
  day, state: states, gaps, knownOn: day, quantity: count,
  coverage: z.enum(['complete', 'manual', 'no_data', 'incomplete', 'open', 'unverified']),
  returns: count, closures: count, unlinked: z.boolean(), uncertain: z.boolean(), ambiguous: z.boolean(),
});
const product = z.object({
  recipeId: z.string().uuid(), name: z.string(), active: z.boolean(), since: day,
  sold: count.nullable(), unit: z.string(), receipts: count, targetState: states.nullable(),
  piecesPerBatch: z.number().positive().nullable(), remaining: count, posted: count,
  booked: count, firstPickup: clock.nullable(), history: z.array(sample),
});
export const demandContext = z.object({
  today: day, products: z.array(product), unlinkedProducts: count, unlinkedBookings: z.boolean(),
});

export type DemandSample = z.infer<typeof sample>;
export type DemandProduct = z.infer<typeof product>;
export type ObservationInput = z.infer<typeof observationInput>;
