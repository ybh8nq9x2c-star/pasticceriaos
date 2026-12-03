// Prenotazioni dei clienti: consultare i ritiri, crearne una, far avanzare lo stato.
import { z } from 'zod';
import { BusinessRuleError } from '@/lib/errors';
import * as customers from '@/modules/customers/service';
import { pathToStatus } from '@/modules/customers/status-path';
import { CUSTOMER_ORDER_STATUS_LABELS, CUSTOMER_ORDER_TRANSITIONS } from '@/modules/customers/types';
import { fold, formatDate, formatQty } from '../language';
import { WRITERS, READERS, blocked, type ReadAction, type WriteAction } from '../contract';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const query: ReadAction<{ date: string }> = {
  id: 'bookings.query', kind: 'read', domain: 'prenotazioni', roles: READERS,
  effects: 'Nessuno: elenca le prenotazioni in ritiro in un giorno.',
  service: 'customers.getPickupSummary',
  schema: z.object({ date: isoDate }).strict(),
  async answer({ date }, ctx) {
    const { orders } = await customers.getPickupSummary(date);
    const active = orders.filter((o) => o.status !== 'cancelled');
    if (active.length === 0) return [`Nessuna prenotazione in ritiro ${formatDate(date, ctx.today)}.`];
    return [
      `Ritiri di ${formatDate(date, ctx.today)} (${active.length}):`,
      ...active.slice(0, 15).map((o) => `• ${o.customerName}${o.pickupTime ? ` alle ${o.pickupTime.slice(0, 5)}` : ''}: ${o.items.map((i) => `${formatQty(i.quantity)} ${i.description}`).join(', ')} · ${CUSTOMER_ORDER_STATUS_LABELS[o.status].toLowerCase()}`),
    ];
  },
};

const item = z.object({ recipeId: uuid, description: z.string().min(1).max(300), quantity: z.number().int().positive().max(10_000) }).strict();
type CreatePayload = { customerName: string; pickupDate: string; pickupTime: string | null; items: z.infer<typeof item>[] };

export const create: WriteAction<CreatePayload, CreatePayload> = {
  id: 'bookings.create', kind: 'write', domain: 'prenotazioni', roles: WRITERS,
  effects: 'Crea una prenotazione cliente con ritiro in una data. La stessa conferma ripetuta non ne crea due.',
  service: 'customers.createCustomerOrder (requestKey)',
  schema: z.object({ customerName: z.string().trim().min(1).max(200), pickupDate: isoDate, pickupTime: z.string().regex(/^\d{2}:\d{2}$/).nullable(), items: z.array(item).min(1).max(30) }).strict(),
  async preview(payload, ctx) {
    if (payload.pickupDate < ctx.today) return blocked('La data di ritiro è nel passato.');
    const sameDay = await customers.getCustomerOrdersForDate(payload.pickupDate);
    const twin = sameDay.find((o) => fold(o.customerName) === fold(payload.customerName));
    return {
      kind: 'ready', title: `Prenotazione di ${payload.customerName}`, confirmLabel: 'Crea prenotazione',
      lines: [
        `Ritiro: ${formatDate(payload.pickupDate, ctx.today)}${payload.pickupTime ? ` alle ${payload.pickupTime}` : ''}`,
        ...payload.items.map((i) => `• ${formatQty(i.quantity)} ${i.description}`),
        ...(twin ? [`Attenzione: ${twin.customerName} ha già una prenotazione per quel giorno (${twin.items.map((i) => `${formatQty(i.quantity)} ${i.description}`).join(', ')}). Questa sarebbe una seconda.`] : []),
      ],
      resolved: payload, state: { sameDay: sameDay.filter((o) => fold(o.customerName) === fold(payload.customerName)).map((o) => o.id) },
    };
  },
  async apply(resolved, ctx) {
    const { id, replayed } = await customers.createCustomerOrder({
      customerName: resolved.customerName, pickupDate: resolved.pickupDate, pickupTime: resolved.pickupTime ?? '',
      notes: 'Presa da WhatsApp', items: resolved.items.map((i) => ({ recipeId: i.recipeId, description: i.description, quantity: i.quantity })),
      requestKey: ctx.requestKey,
    });
    const order = await customers.getCustomerOrder(id);
    return {
      lines: [
        `${replayed ? 'Prenotazione già salvata prima (non ripetuta)' : 'Prenotazione salvata'}: ${order.customerName}, ritiro ${formatDate(order.pickupDate, ctx.today)}${order.pickupTime ? ` alle ${order.pickupTime.slice(0, 5)}` : ''}.`,
        ...order.items.map((i) => `• ${formatQty(i.quantity)} ${i.description}`),
      ],
    };
  },
};

