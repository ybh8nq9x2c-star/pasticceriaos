import { describe, expect, it } from 'vitest';
import { listRecipes } from '@/modules/catalog/service';
import { TelegramTestChat, tgText, tgVerb } from './telegram-chat';
import { body, count, createWorld, linkTelegramChat, verbId, WebChat } from './world';

async function scene() {
  const w = await createWorld('ricettaguidata81', { link: false });
  const chatId = 81_000_000 + Math.floor(Math.random() * 900_000);
  await linkTelegramChat(w, chatId);
  const tg = new TelegramTestChat(chatId, w.chat);
  const web = new WebChat(w.ownerId, w.site);
  const recipes = () => w.site(() => listRecipes());
  return { w, tg, web, recipes };
}

describe('La ricetta da Telegram e dal sito', () => {
  it('parte dalla frase reale, riprende dopo il cambio di argomento e scrive una sola volta su conferma', async () => {
    const { w, tg, recipes } = await scene();
    const before = await recipes();
    const stock = await count(w, 'inventory_movements');
    const start = await tg.say('Inserisci ricetta');
    expect(tgText(start)).toMatch(/come si chiama.*foto/iu);
    expect(start.flatMap(m => m.buttons)).toHaveLength(0);
    expect(tgText(await tg.say('Frolla al burro'))).toMatch(/ingredienti.*Frolla al burro/iu);
    const read = await tg.say('Quanto burro ho?');
    expect(tgText(read)).toMatch(/Burro: 12 kg[\s\S]*in sospeso la ricetta/iu);
    const resume = read.flatMap(m => m.buttons).find(b => b.text === 'Riprendi')!;
    expect(tgText(await tg.tap(resume.callback_data))).toMatch(/ingredienti.*Frolla al burro/iu);
    const missing = await tg.say('500 g farina 00, burro');
    expect(tgText(missing)).toMatch(/dose di «burro»/iu);
    expect(tgText(await tg.say('250 g'))).toMatch(/porzioni/u);
    expect(tgText(await tg.say('4 pezzi per dose'))).toMatch(/porzioni/u);
    const preview = await tg.say('10 porzioni');
    expect(tgText(preview)).toMatch(/Frolla al burro[\s\S]*10 porzioni[\s\S]*4 pezzi[\s\S]*500 g[\s\S]*250 g/iu);
    await tg.say('confermo');
    expect(await recipes()).toHaveLength(before.length);
    const save = tgVerb(preview, 'confirm');
    expect(tgText(await tg.tap(save))).toMatch(/importata/iu);
    expect(tgText(await tg.tap(save))).toMatch(/già fatto/iu);
    expect((await recipes()).filter(r => r.name === 'Frolla al burro')).toMatchObject([
      { basePortions: 10, piecesPerBatch: 4, ingredientsCount: 2 },
    ]);
    expect(await count(w, 'inventory_movements')).toBe(stock);
  });

  it('accetta una foto senza didascalia dopo la richiesta e non lascia una seconda domanda aperta', async () => {
    const { w, tg, recipes } = await scene();
    await tg.say('Ti mando una ricetta');
    const media = w.chat.photoMessage({ text: 'Sablée (8 porzioni)\n500 g farina 00\n[illeggibile] g burro', issues: [{ kind: 'illeggibile', where: 'burro' }] }, null).media!;
    const out = await tg.deliver(tg.message({ photo: [{ file_id: media.id, width: 900, height: 900, file_size: 750 }] }));
    expect(tgText(out)).toMatch(/burro/iu);
    const preview = await tg.say('180 g');
    expect(tgText(preview)).toMatch(/Sablée[\s\S]*180 g/iu);
    await tg.tap(tgVerb(preview, 'cancel'));
    expect((await recipes()).some(r => r.name === 'Sablée')).toBe(false);
    expect(await count(w, 'whatsapp_proposals', q => q.eq('status', 'open'))).toBe(0);
  });

  it('dal pannello web il nome resta associato agli ingredienti e la correzione invalida la vecchia conferma', async () => {
    const { web, recipes } = await scene();
    const before = await recipes();
    expect(body(await web.say('Nuova ricetta'))).toMatch(/come si chiama/iu);
    await web.say('Frolla del giorno per 8 porzioni');
    const preview = await web.say('500 g farina 00\n200 g burro');
    const stale = verbId(preview, 'confirm');
    await web.tap(verbId(preview, 'fix'));
    const updated = await web.say('250 g burro');
    expect(body(updated)).toMatch(/Frolla del giorno[\s\S]*8 porzioni[\s\S]*250 g/iu);
    await web.tap(stale);
    expect(await recipes()).toHaveLength(before.length);
    await web.tap(verbId(updated, 'confirm'));
    expect((await recipes()).filter(r => r.name === 'Frolla del giorno')).toMatchObject([{ basePortions: 8, ingredientsCount: 2 }]);
  });

  it('annulla solo la ricetta, anche con una proposta di magazzino aperta', async () => {
    const { tg, recipes } = await scene();
    const before = await recipes();
    const countPreview = await tg.say('ho contato 8 kg di mandorle');
    await tg.say('Inserisci una nuova ricetta');
    await tg.say('Frolla classica');
    expect(tgText(await tg.say('Annulla ricetta'))).toMatch(/non faccio nulla/iu);
    expect(tgText(await tg.say('riprendi ricetta'))).toMatch(/non ci sono ricette/iu);
    expect(tgText(await tg.tap(tgVerb(countPreview, 'cancel')))).toMatch(/non faccio nulla/iu);
    expect(await recipes()).toHaveLength(before.length);
  });
});
