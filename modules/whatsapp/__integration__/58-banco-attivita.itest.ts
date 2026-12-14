import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as inventory from '@/modules/inventory/service';
import { quickProduce } from '@/modules/production/service';
import { confirmFromSite, listMyProposals } from '../site';
import { myPulse, myWork } from '../work-service';
import { TelegramTestChat, tgText, tgVerb } from './telegram-chat';
import { addMember, body, createWorld, linkTelegramChat, stockOf, verbId, WebChat } from './world';

async function setup(tag: string, baked = 0) {
  const w = await createWorld(tag, { link: false });
  const id = 58_000_000 + Math.floor(Math.random() * 900_000);
  await linkTelegramChat(w, id);
  const tg = new TelegramTestChat(id, w.chat);
  const recipeId = w.recipes.brioche;
  if (baked) await w.site(() => quickProduce({ recipeId, batchCount: 1, actualOutput: baked, requestKey: randomUUID() }));
  const goods = async () => {
    const { data } = await w.db.from('finished_goods_levels').select('current_quantity')
      .eq('organization_id', w.orgId).eq('recipe_id', recipeId).single().throwOnError();
    return data!.current_quantity;
  };
  const confirm = async (text: string) => tg.tap(tgVerb(await tg.say(text), 'confirm'));
  return { w, tg, goods, confirm };
}

describe('Chiusura a banco', () => {
  it('la chiusura dalla chat del sito aggiorna il saldo usato da Telegram', async () => {
    const { w, tg, goods } = await setup('web58', 7);
    const web = new WebChat(w.ownerId, w.site);
    const out = await web.say('Chiudo il banco: butto 4 brioche');
    expect(body(out)).toContain('ne scarti 4 e ne conservi 3');
    await web.tap(verbId(out, 'confirm'));
    expect(await goods()).toBe(3);
    expect(tgText(await tg.say('Chiudo il banco: butto 1 brioche'))).toContain('ne scarti 1 e ne conservi 2');
    expect(await goods()).toBe(3);
  });

  it('7 a banco, ne butto 4. Restano 3 e si registra solo uno scarto anche con doppio tocco', async () => {
    const { w, tg, goods } = await setup('scarto58', 7);
    const out = await tg.say('Chiudo il banco: butto 4 brioche');
    expect(tgText(out)).toContain('ne scarti 4 e ne conservi 3');
    expect(await goods()).toBe(7);
    const tap = tgVerb(out, 'confirm');
    expect(tgText(await tg.tap(tap))).toContain('restano a banco 3');
    expect(tgText(await tg.tap(tap))).toContain('Già fatto');
    expect(await goods()).toBe(3);
    const { data } = await w.db.from('finished_goods_movements').select('movement_type,quantity_delta')
      .eq('organization_id', w.orgId).eq('recipe_id', w.recipes.brioche).neq('movement_type', 'production_output').throwOnError();
    expect(data).toEqual([{ movement_type: 'waste', quantity_delta: -4 }]);
  });

  it('se il saldo cambia ricalcola il resto e non applica la vecchia conferma', async () => {
    const { tg, goods, confirm } = await setup('saldo58', 7);
    const out = await tg.say('Chiudo il banco: butto 4 brioche');
    await confirm('Ho contato 6 brioche');
    const revised = await tg.tap(tgVerb(out, 'confirm'));
    expect(tgText(revised)).toContain('ne scarti 4 e ne conservi 2');
    expect(await goods()).toBe(6);
    await tg.tap(tgVerb(revised, 'confirm'));
    expect(await goods()).toBe(2);
    const over = await tg.say('Chiudo il banco: butto 4 brioche');
    expect(tgText(over)).toContain('indica quanti ne hai contati');
    expect(await goods()).toBe(2);
  });

  it('rispetta il conteggio dichiarato esplicitamente', async () => {
    const { goods, confirm } = await setup('contati58', 10);
    await confirm('Ho contato 7 brioche, ne butto 4 e ne conservo 3');
    expect(await goods()).toBe(3);
  });

  it('blocca una vecchia conferma che aveva copiato lo scarto nel conteggio', async () => {
    const { w, tg, goods, confirm } = await setup('vecchio58', 7);
    const out = await tg.say('Chiudo il banco: ho contato 4 brioche e ne butto 4');
    const { data } = await w.db.from('whatsapp_proposals').select('id,payload').eq('organization_id', w.orgId)
      .eq('action_id', 'counter.close').eq('status', 'open').single().throwOnError();
    const payload = data!.payload as { draft: { payload: { countedExplicitly?: boolean } } };
    expect(payload.draft.payload.countedExplicitly).toBe(true);
    delete payload.draft.payload.countedExplicitly;
    await w.db.from('whatsapp_proposals').update({ payload }).eq('id', data!.id).throwOnError();
    expect(tgText(await tg.tap(tgVerb(out, 'confirm')))).toContain('vecchio riepilogo');
    expect(await goods()).toBe(7);
    await confirm('Chiudo il banco: ho contato 4 brioche e ne butto 4');
    expect(await goods()).toBe(0);
  });
});

