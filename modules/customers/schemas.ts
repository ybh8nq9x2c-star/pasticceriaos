// =============================================================================
// modules/customers/schemas.ts
// =============================================================================

import { z } from 'zod';
import { romeLocalInstant } from '@/lib/business-calendar';

import { isoDateSchema } from '@/modules/inventory/schemas';
import { euros, cents } from './quote-schemas';

const optionalAmount = z.preprocess(
  v => v == null || (typeof v === 'string' && !v.trim()) ? null : v,
  euros.nullable(),
);

const STATUSES = ['pending', 'confirmed', 'in_production', 'ready', 'delivered', 'cancelled'] as const;

const itemSchema = z.object({
  recipeId: z.string().uuid().nullish().or(z.literal('')),
  description: z.string().trim().min(1, 'Descrizione obbligatoria').max(300),
  quantity: z.coerce.number().int('Quantità intera').positive('Quantità > 0'),
  unitPrice: optionalAmount,
  notes: z.string().trim().max(500).optional().or(z.literal('')),
});

export const createCustomerOrderSchema = z.object({
  customerName: z.string().trim().min(1, 'Nome cliente obbligatorio').max(200),
  customerPhone: z.string().trim().max(50).optional().or(z.literal('')),
  customerEmail: z.string().trim().email('Email non valida').optional().or(z.literal('')),
  pickupDate: isoDateSchema,
  pickupTime: z.string().regex(/^\d{2}:\d{2}$/).optional().or(z.literal('')),
  notes: z.string().trim().max(2000).optional().or(z.literal('')),
  depositPaid: optionalAmount,
  items: z.array(itemSchema).min(1, 'Aggiungi almeno un articolo'),
  /** V5 / ADR 008: chiave della richiesta; il ritentativo non crea un doppione. */
  requestKey: z.string().uuid().optional().or(z.literal('')),
}).superRefine((booking, ctx) => {
  if (!booking.depositPaid) return;
  if (booking.items.some(i => i.unitPrice === null)) {
    ctx.addIssue({ code: 'custom', message: 'Prima di registrare un acconto indica tutti i prezzi.' });
    return;
  }
  const total = booking.items.reduce((sum, i) => sum + cents(i.unitPrice ?? 0) * i.quantity, 0);
  if (cents(booking.depositPaid) > total) {
    ctx.addIssue({ code: 'custom', message: 'L’acconto supera il totale della prenotazione.' });
  }
});

export const reschedulePickupSchema = z.object({
  orderId: z.string().uuid(),
  customerName: z.string().min(1).max(200),
  date: isoDateSchema,
  status: z.enum(['pending', 'confirmed', 'in_production', 'ready']),
  previousTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?$/).nullable(),
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
}).strict().refine(input => romeLocalInstant(input.date + 'T' + input.time) !== null,
  'Orario inesistente o ambiguo con il cambio dell’ora. Scegli un altro orario.');
export type ReschedulePickupInput = z.infer<typeof reschedulePickupSchema>;

export const changeCustomerOrderStatusSchema = z.object({
  status: z.enum(STATUSES),
});

export type CustomerOrderItemInput = z.infer<typeof itemSchema>;
export type CreateCustomerOrderInput = z.infer<typeof createCustomerOrderSchema>;
