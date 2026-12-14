// Preventivi, ritiri e pagamenti. Il riepilogo è riletto al tocco. In applicazione
// passano ID e revisione (o importo atteso), mai una nuova ricerca per nome.
import { z } from 'zod';
import { NotFoundError, DatabaseError } from '@/lib/errors';
import { formatCurrency } from '@/lib/utils';
import { cents, quoteInput, uuid } from '@/modules/customers/quote-schemas';
import type { CustomerQuote, OrderAccount, PlanOutcome } from '@/modules/customers/quote-types';
import { CUSTOMER_ORDER_STATUS_LABELS } from '@/modules/customers/types';
import * as customers from '@/modules/customers/quote-service';
import { getPickupCoverage } from '@/modules/production/service';
import { READERS, WRITERS, blocked, type ReadAction, type ReadAnswer, type WriteAction } from '../contract';
import { formatDate, fold } from '../language';
import { matchesServings } from '../commercial';
import { siteLink } from '../site-link';

const name = z.string().trim().min(1).max(200);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const price = z.number().finite().min(0).max(99999999.99).multipleOf(0.01);
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
export const euro = (n: number) => formatCurrency(n) + ' €';
function link(label: string, url: string) {
  return [label, siteLink(url)].filter(Boolean).join(' · ');
}
const oneLine = (s: string) => s.replace(/\s+/gu, ' ').trim();
const pickup = (o: { pickupDate: string; pickupTime: string | null }, today: string) =>
  formatDate(o.pickupDate, today) + (o.pickupTime ? ' alle ' + o.pickupTime.slice(0, 5) : '');
const matches = (actual: string, wanted: string) => fold(actual) === fold(wanted)
  || (!wanted.includes(' ') && fold(actual).split(' ').includes(fold(wanted)));
const orderLink = (id: string) => link('Prenotazioni › Dettaglio', '/customers/' + id);
const quoteLink = (id: string) => link('Preventivi › Scheda e PDF', '/customers/quotes/' + id);
const quoteState = { draft: 'in attesa', accepted: 'accettato', declined: 'rifiutato' };
const planResult: Record<PlanOutcome, string> = {
  updated: 'Piano aggiornato con le dosi mancanti.',
  covered: 'Il piano copre già le quantità richieste.',
  partial: 'Piano parziale. Controlla le voci senza una ricetta attiva con resa in pezzi.',
  manual: 'Verifica il piano in Produzione. Controlla lo stato del piano e le ricette con la resa in pezzi.',
};
const coverage = (day: string) => ({ actionId: 'bookings.coverage', payload: { date: day, until: null } });

const quoteSelector = z.object({
  customerName: name.optional(), number: z.number().int().positive().optional(), id: uuid.optional(),
}).strict();
const quoteQuery = quoteSelector.extend({ open: z.boolean().optional(), reviewOnly: z.boolean().optional() });
type Selector = z.infer<typeof quoteSelector>;
function quoteLabel(q: CustomerQuote) {
  return 'Preventivo ' + q.number + ' · ' + oneLine(q.customerName) + ' · ' + quoteState[q.status];
}

async function quotes({ customerName, number, id }: Selector) {
  if (id) {
    try { return [await customers.getQuote(id)]; }
    catch (e) { if (e instanceof NotFoundError) return []; throw e; }
  }
  return (await customers.listQuotes()).filter(q => (!number || q.number === number)
    && (!customerName || matches(q.customerName, customerName)));
}

function quoteDetails(q: Pick<CustomerQuote, 'items'|'pickupDate'|'pickupTime'|'totalAmount'|'depositRequested'|'notes'>, today: string) {
  return [
    'Ritiro ' + pickup(q, today),
    ...q.items.slice(0, 8).map(i => '• ' + i.quantity + ' × ' + oneLine(i.description) + ' a ' + euro(i.unitPrice)
      + (i.quantity > 1 ? ' = ' + euro(cents(i.unitPrice) * i.quantity / 100) : '')
      + (!i.recipeId ? ' · senza ricetta' : '') + (i.notes ? ' · ' + oneLine(i.notes) : '')),
    ...(q.items.length > 8 ? ['Altri ' + (q.items.length - 8) + ' articoli nella scheda.'] : []),
    ...(q.notes ? ['Note · ' + oneLine(q.notes)] : []),
    'Totale ' + euro(q.totalAmount) + ' · acconto richiesto ' + euro(q.depositRequested),
  ];
}

