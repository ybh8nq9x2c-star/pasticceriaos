import { describe, expect, it, vi } from 'vitest';
import { claudeDepsFromEnv } from '../claude';
import { addDays, businessToday } from '@/lib/business-calendar';
import { createCustomerOrder, getCustomerOrder, getPickupSummary, changeCustomerOrderStatus } from '@/modules/customers/service';
import { createPlan, getPlanForDate } from '@/modules/production/service';
import { romeInstant } from '@/modules/production/oven-schedule';
import { body, createWorld, linkTelegramChat, stockOf, WebChat } from './world';
import { TelegramTestChat, tgText, tgVerb, type TelegramSent } from './telegram-chat';

async function setup() {
  const w = await createWorld('turno80', { link: false });
  const chatId = 80_000_000 + Math.floor(Math.random() * 900_000);
  await linkTelegramChat(w, chatId);
  const tg = new TelegramTestChat(chatId, w.chat);
  const today = businessToday();
  const tomorrow = addDays(today, 1);
  const web = new WebChat(w.ownerId, w.site);
  return { w, tg, web, today, tomorrow };
}

const confirmable = (out: TelegramSent[]) => out.some(m => m.buttons.some(b => b.callback_data.endsWith(':confirm')));
const first = (out: TelegramSent[]) => out.flatMap(m => m.buttons)[0].callback_data;

