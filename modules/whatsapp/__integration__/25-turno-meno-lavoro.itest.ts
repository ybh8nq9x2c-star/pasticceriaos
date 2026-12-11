// Punto 4 del turno: meno lavoro durante il turno. Motore, registro, servizi, RLS e trigger veri sullo stack
// Supabase locale; solo dati @example.test; nessuna chiamata AI (testo e conti col motore deterministico).
//
// 4A «Usa 360 brioche»: il suggerimento si applica con un tocco, anche in Telegram; ricalcola e non salva; il tocco
//    di prima è superato; il salvataggio resta il suo tocco. Tre pulsanti al massimo, 20 caratteri.
// 4B «Salva in bozza»: accanto, ciò che resta da coprire; la ricevuta dice l'effetto (piano in bozza, magazzino
//    fermo, nessun ordine) e porta al piano; preparare un ordine e inviarlo restano passi a parte.
// 4D «Ne sono uscite 54 invece di 60»: prodotto e dosi dal piano di oggi; più candidati → si chiede quale; prima del
//    tocco previsti, ottenuti e ritiri che cambiano; dopo, piano, banco e ritiri leggono la registrazione; nessuna
//    prenotazione toccata; il doppio tocco e il messaggio ripetuto non scaricano due volte.
import { beforeAll, describe, expect, it } from 'vitest';
import * as customers from '@/modules/customers/service';
import * as production from '@/modules/production/service';
import { TelegramTestChat, tgText } from './telegram-chat';
import { addMember, aiCalls, body, buttonsOf, count, createWorld, linkTelegramChat, stockOf, titleId, verbId, type Member, type World } from './world';

const rome = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(d);
const day = (n: number) => rome(new Date(Date.now() + n * 24 * 3600 * 1000));
const titles = (out: Parameters<typeof buttonsOf>[0]) => buttonsOf(out).buttons.map((b) => b.title);
const plansOn = async (world: World, date: string) => {
  const { data, error } = await world.db.from('production_plans').select('status, production_plan_items(recipe_id, batch_count, posted_batch_count)')
    .eq('organization_id', world.orgId).eq('plan_date', date).neq('status', 'cancelled');
  if (error) throw new Error(error.message);
  return (data ?? []) as { status: string; production_plan_items: { recipe_id: string; batch_count: number; posted_batch_count: number }[] }[];
};
const dosesOn = async (world: World, date: string, recipeId: string) =>
  (await plansOn(world, date)).flatMap((p) => p.production_plan_items).filter((i) => i.recipe_id === recipeId);
async function banco(world: World, recipeId: string): Promise<number> {
  const { data, error } = await world.db.from('finished_goods_levels').select('current_quantity').eq('organization_id', world.orgId).eq('recipe_id', recipeId).maybeSingle();
  if (error) throw new Error(error.message);
  return data ? Number((data as { current_quantity: number }).current_quantity) : 0;
}
const outputs = (world: World, recipeId: string) =>
  count(world, 'finished_goods_movements', (q) => q.eq('recipe_id', recipeId).eq('movement_type', 'production_output'));
const statuses = async (world: World) => {
  const { data, error } = await world.db.from('customer_orders').select('customer_name, status').eq('organization_id', world.orgId).order('customer_name');
  if (error) throw new Error(error.message);
  return data;
};
async function book(world: World, date: string, customerName: string, pickupTime: string, quantity: number, recipeId: string, status: 'pending' | 'confirmed') {
  const { id } = await world.site(() => customers.createCustomerOrder({ customerName, pickupDate: date, pickupTime, items: [{ recipeId, description: 'Brioche', quantity }] }));
  if (status !== 'pending') await world.site(() => customers.changeCustomerOrderStatus(id, { status }));
}