export const query: ReadAction<z.infer<typeof quoteQuery>> = {
  id: 'quotes.query', kind: 'read', domain: 'prenotazioni', roles: READERS, schema: quoteQuery,
  effects: 'Elenca i preventivi o mostra importi, personalizzazioni e stato di un singolo preventivo.',
  service: 'customers.listQuotes / getQuote',
  async answer(payload, ctx) {
    const rows = (await quotes(payload)).filter(q => !payload.open || q.status === 'draft');
    if (!rows.length) return [payload.open ? 'Nessun preventivo aperto.' : 'Non trovo un preventivo corrispondente.'];
    if (rows.length === 1) {
      const q = rows[0];
      if (payload.reviewOnly) return [
        quoteLabel(q), ...quoteDetails(q, ctx.today),
        q.status === 'draft' ? 'Per cambiare porzioni o prezzo apri la bozza. Le modifiche non sono ancora salvate.'
          : 'Questo preventivo non è più in bozza. Controlla la scheda prima di procedere.',
        quoteLink(q.id),
      ];
      const offers: ReadAnswer['offers'] = [];
      if (q.status === 'draft') {
        if (q.pickupDate >= ctx.today) offers.push({ label: 'Accetta preventivo', actionId: 'quotes.decide', payload: { id: q.id, accept: true } });
        offers.push({ label: 'Rifiuta preventivo', actionId: 'quotes.decide', payload: { id: q.id, accept: false } });
      }
      if (q.orderId) offers.push({ label: 'Verifica saldo', actionId: 'bookings.balance', payload: { orderId: q.orderId } });
      return { lines: [quoteLabel(q), ...quoteDetails(q, ctx.today), ...(q.hasPhoto ? ['Foto nella scheda.'] : []), quoteLink(q.id)], offers };
    }
    const lines = [
      (payload.open ? 'Preventivi aperti · ' : 'Preventivi · ') + rows.length,
      ...rows.slice(0, 10).map(q => quoteLabel(q) + ' · ' + pickup(q, ctx.today) + ' · ' + euro(q.totalAmount)),
      ...(rows.length > 10 ? ['Mostro solo i 10 più recenti.'] : []),
      'Per i dettagli scrivi «Preventivo ' + rows[0].number + '».',
      link('Prenotazioni › Preventivi', '/customers/quotes'),
    ];
    return { lines, offers: rows.slice(0, 3).map(q => ({ label: 'Preventivo ' + q.number, actionId: 'quotes.query', payload: { id: q.id, ...(payload.reviewOnly && { reviewOnly: true }) } })) };
  },
};