describe('Turno di laboratorio · chat e sito', () => {
  it('conserva giorno, ora e quantità tra i chiarimenti del forno anche con il modello attivo', async () => {
    const { w, tg, tomorrow } = await setup();
    const create = vi.fn(async () => { throw Error('La domanda non richiede una riscrittura'); });
    tg.claude = { ...claudeDepsFromEnv({} as NodeJS.ProcessEnv), textMode: 'haiku', create };
    const query = await tg.say('Per domani riesco a consegnare la colomba per le 7:30?');
    expect(tgText(query)).toContain('colomba');
    const quantity = await tg.say('Brioche');
    expect(tgText(quantity)).toMatch(/domani.+7:30.+Quanti pezzi/u);
    const capacity = await tg.say('60 pezzi');
    expect(tgText(capacity)).toContain('Quante infornate cuoce insieme il forno?');
    expect(confirmable(capacity)).toBe(false);
    expect(create).not.toHaveBeenCalled();
    expect(await w.site(() => getPlanForDate(tomorrow))).toBeNull();
  });

  it('sul piano con due ricette completa la resa mancante senza perdere la prima riga', async () => {
    const { w, tg, tomorrow } = await setup();
    expect(tgText(await tg.say('Piano di domani: 3 dosi brioche, 2 crostate'))).toMatch(/Crostata.*quante dosi/iu);
    const complete = await tg.say('2 dosi');
    expect(tgText(complete)).toContain('Brioche');
    expect(tgText(complete)).toContain('Crostata');
    await tg.tap(tgVerb(complete, 'confirm'));
    const plan = await w.site(() => getPlanForDate(tomorrow));
    expect(plan?.items).toMatchObject([{ recipeId: w.recipes.brioche, batchCount: 3 }, { recipeId: w.recipes.crostata, batchCount: 2 }]);
  });

  it('non attribuisce un prodotto sconosciuto all’unica riga del piano, registra una sfornata da 54 su 60 una sola volta', async () => {
    const { w, tg, web, today } = await setup();
    await w.site(() => createPlan({ planDate: today, items: [{ recipeId: w.recipes.brioche, batchCount: 3 }] }));
    const unknown = await tg.say('Ho sfornato 45 pasticcini');
    expect(tgText(unknown)).toMatch(/45.+pasticcini.+ricetta/iu);
    expect(confirmable(unknown)).toBe(false);
    const out = await tg.say('Ne sono uscite 54 invece di 60');
    expect(tgText(out)).toContain('54');
    const key = tgVerb(out, 'confirm');
    await tg.tap(key);
    await tg.tap(key);
    const plan = await w.site(() => getPlanForDate(today));
    expect(plan?.items[0].postedBatchCount).toBe(3);
    expect(await stockOf(w, w.ingredients.farina)).toBe(47);
    expect(body(await web.say('Il piano di oggi è a posto?'))).toContain('dosi registrate 3');
  });

  it('copia le sole dosi richieste, con una conferma, e lascia il piano intatto nella simulazione successiva', async () => {
    const { w, tg, today, tomorrow } = await setup();
    await w.site(() => createPlan({ planDate: today, items: [
      { recipeId: w.recipes.brioche, batchCount: 3 }, { recipeId: w.recipes.crostata, batchCount: 1 },
    ] }));
    const copy = await tg.say('Piano di domani come oggi ma senza crostate');
    expect(tgText(copy)).toContain('Escludo Crostata');
    const read = () => w.site(() => getPlanForDate(tomorrow));
    expect(await read()).toBeNull();
    await tg.tap(tgVerb(copy, 'confirm'));
    expect((await read())?.items).toMatchObject([{ recipeId: w.recipes.brioche, batchCount: 3 }]);
    const simulation = await tg.say('Domani anche 20 brioche, gli ingredienti ci sono?');
    expect(tgText(simulation)).toContain('Piano e magazzino restano invariati');
    expect(confirmable(simulation)).toBe(false);
    expect((await read())?.items).toMatchObject([{ recipeId: w.recipes.brioche, batchCount: 3 }]);
    expect(await stockOf(w, w.ingredients.farina)).toBe(50);
  });

  it('legge le occupazioni di domani in ora italiana senza promettere disponibilità', async () => {
    const { w, tg, web, tomorrow } = await setup();
    const question = 'Domani il forno quando è libero?';
    expect(tgText(await tg.say(question))).toContain('non dichiarata');
    const oven = await w.db.from('production_resources').insert({
      organization_id: w.orgId, kind: 'oven', name: 'Forno 1', capacity_loads: 2,
    }).select('id').single();
    if (oven.error) throw oven.error;
    const slot = await w.db.from('resource_occupations').insert({ organization_id: w.orgId, resource_id: oven.data.id,
      starts_at: romeInstant(tomorrow, '06:30').toISOString(), ends_at: romeInstant(tomorrow, '07:15').toISOString(), label: 'Pane' });
    if (slot.error) throw slot.error;
    expect(tgText(await tg.say(question))).toContain('06:30–07:15 · Pane');
    expect(body(await web.say(question))).toContain('06:30–07:15 · Pane');
  });

  it('verifica le porzioni prima del riepilogo, salva una sola torta e annulla solo con il secondo consenso', async () => {
    const { w, tg, tomorrow } = await setup();
    const portions = await tg.say('Prenota crostata 12 porzioni per domani alle 16 a nome Bianchi');
    expect(tgText(portions)).toContain('12 porzioni');
    expect(confirmable(portions)).toBe(false);
    const proposal = await tg.tap(first(portions));
    expect(tgText(proposal)).toContain('1 Crostata da 12 porzioni');
    const list = async () => (await w.site(() => getPickupSummary(tomorrow))).orders;
    expect(await list()).toHaveLength(0);
    await tg.tap(tgVerb(proposal, 'confirm'));
    expect(await list()).toMatchObject([{ customerName: 'Bianchi', items: [{ quantity: 1, description: 'Crostata da 12 porzioni' }] }]);
    const missed = await tg.say('La cliente Bianchi non viene più');
    expect(tgText(missed)).toContain('non ritirata');
    expect(await list()).toHaveLength(1);
    await tg.tap(tgVerb(missed, 'confirm'));
    expect(await list()).toMatchObject([{ status: 'cancelled' }]);
  });

  it('collega solo la voce indicata e verifica nome e prodotto prima di indicare il ritiro', async () => {
    const { w, tg, tomorrow } = await setup();
    const { id } = await w.site(() => createCustomerOrder({ customerName: 'Pierino', pickupDate: tomorrow, pickupTime: '10:00',
      items: [{ description: 'Brioche vuote', quantity: 2 }] }));
    const read = () => w.site(() => getCustomerOrder(id));
    const assign = await tg.say('Collega "brioche vuote" alla ricetta Brioche');
    expect(tgText(assign)).toContain('Pierino');
    expect((await read()).items[0].recipeId).toBeNull();
    await tg.tap(tgVerb(assign, 'confirm'));
    expect((await read()).items[0].recipeId).toBe(w.recipes.brioche);
    await w.site(() => changeCustomerOrderStatus(id, { status: 'confirmed' }));
    const wrong = await tg.say('Pierino ha ritirato le crostate');
    expect(confirmable(wrong)).toBe(false);
    expect(tgText(wrong)).toContain('Non trovo');
    const correct = await tg.say('Pierino ha ritirato le brioscje');
    expect(confirmable(correct)).toBe(false);
    expect(tgText(correct)).toContain('/customers/' + id);
    expect((await read()).status).toBe('confirmed');
  });
});
