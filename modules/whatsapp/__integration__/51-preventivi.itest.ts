// Route Telegram reale con trasporto locale. Sul sito passa dallo stesso motore tramite WebChat.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { getOrderAccount, listOrderAccounts, listQuotes, recordPayment, saveQuote } from '@/modules/customers/quote-service';
import { getPlanForDate } from '@/modules/production/service';
import { addMember, assertLocalStack, body, count, createWorld, WebChat, WEB_UNDER_TEST, verbId, type World } from './world';
import { fakeTelegram } from './telegram-fake';

const tg = fakeTelegram('730000051:sintetico-preventivi', 'sintetico_segreto_webhook_preventivi_0123456789', 'BakeryOsPreventiviBot');
beforeAll(async () => { assertLocalStack(); if (!WEB_UNDER_TEST) await tg.start(); });
afterAll(async () => { if (!WEB_UNDER_TEST) await tg.stop(); });

async function conversation({ site, chat }: Pick<World, 'site' | 'chat'>) {
  const id = tg.newChat();
  if (!WEB_UNDER_TEST) await tg.link(site, id);
  function reply(text: string, buttons: { id: string; title: string }[]) {
    return {
      text, buttons,
      confirm: buttons.find(b => b.id.endsWith(':confirm'))?.id,
      fix: buttons.find(b => b.id.endsWith(':fix'))?.id,
      choice: (label: string) => buttons.find(b => b.title === label)?.id,
    };
  }
  async function send(input: string, tap = false) {
    if (WEB_UNDER_TEST) {
      const out = await (tap ? chat.tap(input) : chat.say(input));
      return reply(body(out), out.flatMap(m => m.type === 'buttons' ? m.buttons : []));
    }
    const { status, replies, text } = await tg.post(tap ? tg.callbackUpdate(id, input) : tg.textUpdate(id, input));
    expect(status).toBe(200);
    expect(replies.every(r => r.chatId === id)).toBe(true);
    return reply(text, replies.flatMap(m => m.buttons.map(b => ({ id: b.callback_data, title: b.text }))));
  }
  return {
    say: (text: string) => send(text),
    tap: (button: string) => send(button, true),
    async confirm(text: string) {
      const summary = await send(text);
      expect(summary.confirm, summary.text).toBeTruthy();
      return send(summary.confirm!, true);
    },
  };
}

const quoteText = 'Preventivo per Maria Rossi, 40 brioche per domani alle 17, totale 120 euro, acconto richiesto 40 euro, note: con fiocco blu';
const booking = 'Prenota 40 brioche per Maria Rossi, domani alle 17, totale 120 euro, acconto ricevuto 40 euro';