const saveInput = z.object({
  customerName: name, pickupDate: date, pickupTime: time.nullable(),
  depositRequested: price, notes: z.string().trim().max(2000).optional(),
  items: z.array(z.object({
    recipeId: uuid.nullable(), description: z.string().trim().min(1).max(300),
    quantity: z.number().int().positive().max(10000), unitPrice: price,
  }).strict()).min(1).max(8),
}).strict();
type NewQuote = z.infer<typeof saveInput>;
export const save: WriteAction<NewQuote, NewQuote> = {
  id: 'quotes.save', kind: 'write', domain: 'prenotazioni', roles: WRITERS, schema: saveInput, idempotent: true,
  effects: 'Salva un preventivo da condividere. Non prenota, non pianifica e non incassa.',
  service: 'customers.saveQuote',
  async preview(payload, ctx) {
    if (payload.pickupDate < ctx.today) return blocked('La data di ritiro è nel passato.');
    const input = quoteInput.parse({ ...payload, requestKey: ctx.requestKey });
    const recipes = input.items.map(item => ctx.catalog.recipes.find(r => r.id === item.recipeId));
    if (input.items.some((item, i) => item.recipeId && !recipes[i])) return blocked('Una ricetta non è più attiva. Controlla il catalogo.');
    if (input.items.some((item, i) => recipes[i] && !matchesServings(item.description, item.quantity, recipes[i]!))) {
      return blocked('La resa della ricetta non corrisponde alle porzioni richieste. Ricontrolla la scheda prima di riprovare.');
    }
    const totalAmount = input.items.reduce((sum, item) => sum + cents(item.unitPrice) * item.quantity, 0) / 100;
    const details = quoteDetails({ ...input, totalAmount }, ctx.today);
    if (details.join('\n').length > 700) return blocked('Il preventivo è troppo lungo da verificare in chat. ' + link('Crea dal sito', '/customers/quotes/new'));
    const twins = (await customers.listQuotes()).filter(q => q.status === 'draft' &&
      q.pickupDate === input.pickupDate && fold(q.customerName) === fold(input.customerName));
    return {
      kind: 'ready', title: 'Preventivo per ' + input.customerName, confirmLabel: 'Salva preventivo',
      lines: [
        ...details,
        ...(recipes.some(r => !r) ? ['Per pianificare le voci senza ricetta, collega ciascuna a una ricetta.'] : []),
        ...(twins.length ? ['Esiste già un preventivo aperto per questo cliente e questo giorno. Ne stai creando un altro.'] : []),
        'Salvo la bozza. Prenotazione e piano partiranno all’accettazione. Nessun incasso.',
      ],
      resolved: payload, state: { recipes: recipes.map(r => r?.name ?? null), twins: twins.map(q => q.id) },
    };
  },
  async apply(payload, ctx) {
    const saved = await customers.saveQuote({ ...payload, requestKey: ctx.requestKey });
    return { lines: ['Preventivo salvato. Puoi condividere il PDF dalla scheda.'],
      next: { actionId: 'quotes.query', payload: { id: saved.id } } };
  },
};

const decision = quoteSelector.extend({ accept: z.boolean() }).refine(d => [d.id, d.number, d.customerName].filter(Boolean).length === 1);
type Decided = { id: string; revision: number; accept: boolean; number: number; date: string };
export const decide: WriteAction<z.infer<typeof decision>, Decided> = {
  id: 'quotes.decide', kind: 'write', domain: 'prenotazioni', roles: WRITERS, schema: decision, idempotent: true,
  effects: 'Con l’accettazione crea una prenotazione confermata e aggiorna la bozza del piano dove possibile. Il rifiuto chiude solo il preventivo.',
  service: 'customers.decideQuote',
  async preview(payload, ctx) {
    const choices = await quotes(payload);
    if (!choices.length) return blocked('Non trovo quel preventivo. Controlla il numero.');
    if (choices.length > 1) return {
      kind: 'choose', question: 'Quale preventivo? Per gli altri scrivi il numero del preventivo.',
      options: choices.slice(0, 3).map(q => ({
        label: ('N. ' + q.number + ' ' + q.pickupDate.slice(5).split('-').reverse().join('/')).slice(0, 20),
        payload: { id: q.id, accept: payload.accept },
      })),
    };
    const q = choices[0];
    if (q.status !== 'draft') return blocked('Il preventivo ' + q.number + ' è già ' + quoteState[q.status] + '.');
    if (payload.accept && q.pickupDate < ctx.today) return blocked('Il giorno di ritiro è passato. Correggi il preventivo sul sito.');
    const lines = quoteDetails(q, ctx.today);
    if (q.items.length > 8 || lines.join('\n').length > 700) {
      return blocked('Il preventivo è troppo lungo da verificare in chat. Apri la scheda completa per decidere. ' + quoteLink(q.id));
    }
    return {
      kind: 'ready', title: quoteLabel(q), confirmLabel: payload.accept ? 'Accetta preventivo' : 'Rifiuta preventivo',
      lines: [...lines, quoteLink(q.id), payload.accept
        ? 'Confermo il ritiro e aggiungo al piano le dosi mancanti delle ricette con resa in pezzi. L’acconto richiesto resta da incassare.'
        : 'Chiudo il preventivo senza creare un ritiro.'],
      resolved: { id: q.id, revision: q.revision, accept: payload.accept, number: q.number, date: q.pickupDate },
      state: payload.accept ? await getPickupCoverage({ date: q.pickupDate, until: null }) : null,
    };
  },
  async apply({ id, revision, accept, number, date }, ctx) {
    const got = await customers.decideQuote({ id, revision, accept, requestKey: ctx.requestKey });
    if (got.id !== id || (accept && !got.orderId)) throw new DatabaseError('Non ho potuto verificare la ricevuta del preventivo.');
    if (!accept) return { lines: ['Preventivo ' + number + ' rifiutato.'] };
    return {
      lines: ['Preventivo ' + number + ' accettato. Prenotazione confermata.', planResult[got.planStatus ?? 'manual'],
        'L’acconto si registra solo quando lo ricevi.', orderLink(got.orderId!)],
      next: coverage(date),
    };
  },
};

