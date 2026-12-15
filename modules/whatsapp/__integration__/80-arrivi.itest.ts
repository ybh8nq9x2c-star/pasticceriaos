import { describe, expect, it, vi } from 'vitest';
import { claudeDepsFromEnv } from '../claude';
import { businessToday } from '@/lib/business-calendar';
import { createOrder, changeOrderStatus, getOrder } from '@/modules/ordering/service';
import { TelegramTestChat, tgText, tgVerb, type TelegramSent } from './telegram-chat';
import { count, createWorld, linkTelegramChat, stockOf } from './world';

const mixed = "arrivati 7 kg di burro: 4 sull'ordine e 3 senza";
const confirmations = (out: TelegramSent[]) => out.flatMap(m => m.buttons).filter(b => b.callback_data.endsWith(':confirm'));

async function setup() {
  const w = await createWorld('arrivi80', { link: false });
  const chatId = 80_000_000 + Math.floor(Math.random() * 900_000);
  await linkTelegramChat(w, chatId);
  const tg = new TelegramTestChat(chatId, w.chat);
  const order = (quantity: number) => w.site(async () => {
    const sent = await createOrder({
      supplierId: w.suppliers.bianchi, orderDate: businessToday(),
      lineItems: [{ ingredientProductId: w.ingredients.burro, quantity: String(quantity), unitSnapshot: 'kg', unitPriceSnapshot: '8.5' }],
    });
    await changeOrderStatus(sent.id, { status: 'sent' });
    return sent.id;
  });
  const stock = () => stockOf(w, w.ingredients.burro);
  const movements = () => count(w, 'inventory_movements');
  const received = (id: string) => w.site(async () => (await getOrder(id)).lineItems[0].quantityReceived ?? 0);
  return { w, tg, order, stock, movements, received };
}

