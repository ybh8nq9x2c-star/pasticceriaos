// Punto 5 del turno: «Riesco a consegnare per le 7:30?». Una famiglia alla volta (brioche, cornetti, crostate) e
// una risorsa condivisa (il forno). Motore, registro, servizi, RLS e migration 099 veri sullo stack Supabase locale;
// solo dati @example.test; nessuna chiamata AI (testo e conti col motore deterministico). Conversazioni in Telegram.
//
// Casi: fattibile dal piano di domani; conflitto con un'occupazione del forno già pianificata; più infornate e più
// giri di forno; durata mancante chiesta, valida solo per la simulazione e salvata per i lavori futuri solo col suo
// gesto (anteprima, conferma); preparazione che deve iniziare il giorno prima del ritiro; orario non più
// raggiungibile con la prima alternativa calcolabile; chi consulta soltanto non vede «Salva per il futuro».
// La simulazione non scrive nulla: occupazioni del forno, piani e prenotazioni restano quelli che erano.
// I bersagli sono relativi all'ora vera e i conti in Europe/Rome; i casi «non più raggiungibile» fissano l'orologio
// del canale su due ore del giorno vero: stesso giorno e oltre la mezzanotte.
import { beforeAll, describe, expect, it } from 'vitest';
import * as customers from '@/modules/customers/service';
import * as production from '@/modules/production/service';
import { romeClock, romeDay, romeInstant } from '@/modules/production/oven-schedule';
import { TelegramTestChat, tgText, tgVerb, type TelegramSent } from './telegram-chat';
import { addMember, aiCalls, count, createWorld, linkTelegramChat, type Member, type World } from './world';

const DAY = 86_400_000;
const MIN = 60_000;
const day = (n: number) => romeDay(new Date(Date.now() + n * DAY));
const labels = (out: TelegramSent[]) => out.flatMap((m) => m.buttons).map((b) => b.text);
const tapLabel = (chat: TelegramTestChat, out: TelegramSent[], label: string) => {
  const found = out.flatMap((m) => m.buttons).find((b) => b.text === label);
  if (!found) throw new Error(`Nessun pulsante «${label}» in: ${tgText(out)}`);
  return chat.tap(found.callback_data);
};

type ProfileValues = { pieces_per_load: number | null; prep_minutes: number | null; rest_minutes: number | null; bake_minutes: number | null };

let w: World;
let tg: TelegramTestChat;
let ovenId: string;
let viewer: Member;
let viewerTg: TelegramTestChat;
const D1 = day(1);

async function setProfile(recipeId: string, values: ProfileValues): Promise<void> {
  const { error } = await w.db.from('recipe_oven_profiles').upsert({ recipe_id: recipeId, organization_id: w.orgId, resource_id: ovenId, ...values });
  if (error) throw new Error(`profilo del forno: ${error.message}`);
}
async function profileOf(recipeId: string): Promise<ProfileValues | null> {
  const { data, error } = await w.db.from('recipe_oven_profiles').select('pieces_per_load, prep_minutes, rest_minutes, bake_minutes').eq('recipe_id', recipeId).maybeSingle();
  if (error) throw new Error(error.message);
  return data as ProfileValues | null;
}
async function occupy(start: Date, end: Date, label: string): Promise<string> {
  const { data, error } = await w.db.from('resource_occupations').insert({
    organization_id: w.orgId, resource_id: ovenId, starts_at: start.toISOString(), ends_at: end.toISOString(), label,
  }).select('id').single();
  if (error) throw new Error(`occupazione: ${error.message}`);
  return (data as { id: string }).id;
}
/** Ciò che una simulazione non deve mai toccare: forni, occupazioni, piani, prenotazioni (con il loro stato). */
async function untouched() {
  const { data: orders, error } = await w.db.from('customer_orders').select('customer_name, status, pickup_date, pickup_time').eq('organization_id', w.orgId).order('customer_name');
  if (error) throw new Error(error.message);
  const { data: items, error: itemsError } = await w.db.from('production_plan_items').select('recipe_id, batch_count, production_plans!inner(plan_date, status, organization_id)')
    .eq('production_plans.organization_id', w.orgId);
  if (itemsError) throw new Error(itemsError.message);
  return {
    ovens: await count(w, 'production_resources'),
    occupations: await count(w, 'resource_occupations'),
    orders,
    items: (items ?? []).map((i) => JSON.stringify(i)).sort(),
  };
}