const bookingSelector = z.object({
  customerName: name.optional(), date: date.optional(), orderId: uuid.optional(),
}).strict();
type BookingSelector = z.infer<typeof bookingSelector>;
const chosen = (s: BookingSelector) => !!s.customerName !== !!s.orderId;
async function accounts(s: BookingSelector) {
  if (s.orderId) {
    try { return [await customers.getOrderAccount(s.orderId)]; }
    catch (e) { if (e instanceof NotFoundError) return []; throw e; }
  }
  return (await customers.listOrderAccounts(s.date)).filter(a => !s.customerName || matches(a.order.customerName, s.customerName));
}

const missingDeposit = (a: OrderAccount) => Math.max(0, cents(a.quote?.depositRequested ?? 0) - cents(a.paid)) / 100;
export function accountTotals(a: OrderAccount) {
  const total = a.order.totalAmount;
  return [
    total === null ? 'Prezzo da completare' : 'Totale ' + euro(total),
    'versato ' + euro(a.paid),
    a.refundable ? 'da restituire ' + euro(a.refundable) : a.due === null ? 'saldo da verificare' : 'da incassare ' + euro(a.due),
  ].join(' · ');
}

function displayOrder(a: OrderAccount, today: string) {
  const o = a.order;
  return oneLine(o.customerName) + ' · ' + pickup(o, today) + ' · ' + CUSTOMER_ORDER_STATUS_LABELS[o.status];
}
const mayPlan = (a: OrderAccount, today: string) =>
  a.order.status !== 'cancelled' && a.order.status !== 'delivered' && a.order.pickupDate >= today;
const balanceInput = bookingSelector.extend({ depositsOnly: z.boolean().optional(), unpaidOnly: z.boolean().optional(), reviewOnly: z.boolean().optional() })
  .refine(s => chosen(s) || (!!s.date && !s.orderId && !s.customerName) || s.depositsOnly === true);
