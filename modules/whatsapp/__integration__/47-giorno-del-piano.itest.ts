// Dal vivo, 11/12: «cosa manca per il piano di domani?» … «Facciamo 10 torte» finiva sul piano di OGGI, e «Io voglio
// fare il piano di domani non oggi» veniva scartata come negazione. Il giorno di cui si parla vale per la frase dopo;
// «domani, non oggi» sposta le righe dell'ultimo piano (proposto o salvato) con un riepilogo e un tocco.
import { beforeAll, describe, expect, it } from 'vitest';
import { body, buttonsOf, createWorld, verbId, type World } from './world';

let w: World;
beforeAll(async () => {
  w = await createWorld('giorno');
  const { error } = await w.db.from('recipes').update({ yield_quantity: null }).eq('id', w.recipes.cornetti);
  if (error) throw new Error(error.message);
});

const plans = async () => {
  const { data, error } = await w.db.from('production_plans').select('plan_date, status, production_plan_items(recipe_id, batch_count)').eq('organization_id', w.orgId);
  if (error) throw new Error(error.message);
  return data as { plan_date: string; status: string; production_plan_items: { recipe_id: string; batch_count: number }[] }[];
};
const cancelAll = async () => {
  await w.db.from('whatsapp_proposals').update({ status: 'cancelled' }).eq('organization_id', w.orgId).eq('status', 'open');
};

describe('il giorno del piano', () => {
  it('«cosa manca per il piano di domani?» poi «facciamo 2 dosi di crostata»: il piano è di domani', async () => {
    const none = await w.chat.say('cosa manca per il piano di domani?');
    expect(body(none)).toMatch(/non c'è ancora un piano/u);
    const plan = await w.chat.say('facciamo 2 dosi di crostata');
    console.info(`\n── senza giorno ──\n${body(plan)}\n──`);
    expect(body(plan)).toMatch(/Piano di domani/u);
  });

  it('«10 cornetti vuoti»: tra i pulsanti c\'è «10 dosi»', async () => {
    await cancelAll();
    const q = await w.chat.say('domani 10 cornetti vuoti');
    expect(buttonsOf(q).buttons.map((b) => b.title)).toContain('10 dosi');
  });

  it('piano salvato su oggi, poi «il piano è per dopodomani non oggi»: le righe si spostano, la bozza di oggi si annulla', async () => {
    await cancelAll();
    const plan = await w.chat.say('oggi 1 dose di brioche');
    expect(body(plan)).toMatch(/Piano di oggi/u);
    await w.chat.tap(verbId(plan, 'confirm'));
    const today = (await plans()).find((p) => p.status === 'draft' && p.production_plan_items.some((i) => i.recipe_id === w.recipes.brioche));
    expect(today).toBeTruthy();

    const fix = await w.chat.say('il piano è per dopodomani non oggi');
    console.info(`\n── correzione ──\n${body(fix)}\n──`);
    expect(body(fix)).toMatch(/^\*Sposto su /mu);
    expect(body(fix)).toMatch(/Brioche · 1 dose/u);
    expect(body(fix)).toMatch(/resta vuota: la annullo/u);
    const done = await w.chat.tap(verbId(fix, 'confirm'));
    console.info(`\n── spostato ──\n${body(done)}\n──`);
    expect(body(done)).toMatch(/Spostato su /u);
    const after = await plans();
    expect(after.find((p) => p.plan_date === today!.plan_date)?.status).toBe('cancelled');
    const moved = after.find((p) => p.status === 'draft' && p.plan_date > today!.plan_date && p.production_plan_items.some((i) => i.recipe_id === w.recipes.brioche));
    expect(moved?.production_plan_items.find((i) => i.recipe_id === w.recipes.brioche)?.batch_count).toBe(1);
  });

  it('riepilogo ancora aperto, «volevo dire domani»: lo stesso riepilogo su domani', async () => {
    await cancelAll();
    const plan = await w.chat.say('oggi 1 dose di crostata');
    expect(body(plan)).toMatch(/Piano di oggi/u);
    const fix = await w.chat.say('volevo dire domani');
    console.info(`\n── aperto ──\n${body(fix)}\n──`);
    expect(body(fix)).toMatch(/Piano di domani/u);
    expect(body(fix)).toMatch(/Crostata/u);
  });
});