describe(WEB_UNDER_TEST ? 'Preventivi nel sito' : 'Preventivi su Telegram', () => {
  it('dal preventivo al piano, due incassi separati e ritiro. Ogni pulsante applica al massimo una volta', async () => {
    const w = await createWorld('preventivi', { link: false });
    const chat = await conversation(await addMember(w, 'baker', { link: false }));
    const preview = await chat.say(quoteText);
    expect(preview.text).toContain('120,00 €');
    expect(preview.confirm, preview.text).toBeTruthy();
    await chat.say('ok');
    expect(await w.site(listQuotes)).toHaveLength(0);
    const saved = await chat.tap(preview.confirm!);
    await chat.tap(preview.confirm!);
    const quotes = await w.site(listQuotes);
    expect(quotes).toHaveLength(1);
    const q = quotes[0];
    expect(q).toMatchObject({ customerName: 'Maria Rossi', status: 'draft', depositRequested: 40, totalAmount: 120, notes: 'con fiocco blu' });
    expect(saved.text).toContain('/customers/quotes/' + q.id);
    expect((await chat.say('Preventivo ' + q.id)).text).toContain('fiocco blu');
    expect(await count(w, 'customer_orders')).toBe(0);
    expect(await count(w, 'production_plans')).toBe(0);
    const before = await count(w, 'inventory_movements');
    const quotesMenu = await chat.say('Preventivi aperti');
    const accept = quotesMenu.choice('Accetta preventivo');
    expect(accept, quotesMenu.text).toBeTruthy();
    const proposal = await chat.tap(accept!);
    expect(proposal.confirm, proposal.text).toBeTruthy();
    const result = await chat.tap(proposal.confirm!);
    await chat.tap(proposal.confirm!);
    expect(result.text).toContain('Prenotazione confermata');
    const accounts = await w.site(() => listOrderAccounts(q.pickupDate));
    expect(accounts).toHaveLength(1);
    const [{ order }] = accounts;
    expect(order.status).toBe('confirmed');
    expect(accounts[0]).toMatchObject({ due: 120, paid: 0 });
    const plan = await w.site(() => getPlanForDate(q.pickupDate));
    expect(plan?.items).toMatchObject([{ recipeId: w.recipes.brioche, batchCount: 2 }]);
    expect(await count(w, 'inventory_movements')).toBe(before);
    expect((await chat.say('Quali clienti devono ancora versare l’acconto?')).text).toContain('40,00 €');
    const payment = await chat.say('Registra acconto di 40 euro per Maria Rossi');
    expect(payment.text).toContain('80,00 €');
    expect(payment.confirm, payment.text).toBeTruthy();
    await chat.tap(payment.confirm!);
    await chat.tap(payment.confirm!);
    const state = () => w.site(() => getOrderAccount(order.id));
    expect(await state()).toMatchObject({ due: 80, paid: 40 });
    expect((await chat.say('Quanto devo incassare domani dai ritiri?')).text).toContain('80,00 €');
    const balance = await chat.say('Saldo prenotazione ' + order.id);
    expect(balance.text).toContain('80,00 €');
    // Il titolare apre la stessa prenotazione nella chat del sito prima che il collega incassi.
    const web = new WebChat(w.ownerId, w.site);
    const webPreview = await web.say('Registra saldo di Maria Rossi');
    expect(body(webPreview)).toContain('80,00 €');
    const oldWebConfirm = verbId(webPreview, 'confirm');
    const settle = await chat.tap(balance.choice('Registra saldo')!);
    expect(settle.confirm, settle.text).toBeTruthy();
    await chat.tap(settle.confirm!);
    await chat.tap(settle.confirm!);
    // Il vecchio pulsante del sito non deve incassare di nuovo il saldo registrato dal collega.
    await web.tap(oldWebConfirm);
    expect(body(await web.say('Saldo di Maria Rossi'))).toContain('da incassare 0,00 €');
    expect(await state()).toMatchObject({ due: 0, paid: 120 });
    expect((await state()).payments).toHaveLength(2);
    expect((await chat.say('Registra saldo di Maria')).confirm).toBeUndefined();
    // Cambio turno. Il titolare ritrova la situazione registrata dal collega.
    const desk = await conversation(w);
    expect((await desk.say('Saldo di Maria Rossi')).text).toContain('da incassare 0,00 €');
    await desk.confirm('La prenotazione di Maria Rossi è pronta');
    const checkout = await desk.say('Maria Rossi ha ritirato');
    expect(checkout.confirm, checkout.text).toBeTruthy();
    expect(checkout.text).toContain('40 ×');
    expect(checkout.text).toContain('da incassare 0,00 €');
    expect(await state()).toMatchObject({ order: { status: 'ready' }, paid: 120, due: 0 });
    expect(await count(w, 'sales')).toBe(0);
    const receipt = await desk.tap(checkout.confirm!);
    expect(receipt.text).toContain('Vendita registrata per 120,00 €');
    expect(receipt.choice('Registra saldo')).toBeUndefined();
    await desk.tap(checkout.confirm!);
    expect(await state()).toMatchObject({ order: { status: 'delivered' }, paid: 120, due: 0, saleId: expect.any(String) });
    expect((await state()).payments).toHaveLength(2);
    expect(await count(w, 'sales')).toBe(1);
    expect(await count(w, 'finished_goods_movements', q => q.eq('movement_type', 'sale_deduction').eq('quantity_delta', -40))).toBe(1);
    expect(await count(w, 'inventory_movements')).toBe(before);
  });

  it('una modifica al preventivo sul sito invalida il pulsante precedente. Un rifiuto non genera piani', async () => {
    const w = await createWorld('preventiviedit', { link: false });
    const chat = await conversation(w);
    await chat.confirm(quoteText);
    const [q] = await w.site(listQuotes);
    const offer = await chat.say('Accetta preventivo ' + q.number);
    expect(offer.confirm, offer.text).toBeTruthy();
    await w.site(() => saveQuote({
      id: q.id, revision: q.revision, requestKey: randomUUID(), customerName: q.customerName, pickupDate: q.pickupDate,
      depositRequested: 20, items: q.items.map(i => ({ ...i, unitPrice: 4 })),
    }));
    expect((await chat.tap(offer.confirm!)).text).toContain('160,00 €');
    expect(await count(w, 'customer_orders')).toBe(0);
    await chat.confirm('Rifiuta preventivo di Maria Rossi');
    expect((await w.site(listQuotes))[0].status).toBe('declined');
    expect(await count(w, 'customer_orders')).toBe(0);
    expect(await count(w, 'production_plans')).toBe(0);
  });

  it('un incasso nel sito richiede una nuova conferma. Nessuna registrazione su una proposta vecchia', async () => {
    const w = await createWorld('saldi', { link: false });
    const chat = await conversation(w);
    await chat.confirm(booking.replace('domani', 'oggi'));
    expect((await chat.say('Quanto devo incassare oggi dai ritiri?')).text).toContain('80,00 €');
    expect((await chat.say('Quanto resta da incassare oggi per i ritiri?')).text).toContain('80,00 €');
    const [a] = await w.site(() => listOrderAccounts());
    expect(a).toMatchObject({ paid: 40, due: 80 });
    const input = { orderId: a.order.id, kind: 'deposit', amount: 10, expectedPaid: 40, requestKey: randomUUID() };
    const confirm = await chat.say('Registra saldo di Maria Rossi');
    expect(confirm.confirm, confirm.text).toBeTruthy();
    await w.site(() => recordPayment(input));
    const retry = await chat.tap(confirm.confirm!);
    expect(retry.text).toContain('70,00 €');
    expect((await w.site(() => getOrderAccount(a.order.id))).paid).toBe(50);
    expect((await chat.say('Registra saldo di 80 euro per Maria')).confirm).toBeUndefined();
    await chat.confirm('Aggiorna il piano per la prenotazione di Maria');
    expect((await w.site(() => getPlanForDate(a.order.pickupDate)))?.items).toMatchObject([{ batchCount: 2 }]);
  });

  it('gli omonimi richiedono una scelta. Il viewer non registra nulla e un’altra pasticceria non legge i dati', async () => {
    const w = await createWorld('omonimi', { link: false });
    const chat = await conversation(w);
    await chat.confirm(booking);
    await chat.confirm(booking.replace('Maria Rossi', 'Maria Belli'));
    const choice = await chat.say('Registra acconto di 10 euro per Maria');
    expect(choice.confirm).toBeUndefined();
    expect(choice.buttons).toHaveLength(2);
    const a = (await w.site(() => listOrderAccounts()))[0];
    const viewer = await conversation(await addMember(w, 'viewer', { link: false }));
    expect((await viewer.say('Saldo di Maria Rossi')).text).toContain('80,00 €');
    for (const msg of [quoteText, 'Crea preventivo', 'Registra saldo di Maria Rossi']) {
      expect((await viewer.say(msg)).buttons).toHaveLength(0);
    }
    expect(await count(w, 'customer_payments')).toBe(0);
    const other = await conversation(await createWorld('altro', { link: false }));
    expect((await other.say('Saldo prenotazione ' + a.order.id)).text).not.toContain('Maria');
  });

  it('più articoli, acconto parziale e saldo per i ritiri del giorno', async () => {
    const w = await createWorld('articoli', { link: false });
    const chat = await conversation(w);
    const question = await chat.say('Preventivo oggi, 2 brioche a 30 euro ciascuna; 1 torta a 60 euro, acconto richiesto 40 euro');
    expect(question.text).toContain('A nome di chi');
    const pending = await chat.say('Maria Rossi');
    expect(pending.text).toContain('2 × brioche a 30,00 € = 60,00 €');
    expect(pending.text).toContain('1 × torta a 60,00 €');
    expect(pending.text).toContain('Totale 120,00 €');
    await chat.tap(pending.confirm!);
    const [q] = await w.site(listQuotes);
    expect(q.items).toMatchObject([{ quantity: 2, unitPrice: 30 }, { quantity: 1, unitPrice: 60 }]);
    await chat.confirm('Accetta preventivo ' + q.number);
    await chat.confirm('Registra acconto di 15 euro per Maria');
    const remaining = await chat.say('Acconti da incassare oggi');
    expect(remaining.text).toContain('Da incassare 25,00 €');
    expect(remaining.text).not.toContain('105,00 €');
    expect((await chat.say('Chi deve ancora pagare oggi?')).text).toContain('105,00 €');
    await chat.confirm('Registra saldo di Maria');
    expect((await chat.say('Chi deve ancora pagare oggi?')).text).not.toContain('Maria');
    expect((await chat.say('Acconti da incassare oggi')).text).not.toContain('Maria');
  });

  it('domande brevi e correzione del preventivo conservano articolo e nome. Il primo pulsante scade', async () => {
    const w = await createWorld('guidato', { link: false });
    const chat = await conversation(w);
    await chat.say('Crea preventivo');
    await chat.say('Maria Rossi');
    await chat.say('40 brioche');
    await chat.say('domani alle 17');
    const p = await chat.say('120 euro, acconto richiesto 40 euro');
    expect(p.fix, p.text).toBeTruthy();
    await chat.tap(p.fix!);
    const revised = await chat.say('totale 140 euro');
    expect(revised.confirm, revised.text).toBeTruthy();
    await chat.tap(p.confirm!);
    expect(await count(w, 'customer_quotes')).toBe(0);
    await chat.tap(revised.confirm!);
    expect(await w.site(listQuotes)).toMatchObject([{ customerName: 'Maria Rossi', totalAmount: 140, depositRequested: 40 }]);
  });
});