beforeAll(async () => {
  w = await createWorld('forno-730', { link: false });
  const chatId = 8_000_000 + Math.floor(Math.random() * 1_000_000);
  await linkTelegramChat(w, chatId);
  tg = new TelegramTestChat(chatId, w.chat);
  viewer = await addMember(w, 'viewer', { link: false });
  const viewerChat = chatId + 1;
  await linkTelegramChat({ db: w.db, orgId: w.orgId, ownerId: viewer.userId }, viewerChat);
  viewerTg = new TelegramTestChat(viewerChat, w.chat);

  // Il laboratorio: un forno che cuoce 2 infornate insieme; le brioche con tutti i tempi dichiarati.
  const { data, error } = await w.db.from('production_resources').insert({ organization_id: w.orgId, kind: 'oven', name: 'Forno', capacity_loads: 2 }).select('id').single();
  if (error) throw new Error(`forno: ${error.message}`);
  ovenId = (data as { id: string }).id;
  await setProfile(w.recipes.brioche, { pieces_per_load: 20, prep_minutes: 45, rest_minutes: 120, bake_minutes: 18 });
  // Domani: 3 dosi di brioche nel piano (60 pezzi) e un ritiro alle 7:30 ancora da confermare.
  await w.site(() => production.createPlan({ planDate: D1, items: [{ recipeId: w.recipes.brioche, batchCount: 3 }] }));
  await w.site(() => customers.createCustomerOrder({ customerName: 'Bar Centrale', pickupDate: D1, pickupTime: '07:30', items: [{ recipeId: w.recipes.brioche, description: 'Brioche', quantity: 30 }] }));
});