const STATUS_VERB: Record<string, { label: string; done: string }> = {
  confirmed: { label: 'Conferma prenotaz.', done: 'confermata' },
  ready: { label: 'Segna pronta', done: 'segnata come pronta' },
  delivered: { label: 'Segna ritirata', done: 'segnata come ritirata' },
  cancelled: { label: 'Annulla prenotaz.', done: 'annullata' },
};
type StatusPayload = { customerName: string; status: 'confirmed' | 'ready' | 'delivered' | 'cancelled'; orderId?: string };

export const setStatus: WriteAction<StatusPayload, { orderId: string; customerName: string; status: StatusPayload['status'] }> = {
  id: 'bookings.set_status', kind: 'write', domain: 'prenotazioni', roles: WRITERS,
  effects: 'Fa avanzare lo stato di una prenotazione (confermata, pronta, ritirata, annullata) secondo le transizioni del gestionale. Da «Confermato» in poi segna anche i passi in mezzo (in produzione, pronta), uno dopo l\'altro; da «Da confermare» non salta la conferma.',
  service: 'customers.changeCustomerOrderStatus',
  schema: z.object({ customerName: z.string().trim().min(1).max(200), status: z.enum(['confirmed', 'ready', 'delivered', 'cancelled']), orderId: uuid.optional() }).strict(),
  async preview(payload, ctx) {
    const wanted = fold(payload.customerName);
    const pool = (await customers.listCustomerOrders(false)).filter((o) =>
      payload.orderId ? o.id === payload.orderId : fold(o.customerName) === wanted || fold(o.customerName).split(' ').includes(wanted));
    if (pool.length === 0) return blocked(`Non trovo una prenotazione aperta a nome «${payload.customerName}».`);
    if (pool.length > 1) {
      return {
        kind: 'choose', question: `A nome «${payload.customerName}» ci sono ${pool.length} prenotazioni aperte. Quale?`,
        options: pool.slice(0, 3).map((o) => ({ label: `${o.customerName.split(' ')[0]} ${formatDate(o.pickupDate, ctx.today).replace(/^\S+ /u, '')}`.slice(0, 20), payload: { ...payload, orderId: o.id } })),
      };
    }
    const order = await customers.getCustomerOrder(pool[0].id);
    if (order.status === payload.status) return { kind: 'done', message: `La prenotazione di ${order.customerName} risulta già ${STATUS_VERB[payload.status].done}.` };
    // Le transizioni sono quelle del gestionale: un passo non ammesso si spiega, non si forza.
    // R5: un fatto già avvenuto porta con sé i passi in mezzo («ha ritirato» una prenotazione confermata:
    // è stata prodotta ed era pronta). La conferma no: da «Da confermare» non si salta nulla.
    const path = pathToStatus(order.status, payload.status);
    if (path === null) {
      const next = CUSTOMER_ORDER_TRANSITIONS[order.status].filter((s) => s !== 'cancelled');
      return blocked(`La prenotazione di ${order.customerName} è «${CUSTOMER_ORDER_STATUS_LABELS[order.status]}»: da lì non può passare direttamente a «${CUSTOMER_ORDER_STATUS_LABELS[payload.status]}».${next.length > 0 ? ` Il passo successivo è «${CUSTOMER_ORDER_STATUS_LABELS[next[0]]}».` : ''}`);
    }
    const between = path.slice(0, -1);
    return {
      kind: 'ready', title: `Prenotazione di ${order.customerName}`, confirmLabel: STATUS_VERB[payload.status].label,
      lines: [
        `Ritiro ${formatDate(order.pickupDate, ctx.today)}: ${order.items.map((i) => `${formatQty(i.quantity)} ${i.description}`).join(', ')}`,
        `Stato: da «${CUSTOMER_ORDER_STATUS_LABELS[order.status]}» a «${CUSTOMER_ORDER_STATUS_LABELS[payload.status]}».`,
        ...(between.length > 0 ? [`Segno anche ${between.length === 1 ? 'il passo' : 'i passi'} in mezzo (${between.map((s) => `«${CUSTOMER_ORDER_STATUS_LABELS[s]}»`).join(', ')}): non devi farlo tu.`] : []),
      ],
      resolved: { orderId: order.id, customerName: order.customerName, status: payload.status }, state: { status: order.status },
    };
  },
  async apply({ orderId, customerName, status }) {
    // Si riparte dallo stato di ADESSO: se un tentativo si è fermato a metà, i passi già fatti non si ripetono.
    const before = await customers.getCustomerOrder(orderId);
    const path = pathToStatus(before.status, status);
    if (path === null) throw new BusinessRuleError(`La prenotazione è «${CUSTOMER_ORDER_STATUS_LABELS[before.status]}»: non può più passare a «${CUSTOMER_ORDER_STATUS_LABELS[status]}».`);
    for (const step of path) await customers.changeCustomerOrderStatus(orderId, { status: step });
    const order = await customers.getCustomerOrder(orderId);
    if (order.status !== status) throw new BusinessRuleError('Lo stato della prenotazione non risulta cambiato: controllala dal sito.');
    return { lines: [`Prenotazione di ${customerName} ${STATUS_VERB[status].done}.`] };
  },
};