export const balance: ReadAction<z.infer<typeof balanceInput>> = {
  id: 'bookings.balance', kind: 'read', domain: 'prenotazioni', roles: READERS, schema: balanceInput,
  effects: 'Legge saldo, somme già versate e acconti ancora dovuti sulle prenotazioni.',
  service: 'customers.listOrderAccounts / getOrderAccount',
  async answer(payload, ctx) {
    const rows = (await accounts(payload)).filter(a => payload.depositsOnly
      ? mayPlan(a, ctx.today) && missingDeposit(a) > 0
      : payload.customerName || payload.orderId || (a.order.status !== 'cancelled' && (!payload.unpaidOnly || a.due !== 0)));
    if (!rows.length) return [payload.depositsOnly ? 'Nessun acconto da ricevere per questi ritiri.'
      : payload.unpaidOnly ? 'Nessun saldo da incassare per questi ritiri.' : 'Non trovo prenotazioni per questa ricerca.'];
    if (rows.length === 1 && (payload.orderId || payload.customerName)) {
      const a = rows[0], o = a.order;
      const lines = [
        displayOrder(a, ctx.today), accountTotals(a),
        ...o.items.slice(0, 5).map(i => '• ' + i.quantity + ' × ' + oneLine(i.description)),
        ...(o.items.length > 5 ? ['Altri articoli nella scheda della prenotazione.'] : []),
        ...(o.status !== 'cancelled' && a.quote?.depositRequested ? ['Acconto richiesto ' + euro(a.quote.depositRequested) +
          ' · ancora da versare sull’acconto ' + euro(missingDeposit(a))] : []),
        orderLink(o.id),
      ];
      if (payload.reviewOnly) return [...lines, 'Ritiro e pagamenti invariati. Controlla la scheda prima di registrare una consegna o un incasso.'];
      const offers: ReadAnswer['offers'] = [];
      if (a.due && o.status !== 'cancelled') {
        if (missingDeposit(a) > 0 && missingDeposit(a) < a.due) {
          offers.push({ label: 'Registra acconto', actionId: 'bookings.payment', payload: { orderId: o.id, kind: 'deposit', amount: missingDeposit(a) } });
        }
        offers.push({ label: 'Registra saldo', actionId: 'bookings.payment', payload: { orderId: o.id, kind: 'balance' } });
      }
      if (mayPlan(a, ctx.today)) offers.push({ label: 'Aggiorna piano', actionId: 'bookings.plan', payload: { orderId: o.id } });
      return { lines, offers };
    }
    const countUnknown = rows.filter(a => a.due === null).length;
    const knownSum = rows.reduce((sum, a) => sum + cents(payload.depositsOnly ? missingDeposit(a) : a.due ?? 0), 0);
    const lines = [
      [payload.depositsOnly ? 'Acconti da ricevere' : 'Ritiri', payload.date && formatDate(payload.date, ctx.today)].filter(Boolean).join(' · '),
      ...(countUnknown < rows.length ? [(countUnknown ? 'Parziale da incassare ' : 'Da incassare ') + euro(knownSum / 100)] : []),
      ...(countUnknown ? ['Prezzo incompleto per ' + countUnknown + ' prenotazioni.'] : []),
      ...rows.slice(0, 7).map((a, i) => (i + 1) + '. ' + displayOrder(a, ctx.today) + '\n' +
        (payload.depositsOnly ? 'Acconto residuo ' + euro(missingDeposit(a)) : accountTotals(a))),
      ...(rows.length > 7 ? ['Mostro solo i primi 7 ritiri su ' + rows.length + '.'] : []),
      link('Prenotazioni', '/customers'),
    ];
    return { lines, offers: rows.slice(0, 3).map((a, i) => ({
      label: ((i + 1) + ' · ' + oneLine(a.order.customerName)).slice(0, 20),
      actionId: 'bookings.balance', payload: { orderId: a.order.id, ...(payload.reviewOnly && { reviewOnly: true }) },
    })) };
  },
};

function chooseBooking(rows: OrderAccount[], today: string, payload: Record<string, unknown>) {
  const first = rows.slice(0, 3);
  return {
    kind: 'choose' as const,
    question: [
      'Quale prenotazione?',
      ...first.map((a, i) => (i + 1) + '. ' + displayOrder(a, today) + ' · ' + oneLine(a.order.items[0]?.description ?? '') + '\n' + accountTotals(a)),
      ...(rows.length > 3 ? ['Mostro le prime tre. Per le altre indica anche la data del ritiro.'] : []),
    ].join('\n'),
    options: first.map((a, i) => ({
      label: ((i + 1) + ' · ' + oneLine(a.order.customerName)).slice(0, 20), payload: { ...payload, orderId: a.order.id },
    })),
  };
}

const payInput = bookingSelector.extend({ kind: z.enum(['deposit', 'balance', 'refund']), amount: price.positive().optional() })
  .refine(s => chosen(s) && (s.kind === 'balance' || !!s.amount));
