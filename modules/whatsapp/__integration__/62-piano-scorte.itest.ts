import { describe, expect, it, vi } from 'vitest';
import { addDays, businessToday } from '@/lib/business-calendar';
import { createRecipe } from '@/modules/catalog/service';
import { adjustStockToCount } from '@/modules/inventory/service';
import { getPlanForDate } from '@/modules/production/service';
import { claudeDepsFromEnv } from '../claude';
import { confirmFromSite } from '../site';
import { TelegramTestChat, tgText, tgVerb, type TelegramSent } from './telegram-chat';
import { addMember, body, createWorld, linkTelegramChat, stockOf, titleId, verbId, WebChat } from './world';

const request = 'Per il piano di oggi fammi 4 prodotti con gli ingredienti che abbiamo';
const buttons = (messages: TelegramSent[]) => messages.flatMap(m => m.buttons);
function tapId(messages: TelegramSent[], title: string) {
  const found = buttons(messages).find(b => b.text === title);
  if (!found) throw new Error(`Manca ${title} in ${tgText(messages)}`);
  return found.callback_data;
}

async function setup() {
  const w = await createWorld('pianoscorte', { link: false });
  const chatId = 62_000_000 + Math.floor(Math.random() * 900_000);
  await linkTelegramChat(w, chatId);
  const tg = new TelegramTestChat(chatId, w.chat);
  const model = vi.fn(async () => { throw Error('Una richiesta già riconosciuta non va riscritta'); });
  tg.claude = { ...claudeDepsFromEnv({} as NodeJS.ProcessEnv), textMode: 'haiku', create: model };
  const read = (day = businessToday()) => w.site(() => getPlanForDate(day));
  const count = (qty: string) => w.site(() => adjustStockToCount({ ingredientProductId: w.ingredients.farina, countedQuantity: qty, unit: 'kg' }));
  return { tg, model, w, read, count };
}

