import { describe, expect, it } from 'vitest';
import { completeRecipeYield, getRecipeYield, listRecipes } from '@/modules/catalog/service';
import { TelegramTestChat, tgText, tgVerb } from './telegram-chat';
import { addMember, createWorld, linkTelegramChat, stockOf } from './world';

async function setup(tag: string) {
  const w = await createWorld(tag, { link: false });
  const chatId = 61_000_000 + Math.floor(Math.random() * 900_000);
  await linkTelegramChat(w, chatId);
  const tg = new TelegramTestChat(chatId, w.chat);
  const recipeId = w.recipes.crostata;
  const read = () => w.site(() => getRecipeYield(recipeId));
  const plan = async () => {
    const { data } = await w.db.from('production_plan_items').select('batch_count').eq('recipe_id', recipeId).throwOnError();
    return data;
  };
  return { w, tg, recipeId, read, plan };
}

describe('Resa della ricetta in Telegram e nel catalogo', () => {
  it('importa le porzioni e i pezzi dichiarati in una sola conferma. Una seconda ricetta resta senza resa', async () => {
    const { w, tg } = await setup('import61');
    const recipes = () => w.site(() => listRecipes());
    const source = ['Importa questa ricetta:', 'Frolla (10 porzioni)', 'Resa: 4 pezzi per dose', '500 g farina 00', '250 g burro'].join('\n');
    const preview = await tg.say(source);
    expect(tgText(preview)).toMatch(/10 porzioni[\s\S]*4 pezzi/iu);
    expect((await recipes()).some(r => r.name === 'Frolla')).toBe(false);
    const tap = tgVerb(preview, 'confirm');
    expect(tgText(await tg.tap(tap))).toContain('4 pezzi per dose');
    expect(tgText(await tg.tap(tap))).toContain('Già fatto');
    expect((await recipes()).filter(r => r.name === 'Frolla')).toMatchObject([
      { basePortions: 10, piecesPerBatch: 4, ingredientsCount: 2 },
    ]);
    const second = await tg.say(source.replace('Frolla', 'Sfoglia').replace('Resa: 4 pezzi per dose\n', ''));
    await tg.tap(tgVerb(second, 'confirm'));
    expect((await recipes()).find(r => r.name === 'Sfoglia')).toMatchObject({ basePortions: 10, piecesPerBatch: null });
  });

  it('salva la resa e riprende la quantità chiesta. Solo il secondo tap salva il piano', async () => {
    const { w, tg, read, plan } = await setup('piano61');
    expect(tgText(await tg.say('Per domani pianifica 5 crostate'))).toMatch(/pezzi per dose/iu);
    const preview = await tg.say('2 pezzi per dose');
    expect(tgText(preview)).toContain('2 pezzi per dose');
    expect((await read()).quantity).toBeNull();
    const tap = tgVerb(preview, 'confirm');
    const resumed = await tg.tap(tap);
    expect(tgText(resumed)).toMatch(/Resa salvata[\s\S]*3 dosi/iu);
    expect(await plan()).toEqual([]);
    expect(await read()).toMatchObject({ quantity: 2, basePortions: 8 });
    expect(tgText(await tg.tap(tap))).toContain('Già fatto');
    expect(await plan()).toEqual([]);
    await tg.tap(tgVerb(resumed, 'confirm'));
    expect(await plan()).toEqual([{ batch_count: 3 }]);
    expect(await stockOf(w, w.ingredients.farina)).toBe(50);
    expect(tgText(await tg.say('Quanti pezzi per dose di Crostata?'))).toMatch(/8 porzioni per dose[\s\S]*2 pezzi per dose/iu);
  });

  it('blocca la conferma superata e rifiuta anche un aggiornamento arrivato dopo la verifica', async () => {
    const { w, tg, read, recipeId } = await setup('cambiata61');
    const preview = await tg.say('Resa di Crostata 2 pezzi per dose');
    const { name, updatedAt } = await read();
    await w.db.from('recipes').update({ notes: 'Versione più recente' }).eq('id', recipeId).throwOnError();
    await expect(w.site(() => completeRecipeYield({ recipeId, name, updatedAt, piecesPerBatch: 2 }))).rejects.toThrow(/cambiata/iu);
    await tg.tap(tgVerb(preview, 'confirm'));
    expect((await read()).quantity).toBeNull();
    await w.db.from('recipes').update({ yield_quantity: 3 }).eq('id', recipeId).throwOnError();
    const exists = await tg.say('Imposta la resa di Crostata a 2 pezzi per dose');
    expect(tgText(exists)).toContain('già 3 pezzi');
    expect(() => tgVerb(exists, 'confirm')).toThrow();
    expect((await read()).quantity).toBe(3);
  });

  it('il viewer può leggere, il pasticcere può annullare o confermare. Ingredienti e porzioni restano invariati', async () => {
    const { w, read, recipeId } = await setup('ruoli61');
    for (const role of ['viewer', 'baker'] as const) {
      const member = await addMember(w, role, { link: false });
      const chatId = 62_000_000 + Math.floor(Math.random() * 900_000);
      await linkTelegramChat({ db: w.db, orgId: w.orgId, ownerId: member.userId }, chatId);
      const tg = new TelegramTestChat(chatId, member.chat);
      const command = 'Resa di Crostata 1 pezzo per dose';
      const preview = await tg.say(command);
      if (role === 'viewer') {
        expect(() => tgVerb(preview, 'confirm')).toThrow();
        const { name, updatedAt } = await read();
        await expect(member.site(() => completeRecipeYield({ recipeId, name, updatedAt, piecesPerBatch: 1 }))).rejects.toThrow();
      } else {
        await tg.tap(tgVerb(preview, 'cancel'));
        expect((await read()).quantity).toBeNull();
        await tg.tap(tgVerb(await tg.say(command), 'confirm'));
      }
    }
    expect((await w.site(() => listRecipes())).find(r => r.id === recipeId)).toMatchObject({
      piecesPerBatch: 1, ingredientsCount: 2, basePortions: 8,
    });
  });
});
