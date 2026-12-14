// Solo identità sintetiche e stack locale. La ricetta di prova usa 1 kg di farina e 0,5 kg di burro per 20 pezzi.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { businessToday, addDays } from '@/lib/business-calendar';
import { createClient } from '@/lib/supabase/server';
import { usageFor } from '@/modules/production/actual-usage';
import * as production from '@/modules/production/service';
import { getProductionUsage } from '@/modules/production/usage-period-service';
import { TelegramTestChat, tgText, tgVerb } from './telegram-chat';
import { confirmFromSite } from '../site';
import { count, createWorld, linkTelegramChat, stockOf } from './world';

describe('Dosi e pezzi della stessa sfornata', () => {
  it.each(['Telegram', 'sito'])('blocca la conferma da %s di una vecchia correzione senza unità', async channel => {
    const w = await createWorld('vecchia-correzione', { link: false });
    const chatId = 15_000_000 + Math.floor(Math.random() * 1_000_000);
    await linkTelegramChat(w, chatId);
    const tg = new TelegramTestChat(chatId, w.chat);
    const proposal = await tg.say('Ho sfornato 52 dosi di brioche, ottenuti 54 pezzi');
    const { data: row } = await w.db.from('whatsapp_proposals').select('id, revision, payload')
      .eq('organization_id', w.orgId).eq('status', 'open').eq('action_id', 'production.quick_produce').single();
    expect(row).toBeTruthy();
    // Riproduce l'anteprima precedente alla correzione, con l'impronta delle 52 dosi.
    const stored = row!.payload as { draft: { payload: { items: { correctedFrom: number }[] } } };
    stored.draft.payload.items[0].correctedFrom = 3;
    const { error } = await w.db.from('whatsapp_proposals').update({ payload: stored }).eq('id', row!.id);
    expect(error).toBeNull();
    if (channel === 'Telegram') {
      expect(tgText(await tg.tap(tgVerb(proposal, 'confirm')))).toContain('non distingue dosi e pezzi');
    } else {
      expect(await w.site(() => confirmFromSite(row!.id, row!.revision))).toMatchObject({
        outcome: 'closed', message: expect.stringContaining('non distingue dosi e pezzi'),
      });
    }
    expect(await stockOf(w, w.ingredients.farina)).toBe(50);
    expect(await stockOf(w, w.ingredients.burro)).toBe(12);
  });

  it.each([
    ['Ne sono uscite 70 invece di 60', '3 dosi', 3],
    ['Ho sfornato 70 brioche', '3,5', 3.5],
  ] as const)('Telegram conserva i 70 pezzi di «%s» in attesa delle dosi', async (text, reply, doses) => {
    const w = await createWorld('tg-dosi', { link: false });
    const chatId = 12_000_000 + Math.floor(Math.random() * 1_000_000);
    await linkTelegramChat(w, chatId);
    const tg = new TelegramTestChat(chatId, w.chat);
    const recipeId = w.recipes.brioche;
    const plan = await w.site(() => production.createPlan({ planDate: businessToday(), items: [{ recipeId, batchCount: 3 }] }));
    const asked = await tg.say(text);
    expect(tgText(asked)).toContain('Quante dosi hai impastato?');
    expect(asked.flatMap(m => m.buttons).map(b => b.text)).toEqual(['3 dosi', '3,5 dosi']);
    expect(() => tgVerb(asked, 'confirm')).toThrow();
    const proposal = reply === '3,5' ? await tg.say(reply) : await tg.tap(asked.flatMap(m => m.buttons)[0].callback_data);
    expect(tgText(proposal)).toContain('70');
    expect(tgText(proposal)).toContain(String(doses).replace('.', ',') + ' dosi');
    expect(await stockOf(w, w.ingredients.farina)).toBe(50);
    const confirm = tgVerb(proposal, 'confirm');
    expect(tgText(await tg.tap(confirm))).toContain('Produzione registrata');
    expect(tgText(await tg.tap(confirm))).toContain('Già fatto');
    expect(await stockOf(w, w.ingredients.farina)).toBe(50 - doses);
    expect(await stockOf(w, w.ingredients.burro)).toBe(12 - doses * 0.5);
    expect((await w.site(() => production.getPlan(plan.id))).items[0]).toMatchObject({ batchCount: doses, postedBatchCount: doses });
    const history = await w.site(() => getProductionUsage({ plan_id: plan.id }));
    expect(history.history?.rows).toMatchObject([{ batches: doses }]);
    const { data } = await w.db.from('finished_goods_levels').select('current_quantity').eq('organization_id', w.orgId).eq('recipe_id', recipeId);
    expect(data).toEqual([{ current_quantity: 70 }]);
  });

  it('il passaggio dalla chat all’app conserva la chiave anche se cambia una pesata', async () => {
    const w = await createWorld('tg-pesata', { link: false });
    const chatId = 13_000_000 + Math.floor(Math.random() * 1_000_000);
    await linkTelegramChat(w, chatId);
    const tg = new TelegramTestChat(chatId, w.chat);
    const proposal = await tg.say('Ho fatto tre dosi e mezza di brioche, ne sono uscite 70');
    expect(tgText(proposal)).toContain('Farina 00 3,5 kg');
    const address = tgText(proposal).match(/https?:\/\/[^\s]+\/production\?registra=1[^\s]+/u);
    expect(address).not.toBeNull();
    const params = new URL(address![0]).searchParams;
    expect(params.get('recipe')).toBe(w.recipes.brioche);
    expect(params.get('dosi')).toBe('3.5');
    expect(params.get('ottenuti')).toBe('70');
    const snapshot = await w.site(() => production.getUsageRecipe(w.recipes.brioche));
    const { usage } = usageFor({ ...snapshot!, total: 3.5 }, { entries: { [w.ingredients.farina]: { amount: '3,4' } } });
    const command = { recipeId: params.get('recipe'), batchCount: params.get('dosi'),
      actualOutput: params.get('ottenuti'), requestKey: params.get('invio'), usage };
    await w.site(() => production.quickProduce(command));
    await tg.tap(tgVerb(proposal, 'confirm'));
    expect(await stockOf(w, w.ingredients.farina)).toBe(46.6);
    expect(await count(w, 'production_usage_history')).toBe(1);
  });

  it('mantiene una pesata esatta e completa solo la mezza dose residua', async () => {
    const w = await createWorld('web-dosi');
    const recipeId = w.recipes.brioche;
    const plan = await w.site(() => production.createPlan({ planDate: businessToday(), items: [{ recipeId, batchCount: 4 }] }));
    const snapshot = await w.site(() => production.getUsageRecipe(recipeId));
    const { usage } = usageFor({ ...snapshot!, total: 3.5 }, { entries: { [w.ingredients.farina]: { amount: '3,4' } } });
    const command = { recipeId, batchCount: '3,5', actualOutput: 70, usage, requestKey: randomUUID() };
    await w.site(() => production.quickProduce(command));
    await w.site(() => production.quickProduce(command));
    expect(await stockOf(w, w.ingredients.farina)).toBe(46.6);
    expect(await stockOf(w, w.ingredients.burro)).toBe(10.25);
    const preview = await w.site(() => production.getPlanPreflight(plan.id));
    expect(preview.totals.pieces).toBe(10);
    const remaining = usageFor(preview.versions![0]).usage;
    expect(remaining.batches).toBe(0.5);
    await w.site(() => production.completePlan(plan.id, { usage: [remaining], requestKey: randomUUID() }));
    expect(await stockOf(w, w.ingredients.farina)).toBe(46.1);
    expect(await stockOf(w, w.ingredients.burro)).toBe(10);
  });

  it('la data futura protegge anche le chiamate dirette alle RPC', async () => {
    const w = await createWorld('domani');
    const recipeId = w.recipes.brioche;
    const planDate = addDays(businessToday(), 1);
    const plan = await w.site(() => production.createPlan({ planDate, items: [{ recipeId, batchCount: 0.5 }] }));
    await expect(w.site(() => production.completePlan(plan.id))).rejects.toThrow(/dal giorno del piano/);
    await w.site(async () => {
      const db = await createClient();
      const closure = await db.rpc('complete_production_plan', { p_plan_id: plan.id, p_request_key: randomUUID() });
      expect(closure.error?.code).toBe('P0042');
      const quick = await db.rpc('quick_produce', { p_recipe_id: recipeId, p_plan_date: planDate, p_batch_count: 0.5, p_request_key: randomUUID() });
      expect(quick.error?.code).toBe('P0042');
    });
    expect(await count(w, 'production_usage_history')).toBe(0);
    expect(await stockOf(w, w.ingredients.farina)).toBe(50);
  });
});