// ─────────────────────────────────────────────────────────────────────────────
describe('4A · «Usa 360 brioche»: un tocco ricalcola, il salvataggio resta a parte', () => {
  let w: World;
  const D = day(1);
  const ASK = 'Per domani riesco a fare 120 cornetti e 400 brioche?';
  beforeAll(async () => { w = await createWorld('turno-4a'); });

  it('piano coperto: nessun pulsante «Usa», si salva com\'è', async () => {
    const out = await w.chat.say('Per domani riesco a fare 40 brioche?');
    expect(titles(out)).toEqual(['Salva piano', 'Modifica quantità', 'Apri nell\'app']);
  });

  it('burro corto: primo pulsante il suggerimento, poi il conto e l\'app; nessun piano, nessuna scrittura', async () => {
    const calls = await aiCalls(w);
    const out = await w.chat.say(ASK);
    // 10 dosi di cornetti (3 kg di burro) + 20 di brioche (10 kg) contro 12 kg: manca 1 kg; con 18 dosi di brioche basta.
    expect(body(out)).toMatch(/burro/iu);
    expect(titles(out)).toEqual(['Usa 360 brioche', 'Vedi il calcolo', 'Apri nell\'app']);
    for (const t of titles(out)) expect(t.length).toBeLessThanOrEqual(20);
    expect(await plansOn(w, D)).toEqual([]);
    expect(await aiCalls(w)).toBe(calls);
  });

  it('il tocco applica e ricalcola (nuova versione, «Salva piano»); il tocco di prima è superato; salva una volta', async () => {
    const out = await w.chat.say(ASK);
    const fit = titleId(out, 'Usa 360 brioche');
    const after = await w.chat.tap(fit);
    expect(body(after)).toMatch(/360 brioche/u);
    expect(titles(after)).toEqual(['Salva piano', 'Modifica quantità', 'Apri nell\'app']);
    // Ricalcolato, non salvato.
    expect(await plansOn(w, D)).toEqual([]);
    expect(body(await w.chat.tap(fit))).toMatch(/Pulsante superato/u);
    const saved = await w.chat.tap(verbId(after, 'confirm'));
    expect(body(saved)).toMatch(/salvato in bozza/u);
    expect(body(saved)).not.toMatch(/Restano da coprire/u);
    expect(body(await w.chat.tap(verbId(after, 'confirm')))).toMatch(/Già fatto/u);
    expect((await dosesOn(w, D, w.recipes.cornetti)).map((i) => i.batch_count)).toEqual([10]);
    expect((await dosesOn(w, D, w.recipes.brioche)).map((i) => i.batch_count)).toEqual([18]);
  });

  it('Telegram: stessi tre pulsanti, stesso tocco che ricalcola', async () => {
    const t = await createWorld('turno-4a-tg', { link: false });
    const chatId = 7_000_000 + Math.floor(Math.random() * 1_000_000);
    await linkTelegramChat(t, chatId);
    const tg = new TelegramTestChat(chatId, t.chat);
    const out = await tg.say(ASK);
    const buttons = out.flatMap((m) => m.buttons);
    expect(buttons.map((b) => b.text)).toEqual(['Usa 360 brioche', 'Vedi il calcolo', 'Apri nell\'app']);
    const after = await tg.tap(buttons[0].callback_data);
    expect(tgText(after)).toMatch(/360 brioche/u);
    expect(after.flatMap((m) => m.buttons).map((b) => b.text)).toContain('Salva piano');
    expect(await plansOn(t, D)).toEqual([]);
  });

});

