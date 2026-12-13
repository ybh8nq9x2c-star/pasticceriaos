// Con «whatsapp 50-laboratorio» si esercita la route Telegram contro l'API locale.
// Con CHANNEL_UNDER_TEST=web la stessa conversazione passa da sendWebMessage.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRecipe } from '@/modules/catalog/service';
import {
  getDeclaration, getRecipeReview, listLotLabels, saveDeclaration, saveRecipeReview,
} from '@/modules/production/allergen-service';
import { configurePreparation, listPreparations } from '@/modules/production/preparation-service';
import { quickProduce } from '@/modules/production/service';
import { fakeTelegram } from './telegram-fake';
import { addMember, assertLocalStack, body, count, createWorld, stockOf, WEB_UNDER_TEST, type World } from './world';

const tg = fakeTelegram('730000050:sintetico-laboratorio', 'sintetico_segreto_webhook_laboratorio_0123456789', 'BakeryOsLaboratorioBot');
const produced = 'ho preparato 2 dosi di crema pasticcera, ottenuti 8 kg';

beforeAll(async () => {
  assertLocalStack();
  if (!WEB_UNDER_TEST) await tg.start();
});

afterAll(async () => {
  if (!WEB_UNDER_TEST) await tg.stop();
});

async function conversation({ site, chat }: Pick<World, 'site' | 'chat'>) {
  const id = tg.newChat();
  if (!WEB_UNDER_TEST) await tg.link(site, id);
  function response(text: string, buttons: { id: string; title: string }[]) {
    return {
      text,
      confirm: buttons.find(b => b.id.endsWith(':confirm'))?.id,
      fix: buttons.find(b => b.id.endsWith(':fix'))?.id,
      allergens: buttons.find(b => b.title === 'Allergeni del lotto')?.id,
    };
  }
  async function send(input: string, tap = false) {
    if (WEB_UNDER_TEST) {
      const out = await (tap ? chat.tap(input) : chat.say(input));
      return response(body(out), out.flatMap(m => m.type === 'buttons' ? m.buttons : []));
    }
    const { status, replies, text } = await tg.post(tap ? tg.callbackUpdate(id, input) : tg.textUpdate(id, input));
    expect(status).toBe(200);
    expect(replies.every(r => r.chatId === id)).toBe(true);
    return response(text, replies.flatMap(m => m.buttons.map(b => ({ id: b.callback_data, title: b.text }))));
  }
  return { say: (text: string) => send(text), tap: (button: string) => send(button, true) };
}

async function laboratory() {
  const w = await createWorld('laboratorio', { link: false });
  // Il magazzino di prova ha 10 litri di latte di Bianchi Latticini. La resa prevista è di 5 kg per dose.
  const milk = w.ingredients.latte;
  const declare = (traces: string[]) => w.site(async () => {
    const sheet = await getDeclaration(milk);
    await saveDeclaration({
      id: milk, revision: sheet!.revision, reviewed: 'on', composition: 'Latte intero pastorizzato',
      source: 'Scheda Bianchi Latticini', contains: ['milk'], traces,
    });
  });
  const review = (id: string) => w.site(async () => {
    const sheet = await getRecipeReview(id);
    await saveRecipeReview({ id, revision: sheet!.revision, reviewed: 'on', expiryDays: '2', traces: [] });
  });
  await declare(['hazelnut']);
  const cream = await w.site(() => createRecipe({
    name: 'Crema pasticcera', basePortions: 5,
    ingredients: [{ ingredientProductId: milk, quantity: '3', unit: 'l', sortOrder: 0 }],
  }));
  const configure = (yieldPerBatch: number) => w.site(() => configurePreparation({
    recipeId: cream.id, unit: 'kg', yieldPerBatch, expiryDays: 2,
  }));
  await configure(5);
  await review(cream.id);
  return { w, cream, declare, review, configure };
}

function checkMilkAndTraces(text: string) {
  expect(text).toMatch(/contiene[^\n]*latte/iu);
  expect(text).toMatch(/tracce[^\n]*nocciole/iu);
}

