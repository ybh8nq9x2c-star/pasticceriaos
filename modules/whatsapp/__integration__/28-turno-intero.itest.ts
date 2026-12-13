// Prova del turno intero con i ruoli veri: il banco (viewer, Telegram), il titolare (owner, Telegram), il
// laboratorio (baker, dal sito). Motore, registro, servizi, RLS e migration 099 veri sullo stack locale; solo dati
// @example.test; nessuna chiamata AI. Il percorso nell'app, con le schermate, è in e2e/measure/turno-paths.spec.ts
// («dopo · turno intero»), dove le tre superfici usano l'unico account del seed.
//
// Il banco vede 72 brioche prenotate entro le 9 e il piano a 60; il titolare simula la dose in più, salva e chiede
// il forno sul piano salvato; il laboratorio registra 70 su 80; il banco riapre gli stessi ritiri e vede cosa può
// consegnare. Nessuno ricopia le prenotazioni, rifà somme o chiede quale versione del piano vale.
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import * as customers from '@/modules/customers/service';
import * as production from '@/modules/production/service';
import { romeDay, romeInstant } from '@/modules/production/oven-schedule';
import { TelegramTestChat, tgText, tgVerb, type TelegramSent } from './telegram-chat';
import { startProductionDay, addMember, aiCalls, createWorld, linkTelegramChat, type Member, type World } from './world';

const day = (n: number) => romeDay(new Date(Date.now() + n * 86_400_000));
const labels = (out: TelegramSent[]) => out.flatMap((m) => m.buttons).map((b) => b.text);
const tapLabel = (chat: TelegramTestChat, out: TelegramSent[], label: string) => {
  const found = out.flatMap((m) => m.buttons).find((b) => b.text === label);
  if (!found) throw new Error(`Nessun pulsante «${label}» in: ${tgText(out)}`);
  return chat.tap(found.callback_data);
};

let w: World;
let owner: TelegramTestChat;
let counter: TelegramTestChat;
let lab: Member;
const D1 = day(1);
const transcript: string[] = [];
const said = async (who: string, chat: TelegramTestChat, text: string) => {
  const out = await chat.say(text);
  transcript.push(`${who} > ${text}`, ...out.map((m) => `< ${m.text}`));
  return out;
};
const tapped = async (who: string, chat: TelegramTestChat, out: TelegramSent[], label: string | 'confirm') => {
  const reply = label === 'confirm' ? await chat.tap(tgVerb(out, 'confirm')) : await tapLabel(chat, out, label);
  transcript.push(`${who} > [${label === 'confirm' ? 'conferma' : label}]`, ...reply.map((m) => `< ${m.text}`));
  return reply;
};
async function statuses() {
  const { data, error } = await w.db.from('customer_orders').select('customer_name, status, pickup_time').eq('organization_id', w.orgId).order('customer_name');
  if (error) throw new Error(error.message);
  return data;
}

beforeAll(async () => {
  w = await createWorld('turno-intero', { link: false });
  const ownerChat = 8_000_000 + Math.floor(Math.random() * 1_000_000);
  await linkTelegramChat(w, ownerChat);
  owner = new TelegramTestChat(ownerChat, w.chat);
  const viewer = await addMember(w, 'viewer', { link: false });
  await linkTelegramChat({ db: w.db, orgId: w.orgId, ownerId: viewer.userId }, ownerChat + 1);
  counter = new TelegramTestChat(ownerChat + 1, w.chat);
  lab = await addMember(w, 'baker', { link: false });

  // 72 brioche entro le 9 di domani fra quattro clienti; il piano di domani a 3 dosi (60).
  for (const [name, time, quantity, status] of [
    ['Bar Centrale', '07:30', 30, 'confirmed'], ['Hotel Roma', '08:00', 24, 'confirmed'],
    ['Sig.ra Bianchi', '08:30', 12, 'confirmed'], ['Sig. Verdi', '09:00', 6, 'pending'],
  ] as const) {
    const { id } = await w.site(() => customers.createCustomerOrder({ customerName: name, pickupDate: D1, pickupTime: time, items: [{ recipeId: w.recipes.brioche, description: 'Brioche', quantity }] }));
    if (status !== 'pending') await w.site(() => customers.changeCustomerOrderStatus(id, { status }));
  }
  await w.site(() => production.createPlan({ planDate: D1, items: [{ recipeId: w.recipes.brioche, batchCount: 3 }] }));
  // Il forno: 2 infornate insieme, le brioche con i tempi dichiarati, il pane domani dalle 6:30 alle 7:15.
  const { data, error } = await w.db.from('production_resources').insert({ organization_id: w.orgId, kind: 'oven', name: 'Forno', capacity_loads: 2 }).select('id').single();
  if (error) throw new Error(error.message);
  const ovenId = (data as { id: string }).id;
  const profile = await w.db.from('recipe_oven_profiles').insert({ recipe_id: w.recipes.brioche, organization_id: w.orgId, resource_id: ovenId, pieces_per_load: 20, prep_minutes: 45, rest_minutes: 120, bake_minutes: 18 });
  if (profile.error) throw new Error(profile.error.message);
  const pane = await w.db.from('resource_occupations').insert({ organization_id: w.orgId, resource_id: ovenId, starts_at: romeInstant(D1, '06:30').toISOString(), ends_at: romeInstant(D1, '07:15').toISOString(), label: 'Pane' });
  if (pane.error) throw new Error(pane.error.message);
});

