// Prenotazioni dei clienti: consultare i ritiri (anche contro il piano, per fascia), crearne una, far avanzare lo
// stato, collegare a una ricetta una voce scritta a mano.
import { z } from 'zod';
import { BusinessRuleError } from '@/lib/errors';
import { getSalesRegime } from '@/modules/sales/analytics';
import { saleAmount } from '@/modules/sales/amounts';
import { sellPickup } from '@/modules/sales/service';
import { cents } from '@/modules/customers/quote-schemas';
import { getOrderAccount } from '@/modules/customers/quote-service';
import { accountTotals, euro } from './quotes';
import * as customers from '@/modules/customers/service';
import { reschedulePickupSchema, type ReschedulePickupInput } from '@/modules/customers/schemas';
import * as production from '@/modules/production/service';
import { coverageAnswer, type PickupCoverage } from '@/modules/production/pickup-coverage';
import { pathToStatus } from '@/modules/customers/status-path';
import { CUSTOMER_ORDER_STATUS_LABELS, CUSTOMER_ORDER_TRANSITIONS } from '@/modules/customers/types';
import { fold, formatDate, formatQty, nearWord, sameWord } from '../language';
import { siteLink } from '../site-link';
import { WRITERS, READERS, blocked, type ActionContext, type ReadAction, type ReadAnswer, type WriteAction } from '../contract';
import type { Catalog } from '../frames';
import { PLAN_CHECK, type CheckPayload } from './simulation';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const queryInput = z.object({
  date: isoDate,
  cutoff: z.object({ time: clock, exclusive: z.boolean() }).strict().optional(),
}).strict();

export const query: ReadAction<z.infer<typeof queryInput>> = {
  id: 'bookings.query', kind: 'read', domain: 'prenotazioni', roles: READERS,
  effects: 'Nessuno: elenca le prenotazioni in ritiro in un giorno.',
  service: 'customers.getPickupSummary',
  schema: queryInput,
  async answer({ date, cutoff }, ctx) {
    const { orders } = await customers.getPickupSummary(date);
    const all = orders.filter(o => o.status !== 'cancelled');
    const active = !cutoff ? all : all.filter(o => o.pickupTime && (cutoff.exclusive
      ? o.pickupTime.slice(0, 5) < cutoff.time : o.pickupTime.slice(0, 5) <= cutoff.time));
    const when = formatDate(date, ctx.today) + (cutoff ? (cutoff.exclusive ? ' prima delle ' : ' entro le ') + cutoff.time : '');
    const unknown = cutoff ? all.filter(o => !o.pickupTime).length : 0;
    const warning = unknown ? ['Ritiri senza orario da verificare a parte · ' + unknown] : [];
    if (!active.length) return ['Nessuna prenotazione in ritiro ' + when + '.', ...warning];
    return [
      'Ritiri di ' + when + ' (' + active.length + '):',
      ...active.slice(0, 15).map((o) => `• ${o.customerName}${o.pickupTime ? ` alle ${o.pickupTime.slice(0, 5)}` : ''}: ${o.items.map((i) => `${formatQty(i.quantity)} ${i.description}`).join(', ')} · ${CUSTOMER_ORDER_STATUS_LABELS[o.status].toLowerCase()}`),
      ...(active.length > 15 ? ['Altri ritiri nella scheda della giornata · ' + (active.length - 15)] : []),
      ...warning,
    ];
  },
};

