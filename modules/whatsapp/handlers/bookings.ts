// Prenotazioni dei clienti: consultare i ritiri (anche contro il piano, per fascia), crearne una, far avanzare lo
// stato, collegare a una ricetta una voce scritta a mano.
import { z } from 'zod';
import { BusinessRuleError } from '@/lib/errors';
import { getSalesRegime } from '@/modules/sales/analytics';
import { cents } from '@/modules/customers/quote-schemas';
import { getOrderAccount } from '@/modules/customers/quote-service';
import { accountTotals, euro } from './quotes';
import * as customers from '@/modules/customers/service';
import * as production from '@/modules/production/service';
import { coverageAnswer, type PickupCoverage } from '@/modules/production/pickup-coverage';
import { pathToStatus } from '@/modules/customers/status-path';
import { CUSTOMER_ORDER_STATUS_LABELS, CUSTOMER_ORDER_TRANSITIONS } from '@/modules/customers/types';
import { fold, formatDate, formatQty } from '../language';
import { siteLink } from '../site-link';
import { WRITERS, READERS, blocked, type ActionContext, type ReadAction, type ReadAnswer, type WriteAction } from '../contract';
import type { Catalog } from '../frames';
import { PLAN_CHECK, type CheckPayload } from './simulation';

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

const money = z.number().finite().min(0).max(99999999.99).multipleOf(0.01);
const item = z.object({ recipeId: uuid, unitPrice: money.optional(), description: z.string().min(1).max(300), quantity: z.number().int().positive().max(10_000) }).strict();
type CreatePayload = { depositPaid?: number; notes?: string; customerName: string; pickupDate: string; pickupTime: string | null; items: z.infer<typeof item>[] };