describe('Telegram e magazzino · quantità di due ricevimenti', () => {
  it('conteggio dettato due volte e quantità senza verbo richiedono scelte esplicite', async () => {
    const { w, tg, movements } = await setup();
    const before = await movements();
    const counted = await tg.say('ho contato 8 kg di mandorle');
    expect(tgText(counted)).toContain('Prima: 5 kg');
    expect(tgText(counted)).toContain('Dopo: 8 kg');
    await tg.tap(tgVerb(counted, 'cancel'));
    const typo = await tg.say('ho contatto 8kg di mandorle');
    expect(tgText(typo)).toContain('Dopo: 8 kg');
    expect(await movements()).toBe(before);
    await tg.tap(tgVerb(typo, 'confirm'));
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(8);
    const choice = await tg.say('burro: 1,5 chilo');
    expect(tgText(choice)).toContain('1,5 kg');
    expect(confirmations(choice)).toHaveLength(0);
    expect(await movements()).toBe(before + 1);
  });

  it('con modello attivo mantiene le migliaia, distingue lo scarto dalla giacenza e isola il burro', async () => {
    const { w, tg, stock } = await setup();
    const create = vi.fn(async () => { throw Error('Riformulazione inattesa'); });
    tg.claude = { ...claudeDepsFromEnv({} as NodeJS.ProcessEnv), textMode: 'haiku', create };
    const choice = await tg.say('1.500 g di zucchero finiti');
    expect(confirmations(choice)).toHaveLength(0);
    const discard = choice.flatMap(m => m.buttons).find(b => b.text.includes('Scarto'));
    if (!discard) throw Error(tgText(choice));
    const preview = await tg.tap(discard.callback_data);
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(20);
    await tg.tap(tgVerb(preview, 'confirm'));
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(18.5);
    const empty = await tg.say('tanto la farina sta finendo, ah e segna che ho finito il burro');
    expect(confirmations(empty), tgText(empty)).toHaveLength(1);
    expect(await stock()).toBe(12);
    await tg.tap(tgVerb(empty, 'confirm'));
    expect(await stock()).toBe(0);
    expect(await stockOf(w, w.ingredients.farina)).toBe(50);
    expect(create).not.toHaveBeenCalled();
  });

  it('tutto arrivato sul fornitore indicato carica solo il residuo, anche al doppio tocco', async () => {
    const { w, tg, order, stock, movements, received } = await setup();
    const other = await order(4);
    const flour = await w.site(async () => {
      const sent = await createOrder({
        supplierId: w.suppliers.molino, orderDate: businessToday(),
        lineItems: [{ ingredientProductId: w.ingredients.farina, quantity: '10', unitSnapshot: 'kg', unitPriceSnapshot: '0.9' }],
      });
      await changeOrderStatus(sent.id, { status: 'sent' });
      return sent.id;
    });
    const partial = await tg.say('sono arrivati 8 kg di farina');
    await tg.tap(tgVerb(partial, 'confirm'));
    const before = await movements();
    const all = await tg.say('tutto arrivato per Molino Verdi');
    expect(tgText(all)).toContain('Farina 00: 2 kg');
    const confirm = tgVerb(all, 'confirm');
    await tg.tap(confirm);
    await tg.tap(confirm);
    expect(await received(flour)).toBe(10);
    expect(await received(other)).toBe(0);
    expect(await movements()).toBe(before + 1);
    expect(await stock()).toBe(12);
  });

  it.each([true, false])('conferme indipendenti e doppio tap, prima la quota sull’ordine = %s', async orderFirst => {
    const { tg, order, stock, movements, received } = await setup();
    const id = await order(10);
    const initial = await stock() ?? 0;
    const before = await movements();
    const summary = await tg.say(mixed);
    expect(confirmations(summary), tgText(summary)).toHaveLength(2);
    const [onOrder, loose] = confirmations(summary).map(b => b.callback_data);
    expect(onOrder).not.toBe(loose);
    expect(await stock()).toBe(initial);
    const first = orderFirst ? onOrder : loose;
    const second = orderFirst ? loose : onOrder;
    await tg.tap(first);
    await tg.tap(first);
    expect(await stock()).toBe(initial + (orderFirst ? 4 : 3));
    expect(await received(id)).toBe(orderFirst ? 4 : 0);
    expect(await movements()).toBe(before + 1);
    const result = await tg.tap(second);
    expect(await stock(), tgText(result)).toBe(initial + 7);
    await tg.tap(second);
    expect(await received(id)).toBe(4);
    expect(await movements()).toBe(before + 2);
  });

  it('nessun ordine aperto, resta confermabile solo la quota libera', async () => {
    const { tg, stock, movements } = await setup();
    const initial = await stock() ?? 0;
    const before = await movements();
    const summary = await tg.say(mixed);
    expect(confirmations(summary), tgText(summary)).toHaveLength(1);
    expect(tgText(summary)).toContain('Non trovo un ordine aperto');
    await tg.tap(tgVerb(summary, 'confirm'));
    expect(await stock()).toBe(initial + 3);
    expect(await movements()).toBe(before + 1);
  });

  it('la domanda precedente non assorbe la quantità attesa e il riepilogo conserva il residuo', async () => {
    const { tg, order, stock, received } = await setup();
    const id = await order(10);
    const initial = await stock() ?? 0;
    await tg.say('Sono arrivati 12 kg di burro');
    const summary = await tg.say('Del burro ne aspettavo dieci chili, ne sono arrivati otto');
    expect(tgText(summary)).toContain('Arrivati adesso: 8 kg');
    expect(tgText(summary)).toContain('Restano attesi: 2 kg');
    expect(await stock()).toBe(initial);
    await tg.tap(tgVerb(summary, 'confirm'));
    expect(await received(id)).toBe(8);
    expect(await stock()).toBe(initial + 8);
  });

  it('due ordini aperti richiedono la scelta e un fornitore sconosciuto non impegna nessuno dei due', async () => {
    const { w, tg, order, movements } = await setup();
    await order(10);
    await order(11);
    const before = await movements();
    const suppliers = await count(w, 'suppliers');
    const summary = await tg.say('sono arrivati 10 kg di burro');
    expect(tgText(summary)).toContain('Su quale ordine');
    expect(tgText(summary)).toContain('attesi 10 kg');
    expect(tgText(summary)).toContain('attesi 11 kg');
    for (const text of ['tutto arrivato per Latticini Nuovi', 'Latticini Nuovi Srl mi ha mandato 5 kg di burro', 'sono arrivati -2 kg di burro']) {
      const out = await tg.say(text);
      expect(confirmations(out), tgText(out)).toHaveLength(0);
    }
    expect(await count(w, 'suppliers')).toBe(suppliers);
    expect(await movements()).toBe(before);
  });
});
