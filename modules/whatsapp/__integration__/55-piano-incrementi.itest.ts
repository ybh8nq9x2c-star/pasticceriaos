import { describe, expect, it } from 'vitest';
import { addDays, businessToday } from '@/lib/business-calendar';
import * as production from '@/modules/production/service';
import { confirmFromSite } from '../site';
import { TelegramTestChat, tgText, tgVerb } from './telegram-chat';
import { createWorld, linkTelegramChat, stockOf } from './world';

async function setup() {
  const w = await createWorld('incremento-piano', { link: false });
  const chatId = 16_000_000 + Math.floor(Math.random() * 1_000_000);
  await linkTelegramChat(w, chatId);
  const tg = new TelegramTestChat(chatId, w.chat);
  const planDate = addDays(businessToday(), 1);
  const items = (batchCount: number) => [
    { recipeId: w.recipes.brioche, batchCount, sortOrder: 0 },
    { recipeId: w.recipes.cornetti, batchCount: 4, notes: 'Per il banco', sortOrder: 1 },
  ];
  const plan = await w.site(() => production.createPlan({ planDate, items: items(3) }));
  const read = async () => (await w.site(() => production.getPlan(plan.id))).items;
  return { w, tg, plan, items, read };
}

describe('Aggiunte alla bozza del sito da Telegram', () => {
  it('il riepilogo non scrive e la conferma dal sito seguita dal tap aggiunge una sola dose', async () => {
    const { w, tg, items, read } = await setup();
    const proposal = await tg.say('Aggiungi 20 brioche al piano di domani');
    expect(tgText(proposal)).toContain('3 dosi + 1 dose = 4 dosi');
    expect(await read()).toMatchObject(items(3));
    const { data } = await w.db.from('whatsapp_proposals').select('id, revision')
      .eq('organization_id', w.orgId).eq('status', 'open').eq('action_id', 'production.plan_set').single();
    expect(data).toBeTruthy();
    expect(await w.site(() => confirmFromSite(data!.id, data!.revision))).toMatchObject({ outcome: 'applied' });
    expect(tgText(await tg.tap(tgVerb(proposal, 'confirm')))).toContain('Già fatto');
    expect(await read()).toMatchObject(items(4));
    expect(await stockOf(w, w.ingredients.farina)).toBe(50);
  });

  it('se cambia la base chiede di confermare di nuovo sul piano aggiornato', async () => {
    const { w, tg, plan, items, read } = await setup();
    const proposal = await tg.say('Per domani fai una dose in più di brioche');
    expect(tgText(proposal)).toContain('3 dosi + 1 dose = 4 dosi');
    await w.site(() => production.updatePlan(plan.id, { items: items(5) }));
    const revised = await tg.tap(tgVerb(proposal, 'confirm'));
    expect(tgText(revised)).toContain('5 dosi + 1 dose = 6 dosi');
    expect(await read()).toMatchObject(items(5));
    expect(tgText(await tg.tap(tgVerb(revised, 'confirm')))).toContain('Piano aggiornato');
    expect(await read()).toMatchObject(items(6));
    expect(await stockOf(w, w.ingredients.farina)).toBe(50);
  });
});
