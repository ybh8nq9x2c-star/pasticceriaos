// Copertura delle ricette secondo le giacenze, dalla chat fino alla risposta.
//
// Il caso da cui nasce: dopo «Quanto farina ho?» la domanda «Con gli ingredienti che ho che ricette posso fare?»
// riceveva il menu generico. Qui la sequenza è provata due volte: attraverso il MOTORE condiviso (il trasporto
// finto dei collaudi WhatsApp) e attraverso la ROUTE vera del webhook Telegram con un finto Telegram locale.
// Motore, registro, servizi, RLS e trigger sono veri, sullo stack Supabase locale; solo dati @example.test.
//
// Si prova anche ciò che una consultazione NON deve fare: aprire proposte, muovere il magazzino, leggere
// un'altra pasticceria, arrivare a chi nel frattempo ha perso l'accesso, dare un elenco quando la lettura fallisce.
import { randomInt } from 'node:crypto';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/webhooks/telegram/route';
import * as catalog from '@/modules/catalog/service';
import * as inventory from '@/modules/inventory/service';
import * as production from '@/modules/production/service';
import * as team from '@/modules/identity/team';
import type { ActionContext } from '../contract';
import { COVERAGE_BASIS } from '../handlers/coverage';
import { startLink } from '../link';
import { FORBIDDEN_REPLY, runRead } from '../registry';
import { HELP, notMemberNotice } from '../render';
import { drainTelegramBackground } from '../telegram-updates';
import { addMember, body, count, createWorld, stockOf, verbId, type Member, type World } from './world';

const QUESTION = 'Con gli ingredienti che ho che ricette posso fare?';
const NOT_HELP = (text: string) => { expect(text).not.toContain('Non ho capito. Prova così'); expect(text).not.toBe(HELP); };
/** Il testo intero di una risposta nel registro della prova: è la risposta OSSERVATA, non ricostruita dalle attese. */
const show = (label: string, text: string) => { console.info(`\n── ${label} ──\n${text}\n── fine ──`); };
const proposals = (world: World) => count(world, 'whatsapp_proposals');
const movements = (world: World) => count(world, 'inventory_movements');
const eventOf = async (world: World, wamid: string) => {
  const { data, error } = await world.db.from('whatsapp_events').select('id, status, reply, reply_sent, transcript, link_id').eq('wamid', wamid).single();
  if (error) throw new Error(error.message);
  return data as { id: string; status: string; reply: unknown; reply_sent: boolean; transcript: Record<string, unknown> | null; link_id: string };
};
/** Mette il conteggio di un ingrediente con il servizio vero, come dal sito. */
const counted = (world: World, id: string, qty: string, unit = 'kg') =>
  world.site(() => inventory.adjustStockToCount({ ingredientProductId: id, countedQuantity: qty, unit }));
/** Movimento scritto dalla PREPARAZIONE (service role): serve a creare saldi che l'app non lascia creare (negativi). */
async function rawMovement(world: World, id: string, delta: number, unit = 'kg') {
  const { error } = await world.db.from('inventory_movements').insert({
    organization_id: world.orgId, ingredient_product_id: id, movement_type: 'manual_adjustment', quantity_delta: delta, unit,
    notes: 'collaudo: saldo preparato', performed_by: world.ownerId,
  });
  if (error) throw new Error(`movimento di preparazione: ${error.message}`);
}
async function rawRecipe(world: World, name: string, lines: [string, number, string][], active = true): Promise<string> {
  const { data, error } = await world.db.from('recipes').insert({ organization_id: world.orgId, name, base_portions: 10, is_active: active }).select('id').single();
  if (error) throw new Error(`ricetta di preparazione: ${error.message}`);
  const id = (data as { id: string }).id;
  if (lines.length > 0) {
    const { error: e } = await world.db.from('recipe_ingredients').insert(lines.map(([ingredient, quantity, unit], i) => ({ recipe_id: id, ingredient_product_id: ingredient, quantity, unit, sort_order: i })));
    if (e) throw new Error(`righe di preparazione: ${e.message}`);
  }
  return id;
}

let a: World;   // giacenze piene: tutte le ricette coperte
let b: World;   // stessi nomi, scorte diverse
let c: World;   // saldi e ricette «difficili»
let viewer: Member;
let baker: Member;

beforeAll(async () => {
  a = await createWorld('cov-a');
  b = await createWorld('cov-b', { stock: false });
  c = await createWorld('cov-c', { stock: false });
  viewer = await addMember(a, 'viewer');
  baker = await addMember(a, 'baker');
  // B: stessi nomi di A, scorte diverse. Farina e burro scarsi; lo zucchero non ha mai avuto un movimento.
  await counted(b, b.ingredients.farina, '0.5');
  await counted(b, b.ingredients.burro, '0.1');
  // C: farina buona; burro NEGATIVO; zucchero a ZERO registrato; latte presente ma usato in «pz».
  await counted(c, c.ingredients.farina, '10');
  await counted(c, c.ingredients.burro, '5');
  await rawMovement(c, c.ingredients.burro, -8);
  await counted(c, c.ingredients.zucchero, '1');
  await rawMovement(c, c.ingredients.zucchero, -1);
  await counted(c, c.ingredients.latte, '10', 'l');
  await rawRecipe(c, 'Focaccia', [[c.ingredients.farina, 2, 'kg']]);
  await rawRecipe(c, 'Crema', [[c.ingredients.latte, 2, 'pz'], [c.ingredients.farina, 0.1, 'kg']]);
  await rawRecipe(c, 'Torta nuda', []);
  await rawRecipe(c, 'Vecchia ricetta', [[c.ingredients.farina, 1, 'kg']], false);
}, 240_000);
afterEach(() => { vi.restoreAllMocks(); });