describe('Piano dalle scorte · Telegram, agente web, conferma dal sito', () => {
  it('quattro ricette disponibili, proposta completa e annullamento senza modifiche', async () => {
    const { w, tg, read, model } = await setup();
    await w.site(() => createRecipe({ name: 'Frolla classica', basePortions: 10,
      ingredients: [{ ingredientProductId: w.ingredients.farina, quantity: '0.8', unit: 'kg', sortOrder: 0 }] }));
    const selection = await tg.say(request);
    for (const name of ['Brioche', 'Cornetti vuoti', 'Crostata', 'Frolla classica']) expect(tgText(selection)).toContain(name);
    expect(tgText(selection).match(/1 dose\b/gu)).toHaveLength(4);
    expect(tgText(await tg.say('Scarta la proposta del piano'))).toContain('non faccio nulla');
    await tg.tap(tgVerb(selection, 'confirm'));
    expect(model).not.toHaveBeenCalled();
    expect(await read()).toBeNull();
    expect(await stockOf(w, w.ingredients.farina)).toBe(50);
  });

  it('mantiene la proposta parziale fra due messaggi, conferma una sola volta e non movimenta le scorte', async () => {
    const { tg, model, w, read } = await setup();
    const first = await tg.say(request);
    expect(tgText(first)).toContain('3 prodotti su 4');
    expect(buttons(first).map(b => b.text)).toEqual(['Crea piano', 'Cambia prodotti', 'Modifica quantità']);
    const second = await tg.say('Crea il piano di oggi');
    expect(tgText(second)).toContain('3 prodotti su 4');
    expect(model).not.toHaveBeenCalled();
    await tg.tap(tgVerb(first, 'confirm'));
    expect(await read()).toBeNull();
    const tap = tgVerb(second, 'confirm');
    const [, id, revision] = tap.split(':');
    expect(await w.site(() => confirmFromSite(id, Number(revision)))).toMatchObject({ outcome: 'applied' });
    expect(tgText(await tg.tap(tap))).toContain('Già fatto');
    const items = (await read())!.items;
    expect(items).toHaveLength(3);
    expect(items.every(i => i.batchCount === 1)).toBe(true);
    expect(await stockOf(w, w.ingredients.farina)).toBe(50);
  });

  it('sceglie dal menu, cambia prodotti e quantità e verifica le scorte alla conferma', async () => {
    const { tg, read, count, model } = await setup();
    const tomorrow = addDays(businessToday(), 1);
    const guide = await tg.say('Crea il piano di domani');
    const n = await tg.tap(tapId(guide, 'Scegli dalle scorte'));
    const first = await tg.tap(tapId(n, '2 prodotti'));
    const other = await tg.tap(tapId(first, 'Cambia prodotti'));
    const names = ['Brioche', 'Cornetti vuoti', 'Crostata'];
    const selected = (out: TelegramSent[]) => names.filter(name => tgText(out).includes(name));
    expect(selected(other)).toHaveLength(2);
    expect(selected(other)).not.toEqual(selected(first));
    await tg.tap(tapId(other, 'Modifica quantità'));
    const revised = await tg.say(`2 dosi di ${selected(other)[0]}`);
    expect(tgText(revised)).toContain('2 dosi');
    expect(selected(revised)).toEqual(selected(other));
    expect(model).not.toHaveBeenCalled();
    await count('49');
    const changed = await tg.tap(tgVerb(revised, 'confirm'));
    expect(tgText(changed)).toContain('qualcosa è cambiato');
    expect(await read(tomorrow)).toBeNull();
    await count('0');
    const blocked = await tg.tap(tgVerb(changed, 'confirm'));
    expect(buttons(blocked).map(b => b.text)).toContain('Ricalcola');
    expect(await read(tomorrow)).toBeNull();
    await count('50');
    const retry = await tg.tap(tapId(blocked, 'Ricalcola'));
    await tg.tap(tgVerb(retry, 'confirm'));
    const saved = (await read(tomorrow))!.items;
    expect(saved).toHaveLength(2);
    expect(saved.map(item => item.batchCount).sort()).toEqual([1, 2]);
    expect(await read()).toBeNull();
  });

  it('il sito accetta il nome e le dosi in risposta al menu, senza riscrivere il giorno', async () => {
    const { w, read } = await setup();
    const chat = new WebChat(w.ownerId, w.site);
    const start = await chat.say('Crea il piano di domani');
    const manual = await chat.tap(titleId(start, 'Li indico io'));
    expect(body(manual)).toContain('domani');
    const proposed = await chat.say('2 dosi di Brioche');
    expect(body(proposed)).toContain('domani');
    await chat.tap(verbId(proposed, 'confirm'));
    expect((await read(addDays(businessToday(), 1)))?.items).toMatchObject([{ recipeId: w.recipes.brioche, batchCount: 2 }]);
    expect(await read()).toBeNull();
  });

  it('sul sito la lettura rimane tale e il profilo in sola lettura non può creare proposte', async () => {
    const { w, read } = await setup();
    const owner = new WebChat(w.ownerId, w.site);
    expect(body(await owner.say('Mostrami il piano di oggi'))).toContain('Crea il piano');
    const member = await addMember(w, 'viewer', { link: false });
    const viewer = new WebChat(member.userId, member.site);
    expect(body(await viewer.say('Mostrami il piano di oggi'))).not.toContain('Crea il piano');
    expect(body(await viewer.say(request))).toContain('sola lettura');
    expect(await read()).toBeNull();
  });

  it('dopo aver confermato la resa dal sito si può riprendere la stessa richiesta in Telegram', async () => {
    const { tg, w, read } = await setup();
    await tg.say('Per domani pianifica 5 crostate');
    const proposal = await tg.say('2 pezzi per dose');
    const [, id, revision] = tgVerb(proposal, 'confirm').split(':');
    const receipt = await w.site(() => confirmFromSite(id, Number(revision)));
    expect(receipt).toMatchObject({ outcome: 'applied', lines: expect.arrayContaining([expect.stringContaining('Riprendi piano')]) });
    const resumed = await tg.say('Riprendi piano');
    expect(tgText(resumed)).toContain('3 dosi');
    const tomorrow = addDays(businessToday(), 1);
    expect(await read(tomorrow)).toBeNull();
    await tg.tap(tgVerb(resumed, 'confirm'));
    expect((await read(tomorrow))?.items).toMatchObject([{ recipeId: w.recipes.crostata, batchCount: 3 }]);
  });

  it('nella chat del sito salva la resa, riprende il piano e permette di cambiare i prodotti', async () => {
    const { w, read } = await setup();
    const web = new WebChat(w.ownerId, w.site);
    expect(body(await web.say('Per oggi pianifica 5 crostate'))).toContain('pezzi per dose');
    const preview = await web.say('2 pezzi per dose');
    const resumed = await web.tap(titleId(preview, 'Salva resa'));
    expect(body(resumed)).toContain('3 dosi');
    expect(await read()).toBeNull();
    await web.tap(verbId(resumed, 'confirm'));
    expect((await read())?.items).toMatchObject([{ recipeId: w.recipes.crostata, batchCount: 3 }]);
    const next = await web.say('Fammi il piano di domani con due prodotti');
    const swap = await web.tap(titleId(next, 'Cambia prodotti'));
    expect(body(swap)).toContain('domani');
    expect(body(swap)).not.toEqual(body(next));
    await web.tap(verbId(swap, 'confirm'));
    expect((await read(addDays(businessToday(), 1)))?.items).toHaveLength(2);
    expect(await stockOf(w, w.ingredients.farina)).toBe(50);
  });

  it('le richieste successive invalidano i pulsanti precedenti senza cancellare la bozza esistente', async () => {
    const { tg, read } = await setup();
    const saved = await tg.say('Piano di oggi 2 dosi di Brioche');
    await tg.tap(tgVerb(saved, 'confirm'));
    const selection = await tg.say('Per il piano di oggi fammi 2 prodotti con le scorte');
    expect(tgText(selection)).toContain('Restano come sono');
    const onlyOne = await tg.say('Per il piano di oggi voglio fare 3 dosi di Brioche');
    await tg.tap(tgVerb(selection, 'confirm'));
    expect((await read())?.items).toMatchObject([{ batchCount: 2 }]);
    await tg.tap(tgVerb(onlyOne, 'confirm'));
    expect((await read())?.items).toMatchObject([{ batchCount: 3 }]);
  });
});
