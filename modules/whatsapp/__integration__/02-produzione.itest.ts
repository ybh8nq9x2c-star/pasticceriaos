// Produzione: stesso comando in quattro forme, digressioni, ambiguità, letture
// incomplete, conversioni dimostrabili, doppio tap, proposta superata dal sito.
import { beforeAll, describe, expect, it } from 'vitest';
import * as production from '@/modules/production/service';
import { body, buttonsOf, count, createWorld, stockOf, titleId, verbId, type World } from './world';

let w: World;
beforeAll(async () => { w = await createWorld('prod'); });

const tomorrow = () => {
  const d = new Date(Date.now() + 24 * 3600 * 1000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(d);
};
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());

async function lastDraft(world: World) {
  const { data } = await world.db.from('whatsapp_proposals').select('action_id, payload').eq('organization_id', world.orgId).eq('kind', 'write').order('created_at', { ascending: false }).limit(1).single();
  const payload = (data!.payload as { draft: { actionId: string; payload: { planDate?: string; items?: { recipeId: string; batchCount: number }[] } } }).draft;
  return { actionId: payload.actionId, planDate: payload.payload.planDate, items: (payload.payload.items ?? []).map((i) => [i.recipeId, i.batchCount]) };
}
const plansFor = async (world: World, date: string) => {
  const { data } = await world.db.from('production_plans').select('id, status, production_plan_items(recipe_id, batch_count)').eq('organization_id', world.orgId).eq('plan_date', date);
  return (data ?? []) as { id: string; status: string; production_plan_items: { recipe_id: string; batch_count: number }[] }[];
};

describe('lo stesso comando scritto bene, con refusi, dettato e fotografato', () => {
  const expected = () => ({ actionId: 'production.plan_set', planDate: tomorrow(), items: [[w.recipes.brioche, 2], [w.recipes.cornetti, 2]] });

  it('scritto bene: 0 letture MiMo', async () => {
    const out = await w.chat.say('domani 40 brioche e 2 infornate di cornetti vuoti');
    expect(body(out)).toMatch(/40 pezzi richiesti · 2 infornate da 20 · 40 pezzi previsti/);
    expect(await lastDraft(w)).toEqual(expected());
    expect(w.chat.mimoCalls).toBe(0);
    await w.chat.tap(verbId(out, 'cancel'));
  });

  it('con refusi: stessa proposta, 0 letture MiMo', async () => {
    const out = await w.chat.say('domni 40 brioch e 2 infornte di corneti vuoti');
    expect(await lastDraft(w)).toEqual(expected());
    expect(w.chat.mimoCalls).toBe(0);
    await w.chat.tap(verbId(out, 'cancel'));
  });

  it('dettato: stessa proposta, 1 lettura MiMo', async () => {
    const out = await w.chat.voice({ text: 'domani quaranta brioche e due infornate di cornetti vuoti' });
    expect(body(out)).toMatch(/Ho sentito: «domani quaranta brioche/);
    expect(await lastDraft(w)).toEqual(expected());
    expect(w.chat.mimoCalls).toBe(1);
    await w.chat.tap(verbId(out, 'cancel'));
  });

  it('fotografato: stessa proposta, 1 lettura MiMo; conferma → piano visibile nel sito', async () => {
    const out = await w.chat.photo({ text: 'Piano di domani\nBrioche 40\nCornetti vuoti 2 infornate' });
    expect(await lastDraft(w)).toEqual(expected());
    expect(w.chat.mimoCalls).toBe(2);
    const done = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(done)).toMatch(/Piano creato/);
    // Effetto visibile nel sito: il servizio che alimenta la pagina Produzione.
    const plans = await w.site(() => production.listPlans());
    const plan = plans.find((p) => p.planDate === tomorrow());
    expect(plan?.status).toBe('draft');
    const detail = await w.site(() => production.getPlan(plan!.id));
    expect(detail.items.map((i) => [i.recipeId, i.batchCount]).sort()).toEqual(expected().items.sort());
    expect(w.chat.mimoCalls).toBe(2);
  });

  it('doppio tap sulla conferma: un solo piano, ricevuta originale', async () => {
    const before = (await plansFor(w, tomorrow())).length;
    expect(before).toBe(1);
    const { data } = await w.db.from('whatsapp_proposals').select('id, revision').eq('organization_id', w.orgId).eq('status', 'applied').order('created_at', { ascending: false }).limit(1).single();
    const again = await w.chat.tap(`p:${data!.id}:${data!.revision}:confirm`);
    expect(body(again)).toMatch(/Già fatto, non lo ripeto/);
    expect(body(again)).toMatch(/Piano creato/);
    expect((await plansFor(w, tomorrow())).length).toBe(1);
  });
});