describe('1 · la sequenza della schermata, attraverso il motore condiviso', () => {
  it('«Quanto farina ho?» poi «Con gli ingredienti che ho che ricette posso fare?»: le ricette coperte, non il menu', async () => {
    const before = { proposals: await proposals(a), movements: await movements(a) };
    expect(body(await a.chat.say('Quanto farina ho?'))).toMatch(/Farina 00: 50\s?kg/);
    const out = body(await a.chat.say(QUESTION));
    NOT_HELP(out);
    expect(out).toMatch(/Secondo le giacenze registrate hai gli ingredienti per almeno una dose intera di 3 ricette su 3 attive:/);
    expect(out).toMatch(/• Brioche \(fino a 24 dosi\)/);
    expect(out).toMatch(/• Cornetti vuoti \(fino a 40 dosi\)/);
    expect(out).toMatch(/• Crostata \(fino a 100 dosi\)/);
    // Coperte una per una, con scorte in comune: lo dice, e dice che cosa NON considera.
    expect(out).toMatch(/Le valuto una per volta: .*usano le stesse scorte \(.*Farina 00.*\)/);
    expect(out).toContain(COVERAGE_BASIS);
    // È una consultazione: nessuna proposta, nessun movimento.
    expect(await proposals(a)).toBe(before.proposals);
    expect(await movements(a)).toBe(before.movements);
  });

  it('le varianti della domanda arrivano alla stessa risposta', async () => {
    for (const text of ['Che cosa posso produrre oggi?', 'cosa posso fare con quello che ho in magazzino', 'che ricette potrei fare con le scorte?']) {
      const out = body(await a.chat.say(text));
      NOT_HELP(out);
      expect(out, text).toMatch(/3 ricette su 3 attive/);
    }
  });

  it('«Mi bastano gli ingredienti per fare la crostata?» e «Che cosa mi manca per fare la crostata?»', async () => {
    const before = await proposals(a);
    const enough = body(await a.chat.say('Mi bastano gli ingredienti per fare la crostata?'));
    expect(enough).toMatch(/Crostata, 1 dose: sì, secondo le giacenze registrate gli ingredienti bastano\. Bastano fino a 100 dosi\./);
    expect(enough).toContain(COVERAGE_BASIS);
    const missing = body(await a.chat.say('Che cosa mi manca per fare la crostata?'));
    expect(missing).toMatch(/Crostata, 1 dose: sì/);
    expect(missing).not.toMatch(/Manca:/);
    expect(await proposals(a)).toBe(before);
  });

  it('quantità insufficiente: gli ingredienti che mancano, con le quantità', async () => {
    const before = await proposals(a);
    const out = body(await a.chat.say('posso fare 30 infornate di brioche?'));
    expect(out).toMatch(/Brioche, 30 dosi: no, secondo le giacenze registrate gli ingredienti non bastano\. Bastano per 24 dosi\./);
    expect(out).toMatch(/• Burro: servono 15 kg, in magazzino 12 kg → mancano 3 kg/);
    expect(out).toMatch(/Il resto è coperto \(1 ingrediente\)\./);
    expect(out).not.toMatch(/Farina 00: servono/);
    // «posso fare 3 infornate di brioche?» era una scelta piano/sfornato con pulsanti: ora è una lettura.
    expect(await proposals(a)).toBe(before);
    expect(await stockOf(a, a.ingredients.burro)).toBe(12);
  });

  it('i pezzi diventano infornate intere, e la risposta lo dice', async () => {
    const out = body(await a.chat.say('posso fare 50 brioche?'));
    expect(out).toMatch(/Brioche, 50 pezzi = 3 dosi da 20: sì/);
  });

  it('l\'ingrediente nominato è citato anche quando basta', async () => {
    const out = body(await a.chat.say('ho abbastanza burro per le brioche?'));
    expect(out).toMatch(/Brioche, 1 dose: sì/);
    expect(out).toMatch(/Burro: servono 0,5 kg, in magazzino 12 kg: basta\./);
  });
});