export const create: WriteAction<CreatePayload, CreatePayload> = {
  id: 'bookings.create', kind: 'write', domain: 'prenotazioni', roles: WRITERS,
  effects: 'Crea una prenotazione cliente con ritiro in una data. La stessa conferma ripetuta non ne crea due.',
  service: 'customers.createCustomerOrder (requestKey)',
  schema: z.object({ depositPaid: money.optional(), notes: z.string().trim().max(2000).optional(), customerName: z.string().trim().min(1).max(200), pickupDate: isoDate, pickupTime: z.string().regex(/^\d{2}:\d{2}$/).nullable(), items: z.array(item).min(1).max(30) }).strict(),
  async preview(payload, ctx) {
    if (payload.pickupDate < ctx.today) return blocked('La data di ritiro è nel passato.');
    const priced = payload.items.every(i => i.unitPrice !== undefined);
    const total = payload.items.reduce((sum, i) => sum + cents(i.unitPrice ?? 0) * i.quantity, 0);
    const paid = cents(payload.depositPaid ?? 0);
    if ((paid && !priced) || paid > total || total > 9999999999) return blocked('Verifica i prezzi e l’acconto. Per registrarlo serve il totale concordato.');
    const sameDay = await customers.getCustomerOrdersForDate(payload.pickupDate);
    const twin = sameDay.find((o) => fold(o.customerName) === fold(payload.customerName));
    return {
      kind: 'ready', title: `Prenotazione di ${payload.customerName}`, confirmLabel: 'Crea prenotazione',
      lines: [
        `Ritiro: ${formatDate(payload.pickupDate, ctx.today)}${payload.pickupTime ? ` alle ${payload.pickupTime}` : ''}`,
        ...payload.items.map(i => '• ' + formatQty(i.quantity) + ' ' + i.description + (i.unitPrice === undefined ? '' : ' a ' + euro(i.unitPrice))),
        ...(payload.notes ? ['Note · ' + payload.notes] : []),
        ...(priced ? ['Totale ' + euro(total / 100) + ' · acconto ricevuto ' + euro(paid / 100) + ' · da incassare ' + euro((total - paid) / 100)] : []),
        ...(twin ? [`Attenzione: ${twin.customerName} ha già una prenotazione per quel giorno (${twin.items.map((i) => `${formatQty(i.quantity)} ${i.description}`).join(', ')}). Questa sarebbe una seconda.`] : []),
      ],
      resolved: payload, state: { sameDay: sameDay.filter((o) => fold(o.customerName) === fold(payload.customerName)).map((o) => o.id) },
    };
  },
  async apply(resolved, ctx) {
    const { id, replayed } = await customers.createCustomerOrder({
      customerName: resolved.customerName, pickupDate: resolved.pickupDate, pickupTime: resolved.pickupTime ?? '',
      notes: resolved.notes ?? '', items: resolved.items, depositPaid: resolved.depositPaid,
      requestKey: ctx.requestKey,
    });
    const order = await customers.getCustomerOrder(id);
    const link = siteLink(`/customers/${order.id}`);
    return {
      lines: [
        `${replayed ? 'Prenotazione già salvata prima (non ripetuta)' : 'Prenotazione salvata'}: ${order.customerName}, ritiro ${formatDate(order.pickupDate, ctx.today)}${order.pickupTime ? ` alle ${order.pickupTime.slice(0, 5)}` : ''}.`,
        ...order.items.map((i) => `• ${formatQty(i.quantity)} ${i.description}`),
        ...(link ? [link] : []),
      ],
      ...(order.totalAmount === null ? {} : { next: { actionId: 'bookings.balance', payload: { orderId: order.id } } }),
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

export const setStatus: WriteAction<StatusPayload, { orderId: string; customerName: string; status: StatusPayload['status']; sale?: 'manual' | 'pos' }> = {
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
    const account = order.totalAmount !== null || order.depositPaid ? await getOrderAccount(order.id) : null;
    const sale = payload.status === 'delivered' ? (await getSalesRegime()).regime : undefined;
    return {
      kind: 'ready', title: `Prenotazione di ${order.customerName}`, confirmLabel: STATUS_VERB[payload.status].label,
      lines: [
        `Ritiro ${formatDate(order.pickupDate, ctx.today)}: ${order.items.map((i) => `${formatQty(i.quantity)} ${i.description}`).join(', ')}`,
        `Stato: da «${CUSTOMER_ORDER_STATUS_LABELS[order.status]}» a «${CUSTOMER_ORDER_STATUS_LABELS[payload.status]}».`,
        ...(between.length > 0 ? [`Segno anche ${between.length === 1 ? 'il passo' : 'i passi'} in mezzo (${between.map((s) => `«${CUSTOMER_ORDER_STATUS_LABELS[s]}»`).join(', ')}): non devi farlo tu.`] : []),
        ...(account ? [accountTotals(account)] : []),
        ...(payload.status === 'cancelled' && account?.paid ? ['L’annullamento lascia registrati i versamenti. Verifica le somme da restituire.'] : []),
        ...(sale && account?.due ? ['Segno il ritiro. L’eventuale saldo va registrato separatamente.'] : []),
      ],
      resolved: { orderId: order.id, customerName: order.customerName, status: payload.status, sale },
      state: { status: order.status, paid: account?.paid, due: account?.due },
    };
  },
  async apply({ orderId, customerName, status, sale }) {
    // Si riparte dallo stato di ADESSO: se un tentativo si è fermato a metà, i passi già fatti non si ripetono.
    const before = await customers.getCustomerOrder(orderId);
    const path = pathToStatus(before.status, status);
    if (path === null) throw new BusinessRuleError(`La prenotazione è «${CUSTOMER_ORDER_STATUS_LABELS[before.status]}»: non può più passare a «${CUSTOMER_ORDER_STATUS_LABELS[status]}».`);
    for (const step of path) await customers.changeCustomerOrderStatus(orderId, { status: step });
    const order = await customers.getCustomerOrder(orderId);
    if (order.status !== status) throw new BusinessRuleError('Lo stato della prenotazione non risulta cambiato: controllala dal sito.');
    const lines = [`Prenotazione di ${customerName} ${STATUS_VERB[status].done}.`];
    if (sale === 'manual') lines.push('Consegna registrata. Completa la vendita se manca ancora. Controlla a parte il saldo del cliente.', siteLink('/sales/new?ordine=' + orderId) ?? 'Apri la prenotazione sul sito per registrare la vendita.');
    if (sale === 'pos') lines.push('La vendita arriva dallo scontrino della cassa.');
    const link = siteLink(`/customers/${order.id}`);
    if (link) lines.push(link);
    return { lines, ...(sale && order.totalAmount !== null ? { next: { actionId: 'bookings.balance', payload: { orderId } } } : {}) };
  },
};

// ── «Ho coperto tutti i ritiri di domani mattina?» ───────────────────────────────────────────────────────────
const until = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable();
type CoveragePayload = { date: string; until: string | null; recipeIds?: string[] };

/** Ricette del catalogo il cui nome sta nella descrizione scritta a mano («brioche vuote» → Brioche): al più due. */
function candidates(description: string, catalog: Catalog) {
  const said = fold(description);
  return catalog.recipes.filter((r) => said.includes(fold(r.name)) || fold(r.name).includes(said)).slice(0, 2);
}

function ritiriLink(c: PickupCoverage): string | null {
  return siteLink(`/inventory/ritiri?data=${c.date}${c.until ? `&fino=${c.until}` : ''}`);
}

export const coverageRead: ReadAction<CoveragePayload> = {
  id: 'bookings.coverage', kind: 'read', domain: 'prenotazioni', roles: READERS,
  effects: 'Nessuno: confronta i ritiri prenotati di un giorno, fascia per fascia, con il piano, le dosi già sfornate e lo stato segnato al banco; propone di simulare le dosi che mancano (la simulazione ha la sua conferma).',
  service: 'production.getPickupCoverage',
  schema: z.object({ date: isoDate, until, recipeIds: z.array(uuid).min(1).max(10).optional() }).strict(),
  async answer({ date, until: last, recipeIds }, ctx: ActionContext): Promise<ReadAnswer> {
    const coverage = await production.getPickupCoverage({ date, until: last, ...(recipeIds ? { recipeIds } : {}) });
    const answer = coverageAnswer(coverage, (iso) => formatDate(iso, ctx.today));
    const link = ritiriLink(coverage);
    const lines = [`${answer.headline}.`, ...answer.lines, ...(link && coverage.verdict !== 'none' ? [`Gli stessi ritiri nell'app: ${link}`] : [])];
    const offers: ReadAnswer['offers'] = [];
    // Prima l'associazione che manca (solo quella): le altre righe restano calcolate.
    const first = coverage.unlinked[0];
    if (first?.itemId) {
      for (const r of candidates(first.description, ctx.catalog)) {
        offers.push({ label: `È ${r.name}`.slice(0, 20), actionId: 'bookings.assign_recipe', payload: { orderId: first.orderId, itemId: first.itemId, recipeId: r.id, until: last } });
      }
    }
    if (answer.offer) {
      const payload: CheckPayload = {
        planDate: answer.offer.planDate, existing: answer.offer.existing,
        // Una dose frazionaria espressa in pezzi verrebbe arrotondata a una dose intera dalla simulazione.
        items: answer.offer.items.map((i) => ({ recipeId: i.recipeId, recipeName: i.recipeName, batchCount: i.batchCount, requestedPieces: Number.isInteger(i.batchCount) ? i.batchCount * i.piecesPerBatch : null, piecesPerBatch: i.piecesPerBatch, line: i.line })),
      };
      offers.push({ label: answer.offer.label, actionId: PLAN_CHECK, payload });
    }
    return { lines, offers: offers.slice(0, 3) };
  },
};

type AssignPayload = { orderId: string; itemId: string; recipeId: string; until: string | null };
type AssignResolved = AssignPayload & { recipeName: string; description: string; customerName: string };

export const assignRecipe: WriteAction<AssignPayload, AssignResolved> = {
  id: 'bookings.assign_recipe', kind: 'write', domain: 'prenotazioni', roles: WRITERS,
  // Ripetere il collegamento alla stessa ricetta non cambia nulla (servizio: 'same'): si riprende da solo.
  idempotent: true,
  effects: 'Collega a una ricetta della pasticceria UNA voce di prenotazione scritta a mano e ancora senza ricetta: da lì conta nei ritiri e nel piano. Quantità, cliente, orario e stato non cambiano.',
  service: 'customers.assignItemRecipe',
  schema: z.object({ orderId: uuid, itemId: uuid, recipeId: uuid, until }).strict(),
  async preview(payload, ctx) {
    const order = await customers.getCustomerOrder(payload.orderId);
    const item = order.items.find((i) => i.id === payload.itemId);
    if (!item) return blocked('Questa voce non c\'è più nella prenotazione: riscrivimi la domanda sui ritiri.');
    const recipe = ctx.catalog.recipes.find((r) => r.id === payload.recipeId);
    if (!recipe) return blocked('La ricetta non è fra quelle della tua pasticceria.');
    if (item.recipeId === payload.recipeId) return { kind: 'done', message: `«${item.description}» è già collegata a ${recipe.name}.` };
    if (item.recipeId) return blocked(`«${item.description}» è già collegata a ${item.recipeName ?? 'un\'altra ricetta'}: per cambiarla apri la prenotazione dal sito.`);
    return {
      kind: 'ready', title: `Prenotazione di ${order.customerName}`, confirmLabel: 'Collega',
      lines: [
        `Collego «${item.description}» (${formatQty(item.quantity)}, ritiro ${formatDate(order.pickupDate, ctx.today)}${order.pickupTime ? ` alle ${order.pickupTime.slice(0, 5)}` : ''}) alla ricetta ${recipe.name}.`,
        'Quantità, cliente, orario e stato restano come sono; da lì la voce conta nei ritiri e nel piano.',
      ],
      resolved: { ...payload, recipeName: recipe.name, description: item.description, customerName: order.customerName },
      state: { recipeId: item.recipeId, quantity: item.quantity, status: order.status, pickupDate: order.pickupDate },
    };
  },
  async apply(resolved) {
    await customers.assignItemRecipe(resolved.itemId, resolved.recipeId);
    const order = await customers.getCustomerOrder(resolved.orderId);
    if (order.items.find((i) => i.id === resolved.itemId)?.recipeId !== resolved.recipeId) {
      throw new BusinessRuleError('La voce non risulta collegata: controlla la prenotazione dal sito.');
    }
    // Il resto del lavoro non si rifà: i ritiri ricalcolati con la voce collegata arrivano subito dopo,
    // con i loro pulsanti («Simula 1 dose in più»), senza riscrivere la domanda.
    return {
      lines: [`Collegata: «${resolved.description}» di ${resolved.customerName} ora conta come ${resolved.recipeName}. Quantità, cliente, orario e stato restano come sono.`],
      next: { actionId: 'bookings.coverage', payload: { date: order.pickupDate, until: resolved.until } },
    };
  },
};
