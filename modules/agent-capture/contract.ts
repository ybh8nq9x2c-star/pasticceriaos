import { z } from 'zod';

export const MAX_COMMAND_LENGTH = 2_000;

const quantity = z.object({
  amount: z.number().finite().positive().max(999_999),
  unit: z.enum(['pezzi', 'kg', 'g']),
});
const pickupSlot = z.object({
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).nullable(),
  preference: z.enum(['mattina', 'pomeriggio', 'sera']).nullable(),
}).refine(({ time, preference }) => Boolean(time) !== Boolean(preference));
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

function grounded<T extends z.ZodTypeAny>(value: T) {
  return z.object({
    value,
    confidence: z.enum(['alta', 'media', 'bassa']),
    evidence: z.string().trim().min(1).max(160),
  }).nullable();
}

export const extractionSchema = z.object({
  intent: z.enum(['prenotazione', 'multiplo', 'fuori_perimetro']),
  product: grounded(z.string().trim().min(1).max(160)),
  quantity: grounded(quantity),
  date: grounded(isoDate),
  slot: grounded(pickupSlot),
}).strict();

export type Extraction = z.infer<typeof extractionSchema>;
export type Quantity = z.infer<typeof quantity>;
export type PickupSlot = z.infer<typeof pickupSlot>;
export type Candidate = { id: string; name: string };
export type Reservation = {
  product: Candidate;
  quantity: Quantity;
  date: string;
  slot: PickupSlot | null;
  servings: number | null;
};

const nullable = (schema: object) => ({ anyOf: [schema, { type: 'null' }] });
const jsonObject = (properties: Record<string, object>) => ({
  type: 'object', additionalProperties: false, required: Object.keys(properties), properties,
});

function evidenceSchema(value: object) {
  return nullable(jsonObject({
    value, evidence: { type: 'string' },
    confidence: { type: 'string', enum: ['alta', 'media', 'bassa'] },
  }));
}

export const PROVIDER_EXTRACTION_SCHEMA = jsonObject({
  intent: { type: 'string', enum: ['prenotazione', 'multiplo', 'fuori_perimetro'] },
  product: evidenceSchema({ type: 'string' }),
  quantity: evidenceSchema(jsonObject({
    amount: { type: 'number' }, unit: { type: 'string', enum: ['pezzi', 'kg', 'g'] },
  })),
  date: evidenceSchema({ type: 'string' }),
  slot: evidenceSchema(jsonObject({
    time: nullable({ type: 'string' }),
    preference: nullable({ type: 'string', enum: ['mattina', 'pomeriggio', 'sera'] }),
  })),
});
