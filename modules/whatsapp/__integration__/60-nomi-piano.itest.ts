// Telegram simulato, dati sintetici e letture del piano attraverso i servizi dell'app.
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { addDays, businessToday } from '@/lib/business-calendar';
import * as catalog from '@/modules/catalog/service';
import { getPlanForDate } from '@/modules/production/service';
import { claudeDepsFromEnv } from '../claude';
import { sendWebMessage } from '../web';
import { TelegramTestChat, tgText, tgVerb } from './telegram-chat';
import { createWorld, linkTelegramChat, stockOf } from './world';

async function setup(tag: string) {
  const w = await createWorld(tag, { link: false });
  const { id } = await w.site(async () => {
    await catalog.deactivateRecipe(w.recipes.brioche);
    return catalog.createRecipe({ name: 'Pan Brioche', basePortions: 12,
      ingredients: [{ ingredientProductId: w.ingredients.farina, quantity: '0.8', unit: 'kg', sortOrder: 0 }] });
  });
  return { w, id };
}

describe('Telegram e sito · nome abbreviato nel piano', () => {
  it('propone la ricetta, distingue pezzi e dosi e salva solo dopo la conferma', async () => {
    const { w, id } = await setup('nomi60');
    const chatId = 60_000_000 + Math.floor(Math.random() * 900_000);
    await linkTelegramChat(w, chatId);
    const tg = new TelegramTestChat(chatId, w.chat);
    const create = vi.fn(async () => { throw new Error('Il chiarimento deve funzionare senza chiamare il modello'); });
    tg.claude = { ...claudeDepsFromEnv({} as NodeJS.ProcessEnv), textMode: 'haiku', create };
    const today = businessToday();
    const tomorrow = addDays(today, 1);
    const plan = (day: string) => w.site(() => getPlanForDate(day));
    const question = await tg.say('Per il piano di domani voglio fare 3 brioche');
    expect(tgText(question)).toContain('Intendi «Pan Brioche»');
    expect(tgText(question)).toContain('domani');
    const options = question.flatMap(m => m.buttons);
    expect(options.map(o => o.text)).toContain('3 pezzi');
    const doses = options.find(o => o.text === '3 dosi');
    if (!doses) throw new Error('Manca il pulsante «3 dosi»');
    expect(await plan(tomorrow)).toBeNull();
    const preview = await tg.tap(doses.callback_data);
    expect(tgText(preview)).toContain('Pan Brioche');
    expect(await plan(tomorrow)).toBeNull();
    await tg.tap(tgVerb(preview, 'confirm'));
    expect((await plan(tomorrow))?.items).toMatchObject([{ recipeId: id, batchCount: 3 }]);

    await tg.say('Per il piano di oggi voglio fare 3 brioche');
    const pieces = await tg.say('3 pezzi');
    expect(tgText(pieces)).toContain('Pan Brioche');
    expect(tgText(pieces)).toMatch(/dos[ei]/i);
    expect(await plan(today)).toBeNull();
    expect(await stockOf(w, w.ingredients.farina)).toBe(50);
    expect(create).not.toHaveBeenCalled();
  });

  it('dal pannello del sito mantiene il giorno della pagina fino alla conferma', async () => {
    const { w, id } = await setup('nomi60web');
    const deps = { claude: claudeDepsFromEnv({} as NodeJS.ProcessEnv), ratePerMinute: 100_000 };
    const tomorrow = addDays(businessToday(), 1);
    const result = await w.site(() => sendWebMessage({
      kind: 'text', clientId: randomUUID(), text: 'Facciamo 3 brioche', context: { page: 'domani', day: tomorrow },
    }, deps));
    if (!result.ok) throw new Error(result.message);
    const choice = result.thread.messages.flatMap(m => m.buttons ?? []).find(b => b.title === '3 dosi');
    if (!choice) throw new Error('Il sito non propone le 3 dosi');
    const tap = (buttonId: string) => w.site(() => sendWebMessage({ kind: 'button', clientId: randomUUID(), buttonId }, deps));
    const preview = await tap(choice.id);
    if (!preview.ok) throw new Error(preview.message);
    const confirm = preview.thread.messages.flatMap(m => m.buttons ?? []).find(b => b.id.endsWith(':confirm'));
    if (!confirm) throw new Error('Manca la conferma del piano');
    expect(await w.site(() => getPlanForDate(tomorrow))).toBeNull();
    await tap(confirm.id);
    expect((await w.site(() => getPlanForDate(tomorrow)))?.items).toMatchObject([{ recipeId: id, batchCount: 3 }]);
    expect(await w.site(() => getPlanForDate(businessToday()))).toBeNull();
  });
});