describe(WEB_UNDER_TEST ? 'Laboratorio nel sito' : 'Laboratorio su Telegram', () => {
  it('il laboratorio conferma due volte e carica 8 kg una volta sola. La scheda del lotto segue la crema fino al prodotto finito', async () => {
    const { w, declare, review } = await laboratory();
    const baker = await addMember(w, 'baker', { link: false });
    const chat = await conversation(baker);
    expect((await chat.say('quali semilavorati ho?')).text).toContain('Crema pasticcera');
    checkMilkAndTraces((await chat.say('che allergeni ha il latte intero?')).text);
    checkMilkAndTraces((await chat.say('che allergeni ha la crema pasticcera?')).text);

    const summary = await chat.say(produced);
    expect(summary.text).toContain('Crema pasticcera');
    expect(summary.text).toMatch(/2 dosi/iu);
    expect(summary.text).toMatch(/8 kg/iu);
    expect(summary.confirm, summary.text).toBeTruthy();
    await chat.say('ok');
    expect(await stockOf(w, w.ingredients.latte)).toBe(10);
    expect(await count(w, 'preparation_runs')).toBe(0);
    const receipt = await chat.tap(summary.confirm!);
    await chat.tap(summary.confirm!);

    const [base] = await w.site(listPreparations);
    expect(base.available, receipt.text).toBe(8);
    expect(base.lot_number).toMatch(/^SL-/u);
    expect(receipt.text).toContain(base.lot_number!);
    checkMilkAndTraces(receipt.text);
    expect(await count(w, 'preparation_runs')).toBe(1);
    expect(await count(w, 'preparation_runs', q => q.eq('created_by', baker.userId))).toBe(1);
    expect(await count(w, 'finished_goods_movements')).toBe(0);
    expect(await stockOf(w, w.ingredients.latte)).toBe(4);
    const stock = await chat.say('quanta crema pasticcera ho?');
    expect(stock.text).toContain('8 kg');
    expect(stock.text).toContain(base.lot_number!);
    expect(stock.allergens, stock.text).toBeTruthy();
    const sheet = await chat.tap(stock.allergens!);
    checkMilkAndTraces(sheet.text);
    expect(sheet.text).toContain(base.lot_number!);
    expect(sheet.confirm).toBeUndefined();
    const follow = await chat.say('e le tracce di nocciole?');
    checkMilkAndTraces(follow.text);
    expect(follow.text).toContain(base.lot_number!);

    // La nuova scheda del latte vale per le prossime preparazioni. Il lotto già in frigo conserva le tracce.
    await declare([]);
    const current = await chat.say('che allergeni ha la crema pasticcera?');
    expect(current.text).toMatch(/contiene[^\n]*latte/iu);
    expect(current.text).not.toMatch(/nocciole/iu);
    checkMilkAndTraces((await chat.say('allergeni lotto ' + base.lot_number)).text);
    const print = await chat.say('stampa etichetta lotto ' + base.lot_number);
    expect(print.text).toContain('/production?lotto=' + base.lot_number + '#etichette');
    expect(print.confirm).toBeUndefined();

    const roll = await w.site(() => createRecipe({
      name: 'Cornetto alla crema', basePortions: 50,
      ingredients: [{ ingredientProductId: base.product_id, quantity: '2', unit: 'kg', sortOrder: 0 }],
    }));
    await review(roll.id);
    await w.site(() => quickProduce({ recipeId: roll.id, batchCount: 1 }));
    const [finished] = await w.site(() => listLotLabels([roll.id]));
    expect(finished.lot).toMatch(/^L-/u);
    checkMilkAndTraces((await chat.say('allergeni lotto ' + finished.lot)).text);
    expect((await w.site(listPreparations))[0].available).toBe(6);
    expect(await stockOf(w, w.ingredients.latte)).toBe(4);

    const other = await createWorld('altro-lab', { emptyCatalog: true, link: false });
    const otherChat = await conversation(other);
    const unknown = await otherChat.say('allergeni lotto ' + finished.lot);
    expect(unknown.text).toMatch(/non trov|nessun lotto|non risulta|non disponibile/iu);
    expect(unknown.text).not.toMatch(/cornetto|latte|nocciole|production\?lotto=/iu);
    const wrong = await chat.say('allergeni della brioche lotto ' + finished.lot);
    expect(wrong.text).toContain('Non trovo un lotto');
    const again = await chat.say('stampa l’etichetta');
    expect(again.text).toContain('Non trovo un lotto');
    expect(again.text).not.toContain('Nocciole');
  });

  it('chiede le dosi mancanti e richiede una nuova conferma se cambia la resa', async () => {
    const { w, configure } = await laboratory();
    const chat = await conversation(w);
    const question = await chat.say('ho preparato 8 kg di crema pasticcera');
    expect(question.text).toMatch(/dosi/iu);
    expect(question.confirm).toBeUndefined();
    const summary = await chat.say('2 dosi');
    expect(summary.text).toContain('8 kg');
    expect(summary.confirm, summary.text).toBeTruthy();
    await configure(6);
    const revised = await chat.tap(summary.confirm!);
    expect(revised.text).toMatch(/cambiat/iu);
    expect(revised.confirm).toBeTruthy();
    expect(revised.confirm).not.toBe(summary.confirm);
    expect(await count(w, 'preparation_runs')).toBe(0);
    expect(await stockOf(w, w.ingredients.latte)).toBe(10);
  });

  it('chi ha accesso in sola lettura può consultare gli allergeni senza registrare la produzione', async () => {
    const { w } = await laboratory();
    const viewer = await addMember(w, 'viewer', { link: false });
    const chat = await conversation(viewer);
    checkMilkAndTraces((await chat.say('che allergeni ha la crema pasticcera?')).text);
    const noLoad = await chat.say('registra un semilavorato');
    expect(noLoad.text).toMatch(/sola lettura/iu);
    const denied = await chat.say(produced);
    expect(denied.text).toMatch(/sola lettura/iu);
    expect(denied.confirm).toBeUndefined();
    expect(await count(w, 'whatsapp_proposals', q => q.eq('kind', 'write'))).toBe(0);
    expect(await count(w, 'preparation_runs')).toBe(0);
    expect(await stockOf(w, w.ingredients.latte)).toBe(10);
  });

  it('la correzione della resa mantiene le dosi e disattiva la conferma precedente', async () => {
    const { w } = await laboratory();
    const chat = await conversation(w);
    const before = await chat.say(produced);
    expect(before.fix).toBeTruthy();
    expect((await chat.tap(before.fix!)).text).toContain('dosi');
    const changed = await chat.say('7500 g');
    expect(changed.text).toContain('7,5 kg');
    expect(changed.text).toContain('2 dosi');
    expect(changed.confirm).toBeTruthy();
    await chat.tap(before.confirm!);
    expect(await count(w, 'preparation_runs')).toBe(0);
    const saved = await chat.tap(changed.confirm!);
    expect(saved.text).toContain('7,5 kg');
    checkMilkAndTraces((await chat.say('E le tracce?')).text);
    expect((await w.site(listPreparations))[0].available).toBe(7.5);
    expect(await stockOf(w, w.ingredients.latte)).toBe(4);
  });

  it('la stampa resta bloccata quando manca la verifica, anche se la ricetta viene completata in seguito', async () => {
    const { w, review } = await laboratory();
    const { id } = await w.site(() => createRecipe({
      name: 'Budino', basePortions: 5,
      ingredients: [{ ingredientProductId: w.ingredients.latte, quantity: '1', unit: 'l', sortOrder: 0 }],
    }));
    await w.site(() => quickProduce({ recipeId: id, batchCount: 1 }));
    const [incomplete] = await w.site(() => listLotLabels([id]));
    await review(id);
    const chat = await conversation(w);
    checkMilkAndTraces((await chat.say('che allergeni ha il budino?')).text);
    const print = await chat.say('stampa etichetta lotto ' + incomplete.lot);
    expect(print.text).toContain(incomplete.lot);
    expect(print.text).toMatch(/incomplet|da verificare|mancant|bloccat|sospesa/iu);
    expect(print.text).not.toContain('/production?lotto=');
    expect(print.confirm).toBeUndefined();
  });
});