describe('digressioni e frasi che non sono comandi', () => {
  it('«Oggi 40 brioche. Ieri ne abbiamo fatte 60. Ah, prendi il latte tornando.» → solo le 40 di oggi', async () => {
    const out = await w.chat.say('Oggi 40 brioche. Ieri ne abbiamo fatte 60. Ah, prendi il latte tornando.');
    const draft = await lastDraft(w);
    expect(draft).toEqual({ actionId: 'production.plan_set', planDate: today(), items: [[w.recipes.brioche, 2]] });
    expect(body(out)).toMatch(/Non ho registrato/);
    expect(body(out)).toMatch(/passato/);
    expect(body(out)).toMatch(/promemoria/);
    expect(await count(w, 'whatsapp_proposals', (q) => q.eq('status', 'open'))).toBe(1);
    await w.chat.tap(verbId(out, 'cancel'));
    expect(await plansFor(w, today())).toHaveLength(0);
  });

  it('«Se sabato piove forse faremo 20 crostate» → nessuna proposta', async () => {
    const out = await w.chat.say('Se sabato piove forse faremo 20 crostate');
    expect(body(out)).toMatch(/ipotesi/);
    expect(out.every((m) => m.type === 'text')).toBe(true);
    expect(await count(w, 'whatsapp_proposals', (q) => q.eq('status', 'open'))).toBe(0);
  });
});

describe('richieste ambigue e letture incomplete', () => {
  it('«40 brioche» senza verbo né giorno: si sceglie fra le due letture possibili', async () => {
    const out = await w.chat.say('40 brioche');
    const choice = buttonsOf(out);
    expect(choice.buttons.length).toBeGreaterThanOrEqual(2);
    expect(choice.buttons.every((b) => b.id.includes(':choice:'))).toBe(true);
    const picked = await w.chat.tap(choice.buttons[0].id);
    expect(buttonsOf(picked).buttons.some((b) => b.id.endsWith(':confirm'))).toBe(true);
    // Il pulsante della scelta già usata non vale più.
    expect(body(await w.chat.tap(choice.buttons[1].id))).toMatch(/superato|non è valido/);
    await w.chat.tap(verbId(picked, 'cancel'));
  });

  it('vocale «due [inaudibile] di brioche»: chiede pezzi o infornate; la risposta scritta costa 0 letture', async () => {
    const calls = w.chat.mimoCalls;
    const out = await w.chat.voice({ text: 'dopodomani due [inaudibile] di brioche', issues: [{ where: 'dopo «due»', kind: 'inaudibile' }] });
    expect(body(out)).toMatch(/Intendevi 2 pezzi o 2 infornate/i);
    expect(w.chat.mimoCalls).toBe(calls + 1);
    const answered = await w.chat.say('infornate');
    expect(await lastDraft(w)).toMatchObject({ actionId: 'production.plan_set', items: [[w.recipes.brioche, 2]] });
    expect(w.chat.mimoCalls).toBe(calls + 1);
    await w.chat.tap(verbId(answered, 'cancel'));
  });

  it('conversione solo dimostrabile: 30 cornetti → 3 infornate da 12 = 36 pezzi', async () => {
    const out = await w.chat.say('dopodomani 30 cornetti vuoti');
    expect(body(out)).toMatch(/30 pezzi richiesti · 3 infornate da 12 · 36 pezzi previsti/);
    await w.chat.tap(verbId(out, 'cancel'));
  });

  it('senza pezzi per infornata dichiarati non converte: chiede le infornate', async () => {
    const out = await w.chat.say('dopodomani 20 crostate');
    expect(body(out)).toMatch(/infornate/i);
    expect(out.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.id.endsWith(':confirm')))).toBe(false);
    const answered = await w.chat.say('3 infornate');
    expect(await lastDraft(w)).toMatchObject({ actionId: 'production.plan_set', items: [[w.recipes.crostata, 3]] });
    await w.chat.tap(verbId(answered, 'cancel'));
  });

  it('autocorrezione a voce: «15 brioche, anzi 40» vale 40', async () => {
    const out = await w.chat.voice({ text: 'dopodomani 15 brioche, anzi 40' });
    expect(await lastDraft(w)).toMatchObject({ items: [[w.recipes.brioche, 2]] });
    expect(body(out)).toMatch(/40/);
    await w.chat.tap(verbId(out, 'cancel'));
  });
});