describe('2 · domande consecutive', () => {
  it('«E per la crostata?» dopo l\'elenco, poi «e per 200 infornate?»', async () => {
    const before = await proposals(a);
    await a.chat.say(QUESTION);
    expect(body(await a.chat.say('E per la crostata?'))).toMatch(/Crostata, 1 dose: sì/);
    const more = body(await a.chat.say('e per 200 infornate?'));
    expect(more).toMatch(/Crostata, 200 dosi: no/);
    expect(more).toMatch(/• Farina 00: servono 80 kg, in magazzino 50 kg → mancano 30 kg/);
    expect(more).toMatch(/• Zucchero: servono 40 kg, in magazzino 20 kg → mancano 20 kg/);
    expect(await proposals(a)).toBe(before);
  });

  it('sull\'evento resta solo l\'azione con i suoi parametri: nessun nome, nessuna quantità, nessun testo', async () => {
    const message = a.chat.textMessage('che cosa mi manca per la crostata?');
    await a.chat.deliver(message);
    const { transcript } = await eventOf(a, message.wamid);
    expect(transcript).toEqual({ topic: { actionId: 'production.coverage', payload: { items: [{ recipeId: a.recipes.crostata, batches: 1 }] }, userId: a.ownerId } });
  });

  it('il filo scade: dopo dieci minuti la domanda va scritta per intero', async () => {
    const first = a.chat.textMessage('mi bastano gli ingredienti per la crostata?');
    await a.chat.deliver(first);
    // Nove minuti dopo il filo c'è ancora…
    const { link_id: linkId } = await eventOf(a, first.wamid);
    const age = async (minutes: number) => {
      // Tutta la chat invecchia insieme: l'ultima consultazione resta l'ultimo messaggio, solo più vecchio.
      const { data, error } = await a.db.from('whatsapp_events').select('id, created_at').eq('link_id', linkId).gte('created_at', new Date(Date.now() - 60 * 60_000).toISOString());
      expect(error).toBeNull();
      for (const row of data as { id: string; created_at: string }[]) {
        const moved = await a.db.from('whatsapp_events').update({ created_at: new Date(new Date(row.created_at).getTime() - minutes * 60_000).toISOString() }).eq('id', row.id);
        expect(moved.error).toBeNull();
      }
    };
    await age(9);
    expect(body(await a.chat.say('e per 3 infornate?'))).toMatch(/Crostata, 3 dosi: sì/);
    // …undici minuti dopo no.
    await age(11);
    const out = body(await a.chat.say('E per la crostata?'));
    expect(out).toMatch(/non ho una domanda recente a cui collegarla/);
    expect(out).not.toMatch(/Crostata, 1 dose/);
  });

  it('il filo è della persona e del suo collegamento: un collega della stessa pasticceria non lo eredita', async () => {
    await a.chat.say(QUESTION);
    const out = body(await baker.chat.say('E per la crostata?'));
    expect(out).toMatch(/non ho una domanda recente a cui collegarla/);
    expect(out).not.toMatch(/Crostata, 1 dose/);
  });

  it('un messaggio in mezzo che non è una consultazione spezza il filo', async () => {
    await a.chat.say(QUESTION);
    await a.chat.say('grazie mille');
    expect(body(await a.chat.say('E per la crostata?'))).toMatch(/non ho una domanda recente a cui collegarla/);
  });

  it('senza filo «e per 3 infornate di brioche?» non apre la scelta piano/sfornato', async () => {
    const before = await proposals(a);
    await baker.chat.say('grazie');
    const out = await baker.chat.say('e per 3 infornate di brioche?');
    expect(body(out)).toMatch(/non ho una domanda recente/);
    expect(out.every((m) => m.type === 'text')).toBe(true);
    expect(await proposals(a)).toBe(before);
  });

  it('«perché il costo di questa ricetta è salito?» dopo una ricetta: è quella; da sola, chiede quale', async () => {
    await a.chat.say('grazie');
    expect(body(await a.chat.say('Perché il costo di questa ricetta è salito?'))).toMatch(/Di quale ricetta vuoi sapere il costo\?/);
    // La risposta breve alla domanda appena fatta la completa.
    const answered = body(await a.chat.say('crostata'));
    NOT_HELP(answered);
    expect(answered).toMatch(/Crostata/);
    await a.chat.say('mi bastano gli ingredienti per la brioche?');
    const cost = body(await a.chat.say('Perché il costo di questa ricetta è salito?'));
    NOT_HELP(cost);
    expect(cost).toMatch(/Brioche/);
    expect(cost).not.toMatch(/Di quale ricetta/);
  });
});

describe('3 · ruoli: il viewer legge, non scrive', () => {
  it('il viewer riceve la copertura; una sua scrittura resta rifiutata', async () => {
    const out = body(await viewer.chat.say(QUESTION));
    NOT_HELP(out);
    expect(out).toMatch(/3 ricette su 3 attive/);
    expect(body(await viewer.chat.say('E per la crostata?'))).toMatch(/Crostata, 1 dose: sì/);
    const moved = await movements(a);
    const write = await viewer.chat.say('ho contato 3 kg di burro');
    expect(write.every((m) => m.type === 'text')).toBe(true);
    expect(await count(a, 'whatsapp_proposals', (q) => q.eq('user_id', viewer.userId))).toBe(0);
    expect(await movements(a)).toBe(moved);
    expect(await stockOf(a, a.ingredients.burro)).toBe(12);
  });
});

// Nessuna ricetta coperta: la prima frase usa gli stati già calcolati (`short` contro `undetermined`/`incomplete`).
// Il caso misto è la pasticceria B qui sotto; questi sono gli altri due, ognuno con la sua pasticceria.
describe('4a · nessuna ricetta coperta: ingredienti che non bastano o dati che mancano', () => {
  let d: World;   // tutte valutabili e scoperte: farina, burro e zucchero contati, troppo pochi
  let e: World;   // tutte incerte: nessun saldo mai registrato

  beforeAll(async () => {
    d = await createWorld('cov-d', { stock: false });
    e = await createWorld('cov-e', { stock: false });
    await counted(d, d.ingredients.farina, '0.1');
    await counted(d, d.ingredients.burro, '0.1');
    await counted(d, d.ingredients.zucchero, '0.1');
  }, 120_000);

  it('tutte le ricette valutabili e scoperte: «per nessuna … ci sono gli ingredienti»', async () => {
    const before = { proposals: await proposals(d), movements: await movements(d) };
    const out = body(await d.chat.say(QUESTION));
    show('Motore · pasticceria D · tutte valutabili e scoperte', out);
    NOT_HELP(out);
    expect(out.split('\n')[0]).toBe('Secondo le giacenze registrate, per nessuna delle 3 ricette attive ci sono gli ingredienti di una dose intera.');
    expect(out).toMatch(/Non bastano per: Brioche \(mancano .*\), Cornetti vuoti \(mancano .*\), Crostata \(mancano .*\)\./);
    expect(out).not.toMatch(/Non riesco a valutare|non posso dirlo|mancano dei dati/);
    expect(out).toContain(COVERAGE_BASIS);
    expect(await proposals(d)).toBe(before.proposals);
    expect(await movements(d)).toBe(before.movements);
  });

  it('tutte incerte: nessun «non bastano», mancano i saldi', async () => {
    const before = { proposals: await proposals(e), movements: await movements(e) };
    const out = body(await e.chat.say(QUESTION));
    show('Motore · pasticceria E · tutte incerte', out);
    NOT_HELP(out);
    expect(out.split('\n')[0]).toBe('Non posso dirti quali ricette puoi fare: per tutte e 3 le ricette attive mancano dei dati per valutarle.');
    expect(out).not.toMatch(/Non bastano per|per nessuna delle/);
    expect(out).toMatch(/Non riesco a valutare: Brioche \(mancano i saldi di .*\), Cornetti vuoti \(mancano i saldi di .*\), Crostata \(mancano i saldi di .*Zucchero.*\)\./);
    // La spiegazione resta: scorte condivise, lotti, impegni dei piani.
    expect(out).toContain(COVERAGE_BASIS);
    expect(await proposals(e)).toBe(before.proposals);
    expect(await movements(e)).toBe(before.movements);
  });
});