// ─────────────────────────────────────────────────────────────────────────────
describe('4B · «Salva in bozza»: ciò che resta da coprire, l\'effetto detto, l\'ordine a parte', () => {
  let w: World;
  const D = day(2);
  beforeAll(async () => { w = await createWorld('turno-4b'); });

  it('«Vedi il calcolo» finisce con ciò che resta; «Salva in bozza» salva, il magazzino non si muove, nessun ordine', async () => {
    const burro = await stockOf(w, w.ingredients.burro);
    const orders = await count(w, 'purchase_orders');
    const out = await w.chat.say('Per dopodomani riesco a fare 120 cornetti e 400 brioche?');
    const calc = await w.chat.tap(titleId(out, 'Vedi il calcolo'));
    const lines = body(calc).split('\n').filter(Boolean);
    expect(lines.find((l) => /^Restano da coprire/u.test(l))).toBe('Restano da coprire 1 kg di burro.');
    expect(titles(calc)).toContain('Salva in bozza');
    const saved = await w.chat.tap(verbId(calc, 'confirm'));
    expect(body(saved)).toMatch(/salvato in bozza/u);
    expect(body(saved)).toMatch(/Mancano ancora 1 kg di burro\./u);
    // Subito sotto, l'ordine dei mancanti da inviare con un tocco: finché non si tocca, nessun ordine.
    expect(body(saved)).toMatch(/Mancano 1 ingrediente[\s\S]*burro 1 kg/u);
    expect(body(saved)).toMatch(/Apri il piano/u);
    expect((await dosesOn(w, D, w.recipes.brioche)).map((i) => i.batch_count)).toEqual([20]);
    expect(await stockOf(w, w.ingredients.burro)).toBe(burro);
    expect(await count(w, 'purchase_orders')).toBe(orders);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('4D · «Ne sono uscite 54 invece di 60»: la sfornata del piano di oggi', () => {
  let w: World;
  let viewer: Member;
  const T = day(0);
  beforeAll(async () => {
    w = await createWorld('turno-4d');
    viewer = await addMember(w, 'viewer');
    // Entro le 9: 30 + 24 + 12 + 6 (da confermare) = 72 brioche. Piano di oggi: brioche 3 dosi da 20 = 60 e cornetti
    // 5 dosi da 12 = 60: «invece di 60» vale per entrambi.
    await book(w, T, 'Bar Centrale', '07:30', 30, w.recipes.brioche, 'confirmed');
    await book(w, T, 'Hotel Roma', '08:00', 24, w.recipes.brioche, 'confirmed');
    await book(w, T, 'Sig.ra Bianchi', '08:30', 12, w.recipes.brioche, 'confirmed');
    await book(w, T, 'Sig. Verdi', '09:00', 6, w.recipes.brioche, 'pending');
    await w.site(() => production.createPlan({ planDate: T, items: [{ recipeId: w.recipes.brioche, batchCount: 3 }, { recipeId: w.recipes.cornetti, batchCount: 5 }] }));
  });

  it('due prodotti danno 60: si chiede quale, senza scrivere nulla', async () => {
    const out = await w.chat.say('Ne sono uscite 54 invece di 60');
    expect(body(out)).toMatch(/Ne sono uscite 54 invece di 60: di quale prodotto del piano di oggi\? Brioche, 3 dosi da 20 · Cornetti vuoti, 5 dosi da 12\./u);
    expect(titles(out)).toEqual(['Brioche', 'Cornetti vuoti']);
    expect(await outputs(w, w.recipes.brioche)).toBe(0);
  });

  it('scelto Brioche: previsti, ottenuti e ritiri prima del tocco; dopo, piano, banco e ritiri; nessuna prenotazione toccata', async () => {
    const farina = await stockOf(w, w.ingredients.farina);
    const before = await statuses(w);
    const asked = await w.chat.say('Ne sono uscite 54 invece di 60');
    const preview = await w.chat.tap(titleId(asked, 'Brioche'));
    const said = body(preview);
    expect(said).toMatch(/Sfornata di oggi: Brioche, 3 dosi del piano/u);
    expect(said).toMatch(/Brioche · 3 dosi · ottenuti 54 su 60 previsti: a banco carico 54/u);
    expect(said).toMatch(/Il piano di oggi prevede 3 dosi di Brioche: queste le conto fra quelle, non in più\./u);
    expect(said).toMatch(/Ritiri di oggi, [^:]+: 72 brioche prenotate; con 54 ne mancano 18 dai ritiri delle 08:30 in poi\./u);
    expect(said).toMatch(/Le prenotazioni restano come sono: i 18 pezzi che mancano li assegni tu, nessun cliente viene tolto da solo\./u);
    // Prima del tocco: niente scritto.
    expect(await stockOf(w, w.ingredients.farina)).toBe(farina);
    expect(await banco(w, w.recipes.brioche)).toBe(0);

    const confirm = verbId(preview, 'confirm');
    const done = await w.chat.tap(confirm);
    expect(body(done)).toMatch(/Produzione registrata/u);
    expect(body(done)).toMatch(/Piano di oggi, Oggi e Banco leggono questa registrazione: nessuna prenotazione è cambiata\./u);
    expect(await banco(w, w.recipes.brioche)).toBe(54);
    expect(await stockOf(w, w.ingredients.farina)).toBe(farina! - 3);
    expect((await dosesOn(w, T, w.recipes.brioche))[0]).toMatchObject({ batch_count: 3, posted_batch_count: 3 });
    expect(await statuses(w)).toEqual(before);
    // I ritiri (Oggi e Banco leggono lo stesso conteggio): 54 prodotti, 18 da assegnare.
    const coverage = await w.site(() => production.getPickupCoverage({ date: T, until: null, recipeIds: [w.recipes.brioche] }));
    expect(coverage.products[0]).toMatchObject({ produced: 54, missing: 18 });

    // Doppio tocco: stesso esito, nessun secondo scarico.
    expect(body(await w.chat.tap(confirm))).toMatch(/Già fatto/u);
    expect(await banco(w, w.recipes.brioche)).toBe(54);
    expect(await outputs(w, w.recipes.brioche)).toBe(1);
    expect(await stockOf(w, w.ingredients.farina)).toBe(farina! - 3);
  });

  it('il messaggio ripetuto non registra di nuovo le brioche: resta solo l\'altro candidato, da confermare', async () => {
    const out = await w.chat.say('Ne sono uscite 54 invece di 60');
    expect(body(out)).toMatch(/Sfornata di oggi: Cornetti vuoti, 5 dosi del piano/u);
    expect(body(out)).not.toMatch(/Brioche ·/u);
    expect(body(await w.chat.tap(verbId(out, 'cancel')))).toMatch(/Va bene, non faccio nulla/u);
    expect(await outputs(w, w.recipes.brioche)).toBe(1);
    expect(await outputs(w, w.recipes.cornetti)).toBe(0);
  });

  it('previsto che nessuna dose dà: si dice cosa resta da registrare; chi consulta non registra', async () => {
    const out = await w.chat.say('Ne sono uscite 50 invece di 70');
    expect(body(out)).toMatch(/nel piano di oggi non trovo dosi da registrare che diano 70 pezzi\. Restano da registrare: Cornetti vuoti 5 dosi \(60 cornetti vuoti\)/u);
    expect(() => verbId(out, 'confirm')).toThrow();
    const seen = await viewer.chat.say('Ne sono uscite 54 invece di 60');
    expect(() => verbId(seen, 'confirm')).toThrow();
    expect(await outputs(w, w.recipes.cornetti)).toBe(0);
  });

  it('tutte le dosi registrate: nessuna seconda registrazione', async () => {
    const out = await w.chat.say('Ne sono uscite 60');
    expect(body(out)).toMatch(/Sfornata di oggi: Cornetti vuoti, 5 dosi del piano/u);
    expect(body(out)).toMatch(/Nessun ritiro di cornetti vuoti prenotato per oggi: i 60 pezzi vanno tutti a banco\./u);
    expect(body(await w.chat.tap(verbId(out, 'confirm')))).toMatch(/Produzione registrata/u);
    expect(await banco(w, w.recipes.cornetti)).toBe(60);
    const again = await w.chat.say('Ne sono uscite 54 invece di 60');
    expect(body(again)).toMatch(/le dosi del piano di oggi risultano già tutte registrate, quindi non le registro una seconda volta/u);
    expect(await outputs(w, w.recipes.brioche)).toBe(1);
    expect(await outputs(w, w.recipes.cornetti)).toBe(1);
  });
});