const rescheduleInput = z.object({
  customerName: z.string().trim().min(1).max(200), date: isoDate.optional(), time: clock, orderId: uuid.optional(),
}).strict();
export const reschedule: WriteAction<z.infer<typeof rescheduleInput>, ReschedulePickupInput> = {
  id: 'bookings.reschedule', kind: 'write', domain: 'prenotazioni', roles: WRITERS,
  effects: 'Cambia solo l’orario di una prenotazione aperta, mantenendo giorno, stato, importi e articoli.',
  service: 'customers.reschedulePickup',
  schema: rescheduleInput,
  async preview(payload, ctx) {
    const wanted = fold(payload.customerName);
    const matches = (await customers.listCustomerOrders(false)).filter(o =>
      (!payload.orderId || o.id === payload.orderId) && (!payload.date || payload.date === o.pickupDate)
      && o.pickupDate >= ctx.today && (fold(o.customerName) === wanted || fold(o.customerName).split(' ').includes(wanted)));
    if (!matches.length) return blocked('Non trovo un ritiro aperto per «' + payload.customerName + '»' +
      (payload.date ? ' per ' + formatDate(payload.date, ctx.today) : '') + '. Puoi cambiare l’orario nello stesso giorno.');
    if (matches.length > 3) return blocked('Ci sono più di tre ritiri con questo nome. Indica nome completo e giorno del ritiro.');
    if (matches.length > 1) return {
      kind: 'choose', question: 'Quale ritiro di «' + payload.customerName + '» vuoi spostare? Verifica nome e articoli nel riepilogo.',
      options: matches.slice(0, 3).map((o, i) => ({
        label: (i + 1) + ' · ' + o.pickupDate.slice(8) + '/' + o.pickupDate.slice(5, 7) + ' ' + (o.pickupTime?.slice(0, 5) ?? 'n.d.'),
        payload: { ...payload, orderId: o.id },
      })),
    };
    const order = await customers.getCustomerOrder(matches[0].id);
    if (order.status === 'delivered' || order.status === 'cancelled' || order.pickupDate !== matches[0].pickupDate
      || order.customerName !== matches[0].customerName) return blocked('La prenotazione è cambiata. Verifica il ritiro prima di riprovare.');
    const previous = order.pickupTime?.slice(0, 5);
    if (previous === payload.time) return { kind: 'done', message: 'Il ritiro di ' + order.customerName + ' è già alle ' + previous + '.' };
    const resolved: ReschedulePickupInput = {
      orderId: order.id, customerName: order.customerName, status: order.status, date: order.pickupDate,
      previousTime: order.pickupTime, time: payload.time,
    };
    const checked = reschedulePickupSchema.safeParse(resolved);
    if (!checked.success) return blocked(checked.error.issues[0].message);
    return {
      kind: 'ready', title: 'Ritiro di ' + order.customerName, confirmLabel: 'Sposta ritiro',
      lines: [
        formatDate(order.pickupDate, ctx.today) + ' · ' + (previous ? 'dalle ' + previous : 'senza orario') + ' → alle ' + payload.time,
        ...order.items.map(i => '• ' + formatQty(i.quantity) + ' ' + i.description),
        'Cambio solo l’orario. Avvisa il cliente del nuovo orario.',
      ],
      resolved, state: resolved,
    };
  },
  async apply(resolved, ctx) {
    await customers.reschedulePickup(resolved);
    const link = siteLink('/customers/' + resolved.orderId);
    return { lines: ['Ritiro di ' + resolved.customerName + ' spostato alle ' + resolved.time + ' di ' +
      formatDate(resolved.date, ctx.today) + '. Nessun messaggio inviato al cliente.', ...(link ? [link] : [])] };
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
const statusInput = z.object({
  customerName: z.string().trim().min(1).max(200), status: z.enum(['confirmed', 'ready', 'delivered', 'cancelled']),
  orderId: uuid.optional(), product: z.string().trim().min(1).max(200).optional(), missedPickup: z.literal(true).optional(),
}).strict();
type StatusPayload = z.infer<typeof statusInput>;
type StatusResolved = {
  orderId: string; customerName: string; status: StatusPayload['status']; sale?: 'manual' | 'pos';
  checkout?: {
    lines: { externalProductRef: string; recipeId: string; quantity: number; unitPrice: number }[];
    previousSales: number; expectedPaid: number; due: number; total: number;
  };
};
const missed = 'Non c’è uno stato «non ritirata». Posso proporti di annullare la prenotazione.';

/** Un nome lungo può contenere una lettera in più e un refuso (brioscje).
 * La ricerca resta limitata ai prodotti di quella prenotazione già identificata. */
function matchesPickupWord(said: string, word: string) {
  if (sameWord(said, word) || nearWord(said, word)) return true;
  return word.length >= 7 && said.length === word.length + 1 && said.startsWith(word.slice(0, 3))
    && [...said].some((_, i) => i >= 3 && nearWord(said.slice(0, i) + said.slice(i + 1), word));
}

export const setStatus: WriteAction<StatusPayload, StatusResolved> = {
  id: 'bookings.set_status', kind: 'write', domain: 'prenotazioni', roles: WRITERS,
  effects: 'Conferma, prepara o annulla una prenotazione. Registra consegna e vendita insieme per i ritiri manuali pronti con prezzi e ricette concordati. Con la cassa collegata registra solo il ritiro.',
  service: 'customers.changeCustomerOrderStatus / sales.sellPickup',
  idempotent: r => r?.status === 'delivered' && r.sale === 'manual' && !!r.checkout,
  schema: statusInput,
  async preview(payload, ctx) {
    const wanted = fold(payload.customerName);
    const pool = (await customers.listCustomerOrders(false)).filter((o) =>
      payload.orderId ? o.id === payload.orderId : fold(o.customerName) === wanted || fold(o.customerName).split(' ').includes(wanted));
    if (pool.length === 0) return blocked((payload.missedPickup ? missed + ' ' : '') + `Non trovo una prenotazione aperta a nome «${payload.customerName}».`);
    if (pool.length > 1) {
      return {
        kind: 'choose', question: `A nome «${payload.customerName}» ci sono ${pool.length} prenotazioni aperte. Quale?`,
        options: pool.slice(0, 3).map((o) => ({ label: `${o.customerName.split(' ')[0]} ${formatDate(o.pickupDate, ctx.today).replace(/^\S+ /u, '')}`.slice(0, 20), payload: { ...payload, orderId: o.id } })),
      };
    }
    const sale = payload.status === 'delivered' ? (await getSalesRegime()).regime : undefined;
    const manual = sale === 'manual' ? await getOrderAccount(pool[0].id) : null;
    const order = manual?.order ?? await customers.getCustomerOrder(pool[0].id);
    if (payload.product) {
      const said = fold(payload.product).split(' ');
      const matches = order.items.filter(item => [item.description, item.recipeName].some(name => {
        const parts = fold(name ?? '').split(' ');
        return said.every(w => parts.some(part => matchesPickupWord(w, part)));
      }));
      if (!matches.length) return blocked('Non trovo «' + payload.product + '» nella prenotazione di ' + order.customerName + '. Verifica il prodotto prima di segnare il ritiro.');
      if (matches.length < order.items.length) return blocked('La prenotazione di ' + order.customerName + ' contiene anche altri prodotti. Il ritiro parziale non si può registrare. Ha ritirato tutto?');
    }
    if (order.status === payload.status) return { kind: 'done', message: `La prenotazione di ${order.customerName} risulta già ${STATUS_VERB[payload.status].done}.` };
    // Le transizioni sono quelle del gestionale: un passo non ammesso si spiega, non si forza.
    // R5: con la cassa POS «ha ritirato» include i passi intermedi. La conferma resta esplicita.
    const path = pathToStatus(order.status, payload.status);
    if (path === null) {
      const next = CUSTOMER_ORDER_TRANSITIONS[order.status].filter((s) => s !== 'cancelled');
      const link = payload.status === 'delivered' ? siteLink('/customers/' + order.id) : null;
      const message = `La prenotazione di ${order.customerName} non può passare direttamente da «${CUSTOMER_ORDER_STATUS_LABELS[order.status]}» a «${CUSTOMER_ORDER_STATUS_LABELS[payload.status]}».${next.length > 0 ? ` Il passo successivo è «${CUSTOMER_ORDER_STATUS_LABELS[next[0]]}».` : ''}`;
      return blocked(link ? message + '\n' + link : message);
    }
    const between = path.slice(0, -1);
    if (manual) {
      const ready = order.status === 'ready';
      // Solo prezzi e ricette della prenotazione. Una riga incompleta richiede l'intervento sul sito.
      const lines = order.items.flatMap(i => i.recipeId && i.unitPrice != null ? [{
        externalProductRef: i.description, recipeId: i.recipeId, quantity: i.quantity, unitPrice: i.unitPrice,
      }] : []);
      if (ready && !manual.saleId && !manual.refundable && manual.due !== null && order.totalAmount !== null
        && lines.length === order.items.length && saleAmount(lines) === order.totalAmount) {
        return {
          kind: 'ready', title: 'Ritiro di ' + order.customerName, confirmLabel: 'Consegna e vendi',
          lines: [
            formatDate(order.pickupDate, ctx.today) + (order.pickupTime ? ' alle ' + order.pickupTime.slice(0, 5) : ''),
            ...lines.map((l, n) => {
              const recipe = order.items[n].recipeName;
              const mapping = recipe && recipe !== l.externalProductRef ? ' (ricetta ' + recipe + ')' : '';
              return `• ${formatQty(l.quantity)} × ${l.externalProductRef}${mapping} a ${euro(l.unitPrice)}`;
            }),
            accountTotals(manual),
            'Confermi la consegna e la vendita? I prodotti usciranno dal banco.',
            manual.due ? 'Il saldo resta da incassare. Puoi registrarlo a parte dopo la consegna.'
              : 'Saldo a zero. Nessun nuovo incasso.',
          ],
          resolved: {
            orderId: order.id, customerName: order.customerName, status: 'delivered', sale: 'manual',
            checkout: { lines, previousSales: manual.reversedSaleIds.length, expectedPaid: manual.paid, due: manual.due, total: order.totalAmount },
          },
          state: { day: ctx.today, pickupDate: order.pickupDate, pickupTime: order.pickupTime, items: order.items.map(i => [i.id, i.recipeName]),
            payments: manual.payments.map(p => p.id) },
        };
      }
      const link = siteLink(ready ? '/sales/new?ordine=' + order.id : '/customers/' + order.id);
      return blocked([
        `Prenotazione di ${order.customerName} · ${CUSTOMER_ORDER_STATUS_LABELS[order.status]}`,
        accountTotals(manual),
        ready ? 'Controlla prezzi e ricette in BakeryOS, poi conferma insieme la consegna e la vendita.'
          : 'A fine preparazione aggiorna lo stato fino a «Pronto». Poi conferma insieme la consegna e la vendita in BakeryOS.',
        ...(link ? [link] : []),
      ].join('\n'));
    }
    const account = order.totalAmount !== null || order.depositPaid ? await getOrderAccount(order.id) : null;
    return {
      kind: 'ready', title: `Prenotazione di ${order.customerName}`, confirmLabel: STATUS_VERB[payload.status].label,
      lines: [
        ...(payload.missedPickup ? [missed] : []),
        `Ritiro ${formatDate(order.pickupDate, ctx.today)}: ${order.items.map((i) => `${formatQty(i.quantity)} ${i.description}`).join(', ')}`,
        `Stato: da «${CUSTOMER_ORDER_STATUS_LABELS[order.status]}» a «${CUSTOMER_ORDER_STATUS_LABELS[payload.status]}».`,
        ...(between.length > 0 ? [`Segno anche ${between.length === 1 ? 'il passo' : 'i passi'} in mezzo (${between.map((s) => `«${CUSTOMER_ORDER_STATUS_LABELS[s]}»`).join(', ')}): non devi farlo tu.`] : []),
        ...(account ? [accountTotals(account)] : []),
        ...(payload.status === 'cancelled' && account?.paid ? ['L’annullamento lascia registrati i versamenti. Verifica le somme da restituire.'] : []),
        ...(sale && account?.due ? ['Segno il ritiro. L’eventuale saldo va registrato separatamente.'] : []),
      ],
      resolved: { orderId: order.id, customerName: order.customerName, status: payload.status, sale },
      state: { status: order.status, paid: account?.paid, due: account?.due, pickupDate: order.pickupDate, pickupTime: order.pickupTime,
        items: order.items.map(i => [i.id, i.description, i.recipeId, i.quantity]) },
    };
  },
  async apply({ orderId, customerName, status, sale, checkout }, ctx) {
    if (status === 'delivered' && sale === 'manual' && checkout) {
      // La RPC 146 controlla modalità, stato, righe e versato sotto lock. Il recupero ripete solo
      // la stessa vendita con la chiave della proposta, anche se il primo tentativo ha chiuso il ritiro.
      const result = await sellPickup({
        externalSaleId: 'ritiro-' + ctx.requestKey, lines: checkout.lines, source: 'manual',
      }, {
        orderId, requestKey: ctx.requestKey, previousSales: checkout.previousSales,
        expectedPaid: checkout.expectedPaid, collect: 0,
      });
      const link = siteLink('/customers/' + orderId);
      return {
        lines: [
          `Ritiro di ${customerName} consegnato. Vendita registrata per ${euro(checkout.total)}.`,
          'Nessun nuovo incasso.',
          ...(result.linesAbsorbedByCount ? ['La conta del banco include già parte della vendita.'] : []),
          ...(link ? [link] : []),
        ],
        ...(checkout.due ? { next: { actionId: 'bookings.balance', payload: { orderId } } } : {}),
      };
    }
    // Anche una conferma precedente al cambio di modalità deve fermarsi prima dei passi intermedi.
    if (status === 'delivered' && (sale !== 'pos' || (await getSalesRegime()).regime !== 'pos')) {
      throw new BusinessRuleError('Apri la prenotazione in BakeryOS e verifica la modalità di vendita prima di registrare il ritiro.');
    }
    // Si riparte dallo stato di ADESSO: se un tentativo si è fermato a metà, i passi già fatti non si ripetono.
    const before = await customers.getCustomerOrder(orderId);
    const path = pathToStatus(before.status, status);
    if (path === null) throw new BusinessRuleError(`La prenotazione è «${CUSTOMER_ORDER_STATUS_LABELS[before.status]}»: non può più passare a «${CUSTOMER_ORDER_STATUS_LABELS[status]}».`);
    for (const step of path) await customers.changeCustomerOrderStatus(orderId, { status: step });
    const order = await customers.getCustomerOrder(orderId);
    if (order.status !== status) throw new BusinessRuleError('Lo stato della prenotazione non risulta cambiato: controllala dal sito.');
    const lines = [`Prenotazione di ${customerName} ${STATUS_VERB[status].done}.`];
    if (sale === 'pos') lines.push('La vendita arriva dallo scontrino della cassa.');
    const link = siteLink(`/customers/${order.id}`);
    if (link) lines.push(link);
    return { lines, ...(sale && order.totalAmount !== null ? { next: { actionId: 'bookings.balance', payload: { orderId } } } : {}) };
  },
};

// ── «Ho coperto tutti i ritiri di domani mattina?» ───────────────────────────────────────────────────────────
const until = clock.nullable();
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
    const quantities = coverage.products.filter(p => p.window.booked > 0).map(p => p.recipeName + ' · pezzi pianificati ' + (p.planned === null ? 'non calcolabili' : formatQty(p.planned))
      + ' · prodotti ' + formatQty(p.produced) + ' · destinati ai ritiri ' + formatQty(p.destined));
    const lines = [`${answer.headline}.`, ...quantities, ...answer.lines, ...(link && coverage.verdict !== 'none' ? [`Gli stessi ritiri nell'app: ${link}`] : [])];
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

const assignById = z.object({ orderId: uuid, itemId: uuid, recipeId: uuid, until }).strict();
const assignInput = z.union([assignById, z.object({ description: z.string().trim().min(1).max(200), recipeId: uuid, until }).strict()]);
type AssignPayload = z.infer<typeof assignInput>;
type AssignResolved = z.infer<typeof assignById> & { recipeName: string; description: string; customerName: string };

export const assignRecipe: WriteAction<AssignPayload, AssignResolved> = {
  id: 'bookings.assign_recipe', kind: 'write', domain: 'prenotazioni', roles: WRITERS,
  // Ripetere il collegamento alla stessa ricetta non cambia nulla (servizio: 'same'): si riprende da solo.
  idempotent: true,
  effects: 'Collega a una ricetta della pasticceria UNA voce di prenotazione scritta a mano e ancora senza ricetta: da lì conta nei ritiri e nel piano. Quantità, cliente, orario e stato non cambiano.',
  service: 'customers.assignItemRecipe',
  schema: assignInput,
  async preview(input, ctx) {
    let payload: z.infer<typeof assignById>;
    if ('description' in input) {
      const orders = await customers.openOrdersByItem(input.description);
      const matches = orders.flatMap(order => order.items
        .filter(i => fold(i.description) === fold(input.description))
        .map(i => ({ label: (order.customerName + ' ' + order.pickupDate.slice(5)).slice(0, 20),
          payload: { orderId: order.id, itemId: i.id, recipeId: input.recipeId, until: input.until } })));
      if (!matches.length) return blocked('Non trovo «' + input.description + '» nelle prenotazioni aperte. Verifica la descrizione della voce.');
      if (matches.length > 3) return blocked('Più prenotazioni contengono «' + input.description + '». Apri la prenotazione interessata nell’app.');
      if (matches.length > 1) return { kind: 'choose', question: 'A quale prenotazione appartiene «' + input.description + '»?', options: matches };
      payload = matches[0].payload;
    } else payload = input;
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