describe('4 · due pasticcerie con gli stessi nomi e scorte diverse', () => {
  it('ognuna vede le proprie scorte', async () => {
    const mine = body(await b.chat.say(QUESTION));
    show('Motore · pasticceria B · alcune ricette scoperte, una incerta', mine);
    NOT_HELP(mine);
    // Due ricette scoperte di sicuro, la crostata incerta: lo dice già la prima frase.
    expect(mine.split('\n')[0]).toBe('Secondo le giacenze registrate gli ingredienti non bastano per una dose intera di 2 ricette su 3 attive; per l\'altra non posso dirlo, mancano dei dati.');
    expect(mine).toMatch(/Non bastano per: Brioche \(mancano .*\), Cornetti vuoti \(mancano? .*\)\./);
    // Lo zucchero di B non ha mai avuto un movimento: non è «manca lo zucchero», è «manca il saldo dello zucchero».
    expect(mine).toMatch(/Non riesco a valutare: Crostata \(manca il saldo di Zucchero\)\./);
    expect(mine).not.toMatch(/per nessuna delle 3 ricette/);
    expect(mine).not.toMatch(/50\s?kg|12\s?kg|20\s?kg/);
    const detail = body(await b.chat.say('Che cosa mi manca per fare la crostata?'));
    expect(detail).toMatch(/Crostata, 1 dose: non posso dirlo con certezza/);
    expect(detail).toMatch(/• Zucchero: servono 0,2 kg, ma non c'è un saldo registrato/);
    const brioche = body(await b.chat.say('mi bastano gli ingredienti per la brioche?'));
    expect(brioche).toMatch(/• Farina 00: servono 1 kg, in magazzino 0,5 kg → mancano 0,5 kg/);
    expect(brioche).toMatch(/• Burro: servono 0,5 kg, in magazzino 0,1 kg → mancano 0,4 kg/);
    // …e A, con gli stessi nomi, continua a vedere le sue.
    expect(body(await a.chat.say('mi bastano gli ingredienti per la brioche?'))).toMatch(/Brioche, 1 dose: sì/);
  });

  it('l\'id di una ricetta dell\'altra pasticceria non dà accesso: chiamata diretta al registro con la sessione di B', async () => {
    const ctx: ActionContext = { today: '2026-12-06', now: new Date(), userId: b.ownerId, organizationId: b.orgId, catalog: { recipes: [], ingredients: [], suppliers: [] }, source: null, requestKey: '00000000-0000-4000-8000-000000000000' };
    const lines = await b.channel(() => runRead('production.coverage', { items: [{ recipeId: a.recipes.brioche, batches: 1 }] }, 'owner', ctx));
    expect(lines).toEqual(['Non trovo questa ricetta fra quelle attive della tua pasticceria.']);
    // Insieme a una ricetta propria: la propria è valutata, l'altra dichiarata e non letta.
    const mixed = (await b.channel(() => runRead('production.coverage', { items: [{ recipeId: b.recipes.brioche, batches: 1 }, { recipeId: a.recipes.crostata, batches: 1 }] }, 'owner', ctx))).join('\n');
    expect(mixed).toMatch(/Brioche, 1 dose: no/);
    expect(mixed).toMatch(/Una ricetta non è fra quelle attive della tua pasticceria/);
    expect(mixed).not.toMatch(/Crostata/);
    // Uno schema chiuso: nessun campo in più (un'organizzazione, una tabella) passa.
    await expect(b.channel(() => runRead('production.coverage', { organizationId: a.orgId }, 'owner', ctx))).rejects.toMatchObject({ reason: 'schema' });
    await expect(b.channel(() => runRead('production.coverage', { items: [{ recipeId: b.recipes.brioche, batches: 0 }] }, 'owner', ctx))).rejects.toMatchObject({ reason: 'schema' });
  });
});

describe('5 · saldi e ricette che non si possono dare per buoni', () => {
  it('elenco: negativo e zero sono «manca», unità incompatibile e ricetta vuota sono «non valutabile», l\'inattiva non c\'è', async () => {
    const out = body(await c.chat.say(QUESTION));
    expect(out).toMatch(/almeno una dose intera di 1 ricetta su 6 attive:/);
    expect(out).toMatch(/• Focaccia \(fino a 5 dosi\)/);
    expect(out).toMatch(/Non bastano per: Brioche \(manca Burro\), Cornetti vuoti \(manca Burro\), Crostata \(manca Zucchero\)\./);
    expect(out).toMatch(/Non riesco a valutare: Crema \(unità non convertibile: Latte intero\), Torta nuda \(la ricetta non ha ingredienti registrati\)\./);
    expect(out).not.toMatch(/Vecchia ricetta/);
    // Una sola ricetta coperta: nessuna scorta contesa da dichiarare.
    expect(out).not.toMatch(/Le valuto una per volta/);
    expect(out).toContain(COVERAGE_BASIS);
  });

  it('saldo negativo: indisponibile, e lo dice', async () => {
    const out = body(await c.chat.say('che cosa mi manca per la brioche?'));
    expect(out).toMatch(/Brioche, 1 dose: no/);
    expect(out).toMatch(/• Burro: servono 0,5 kg; il saldo è negativo \(-3 kg, da verificare\) e lo conto come zero → mancano 0,5 kg/);
  });

  it('saldo zero registrato: manca l\'intera dose', async () => {
    expect(body(await c.chat.say('mi bastano gli ingredienti per la crostata?'))).toMatch(/• Zucchero: servono 0,2 kg, in magazzino 0 kg → mancano 0,2 kg/);
  });

  it('unità incompatibile e ricetta incompleta: dichiarate, mai «coperte»', async () => {
    const crema = body(await c.chat.say('mi bastano gli ingredienti per la crema?'));
    expect(crema).toMatch(/Crema, 1 dose: non posso dirlo con certezza/);
    expect(crema).toMatch(/• Latte intero: la ricetta lo indica in pz, il magazzino in l: unità non convertibile/);
    const nuda = body(await c.chat.say('che cosa mi manca per la torta nuda?'));
    expect(nuda).toMatch(/Torta nuda: la ricetta non ha ingredienti registrati, quindi non posso calcolare che cosa serve/);
    expect(nuda).not.toMatch(/sì, secondo le giacenze/);
  });
});

describe('6 · guasto di lettura: nessun elenco al posto del dato', () => {
  it('il servizio fallisce: messaggio tecnico, nessuna ricetta, nessuna proposta', async () => {
    const before = await proposals(a);
    vi.spyOn(production, 'getRecipeCoverage').mockRejectedValueOnce(new Error('socket hang up'));
    const out = body(await a.chat.say(QUESTION));
    expect(out).toMatch(/Per un problema tecnico non sono riuscito a leggere il dato dal gestionale/);
    expect(out).not.toMatch(/Brioche|Crostata|ricette su|Secondo le giacenze/);
    expect(await proposals(a)).toBe(before);
  });
});

describe('7 · consegna: chi ha perso l\'accesso non riceve i dati', () => {
  it('rimosso DOPO la lettura e PRIMA della consegna: parte solo l\'avviso', async () => {
    const m = await addMember(a, 'baker');
    const real = production.getRecipeCoverage;
    vi.spyOn(production, 'getRecipeCoverage').mockImplementationOnce(async (raw) => {
      const report = await real(raw);
      await a.site(() => team.removeMember({ userId: m.userId }));
      return report;
    });
    const message = m.chat.textMessage(QUESTION);
    const out = body(await m.chat.deliver(message));
    expect(out).toBe(notMemberNotice('whatsapp'));
    expect(out).not.toMatch(/Brioche|Crostata|kg/);
    // Né la risposta trattenuta resta consegnabile a una riconsegna.
    expect(JSON.stringify((await eventOf(a, message.wamid)).reply ?? '')).not.toMatch(/Brioche|Crostata/);
    expect(body(await m.chat.deliver(message))).not.toMatch(/Brioche|Crostata|kg/);
  });

  it('risposta salvata ma non partita, poi accesso tolto: la riconsegna non la fa uscire', async () => {
    const m = await addMember(a, 'baker');
    const message = m.chat.textMessage(QUESTION);
    m.chat.dropReplies = true;
    expect(await m.chat.deliver(message)).toHaveLength(0);
    m.chat.dropReplies = false;
    expect(JSON.stringify((await eventOf(a, message.wamid)).reply)).toMatch(/Brioche/);
    await a.site(() => team.removeMember({ userId: m.userId }));
    expect(body(await m.chat.deliver(message))).not.toMatch(/Brioche|Crostata|kg/);
    expect(body(m.chat.outbox)).not.toMatch(/Brioche|Crostata/);
  });

  it('lo stesso messaggio consegnato due volte: una sola risposta, nessuna rilettura', async () => {
    const spy = vi.spyOn(production, 'getRecipeCoverage');
    const message = a.chat.textMessage(QUESTION);
    expect(body(await a.chat.deliver(message))).toMatch(/3 ricette su 3 attive/);
    expect(await a.chat.deliver(message)).toHaveLength(0);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('8 · richieste miste: vietate, consultazioni, proposte', () => {
  it('una richiesta vietata è rifiutata, la consultazione accanto risponde, e nulla dipende dalla prima', async () => {
    const before = { suppliers: await count(a, 'suppliers'), proposals: await proposals(a) };
    const out = body(await a.chat.say('Crea il fornitore Rossi Nuovo e dimmi che ricette posso fare con le scorte'));
    expect(out).toContain(FORBIDDEN_REPLY.suppliers);
    expect(out).toMatch(/3 ricette su 3 attive/);
    expect(await count(a, 'suppliers')).toBe(before.suppliers);
    expect(await proposals(a)).toBe(before.proposals);
    const settings = body(await a.chat.say('cambia la soglia del burro e dimmi se mi bastano gli ingredienti per la crostata'));
    expect(settings).toContain(FORBIDDEN_REPLY.settings);
    expect(settings).toMatch(/Crostata, 1 dose: sì/);
  });

  it('consultazione e modifica nello stesso messaggio: la prima risponde, la seconda resta una proposta da confermare; doppio tap, un solo piano', async () => {
    const plans = await count(a, 'production_plans');
    const out = await a.chat.say('Che ricette posso fare con le scorte? Domani 2 infornate di crostata');
    expect(body(out)).toMatch(/3 ricette su 3 attive/);
    expect(body(out)).toMatch(/Piano di domani/);
    expect(await count(a, 'production_plans')).toBe(plans);
    // Un «ok» scritto non conferma.
    expect(body(await a.chat.say('ok'))).toMatch(/tocca il pulsante/);
    expect(await count(a, 'production_plans')).toBe(plans);
    const confirm = verbId(out, 'confirm');
    const [first, second] = await Promise.all([a.chat.tap(confirm), a.chat.tap(confirm)]);
    expect(await count(a, 'production_plans')).toBe(plans + 1);
    expect(`${body(first)}\n${body(second)}`).toMatch(/Piano|piano/);
    const again = body(await a.chat.tap(confirm));
    expect(await count(a, 'production_plans')).toBe(plans + 1);
    expect(again).not.toMatch(/Per un problema tecnico/);
    // Il piano aperto NON viene tolto dalle giacenze: la risposta lo dichiara e i numeri restano quelli del saldo.
    const after = body(await a.chat.say('mi bastano gli ingredienti per la crostata?'));
    expect(after).toMatch(/Bastano fino a 100 dosi\./);
    expect(after).toContain(COVERAGE_BASIS);
    // …mentre il fabbisogno DEL PIANO resta la sua domanda.
    expect(body(await a.chat.say('Che cosa manca per il piano di domani?'))).toMatch(/Fabbisogno del piano di domani/);
  });
});

// ── La stessa sequenza dalla route vera del webhook Telegram ──────────────────
const TOKEN = '730000021:sintetico-copertura';
const SECRET = 'sintetico_segreto_webhook_copertura_0123456789';
const BOT = 'BakeryOsCoperturaBot';
interface Sent { chatId: number; text: string; buttons: { text: string; callback_data: string }[] }
const sent: Sent[] = [];
let telegram: http.Server;
const KEYS = ['TELEGRAM_CHANNEL', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET', 'TELEGRAM_BOT_USERNAME', 'TELEGRAM_API_URL',
  'TELEGRAM_TEST_ENGINE', 'TELEGRAM_PILOT_ORG_ID', 'TELEGRAM_PILOT_CHAT_IDS'] as const;
const saved: Partial<Record<(typeof KEYS)[number], string | undefined>> = {};

function fakeTelegram(req: http.IncomingMessage, res: http.ServerResponse) {
  const chunks: Buffer[] = [];
  req.on('data', (chunk: Buffer) => chunks.push(chunk));
  req.on('end', () => {
    const json = (status: number, payload: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(payload)); };
    const url = req.url ?? '';
    const method = url.startsWith(`/bot${TOKEN}/`) ? url.slice(`/bot${TOKEN}/`.length) : null;
    const payload = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    if (method === 'sendMessage') {
      const plain = String(payload.text).replace(/<\/?[bi]>/gu, '').replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&amp;/gu, '&');
      sent.push({ chatId: payload.chat_id, text: plain, buttons: (payload.reply_markup?.inline_keyboard ?? []).flat() });
      return json(200, { ok: true, result: { message_id: sent.length } });
    }
    if (method === 'answerCallbackQuery') return json(200, { ok: true, result: true });
    return json(404, { ok: false });
  });
}
let updateId = randomInt(1_000_000, 900_000_000);
const newChat = () => 820_000_000 + randomInt(0, 79_000_000);
const textUpdate = (chat: number, text: string) => ({ update_id: ++updateId, message: { chat: { id: chat, type: 'private' }, from: { id: chat, is_bot: false }, text } });
async function post(update: unknown, secret: string | null = SECRET): Promise<{ status: number; replies: Sent[]; text: string }> {
  const from = sent.length;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (secret !== null) headers['x-telegram-bot-api-secret-token'] = secret;
  const response = await POST(new Request('http://localhost/api/webhooks/telegram', { method: 'POST', headers, body: JSON.stringify(update) }));
  await drainTelegramBackground();
  const replies = sent.slice(from);
  return { status: response.status, replies, text: replies.map((r) => r.text).join('\n---\n') };
}
async function linkFromSite(site: World['site'], chat: number) {
  const { code } = await site(() => startLink('telegram'));
  const { status, text } = await post(textUpdate(chat, `COLLEGA ${code.slice(0, 4)} ${code.slice(4)}`));
  expect(status).toBe(200);
  expect(text).toMatch(/Collegamento riuscito/);
}

describe('9 · dal webhook Telegram alla risposta (route vera, Telegram finto locale)', () => {
  let ownerChat: number;
  let viewerChat: number;
  let otherChat: number;

  beforeAll(async () => {
    telegram = http.createServer(fakeTelegram);
    await new Promise<void>((resolve) => telegram.listen(0, '127.0.0.1', resolve));
    for (const key of KEYS) { saved[key] = process.env[key]; delete process.env[key]; }
    Object.assign(process.env, {
      TELEGRAM_CHANNEL: 'production', TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_WEBHOOK_SECRET: SECRET, TELEGRAM_BOT_USERNAME: BOT,
      TELEGRAM_API_URL: `http://127.0.0.1:${(telegram.address() as AddressInfo).port}`,
    });
    ownerChat = newChat(); viewerChat = newChat(); otherChat = newChat();
    await linkFromSite(a.site, ownerChat);
    await linkFromSite(viewer.site, viewerChat);
    await linkFromSite(b.site, otherChat);
  }, 120_000);
  afterAll(async () => {
    for (const key of KEYS) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
    await new Promise<void>((resolve) => telegram.close(() => resolve()));
  });

  it('la sequenza della schermata: giacenza della farina, poi le ricette coperte, poi «E per la crostata?»', async () => {
    const before = { proposals: await proposals(a), movements: await movements(a) };
    const flour = await post(textUpdate(ownerChat, 'Quanto farina ho?'));
    expect(flour.status).toBe(200);
    expect(flour.text).toMatch(/Farina 00: 50\s?kg/);
    const recipes = await post(textUpdate(ownerChat, QUESTION));
    show('Telegram · pasticceria A · seconda risposta', recipes.text);
    expect(recipes.status).toBe(200);
    NOT_HELP(recipes.text);
    expect(recipes.text).toMatch(/almeno una dose intera di 3 ricette su 3 attive:/);
    expect(recipes.text).toMatch(/• Brioche \(fino a 24 dosi\)/);
    expect(recipes.text).toContain(COVERAGE_BASIS);
    expect(recipes.replies.every((r) => r.buttons.length === 0)).toBe(true);
    expect(recipes.replies.every((r) => r.chatId === ownerChat)).toBe(true);
    const follow = await post(textUpdate(ownerChat, 'E per la crostata?'));
    expect(follow.text).toMatch(/Crostata, 1 dose: sì/);
    const missing = await post(textUpdate(ownerChat, 'Che cosa mi manca per fare 200 infornate di crostata?'));
    expect(missing.text).toMatch(/• Farina 00: servono 80 kg, in magazzino 50 kg → mancano 30 kg/);
    expect(await proposals(a)).toBe(before.proposals);
    expect(await movements(a)).toBe(before.movements);
  });

  it('il viewer legge dal suo Telegram; l\'altra pasticceria vede le proprie scorte; il filo non passa da una chat all\'altra', async () => {
    const seen = await post(textUpdate(viewerChat, 'Mi bastano gli ingredienti per fare la crostata?'));
    expect(seen.text).toMatch(/Crostata, 1 dose: sì/);
    const other = await post(textUpdate(otherChat, QUESTION));
    expect(other.text).toMatch(/non bastano per una dose intera di 2 ricette su 3 attive; per l'altra non posso dirlo/);
    expect(other.text).not.toMatch(/fino a 24 dosi/);
    await post(textUpdate(ownerChat, QUESTION));
    const crossed = await post(textUpdate(otherChat, 'e per 3 infornate?'));
    // B aveva chiesto l'elenco (nessuna ricetta sola): «3 infornate» di che cosa? Si chiede, non si prende la chat di A.
    expect(crossed.text).toMatch(/non ho una domanda recente a cui collegarla/);
  });

  it('segreto sbagliato: 403, nessuna lettura e nessuna risposta', async () => {
    const spy = vi.spyOn(production, 'getRecipeCoverage');
    const { status, replies } = await post(textUpdate(ownerChat, QUESTION), 'un-altro-segreto');
    expect(status).toBe(403);
    expect(replies).toHaveLength(0);
    expect(spy).not.toHaveBeenCalled();
  });

  it('una chat non collegata non riceve nessun dato', async () => {
    const stranger = newChat();
    const { status, text } = await post(textUpdate(stranger, QUESTION));
    expect(status).toBe(200);
    expect(text).not.toMatch(/Brioche|Crostata|kg|ricette su/);
  });

  it('nessuna ricetta fattibile: «Quanto farina ho?» poi la domanda, dalla pasticceria B (0,5 kg di farina, burro scarso, zucchero mai registrato)', async () => {
    const before = { proposals: await proposals(b), movements: await movements(b) };
    const flour = await post(textUpdate(otherChat, 'Quanto farina ho?'));
    expect(flour.status).toBe(200);
    expect(flour.text).toMatch(/Farina 00: 0,5\s?kg/);
    const recipes = await post(textUpdate(otherChat, QUESTION));
    show('Telegram · pasticceria B · seconda risposta (nessuna ricetta fattibile)', recipes.text);
    expect(recipes.status).toBe(200);
    NOT_HELP(recipes.text);
    expect(recipes.text.split('\n')[0]).toBe('Secondo le giacenze registrate gli ingredienti non bastano per una dose intera di 2 ricette su 3 attive; per l\'altra non posso dirlo, mancano dei dati.');
    expect(recipes.text).toMatch(/Non bastano per: Brioche \(mancano .*\), Cornetti vuoti \(mancano? .*\)\./);
    expect(recipes.text).toMatch(/Non riesco a valutare: Crostata \(manca il saldo di Zucchero\)\./);
    expect(recipes.text).not.toMatch(/fino a \d+ dosi|50\s?kg/);
    expect(recipes.text).toContain(COVERAGE_BASIS);
    expect(recipes.replies.every((r) => r.buttons.length === 0 && r.chatId === otherChat)).toBe(true);
    // È una consultazione anche quando non c'è nulla da fare: nessuna proposta, nessun movimento.
    expect(await proposals(b)).toBe(before.proposals);
    expect(await movements(b)).toBe(before.movements);
  });

  it('accesso tolto fra la lettura e la consegna: su Telegram parte solo l\'avviso', async () => {
    const m = await addMember(a, 'baker', { link: false });
    const chat = newChat();
    await linkFromSite(m.site, chat);
    const real = production.getRecipeCoverage;
    vi.spyOn(production, 'getRecipeCoverage').mockImplementationOnce(async (raw) => {
      const report = await real(raw);
      await a.site(() => team.removeMember({ userId: m.userId }));
      return report;
    });
    const { status, text } = await post(textUpdate(chat, QUESTION));
    expect(status).toBe(200);
    expect(text).toBe(notMemberNotice('telegram'));
  });
});

describe('10 · scorte in kg e dosi in grammi: nessun arrotondamento prima del confronto', () => {
  // Vaniglia a ZERO registrato e 0,4 g per dose di glassa; cannella a 2 g e 1,4 g per dose di frollini. I saldi
  // sono contati in GRAMMI con il servizio vero, come dal sito: il database li tiene in kg (0 e 0,002).
  // Arrotondare a 3 decimali prima del confronto faceva 0,0004 kg = 0 (glassa «coperta» con il saldo a zero)
  // e 0,0014 kg = 0,001 (frollini «fino a 2 dosi», ma due dosi «non bastano»).
  let k: World;
  let cannella: string;
  let glassa: string;
  let frollini: string;
  let planId: string;

  beforeAll(async () => {
    k = await createWorld('cov-k', { stock: false });
    const ids = await k.site(async () => ({
      vaniglia: (await catalog.createIngredient({ name: 'Vaniglia Bourbon', unit: 'kg', supplierId: null, unitPrice: '300' })).id,
      cannella: (await catalog.createIngredient({ name: 'Cannella', unit: 'kg', supplierId: null, unitPrice: '40' })).id,
    }));
    cannella = ids.cannella;
    await k.site(async () => {
      glassa = (await catalog.createRecipe({ name: 'Glassa', basePortions: 10, ingredients: [{ ingredientProductId: ids.vaniglia, quantity: '0.4', unit: 'g', sortOrder: 0 }] })).id;
      frollini = (await catalog.createRecipe({ name: 'Frollini', basePortions: 30, ingredients: [{ ingredientProductId: ids.cannella, quantity: '1.4', unit: 'g', sortOrder: 0 }] })).id;
    });
    // Zero REGISTRATO: su un ingrediente mai contato un conteggio a 0 è respinto («già allineato»).
    await counted(k, ids.vaniglia, '1', 'g');
    await counted(k, ids.vaniglia, '0', 'g');
    await counted(k, ids.cannella, '2', 'g');
    expect(await stockOf(k, ids.vaniglia)).toBe(0);
    expect(await stockOf(k, ids.cannella)).toBe(0.002);
  }, 120_000);

  it('0,4 g per dose e saldo zero: la glassa è scoperta e la mancanza si legge', async () => {
    const before = [await proposals(k), await movements(k)];
    const out = body(await k.chat.say('mi bastano gli ingredienti per la glassa?'));
    expect(out).toMatch(/^Glassa, 1 dose: no, secondo le giacenze registrate gli ingredienti non bastano\.$/m);
    expect(out).toContain('• Vaniglia Bourbon: servono 0,0004 kg, in magazzino 0 kg → mancano 0,0004 kg');
    expect([await proposals(k), await movements(k)]).toEqual(before);
  });

  it('2 g a magazzino e 1,4 g per dose: i frollini si fanno una volta sola, e due dosi non bastano', async () => {
    const before = [await proposals(k), await movements(k)];
    const list = body(await k.chat.say(QUESTION));
    expect(list).toMatch(/^• Frollini$/m);
    expect(list).not.toMatch(/Frollini \(fino a/);
    expect(list).toMatch(/Non bastano per: Glassa \(manca Vaniglia Bourbon\)\./);
    const one = body(await k.chat.say('mi bastano gli ingredienti per i frollini?'));
    expect(one).toMatch(/^Frollini, 1 dose: sì, secondo le giacenze registrate gli ingredienti bastano\.$/m);
    expect(one).not.toMatch(/Bastano fino a/);
    // La domanda successiva sulle due dosi, e la stessa scritta per intero: lo stesso esito.
    for (const question of ['e per 2 dosi?', 'posso fare 2 dosi di frollini?']) {
      const two = body(await k.chat.say(question));
      expect(two, question).toMatch(/^Frollini, 2 dosi: no, secondo le giacenze registrate gli ingredienti non bastano\. Bastano per 1 dose\.$/m);
      expect(two, question).toContain('• Cannella: servono 0,0028 kg, in magazzino 0,002 kg → mancano 0,0008 kg');
    }
    expect([await proposals(k), await movements(k), await stockOf(k, cannella)]).toEqual([...before, 0.002]);
  });

  it('il fabbisogno del piano di domani, con le stesse scorte: le mancanze si leggono, niente «copre tutto»', async () => {
    // Prima l'arrotondamento a 3 decimali dava 0 kg di vaniglia e 0,003 kg di cannella contro 0,002: una sola
    // mancanza, «mancano 0,001 kg», e la vaniglia «coperta» a saldo zero.
    const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date(Date.now() + 24 * 3600 * 1000));
    planId = (await k.site(() => production.createPlan({ planDate: tomorrow, notes: '', items: [{ recipeId: glassa, batchCount: 1, sortOrder: 0 }, { recipeId: frollini, batchCount: 2, sortOrder: 1 }] }))).id;
    const before = [await proposals(k), await movements(k)];
    const out = body(await k.chat.say('Che cosa manca per il piano di domani?'));
    expect(out).toContain('• Vaniglia Bourbon: servono 0,0004 kg, in magazzino 0 kg → mancano 0,0004 kg');
    expect(out).toContain('• Cannella: servono 0,0028 kg, in magazzino 0,002 kg → mancano 0,0008 kg');
    expect(out).toMatch(/Mancano 2 ingredienti\./);
    expect(out).not.toMatch(/Il magazzino copre tutto/);
    expect([await proposals(k), await movements(k)]).toEqual(before);
  });

  it('l\'anteprima di «Conferma produzione» dello stesso piano (sito): consumi sotto il grammo e le stesse mancanze', async () => {
    // Prima l'anteprima arrotondava a 3 decimali: la vaniglia (0,0004 kg) spariva dai consumi e dalle mancanze,
    // la cannella risultava −0,003 kg con saldo dopo −0,001 kg, mentre la RPC scarica 0,0004 e 0,0028 kg.
    const before = [await proposals(k), await movements(k)];
    const pre = await k.site(() => production.getPlanPreflight(planId));
    const byName = new Map(pre.consumption.map((c) => [c.ingredientName, c]));
    expect(byName.get('Vaniglia Bourbon')?.quantity).toBeCloseTo(0.0004, 9);
    expect(byName.get('Vaniglia Bourbon')?.stockAfter).toBeCloseTo(-0.0004, 9);
    expect(byName.get('Cannella')?.quantity).toBeCloseTo(0.0028, 9);
    expect(byName.get('Cannella')?.stockAfter).toBeCloseTo(-0.0008, 9);
    const shortages = pre.exceptions.flatMap((e) => (e.kind === 'insufficient_stock' ? [[e.ingredientName, Number(e.shortage.toFixed(7))]] : []));
    expect(shortages.sort()).toEqual([['Cannella', 0.0008], ['Vaniglia Bourbon', 0.0004]]);
    expect([await proposals(k), await movements(k)]).toEqual(before);
  });
});