describe('foglio fotografato e didascalia', () => {
  const sheet = { text: 'Brioche 20' };

  it('foto tagliata: nessuna proposta finché il titolare non decide; la nuova foto costa 1 lettura e chiude la domanda', async () => {
    const calls = w.chat.mimoCalls;
    const writes = await count(w, 'whatsapp_proposals', (q) => q.eq('kind', 'write'));
    const cut = await w.chat.photo({ text: 'Piano\nBrioche 40\nCornetti', issues: [{ where: 'bordo inferiore', kind: 'fonte_tagliata' }] }, 'piano di dopodomani');
    // Dice dove la lettura ha visto il taglio e cosa ha letto: si capisce se è il foglio o ciò che gli sta attorno.
    expect(body(cut)).toMatch(/La foto sembra tagliata\. Punto segnalato: bordo inferiore\./);
    expect(body(cut)).toMatch(/Nella foto leggo: «Piano/);
    expect(buttonsOf(cut).buttons.map((b) => b.title)).toEqual(['Usa ciò che leggo', 'Rimando la foto']);
    expect(await count(w, 'whatsapp_proposals', (q) => q.eq('kind', 'write'))).toBe(writes);
    expect(w.chat.mimoCalls).toBe(calls + 1);
    const full = await w.chat.photo({ text: 'Piano\nBrioche 40\nCornetti vuoti 24' }, 'piano di dopodomani');
    expect(w.chat.mimoCalls).toBe(calls + 2);
    expect(await lastDraft(w)).toMatchObject({ actionId: 'production.plan_set', items: [[w.recipes.brioche, 2], [w.recipes.cornetti, 2]] });
    // La domanda sulla foto vecchia non vale più: il suo pulsante non fa partire una seconda lettura del piano.
    expect(body(await w.chat.tap(titleId(cut, 'Usa')))).toMatch(/riepilogo superato/);
    expect(await count(w, 'whatsapp_proposals', (q) => q.eq('kind', 'write'))).toBe(writes + 1);
    await w.chat.tap(verbId(full, 'cancel'));
  });

  it('foto tagliata, «Usa ciò che leggo»: la proposta nasce dalla lettura già fatta, con l\'avviso nel riepilogo', async () => {
    const calls = w.chat.mimoCalls;
    // Un taglio che non si sa collocare (un bordo del foglio) può nascondere righe: decide il titolare.
    const cut = await w.chat.photo({ text: 'Piano\nBrioche 40', issues: [{ where: 'bordo destro del foglio', kind: 'fonte_tagliata' }] }, 'piano di dopodomani');
    expect(cut.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.id.endsWith(':confirm')))).toBe(false);
    const used = await w.chat.tap(titleId(cut, 'Usa'));
    expect(w.chat.mimoCalls).toBe(calls + 1);
    expect(body(used)).toMatch(/La lettura segnalava un possibile taglio \(bordo destro del foglio\): uso ciò che si legge perché me l'hai chiesto tu\. Controlla che non manchino righe\./);
    // La didascalia della foto vale ancora: è il piano di dopodomani, e resta una proposta da confermare.
    expect(await lastDraft(w)).toMatchObject({ actionId: 'production.plan_set', items: [[w.recipes.brioche, 2]] });
    expect(body(used)).toMatch(/40 pezzi richiesti/);
    // Secondo tap sulla stessa scelta: nessuna seconda proposta.
    expect(body(await w.chat.tap(titleId(cut, 'Usa')))).toMatch(/riepilogo superato/);
    await w.chat.tap(verbId(used, 'cancel'));
  });

  it('taglio segnalato su ciò che sta ATTORNO al foglio: nessuna domanda, la proposta nasce subito', async () => {
    // Nuovo criterio (3 dicembre 2026): lo sfondo non può nascondere righe del foglio. Prima anche questo
    // avviso fermava tutto con «Usa ciò che leggo».
    const calls = w.chat.mimoCalls;
    for (const issue of [
      { where: 'sfondo: tastiera in alto', kind: 'fonte_tagliata' as const },
      { where: 'oggetti accanto al foglio', kind: 'fonte_tagliata' as const, zone: 'fuori_dal_documento' as const },
    ]) {
      const out = await w.chat.photo({ text: 'Piano\nBrioche 40', issues: [issue] }, 'piano di dopodomani');
      expect(body(out)).not.toMatch(/sembra tagliata|Usa ciò che leggo|possibile taglio/);
      expect(await lastDraft(w)).toMatchObject({ actionId: 'production.plan_set', items: [[w.recipes.brioche, 2]] });
      expect(body(out)).toMatch(/40 pezzi richiesti/);
      await w.chat.tap(verbId(out, 'cancel'));
    }
    expect(w.chat.mimoCalls).toBe(calls + 2);
    // Lo stesso avviso che nomina anche le righe del foglio resta una domanda.
    const cut = await w.chat.photo({ text: 'Piano\nBrioche 40', issues: [{ where: 'sfondo e ultime righe del foglio', kind: 'fonte_tagliata' }] }, 'piano di dopodomani');
    expect(buttonsOf(cut).buttons.map((b) => b.title)).toEqual(['Usa ciò che leggo', 'Rimando la foto']);
    await w.chat.tap(titleId(cut, 'Rimando'));
  });

  it('foto tagliata, «la rimando» scritto: aspetta la nuova foto senza proporre nulla', async () => {
    const writes = await count(w, 'whatsapp_proposals', (q) => q.eq('kind', 'write'));
    await w.chat.photo({ text: 'Piano\nBrioche 40', issues: [{ where: 'bordo destro', kind: 'fonte_tagliata' }] }, 'piano di dopodomani');
    const out = await w.chat.say('la rimando');
    expect(body(out)).toMatch(/aspetto la nuova foto/);
    expect(await count(w, 'whatsapp_proposals', (q) => q.eq('kind', 'write'))).toBe(writes);
    expect(await count(w, 'whatsapp_proposals', (q) => q.eq('status', 'open'))).toBe(0);
  });

  it('foglio «20» + «correggi le brioche da 20 a 40» = 40', async () => {
    const out = await w.chat.photo(sheet, 'piano di dopodomani, correggi le brioche da 20 a 40');
    const draft = await lastDraft(w);
    expect(draft.items).toEqual([[w.recipes.brioche, 2]]);
    expect(draft.planDate).not.toBe(today());
    expect(body(out)).toMatch(/40 pezzi richiesti/);
    expect(body(out)).toMatch(/Il foglio diceva altro/);
    await w.chat.tap(verbId(out, 'cancel'));
  });

  it('foglio «20» + solo «40» = conflitto: si chiede quale usare', async () => {
    const out = await w.chat.photo(sheet, '40');
    expect(body(out)).toMatch(/Sul foglio leggo «Brioche 20», nel messaggio hai scritto 40/);
    expect(buttonsOf(out).buttons.map((b) => b.title)).toEqual(['20 dal foglio', '40 dal messaggio']);
    expect(await count(w, 'whatsapp_proposals', (q) => q.eq('status', 'open').eq('kind', 'write'))).toBe(0);
    const picked = await w.chat.tap(titleId(out, '40 dal messaggio'));
    expect(body(picked)).toMatch(/40/);
    expect(body(picked)).not.toMatch(/\b20 brioche/i);
    // «Brioche 40» senza giorno né verbo resta una scelta fra due letture: la lascio cadere.
    await w.db.from('whatsapp_proposals').update({ status: 'cancelled' }).eq('organization_id', w.orgId).eq('status', 'open');
  });
});

