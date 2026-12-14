import { describe, expect, it, vi } from 'vitest';
import { businessToday } from '@/lib/business-calendar';
import { changeCustomerOrderStatus, createCustomerOrder, getCustomerOrder, getPickupSummary, reschedulePickup } from '@/modules/customers/service';
import { claudeDepsFromEnv } from '../claude';
import { TelegramTestChat, tgText, tgVerb } from './telegram-chat';
import { body, createWorld, linkTelegramChat, verbId, WebChat } from './world';

async function setup() {
  const w = await createWorld('ritiriturno', { link: false });
  const chatId = 57_000_000 + Math.floor(Math.random() * 900_000);
  await linkTelegramChat(w, chatId);
  const tg = new TelegramTestChat(chatId, w.chat);
  const model = vi.fn(async () => { throw Error('Nessuna riformulazione per i ritiri già riconosciuti'); });
  tg.claude = { ...claudeDepsFromEnv({} as NodeJS.ProcessEnv), textMode: 'haiku', create: model };
  const day = businessToday();
  async function book(customerName: string, pickupTime: string, cake = false) {
    const { id } = await w.site(() => createCustomerOrder({
      customerName, pickupDate: day, pickupTime,
      items: [cake ? { description: 'Torta prova', quantity: 1 }
        : { recipeId: w.recipes.brioche, description: 'Brioche', quantity: 1, unitPrice: 1.5 }],
    }));
    await w.site(() => changeCustomerOrderStatus(id, { status: 'confirmed' }));
    if (cake) {
      await w.site(() => changeCustomerOrderStatus(id, { status: 'in_production' }));
      await w.site(() => changeCustomerOrderStatus(id, { status: 'ready' }));
    }
    return id;
  }
  const get = (id: string) => w.site(() => getCustomerOrder(id));
  return { w, tg, model, day, book, get };
}

describe('Ritiri tra Telegram, scheda cliente e banco', () => {
  it('un nuovo orario confermato nella chat del sito ferma il riepilogo aperto su Telegram', async () => {
    const { w, tg, book, get } = await setup();
    const id = await book('Maria Bruni', '17:00');
    const old = await tg.say('Sposta la prenotazione di Maria Bruni alle 18 di oggi');
    const web = new WebChat(w.ownerId, w.site);
    const latest = await web.say('Sposta la prenotazione di Maria Bruni alle 19 di oggi');
    expect(body(latest)).toMatch(/17:00.*19:00/);
    await web.tap(verbId(latest, 'confirm'));
    expect((await get(id)).pickupTime?.slice(0, 5)).toBe('19:00');
    expect(tgText(await tg.tap(tgVerb(old, 'confirm')))).toMatch(/19:00.*18:00/);
    expect((await get(id)).pickupTime?.slice(0, 5)).toBe('19:00');
  });

  it('esclude il limite con «prima», lo include con «entro» e controlla il ritiro richiesto senza incassare', async () => {
    const { tg, book, get, model } = await setup();
    for (const name of ['Luca', 'Sara', 'Andrea']) await book(name, '11:00');
    const cake = await book('Marta Prova', '16:00', true);
    const before = await get(cake);
    const early = tgText(await tg.say('Quali ritiri ci sono prima delle 11?'));
    expect(early).toContain('Nessuna prenotazione');
    expect(early).not.toMatch(/Andrea|Luca|Sara|Marta/);
    const timely = tgText(await tg.say('Quali ritiri ci sono entro le 11?'));
    for (const name of ['Luca', 'Sara', 'Andrea']) expect(timely).toContain(name);
    expect(timely).not.toContain('Marta');
    for (const q of ['Marta Prova è già passata a ritirare la torta o è ancora pronta qui?', 'La torta di Marta Prova è già pronta. Quanto mi deve ancora?']) {
      const answer = tgText(await tg.say(q));
      expect(answer).toContain('Marta Prova');
      expect(answer).toContain('16:00');
      expect(answer).toContain('Pronto');
      expect(answer).toContain('Prezzo da completare');
      expect(answer).not.toMatch(/Andrea|Luca|Sara/);
    }
    expect(await get(cake)).toEqual(before);
    expect(model).not.toHaveBeenCalled();
  });

  it('mostra le differenze, aspetta il tocco e aggiorna solo l’orario anche in caso di doppio tocco', async () => {
    const { tg, w, day, book, get, model } = await setup();
    const id = await book('Maria Bruni', '17:00');
    const before = await get(id);
    const out = await tg.say('Sposta la prenotazione di Maria Bruni alle 18 di oggi');
    expect(tgText(out)).toMatch(/17:00.*18:00/);
    expect(await get(id)).toEqual(before);
    const confirm = tgVerb(out, 'confirm');
    expect(tgText(await tg.tap(confirm))).toContain('Nessun messaggio inviato al cliente');
    await tg.tap(confirm);
    const after = await get(id);
    expect(after).toMatchObject({ customerName: before.customerName, pickupDate: day, status: before.status, items: before.items, totalAmount: before.totalAmount });
    expect(after.pickupTime?.slice(0, 5)).toBe('18:00');
    const { orders } = await w.site(() => getPickupSummary(day));
    expect(orders).toHaveLength(1);
    expect(orders[0].pickupTime).toBe(after.pickupTime);
    expect(model).not.toHaveBeenCalled();
  });

  it('non sovrascrive una modifica concorrente, nemmeno se avviene dopo il controllo della proposta', async () => {
    const { tg, w, day, book, get } = await setup();
    const id = await book('Maria Bruni', '17:00');
    const before = await get(id);
    const out = await tg.say('Sposta la prenotazione di Maria Bruni alle 18 di oggi');
    const old = { orderId: id, date: day, customerName: before.customerName, status: before.status, previousTime: before.pickupTime };
    await w.site(() => reschedulePickup({ ...old, time: '17:30' }));
    await tg.tap(tgVerb(out, 'confirm'));
    await expect(w.site(() => reschedulePickup({ ...old, time: '18:00' }))).rejects.toThrow(/cambiata/);
    expect((await get(id)).pickupTime?.slice(0, 5)).toBe('17:30');
  });

  it('distingue la consultazione delle mancanze da un messaggio alla collega', async () => {
    const { tg, book, model } = await setup();
    await book('Lara Prova', '14:00');
    const uncovered = tgText(await tg.say('Chi resta scoperto oggi?'));
    expect(uncovered).toContain('Lara Prova');
    expect(uncovered).toContain('mancano 1');
    const answer = tgText(await tg.say('Avvisa Silvia al banco che manca una brioche'));
    expect(answer).toContain('Non ho inviato alcun messaggio');
    expect(model).not.toHaveBeenCalled();
  });
});
