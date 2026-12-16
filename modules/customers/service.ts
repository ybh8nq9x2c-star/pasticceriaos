// =============================================================================
// modules/customers/service.ts
// =============================================================================

import { z } from 'zod';
import { getSalesRegime } from '@/modules/sales/analytics';
import { businessToday } from '@/lib/business-calendar';
import { requireOrgId, requireSession } from '@/modules/identity/service';
import { actorLabel, bookingCreatedPassage } from '@/lib/passage-receipt';
import { createClient } from '@/lib/supabase/server';
import { AuthError, BusinessRuleError, NotFoundError } from '@/lib/errors';
import * as repo from './repository';
import { createCustomerOrderSchema, changeCustomerOrderStatusSchema, reschedulePickupSchema } from './schemas';
import { CUSTOMER_ORDER_TRANSITIONS } from './types';
import { summarizePickups, type PickupSummary } from './pickup-summary';
import { isoDateSchema } from '@/modules/inventory/schemas';
import type { CustomerOrder, CustomerOrderListItem } from './types';

export async function listCustomerOrders(includeClosed = false): Promise<CustomerOrderListItem[]> {
  const orgId = await requireOrgId();
  return repo.listOrders(orgId, includeClosed);
}

export async function openOrdersByItem(rawDescription: unknown) {
  const orgId = await requireOrgId();
  const description = z.string().trim().min(1).max(200).parse(rawDescription);
  return repo.openOrdersByItem(orgId, description);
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

/**
 * «È Brioche»: una voce di prenotazione scritta a mano diventa la ricetta indicata, e da lì conta nei ritiri e
 * nel piano. Solo chi può scrivere; solo una voce ancora senza ricetta; ricetta della stessa organizzazione.
 */
export async function assignItemRecipe(rawItemId: unknown, rawRecipeId: unknown): Promise<void> {
  const session = await requireSession();
  if (session.role === 'viewer') throw new AuthError('Il tuo ruolo è in sola lettura: la prenotazione non cambia.');
  const itemId = z.string().uuid().parse(rawItemId);
  const recipeId = z.string().uuid().parse(rawRecipeId);
  // Ripetere con gli stessi valori non cambia nulla e non è un errore ('same'): il canale può riprendere.
  const outcome = await repo.setItemRecipe(session.organizationId, itemId, recipeId);
  if (outcome === 'other') throw new BusinessRuleError('Questa voce è già collegata a un\'altra ricetta: per cambiarla apri la prenotazione dal sito.');
}

export async function reschedulePickup(raw: unknown): Promise<void> {
  const session = await requireSession();
  if (session.role === 'viewer') throw new AuthError('Il tuo ruolo è in sola lettura. L’orario resta invariato.');
  const input = reschedulePickupSchema.parse(raw);
  if (input.date < businessToday()) throw new BusinessRuleError('La data del ritiro è passata. Controlla la prenotazione.');
  if (!await repo.patchPickupTime(session.organizationId, input)) {
    throw new BusinessRuleError('La prenotazione è cambiata. Verifica il nuovo orario prima di riprovare.');
  }
}

export async function changeCustomerOrderStatus(id: string, raw: unknown): Promise<void> {
  // Il ruolo si controlla PRIMA di leggere o scrivere: chi è in sola lettura consulta e basta. Il database lo
  // respinge comunque (103: P0050 sulle scritture dirette), ma qui il rifiuto arriva con la sua frase.
  const session = await requireSession();
  if (session.role === 'viewer') throw new AuthError('Il tuo ruolo è in sola lettura: la prenotazione non cambia.');
  const { status } = changeCustomerOrderStatusSchema.parse(raw);

  const existing = await repo.getOrderById(id);
  if (!existing) throw new NotFoundError('Ordine cliente');

  if (!CUSTOMER_ORDER_TRANSITIONS[existing.status].includes(status)) {
    throw new BusinessRuleError(`Transizione non consentita: ${existing.status} → ${status}.`);
  }
  if (status === 'delivered' && (await getSalesRegime()).regime !== 'pos') {
    throw new BusinessRuleError('Apri il ritiro e conferma insieme la consegna e la vendita.');
  }
  await repo.patchStatus(id, status, existing.status);
}
