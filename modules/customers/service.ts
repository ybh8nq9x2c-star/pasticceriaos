// =============================================================================
// modules/customers/service.ts
// =============================================================================

import { z } from 'zod';
import { requireOrgId, requireSession } from '@/modules/identity/service';
import { actorLabel, bookingCreatedPassage } from '@/lib/passage-receipt';
import { createClient } from '@/lib/supabase/server';
import { AuthError, BusinessRuleError, NotFoundError } from '@/lib/errors';
import * as repo from './repository';
import { createCustomerOrderSchema, changeCustomerOrderStatusSchema } from './schemas';
import { CUSTOMER_ORDER_TRANSITIONS } from './types';
import { summarizePickups, type PickupSummary } from './pickup-summary';
import { isoDateSchema } from '@/modules/inventory/schemas';
import type { CustomerOrder, CustomerOrderListItem } from './types';

export async function listCustomerOrders(includeClosed = false): Promise<CustomerOrderListItem[]> {
  const orgId = await requireOrgId();
  return repo.listOrders(orgId, includeClosed);
}

/**
 * V3 — scheda «Quante torte per …?»: data esplicita validata (Zod), lettura con
 * il client di sessione (RLS per org).
 */
export async function getPickupSummary(rawDate: unknown): Promise<{ summary: PickupSummary; orders: CustomerOrder[] }> {
  const orgId = await requireOrgId();
  const date = isoDateSchema.parse(rawDate);
  const orders = await repo.listOrdersForDateAllStatuses(orgId, date);
  return { summary: summarizePickups(orders, date), orders };
}

export async function getCustomerOrder(id: string): Promise<CustomerOrder> {
  const orgId = await requireOrgId();
  const order = await repo.getOrderById(id);
  // RLS già filtra; doppio check difensivo non necessario (la select fallisce
  // cross-org), ma manteniamo l'errore tipizzato.
  void orgId;
  return order;
}

/** Ordini clienti attivi per una data: alimentano il piano produzione. */
export async function getCustomerOrdersForDate(pickupDate: string): Promise<CustomerOrder[]> {
  const orgId = await requireOrgId();
  return repo.listOrdersForDate(orgId, pickupDate);
}

/**
 * V5 — ricevuta della prenotazione appena registrata (o del ritentativo).
 * null se non leggibile: la lista resta usabile.
 */
export async function getBookingPassage(rawId: unknown, replayed: boolean) {
  const id = z.string().uuid().safeParse(rawId);
  if (!id.success) return null;
  const session = await requireSession();
  const order = await repo.getOrderById(id.data).catch(() => null);
  if (!order) return null;
  return bookingCreatedPassage(
    {
      id: order.id,
      customerName: order.customerName,
      pickupDate: order.pickupDate,
      pickupTime: order.pickupTime,
      itemsCount: order.items.length,
      withRecipe: order.items.filter((i) => i.recipeId).length,
      replayed,
      createdAt: order.createdAt,
      actor: actorLabel(order.createdBy, session.userId),
    },
    new Date(),
  );
}

export async function createCustomerOrder(raw: unknown): Promise<{ id: string; replayed: boolean }> {
  const orgId = await requireOrgId();
  const input = createCustomerOrderSchema.parse(raw);

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new AuthError();

  return repo.insertOrder(orgId, user.id, input);
}

export async function changeCustomerOrderStatus(id: string, raw: unknown): Promise<void> {
  await requireOrgId();
  const { status } = changeCustomerOrderStatusSchema.parse(raw);

  const existing = await repo.getOrderById(id);
  if (!existing) throw new NotFoundError('Ordine cliente');

  if (!CUSTOMER_ORDER_TRANSITIONS[existing.status].includes(status)) {
    throw new BusinessRuleError(`Transizione non consentita: ${existing.status} → ${status}.`);
  }
  await repo.patchStatus(id, status);
}