type Payment = { orderId: string; kind: 'deposit'|'balance'|'refund'; amount: number; expectedPaid: number; customerName: string };
const paymentName = { deposit: 'Acconto', balance: 'Saldo', refund: 'Rimborso' };
const paymentWarning = 'Registro un pagamento già avvenuto. Non emetto scontrini e non registro una vendita.';
export const payment: WriteAction<z.infer<typeof payInput>, Payment> = {
  id: 'bookings.payment', kind: 'write', domain: 'prenotazioni', roles: WRITERS, schema: payInput, idempotent: true,
  effects: 'Registra il versamento o rimborso effettuato. Non effettua addebiti, non emette scontrini, non tocca il banco.',
  service: 'customers.recordPayment',
  async preview(payload, ctx) {
    const rows = await accounts(payload);
    if (!rows.length) return blocked('Non trovo la prenotazione. Controlla nome e giorno di ritiro.');
    if (rows.length > 1) return chooseBooking(rows, ctx.today, { kind: payload.kind, ...(payload.amount ? { amount: payload.amount } : {}) });
    const a = rows[0], o = a.order;
    const refund = payload.kind === 'refund';
    if (!refund && o.status === 'cancelled') return blocked('La prenotazione è stata annullata. Puoi registrare solo una restituzione.');
    if (!refund && a.due === null) return blocked('Manca il prezzo completo della prenotazione. Inserisci i prezzi mancanti prima di registrare il pagamento. ' + orderLink(o.id));
    if (!refund && !a.due) return blocked('Il saldo di ' + oneLine(o.customerName) + ' è già a zero.');
    const amount = payload.amount ?? a.due;
    if (!amount || (refund ? amount > a.paid : amount > a.due! || (payload.kind === 'balance' && amount !== a.due))) {
      return blocked('Controlla l’importo. ' + accountTotals(a) + '.');
    }
    const paid = (cents(a.paid) + (refund ? -1 : 1) * cents(amount)) / 100;
    return {
      kind: 'ready', title: displayOrder(a, ctx.today), confirmLabel: 'Registra ' + paymentName[payload.kind].toLowerCase(),
      lines: [accountTotals(a), paymentName[payload.kind] + ' ' + euro(amount),
        refund ? 'Dopo la restituzione restano versati ' + euro(paid) : 'Resta da incassare ' + euro((cents(a.due!) - cents(amount)) / 100),
        paymentWarning],
      resolved: { orderId: o.id, kind: payload.kind, amount, expectedPaid: a.paid, customerName: o.customerName },
      state: { status: o.status, date: o.pickupDate, time: o.pickupTime, total: o.totalAmount, payments: a.payments.map(p => p.id) },
    };
  },
  async apply({ customerName, ...input }, ctx) {
    const paid = await customers.recordPayment({ ...input, requestKey: ctx.requestKey });
    if (cents(paid.paid) !== cents(input.expectedPaid) + (input.kind === 'refund' ? -1 : 1) * cents(input.amount)) {
      throw new DatabaseError('Non ho potuto verificare il pagamento.');
    }
    return {
      lines: [paymentName[input.kind] + ' registrato per ' + oneLine(customerName) + ' · ' + euro(input.amount) + '.'],
      next: { actionId: 'bookings.balance', payload: { orderId: input.orderId } },
    };
  },
};

export const plan: WriteAction<BookingSelector, { orderId: string; date: string }> = {
  id: 'bookings.plan', kind: 'write', domain: 'prenotazioni', roles: WRITERS, schema: bookingSelector.refine(chosen), idempotent: true,
  effects: 'Aggiorna la bozza del piano con le sole dosi mancanti per le ricette della prenotazione.',
  service: 'customers.planOrder',
  async preview(payload, ctx) {
    const rows = (await accounts(payload)).filter(a => mayPlan(a, ctx.today));
    if (!rows.length) return blocked('Non trovo una prenotazione aperta da pianificare per questa ricerca.');
    if (rows.length > 1) return chooseBooking(rows, ctx.today, {});
    const a = rows[0], o = a.order;
    if (!o.items.some(i => i.recipeId)) return blocked('Collega almeno una voce a una ricetta. ' + orderLink(o.id));
    return {
      kind: 'ready', title: displayOrder(a, ctx.today), confirmLabel: 'Aggiorna piano',
      lines: [
        ...o.items.map(i => '• ' + i.quantity + ' × ' + oneLine(i.description)),
        'Aggiungo in bozza le dosi mancanti per coprire i ritiri delle stesse ricette. Le scorte restano invariate.',
      ],
      resolved: { orderId: o.id, date: o.pickupDate },
      state: { items: o.items, coverage: await getPickupCoverage({ date: o.pickupDate, until: null }) },
    };
  },
  async apply({ orderId, date }, ctx) {
    const result = await customers.planOrder({ orderId, requestKey: ctx.requestKey });
    return { lines: [planResult[result.planStatus]], next: coverage(date) };
  },
};
