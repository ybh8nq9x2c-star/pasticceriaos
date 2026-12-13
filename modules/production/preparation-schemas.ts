import { doseInput } from './doses';
import { z } from 'zod';
import { usageSchema, parseUsage } from './actual-usage';

const quantity = z.preprocess(
  v => typeof v === 'string' ? v.trim().replace(',', '.') : v,
  z.coerce.number().positive().lt(1000000).multipleOf(0.0001),
);
export const preparationSchema = z.object({
  recipeId: z.string().uuid(),
  unit: z.enum(['g', 'kg', 'ml', 'l', 'pz']),
  yieldPerBatch: quantity,
  expiryDays: z.union([z.string().regex(/^\d+$/),z.number()]).pipe(z.coerce.number().int().min(0).max(3650)),
}).refine(v => v.unit !== 'pz' || Number.isInteger(v.yieldPerBatch), 'Indica un numero intero di pezzi.');

export const makePreparationSchema = z.object({
  usage: z.preprocess(parseUsage, usageSchema.optional()),
  recipeId: z.string().uuid(),
  doses: doseInput.pipe(z.number().max(100000)),
  actual: quantity,
  requestKey: z.string().uuid(),
  expected: z.string().min(32).max(120),
});

export const preparationReceipt = z.object({
  quantity: z.number(), unit: z.enum(['g','kg','ml','l','pz']), lot_number: z.string(), expiry_date: z.string(),
  unit_cost: z.number().nullable(), replayed: z.boolean().optional(),
});