describe('proposta vecchia e modifiche più recenti dal sito', () => {
  it('se il piano cambia dal sito dopo il riepilogo, la versione vecchia non si applica', async () => {
    const [plan] = await plansFor(w, tomorrow());
    const out = await w.chat.say('domani 60 brioche');
    expect(body(out)).toMatch(/c'è già una bozza/);
    // Nel frattempo un collaboratore cambia il piano dal sito.
    await w.site(() => production.updatePlan(plan.id, { items: [{ recipeId: w.recipes.crostata, batchCount: 5 }] }));
    const stale = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(stale)).toMatch(/qualcosa è cambiato[\s\S]*non ho applicato la versione vecchia/);
    const [after] = await plansFor(w, tomorrow());
    expect(after.production_plan_items.map((i) => [i.recipe_id, i.batch_count])).toEqual([[w.recipes.crostata, 5]]);
    // Il vecchio pulsante è superato; il nuovo riepilogo parte dallo stato corrente.
    expect(body(await w.chat.tap(verbId(out, 'confirm')))).toMatch(/superato/);
    const applied = await w.chat.tap(verbId(stale, 'confirm'));
    expect(body(applied)).toMatch(/Piano aggiornato|aggiornato/i);
    const [final] = await plansFor(w, tomorrow());
    expect(final.production_plan_items.map((i) => [i.recipe_id, i.batch_count]).sort()).toEqual([[w.recipes.brioche, 3], [w.recipes.crostata, 5]].sort());
  });

  it('una proposta scaduta non si applica', async () => {
    const out = await w.chat.say('dopodomani 40 brioche');
    await w.db.from('whatsapp_proposals').update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq('organization_id', w.orgId).eq('status', 'open');
    expect(body(await w.chat.tap(verbId(out, 'confirm')))).toMatch(/scaduta/);
  });
});

