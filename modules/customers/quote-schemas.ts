import { z } from 'zod';
import { isoDateSchema } from '@/modules/inventory/schemas';

export const uuid = z.string().uuid();
const moneyText = z.string().trim().regex(/^\d+(?:[,.]\d{1,2})?$/, 'Usa al massimo due decimali.');
export const euros = z.union([moneyText, z.number()]).transform(v => Number(String(v).replace(',', '.')))
  .pipe(z.number().finite().min(0).max(99999999.99).multipleOf(0.01, 'Usa al massimo due decimali.'));
export const cents = (value: number) => Math.round(value * 100);
const optionalText = (limit: number) => z.string().trim().max(limit).nullish().transform(s => s || null);
const line = z.object({
  recipeId: uuid.or(z.literal('')).nullish().transform(id => id || null),
  description: z.string().trim().min(1, 'Indica il prodotto.').max(300),
  quantity: z.coerce.number().int().positive().max(100000),
  unitPrice: euros,
  notes: optionalText(500),
}).strict();

export const quoteInput = z.object({
  id: uuid.optional(),
  revision: z.coerce.number().int().positive().optional(),
  requestKey: uuid,
  customerName: z.string().trim().min(1, 'Indica il cliente.').max(200),
  customerPhone: optionalText(50),
  customerEmail: z.string().trim().email('Email non valida.').max(254).or(z.literal('')).nullish().transform(s => s || null),
  pickupDate: isoDateSchema,
  pickupTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Controlla l’orario di ritiro.').or(z.literal('')).nullish().transform(s => s || null),
  notes: optionalText(2000),
  items: z.array(line).min(1, 'Aggiungi almeno un articolo.').max(100),
  depositRequested: euros.default(0),
  removePhoto: z.boolean().optional(),
}).strict().superRefine((v, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
  if (!!v.id !== !!v.revision) fail('Riapri il preventivo prima di modificarlo.');
  const total = v.items.reduce((sum, item) => sum + cents(item.unitPrice) * item.quantity, 0);
  if (total <= 0 || total > 9999999999) fail('Il totale deve essere positivo e inferiore a 100 milioni di euro.');
  if (cents(v.depositRequested) > total) fail('L’acconto richiesto supera il totale.');
});

export const decision = z.object({
  id: uuid, revision: z.coerce.number().int().positive(), accept: z.boolean(), requestKey: uuid,
}).strict();
export const planInput = z.object({ orderId: uuid, requestKey: uuid }).strict();
export const pricesInput = planInput.extend({
  items: z.array(line.pick({ quantity: true, description: true, unitPrice: true }).extend({ id: uuid })).min(1),
});
export type PricesInput = z.infer<typeof pricesInput>;
export const paymentInput = planInput.extend({
  kind: z.enum(['deposit','balance','refund']),
  amount: euros.refine(v => v > 0, 'Indica un importo positivo.'),
  expectedPaid: euros,
});
export const planOutcome = z.enum(['covered','updated','partial','manual']);
export const receipt = z.object({ id: uuid, replayed: z.boolean() });
export const decisionReceipt = receipt.extend({
  order_id: uuid.nullish(), plan_id: uuid.nullish(), plan_status: planOutcome.nullish(),
});
export const paymentReceipt = receipt.extend({ paid: euros });
export const planReceipt = z.object({
  order_id: uuid, plan_id: uuid.nullish(), plan_status: planOutcome, replayed: z.boolean(),
});

export type QuoteInput = z.infer<typeof quoteInput>;
export type PaymentInput = z.infer<typeof paymentInput>;
export type DecisionInput = z.infer<typeof decision>;
export type PlanInput = z.infer<typeof planInput>;