describe('Attività personali tra Telegram e sito', () => {
  it('il riconteggio ritira solo il vecchio conteggio della stessa persona per le mandorle', async () => {
    const { w, tg } = await setup('ricontati58');
    const other = await addMember(w, 'baker');
    await other.chat.say('Ho contato 9 kg di mandorle');
    await tg.say('Ho contato 11 kg di burro');
    const original = await tg.say('Ho contato 8 kg di mandorle');
    await w.site(() => inventory.adjustStockToCount({ ingredientProductId: w.ingredients.mandorle, countedQuantity: '7', unit: 'kg' }));
    const revised = await tg.tap(tgVerb(original, 'confirm'));
    expect(tgText(revised)).toContain('Prima: 7 kg');
    const newCount = await tg.say('Ho ricontato le mandorle, sono 8 kg');
    expect(tgText(newCount)).toContain('Prima: 7 kg');
    expect(tgVerb(newCount, 'confirm')).not.toBe(tgVerb(revised, 'confirm'));
    const queue = await w.site(listMyProposals);
    expect(queue).toHaveLength(2);
    expect(await other.site(listMyProposals)).toHaveLength(1);
    await tg.tap(tgVerb(revised, 'confirm'));
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(7);
    await tg.tap(tgVerb(newCount, 'confirm'));
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(8);
    expect(await w.site(listMyProposals)).toMatchObject([{ title: expect.stringMatching(/burro/i) }]);
    await tg.say('Ho contato 12 kg di burro');
    expect(await w.site(listMyProposals)).toEqual([]);
    await tg.say('Ho buttato 500 g di mandorle');
    const [waste] = await w.site(listMyProposals);
    expect(await w.site(() => confirmFromSite(waste.id, waste.revision))).toMatchObject({ outcome: 'applied' });
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(7.5);
    const { data } = await w.db.from('inventory_movements').select('notes').eq('organization_id', w.orgId)
      .eq('ingredient_product_id', w.ingredients.mandorle).eq('quantity_delta', -0.5).single().throwOnError();
    expect(data!.notes).toContain('Telegram');
    expect(data!.notes).not.toContain('WhatsApp');
  });

  it('preventivo da 120, acconto 40, saldo 80. Nessuna attività per pagamenti già eseguiti', async () => {
    const { w, tg, confirm } = await setup('incasso58');
    await confirm('Preventivo per Maria Rossi, 40 brioche per domani alle 17, totale 120 euro, acconto richiesto 40 euro, note: con fiocco blu');
    const quotes = await tg.say('Preventivi aperti');
    const accept = quotes.flatMap(m => m.buttons).find(b => b.text === 'Accetta preventivo')!;
    await tg.tap(tgVerb(await tg.tap(accept.callback_data), 'confirm'));
    await confirm('Registra acconto di 40 euro per Maria Rossi');
    const first = await tg.say('Saldo di Maria Rossi');
    expect(tgText(first)).toContain('80,00 €');
    await confirm('Registra saldo di Maria Rossi');
    expect(tgText(await tg.say('Saldo di Maria Rossi'))).toContain('da incassare 0,00 €');
    const work = await w.site(myWork);
    expect(work.questions.map(q => q.question).join(' ')).not.toMatch(/80,00|120,00|Maria Rossi/);
    expect(work.active).toBe((await w.site(myPulse)).length);
    const { data } = await w.db.from('whatsapp_proposals').select('summary').eq('organization_id', w.orgId)
      .eq('status', 'open').in('action_id', ['quotes.query', 'bookings.balance']).throwOnError();
    expect(data).toHaveLength(1);
    expect(data![0].summary).toContain('da incassare 0,00 €');
  });
});