describe('produzione già fatta', () => {
  it('«Ho appena sfornato 24 cornetti vuoti» → scarico degli ingredienti una volta sola', async () => {
    const farina = (await stockOf(w, w.ingredients.farina))!;
    const out = await w.chat.say('Ho appena sfornato 24 cornetti vuoti');
    expect(body(out)).toMatch(/già sfornata/);
    expect(await stockOf(w, w.ingredients.farina)).toBe(farina);
    const confirm = verbId(out, 'confirm');
    // Due tap arrivati insieme (wamid diversi): uno solo prende in carico la proposta.
    const from = w.chat.outbox.length;
    await Promise.all([w.chat.tap(confirm), w.chat.tap(confirm)]);
    const texts = w.chat.outbox.slice(from).map((m) => m.body);
    expect(texts.filter((t) => /Produzione registrata/.test(t))).toHaveLength(1);
    expect(texts.filter((t) => /Sto già eseguendo|Già fatto/.test(t))).toHaveLength(1);
    expect(await stockOf(w, w.ingredients.farina)).toBeCloseTo(farina - 1.2, 5);
  });

  it('applicare la settimana tipo esistente è ammesso, cambiarla no', async () => {
    const out = await w.chat.say('applica la settimana tipo');
    expect(body(out)).toMatch(/settimana tipo/i);
    expect(body(await w.chat.say('cambia la settimana tipo: lunedì 80 brioche'))).toMatch(/Da WhatsApp non si possono modificare le impostazioni/);
  });
});
