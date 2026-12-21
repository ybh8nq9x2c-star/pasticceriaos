import { z } from 'zod';
import { addDays } from '@/lib/business-calendar';
import type { Catalog } from './frames';
import type { Inbound } from './meta';
import type { EventRow } from './repository';

export const periodSchema = z.object({ from: z.string().date(), to: z.string().date() }).strict()
  .refine(p => p.from <= p.to && p.to <= addDays(p.from, 365));
export const metric = z.enum(['gross', 'receipts', 'average', 'daily', 'days', 'net', 'result', 'margin',
  'costs', 'staff', 'food', 'waste', 'energy', 'rent', 'other', 'utilities', 'packaging', 'monthly_average']);
export type Metric = z.infer<typeof metric>;
export const dayFilter = z.enum(['weekend', 'weekday', 'split', 'tue_split']);
export const salesMetrics = new Set<Metric>(['gross', 'receipts', 'average', 'daily', 'days', 'monthly_average']);
const ids = z.array(z.string().min(1).max(64)).max(8);
export const dayRank = z.object({ count:z.number().int().min(1).max(10), exclude:z.boolean() }).strict();
const planSchema = z.object({
  topic: z.enum(['sales','economy','stock','products','movements','purchases','production','quotes']),
  periods: z.array(periodSchema).max(2), metrics: z.array(metric).max(metric.options.length), ranking:dayRank.optional(),
  ingredientProductIds: ids.optional(), recipeIds: ids.optional(),
  filter: dayFilter.optional(), supplierId: z.string().min(1).max(64).optional(),
  basis: z.enum(['delivery','invoice','both']).optional(),
  kind: z.enum(['usage','waste','all']).optional(), closedOnly: z.boolean().optional(),
  pending: z.enum(['period','article','comparison','supplier']).optional(),
}).strict();
export type QueryPlan = z.infer<typeof planSchema>;

const memory = z.object({
  version: z.literal(1), userId: z.string(), organizationId: z.string(), linkId: z.string(),
  role: z.enum(['owner','baker','viewer']), plan: planSchema, prior: periodSchema.optional(),
  sent: z.number().int().optional(), update: z.number().int().optional(),
}).strict();
export type QueryMemory = z.infer<typeof memory>;
export type QueryIdentity = Pick<QueryMemory,'userId'|'organizationId'|'linkId'|'role'>;
export const WINDOW = 600_000;

// Nessun testo, importo, risposta o identificativo di cliente nella memoria analitica.
export function readMemory(last: EventRow | null, event: EventRow, now: number,
  identity: QueryIdentity, catalog: Catalog, origin?: Inbound['telegramOrigin']): QueryMemory | undefined {
  if (!last || last.status !== 'done' || last.link_id !== identity.linkId || last.organization_id !== identity.organizationId
      || last.id === event.id || last.reply_sent === false) return;
  const at = Date.parse(last.created_at);
  if (!(at < Date.parse(event.created_at) && at <= now && now - at <= WINDOW)) return;
  const parsed = memory.safeParse(last.transcript?.queryContext);
  if (!parsed.success) return;
  const m = parsed.data;
  if (m.userId !== identity.userId || m.organizationId !== identity.organizationId ||
      m.linkId !== identity.linkId || m.role !== identity.role) return;
  if (origin && (origin.telegramDate * 1000 < now - WINDOW || origin.telegramDate * 1000 > now + 60_000
      || (m.sent !== undefined && origin.telegramDate < m.sent)
      || (m.update !== undefined && origin.updateId <= m.update))) return;
  const p = m.plan;
  if (p.ingredientProductIds?.some(id => !catalog.ingredients.some(i => i.id === id))
      || p.recipeIds?.some(id => !catalog.recipes.some(r => r.id === id))
      || (p.supplierId && !catalog.suppliers.some(s => s.id === p.supplierId))) return;
  return m;
}