describe('turno intero: banco, titolare, laboratorio, banco', () => {
  it('dalle 72 prenotate alla sfornata reale, senza ricopiare nulla', async () => {
    const before = await statuses();
    const ASK = 'Ho coperto tutti i ritiri di domani mattina?';

    // 1. Banco (viewer): 72 prenotate entro le 9, il piano ne fa 60. Nessun pulsante che salva.
    const seen = await said('banco', counter, ASK);
    expect(tgText(seen)).toContain('Brioche: 72 prenotate, 60 nel piano (3 dosi da 20). Restano da pianificare 12 brioche.');
    expect(labels(seen)).not.toContain('Salva piano');

    // 2. Titolare: la dose in più con gli ingredienti, il salvataggio, poi il forno sul piano salvato.
    const coverage = await said('titolare', owner, ASK);
    const simulated = await tapped('titolare', owner, coverage, 'Simula 1 dose in più');
    expect(tgText(simulated)).toContain('Per 80 brioche gli ingredienti bastano');
    expect(tgText(simulated)).toContain('72 brioche prenotate, coperte; con 80 ne restano 8 che puoi destinare al banco.');
    const saved = await tapped('titolare', owner, simulated, 'confirm');
    expect(tgText(saved)).toContain('Brioche · 4 dosi → 80 brioche');
    const oven = await said('titolare', owner, 'Riesco a consegnare le brioche di domani per le 7:30?');
    const ovenText = tgText(oven);
    expect(ovenText).toMatch(/: 80 pezzi, dal piano di domani, [^(]+\(4 dosi\)\./u);
    expect(ovenText).toContain('Ingredienti: per 80 brioche gli ingredienti bastano');
    expect(ovenText).toContain('Orario: sì, se inizi la preparazione entro le 3:09 di domani');
    expect(ovenText).toContain('• 4 infornate da 20 pezzi; il forno ne cuoce 2 insieme: 2 giri di forno da 18 min, 5:54–6:12 e 6:12–6:30.');
    expect(ovenText).toContain('• Forno già occupato dalle 6:30 alle 7:15 (Pane).');

    // 3. Laboratorio (baker, dal sito): la sfornata reale sul piano salvato, 70 invece di 80.
    const plan = await w.site(() => production.getPlanForDate(D1));
    expect(plan?.items.map((i) => i.batchCount)).toEqual([4]);
    await startProductionDay(w, plan!.id, D1);
    await lab.site(() => production.completePlan(plan!.id, { requestKey: randomUUID(), actuals: [{ recipeId: w.recipes.brioche, actualOutput: 70 }] }));
    const done = await w.site(() => production.getPlanForDate(day(0)));
    expect(done?.status).toBe('completed');

    // 4. Banco (viewer): gli stessi ritiri, ricalcolati sulla sfornata registrata.
    const after = await said('banco', counter, 'Ho coperto tutti i ritiri di oggi mattina?');
    const afterText = tgText(after);
    expect(afterText).toContain('Brioche: 72 prenotate, 80 nel piano (4 dosi da 20), 70 già sfornate. Ne mancano 2.');
    expect(afterText).toContain('08:30 Sig.ra Bianchi 12 · coperto');
    expect(afterText).toContain('09:00 Sig. Verdi 6, da confermare · ne mancano 2');

    // Nessuno ricopia, rifà somme o chiede quale versione del piano vale; le prenotazioni restano come sono.
    expect(transcript.join('\n')).not.toMatch(/quale (piano|versione)|Per quale prodotto|Quante brioche/iu);
    expect(await statuses()).toEqual(before);
    expect(await aiCalls(w)).toBe(0);
  });
});