// ─────────────────────────────────────────────────────────────────────────────
describe('5 · «Riesco a consegnare per le 7:30?» — forno e tempi a ritroso dal ritiro', () => {
  it('fattibile dal piano: 60 brioche, 3 infornate in 2 giri, avvio entro le 4:09; ingredienti e orario su righe distinte', async () => {
    const before = await untouched();
    const calls = await aiCalls(w);
    const out = await tg.say('Riesco a consegnare le brioche di domani per le 7:30?');
    const text = tgText(out);
    expect(text).toMatch(/^Brioche per le 7:30 di domani, [^:]+: 60 pezzi, dal piano di domani, [^(]+\(3 dosi\)\./u);
    expect(text).toMatch(/\nIngredienti: [^\n]+\n/u);
    expect(text).toContain('Orario: sì, se inizi la preparazione entro le 4:09 di domani');
    expect(text).not.toContain('il giorno prima del ritiro');
    expect(text).toContain('• 3 infornate da 20 pezzi; il forno ne cuoce 2 insieme: 2 giri di forno da 18 min, 6:54–7:12 e 7:12–7:30.');
    expect(text).toContain('• A ritroso: cottura dalle 6:54, riposo o lievitazione 2 h dalle 4:54, preparazione 45 min dalle 4:09.');
    expect(text).not.toContain('Forno già occupato');
    expect(text).toContain('Per il forno conto tutto il tempo di preparazione, anche se hai già dei semilavorati pronti.');
    expect(text).toContain('È una simulazione: non prenoto il forno e non prometto la consegna al cliente.');
    expect(labels(out)).not.toContain('Salva per il futuro');
    expect(await untouched()).toEqual(before);
    expect(await aiCalls(w)).toBe(calls);
  });

  it('conflitto: il forno è già occupato dalle 6:30 alle 7:15 → infornate prima, avvio anticipato di 1 h', async () => {
    const pane = await occupy(romeInstant(D1, '06:30'), romeInstant(D1, '07:15'), 'Pane');
    const before = await untouched();
    const out = await tg.say('Riesco a consegnare le brioche di domani per le 7:30?');
    const text = tgText(out);
    expect(text).toContain('Orario: sì, se inizi la preparazione entro le 3:09 di domani');
    expect(text).toContain('2 giri di forno da 18 min, 5:54–6:12 e 6:12–6:30.');
    expect(text).toContain('• Forno già occupato dalle 6:30 alle 7:15 (Pane).');
    expect(text).toContain("• Le infornate finiscono alle 6:30, prima dell'occupazione: l'avvio anticipa di 1 h.");
    // Non prenota: l'occupazione resta l'unica, nessuna nuova.
    expect(await untouched()).toEqual(before);
    const { error } = await w.db.from('resource_occupations').delete().eq('id', pane);
    if (error) throw new Error(error.message);
  });

  it('più infornate: 130 brioche → 7 infornate (l\'ultima da 10), 4 giri dalle 6:18, avvio entro le 3:33', async () => {
    const out = await tg.say('Riesco a consegnare 130 brioche domani per le 7:30?');
    const text = tgText(out);
    expect(text).toMatch(/^Brioche per le 7:30 di domani, [^:]+: 130 pezzi, come mi hai scritto\./u);
    expect(text).toContain("• 7 infornate da 20 pezzi, l'ultima da 10; il forno ne cuoce 2 insieme: 4 giri di forno da 18 min, dalle 6:18 alle 7:30.");
    expect(text).toContain('Orario: sì, se inizi la preparazione entro le 3:33 di domani');
  });

  it('durata mancante: la chiede, la usa solo per la simulazione; il giorno prima del ritiro; salvarla è un gesto a parte', async () => {
    await setProfile(w.recipes.cornetti, { pieces_per_load: 12, prep_minutes: 60, rest_minutes: null, bake_minutes: 20 });
    const before = await untouched();
    const ASK = 'Riesco a consegnare 40 cornetti dopodomani per le 6:00?';

    const asked = await tg.say(ASK);
    const question = tgText(asked);
    expect(question).toContain('Per rispondere mi manca un dato: ');
    expect(question).toContain('Quanto dura il riposo o la lievitazione di cornetti vuoti prima di infornare?');
    expect(question).toContain('Vale solo per questa simulazione: dopo ti chiedo se salvarlo per i prossimi lavori.');

    const answered = await tg.say('10 ore');
    const text = tgText(answered);
    expect(text).toMatch(/^Cornetti vuoti per le 6:00 [^:]+: 40 pezzi, come mi hai scritto\./u);
    expect(text).toContain('Orario: sì, se inizi la preparazione entro le 18:20 di domani');
    expect(text).toContain(': il giorno prima del ritiro.');
    expect(text).toContain("• 4 infornate da 12 pezzi, l'ultima da 4; il forno ne cuoce 2 insieme: 2 giri di forno da 20 min, 5:20–5:40 e 5:40–6:00.");
    expect(text).toMatch(/• A ritroso: cottura dalle 5:20, riposo o lievitazione 10 h dalle 19:20 di domani, [^,]+, preparazione 1 h dalle 18:20 di domani/u);
    expect(text).toContain('• Detto ora, solo per questa simulazione: riposo o lievitazione 10 h.');
    expect(labels(answered)).toContain('Salva per il futuro');
    // Solo per la simulazione: il profilo resta com'era.
    expect((await profileOf(w.recipes.cornetti))?.rest_minutes).toBeNull();

    // Chi consulta soltanto riceve la stessa domanda e lo stesso conto, ma non il pulsante per salvare.
    expect(tgText(await viewerTg.say(ASK))).toContain('Per rispondere mi manca un dato: ');
    const viewed = await viewerTg.say('10 ore');
    expect(tgText(viewed)).toContain(': il giorno prima del ritiro.');
    expect(labels(viewed)).not.toContain('Salva per il futuro');

    // Il salvataggio: anteprima con il valore di prima, poi conferma; il profilo cambia solo ora.
    const preview = await tapLabel(tg, answered, 'Salva per il futuro');
    const previewText = tgText(preview);
    expect(previewText).toContain('Salvo per Cornetti vuoti, per i prossimi lavori');
    expect(previewText).toContain('• riposo o lievitazione 10 h (finora: non dichiarato)');
    expect(previewText).toContain('Non prenoto il forno e non cambio piani né prenotazioni.');
    expect((await profileOf(w.recipes.cornetti))?.rest_minutes).toBeNull();
    const saved = await tg.tap(tgVerb(preview, 'confirm'));
    expect(tgText(saved)).toContain('Salvato per Cornetti vuoti: riposo o lievitazione 10 h.');
    expect(await profileOf(w.recipes.cornetti)).toEqual({ pieces_per_load: 12, prep_minutes: 60, rest_minutes: 600, bake_minutes: 20 });

    // La volta dopo non lo chiede più: stesso conto, nessun «detto ora», nessun pulsante.
    const again = await tg.say(ASK);
    const againText = tgText(again);
    expect(againText).not.toContain('mi manca un dato');
    expect(againText).toContain('Orario: sì, se inizi la preparazione entro le 18:20 di domani');
    expect(againText).toContain(': il giorno prima del ritiro.');
    expect(againText).not.toContain('Detto ora');
    expect(labels(again)).not.toContain('Salva per il futuro');
    // Salvare non prenota il forno e non tocca piani né prenotazioni.
    expect(await untouched()).toEqual(before);
  });

  // Orologio della prova fissato in Europe/Rome, sul giorno vero del seed: è l'orologio del canale (`deps.now`, che
  // diventa `ctx.now` e `ctx.today`), non quello del processo, così token e database restano sull'ora vera.
  // Ritiro fra 4 ore nello stesso giorno (15:00 → 19:00) e oltre la mezzanotte (20:20 → 0:20 di domani): in entrambi
  // i casi si verificano gli orari calcolati e il giorno detto al pasticcere.
  async function unreachable(now: Date) {
    const offset = now.getTime() - Date.now();
    w.chat.clock = () => new Date(Date.now() + offset);
    try {
      await setProfile(w.recipes.crostata, { pieces_per_load: 20, prep_minutes: 60, rest_minutes: 120, bake_minutes: 18 });
      // Il forno occupato da 50 a 10 minuti prima del ritiro e, dopo, da 5 a 30 minuti dopo: la prima alternativa
      // deve saltare anche questa.
      const target = new Date(now.getTime() + 240 * MIN);
      await occupy(new Date(target.getTime() - 50 * MIN), new Date(target.getTime() - 10 * MIN), 'Torte');
      await occupy(new Date(target.getTime() + 5 * MIN), new Date(target.getTime() + 30 * MIN), 'Pane del pomeriggio');
      const before = await untouched();
      const text = tgText(await tg.say(`Riesco a consegnare 20 crostate per le ${romeClock(target)}?`));
      // Partendo adesso: dopo le Torte il giro di 18 minuti urterebbe il pane delle +5, quindi va dopo il pane:
      // pronto 48 minuti dopo l'ora chiesta.
      expect(text).toContain(`Prima alternativa calcolabile: iniziando adesso, l'ultima infornata esce alle ${romeClock(new Date(target.getTime() + 48 * MIN))}`);
      expect(text).not.toContain('(Pane del pomeriggio)');
      expect(text).toMatch(/\nIngredienti: [^\n]+\n/u);
      expect(text).toContain('È una simulazione: non prenoto il forno e non prometto la consegna al cliente.');
      expect(await untouched()).toEqual(before);
      return { text, target, startBy: new Date(target.getTime() - 248 * MIN) };
    } finally {
      w.chat.clock = null;
    }
  }

  it('orario non più raggiungibile, ritiro fra 4 ore nello stesso giorno: «no», l\'avvio di oggi e la prima alternativa di oggi', async () => {
    const { text, target, startBy } = await unreachable(romeInstant(romeDay(new Date()), '15:00'));
    expect(romeClock(target)).toBe('19:00');
    expect(text).toMatch(/^Crostata per le 19:00 di oggi, /u);
    expect(text).toMatch(new RegExp(`Orario: no\\. Per le 19:00 la preparazione doveva iniziare entro le ${romeClock(startBy)} di oggi, [^:\\n]+\\.\\n`, 'u'));
    expect(romeClock(startBy)).toBe('14:52');
    expect(text).not.toContain('il giorno prima del ritiro');
    expect(text).toMatch(/l'ultima infornata esce alle 19:48 di oggi, /u);
    expect(text).toContain('• Forno già occupato dalle 18:10 alle 18:50 (Torte).');
  });

  it('orario non più raggiungibile, ritiro fra 4 ore oltre la mezzanotte: il ritiro è domani, l\'avvio era oggi, il giorno prima', async () => {
    // 20:20 → ritiro alle 0:20 di domani: il giro di forno e le Torte stanno prima della mezzanotte (il caso rosso dopo le 20).
    const { text, target, startBy } = await unreachable(romeInstant(romeDay(new Date()), '20:20'));
    expect(romeClock(target)).toBe('0:20');
    expect(romeDay(target)).toBe(day(1));
    expect(text).toMatch(/^Crostata per le 0:20 di domani, /u);
    expect(romeClock(startBy)).toBe('20:12');
    expect(text).toMatch(/Orario: no\. Per le 0:20 la preparazione doveva iniziare entro le 20:12 di oggi, [^:\n]+: il giorno prima del ritiro\./u);
    expect(text).toMatch(/l'ultima infornata esce alle 1:08 di domani, /u);
    // Gli orari di oggi portano il giorno, quelli del giorno del ritiro no: le Torte iniziano oggi e finiscono domani.
    expect(text).toMatch(/• Forno già occupato dalle 23:30 di oggi, [^\n]+ alle 0:10 \(Torte\)\./u);
    expect(text).toMatch(/• A ritroso: cottura dalle 23:12 di oggi, [^,]+, riposo o lievitazione 2 h dalle 21:12 di oggi, [^,]+, preparazione 1 h dalle 20:12 di oggi, /u);
    expect(text).toContain('1 giro di forno da 18 min, 23:12–23:30.');
  });

  it('nessuna chiamata AI e nessuna prenotazione toccata in tutto il percorso', async () => {
    expect(await aiCalls(w)).toBe(0);
    const { data, error } = await w.db.from('customer_orders').select('customer_name, status').eq('organization_id', w.orgId);
    if (error) throw new Error(error.message);
    expect(data).toEqual([{ customer_name: 'Bar Centrale', status: 'pending' }]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('5 · avvio da zero: nessun forno e nessun tempo dichiarato, si chiede tutto e si salva con un gesto', () => {
  let z: World;
  let zt: TelegramTestChat;
  beforeAll(async () => {
    z = await createWorld('forno-zero', { link: false });
    const chatId = 8_000_000 + Math.floor(Math.random() * 1_000_000);
    await linkTelegramChat(z, chatId);
    zt = new TelegramTestChat(chatId, z.chat);
  });
  const ovens = async () => {
    const { data, error } = await z.db.from('production_resources').select('name, capacity_loads').eq('organization_id', z.orgId);
    if (error) throw new Error(error.message);
    return data;
  };
  const profile = async () => {
    const { data, error } = await z.db.from('recipe_oven_profiles').select('pieces_per_load, prep_minutes, rest_minutes, bake_minutes').eq('recipe_id', z.recipes.brioche).maybeSingle();
    if (error) throw new Error(error.message);
    return data;
  };

  it('cinque domande, una alla volta; il conto con tutto «detto ora»; il salvataggio crea forno e profilo; poi silenzio', async () => {
    const ASK = 'Riesco a consegnare 40 brioche domani per le 7:30?';
    const steps: [string, string][] = [
      ['Quante infornate cuoce insieme il forno?', '2'],
      ['Quanti pezzi di brioche entrano in un\'infornata?', '20'],
      ['Quanto dura la preparazione (impasto e formatura) di brioche?', '45 minuti'],
      ['Quanto dura il riposo o la lievitazione di brioche prima di infornare?', '2 ore'],
      ['Quanti minuti di cottura per un\'infornata di brioche?', '18'],
    ];
    let out = await zt.say(ASK);
    for (const [question, answer] of steps) {
      expect(tgText(out)).toContain(question);
      expect(tgText(out)).toContain('Vale solo per questa simulazione');
      out = await zt.say(answer);
    }
    const text = tgText(out);
    // 40 brioche = 2 infornate insieme, un giro 7:12–7:30; riposo dalle 5:12, preparazione dalle 4:27.
    expect(text).toContain('Orario: sì, se inizi la preparazione entro le 4:27 di domani');
    expect(text).toContain('• 2 infornate da 20 pezzi; il forno ne cuoce 2 insieme: 1 giro di forno da 18 min, 7:12–7:30.');
    expect(text).toContain('• Detto ora, solo per questa simulazione: il forno cuoce 2 infornate insieme, 20 pezzi per infornata, preparazione 45 min, riposo o lievitazione 2 h, cottura 18 min.');
    expect(await ovens()).toEqual([]);
    expect(await profile()).toBeNull();

    const preview = await tapLabel(zt, out, 'Salva per il futuro');
    const previewText = tgText(preview);
    expect(previewText).toContain('• il forno cuoce 2 infornate insieme (finora: non dichiarato)');
    expect(previewText).toContain('• 20 pezzi per infornata (finora: non dichiarato)');
    expect(previewText).toContain('• cottura 18 min (finora: non dichiarato)');
    expect(await ovens()).toEqual([]);
    const saved = await zt.tap(tgVerb(preview, 'confirm'));
    expect(tgText(saved)).toContain('Salvato per Brioche: il forno cuoce 2 infornate insieme, 20 pezzi per infornata, preparazione 45 min, riposo o lievitazione 2 h, cottura 18 min.');
    expect(await ovens()).toEqual([{ name: 'Forno', capacity_loads: 2 }]);
    expect(await profile()).toEqual({ pieces_per_load: 20, prep_minutes: 45, rest_minutes: 120, bake_minutes: 18 });

    const again = await zt.say(ASK);
    const againText = tgText(again);
    expect(againText).not.toContain('mi manca un dato');
    expect(againText).toContain('Orario: sì, se inizi la preparazione entro le 4:27 di domani');
    expect(againText).not.toContain('Detto ora');
    expect(labels(again)).not.toContain('Salva per il futuro');
    expect(await aiCalls(z)).toBe(0);
  });
});
