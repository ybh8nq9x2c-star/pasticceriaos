import { prepareUpload } from '@/lib/upload-validation';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AuthError, BusinessRuleError, NotFoundError } from '@/lib/errors';
import { requireOrgId, requireSession } from '@/modules/identity/service';
import { getOrganizationById } from '@/modules/identity/repository';
import { isoDateSchema } from '@/modules/inventory/schemas';
import { businessToday } from '@/lib/business-calendar';
import { orderAccount } from './accounts';
import * as repo from './quote-repository';
import {
  uuid, quoteInput, decision, paymentInput, pricesInput, planInput, receipt, decisionReceipt,
  paymentReceipt, planReceipt, planOutcome,
} from './quote-schemas';
import type { CustomerQuote, CustomerPayment, OrderAccount } from './quote-types';

const storedItems = z.array(z.object({
  recipe_id: uuid.nullish(), description: z.string(), quantity: z.number(), unit_price: z.number(),
  notes: z.string().nullish(),
}));
const status = z.enum(['draft','accepted','declined']);
const kind = z.enum(['deposit','balance','refund']);

function asQuote(row: repo.QuoteRow): CustomerQuote {
  return {
    id: row.id, number: row.number, revision: row.revision, status: status.parse(row.status),
    customerName: row.customer_name, customerPhone: row.customer_phone, customerEmail: row.customer_email,
    pickupDate: row.pickup_date, pickupTime: row.pickup_time?.slice(0,5) ?? null, notes: row.notes,
    items: storedItems.parse(row.items).map(i => ({
      recipeId: i.recipe_id ?? null, description: i.description, unitPrice: i.unit_price,
      quantity: i.quantity, notes: i.notes ?? null,
    })),
    depositRequested: row.deposit_requested, totalAmount: row.total_amount,
    hasPhoto: !!row.photo_path, orderId: row.order_id, planId: row.plan_id,
    planStatus: planOutcome.nullable().parse(row.plan_status),
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

export async function getQuoteContact(): Promise<string | null> {
  const org = await requireOrgId();
  return (await getOrganizationById(org))?.email ?? null;
}

export async function listQuotes(): Promise<CustomerQuote[]> {
  const org = await requireOrgId();
  return (await repo.quotes(org)).map(asQuote);
}

async function readQuote(org: string, id: string) {
  const [row] = await repo.quotes(org, uuid.parse(id));
  if (!row) throw new NotFoundError('Preventivo');
  return row;
}

export async function getQuote(id: string): Promise<CustomerQuote> {
  return asQuote(await readQuote(await requireOrgId(), id));
}

export async function getQuotePhoto(id: string) {
  const session = await requireSession();
  if (session.role === 'viewer') return null;
  const row = await readQuote(session.organizationId, id);
  return row.photo_path?.startsWith(session.organizationId + '/') ? repo.photoUrl(row.photo_path) : null;
}

async function readAccounts(org: string, filter: repo.AccountFilter): Promise<OrderAccount[]> {
  const { orders, payments, sources, sales } = await repo.accounts(org, filter);
  const quotes = new Map(sources.map(q => [q.order_id, asQuote(q)]));
  const links = new Map<string, string>();
  const reversed = new Map<string, string[]>();
  for (const link of sales) {
    if (link.sales.status === 'reversed' || link.sales.status === 'void') {
      reversed.set(link.order_id, [...(reversed.get(link.order_id) ?? []), link.sale_id]);
    } else {
      links.set(link.order_id, link.sale_id);
    }
  }
  const grouped = new Map<string, CustomerPayment[]>();
  for (const p of payments) {
    const group = grouped.get(p.order_id) ?? [];
    group.push({ id: p.id, amount: p.amount, kind: kind.parse(p.kind), createdAt: p.created_at });
    grouped.set(p.order_id, group);
  }
  return orders.map(o => orderAccount(o, grouped.get(o.id) ?? [], quotes.get(o.id) ?? null, links.get(o.id) ?? null, reversed.get(o.id)));
}

export async function listOrderAccounts(date?: string, scope: repo.AccountFilter['scope'] = 'all') {
  return readAccounts(await requireOrgId(), { date: isoDateSchema.optional().parse(date), scope });
}

export async function getOrderAccount(orderId: string): Promise<OrderAccount> {
  const [account] = await readAccounts(await requireOrgId(), { orderId: uuid.parse(orderId) });
  if (!account) throw new NotFoundError('Prenotazione');
  return account;
}

async function writer() {
  const session = await requireSession();
  if (session.role === 'viewer') throw new AuthError('Il tuo profilo è in sola lettura.');
  return session.organizationId;
}

async function attachPhoto(org: string, requestKey: string, photo: File) {
  const clean = await prepareUpload(photo, 5 * 1024 * 1024);
  if (!clean.ok) throw new BusinessRuleError(clean.message);
  if (clean.type === 'application/pdf') throw new BusinessRuleError('Scegli una foto JPEG, PNG o WebP.');
  const { body: bytes, extension } = clean;
  // Stesso file e stessa richiesta hanno lo stesso percorso anche quando la risposta si perde.
  const hash = createHash('sha256').update(requestKey).update(bytes).digest('hex');
  const name = [hash.slice(0,8), hash.slice(8,12), '4' + hash.slice(13,16), '8' + hash.slice(17,20), hash.slice(20,32)].join('-');
  const path = org + '/' + name + '.' + extension;
  await repo.uploadPhoto(path, bytes, clean.type);
  return path;
}

export async function saveQuote(raw: unknown, photo?: File) {
  const org = await writer();
  const input = quoteInput.parse(raw);
  if (input.pickupDate < businessToday()) throw new BusinessRuleError('Indica un ritiro da oggi in avanti.');
  const old = input.id ? await readQuote(org, input.id) : null;
  const path = photo?.size ? await attachPhoto(org, input.requestKey, photo)
    : input.removePhoto ? null : old?.photo_path ?? null;
  return receipt.parse(await repo.save(input, path));
}

export async function decideQuote(raw: unknown) {
  await writer();
  const input = decision.parse(raw);
  const r = decisionReceipt.parse(await repo.decide(input));
  return { id: r.id, orderId: r.order_id ?? null, planId: r.plan_id ?? null,
    planStatus: r.plan_status ?? null, replayed: r.replayed };
}

export async function completeOrderPrices(raw: unknown) {
  await writer();
  return receipt.parse(await repo.completePrices(pricesInput.parse(raw)));
}

export async function recordPayment(raw: unknown) {
  await writer();
  const input = paymentInput.parse(raw);
  return paymentReceipt.parse(await repo.pay(input));
}

export async function planOrder(raw: unknown) {
  await writer();
  const input = planInput.parse(raw);
  const r = planReceipt.parse(await repo.plan(input));
  return { orderId: r.order_id, planId: r.plan_id ?? null, planStatus: r.plan_status, replayed: r.replayed };
}
