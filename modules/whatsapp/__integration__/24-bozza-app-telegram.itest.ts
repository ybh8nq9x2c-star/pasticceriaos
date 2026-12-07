// La simulazione nata nell'APP diventa una bozza sul server (098) e continua in chat con «riprendi»; quella nata in
// chat si corregge nell'app. Motore, registro, servizi, RLS e trigger veri sullo stack Supabase locale; solo dati
// @example.test.
//
// Si prova ciò che la bozza promette: proprietario, organizzazione, revisione, scadenza ed esito sulla riga;
// l'indirizzo che la identifica letto solo da chi l'ha aperta; l'interruzione (la si ritrova in Oggi e in chat);
// due dispositivi sulla stessa bozza; la revisione superata che non salva; il doppio tocco che non ripete; il
// collegamento revocato che chiude le proposte della chat e lascia le bozze dell'app; il cambio di ruolo; chi
// consulta, che simula senza riga; il collega, che non vede la bozza ma il piano confermato; chi non ha collegato
// Telegram, che lavora nell'app uguale. Poi l'agente nelle pagine: stesse risposte della chat, con la sessione.
import { beforeAll, describe, expect, it } from 'vitest';
import { NotFoundError } from '@/lib/errors';
import * as customers from '@/modules/customers/service';
import * as production from '@/modules/production/service';
import type { CheckPayload } from '../handlers/simulation';
import { revokeLink } from '../link';
import { listMyProposals } from '../site';
import { askAgent } from '../site-agent';
import {
  getLinkedSimulation, myOpenSimulation, reviseLinkedSimulation, saveAppSimulation, saveLinkedSimulation, startAppSimulation,
} from '../site-simulation';
import { addMember, body, buttonsOf, count, createWorld, verbId, type Member, type World } from './world';

const rome = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(d);
const day = (n: number) => rome(new Date(Date.now() + n * 24 * 3600 * 1000));
const key = () => crypto.randomUUID();
/** «10/12»: il giorno scritto in chat come lo scrive il banco. */
const dm = (n: number) => { const [, m, d] = day(n).split('-'); return `${d}/${m}`; };

function brioche(world: World, planDate: string, pieces: number): CheckPayload {
  return {
    planDate, existing: null,
    items: [{ recipeId: world.recipes.brioche, recipeName: 'Brioche', batchCount: Math.ceil(pieces / 20), requestedPieces: pieces, piecesPerBatch: 20, line: `Brioche · ${pieces} pezzi` }],
  };
}
type Site = Pick<Member, 'site'>;
const seen = async (who: Site, world: World, planDate: string) =>
  (await who.site(() => production.loadSimulationWorld({ planDate, recipeIds: [world.recipes.brioche] }))).fingerprint;
async function start(who: Site, world: World, planDate: string, pieces: number, requestKey = key()) {
  const out = await who.site(async () => startAppSimulation(brioche(world, planDate, pieces), requestKey, await production.loadSimulationWorld({ planDate, recipeIds: [world.recipes.brioche] }).then((r) => r.fingerprint)));
  if (out.outcome !== 'started') throw new Error(`bozza non nata: ${out.message}`);
  return out.simulation;
}
const row = async (world: World, id: string) => {
  const { data, error } = await world.db.from('whatsapp_proposals').select('id, link_id, user_id, organization_id, status, revision, expires_at, request_key').eq('id', id).single();
  if (error) throw new Error(error.message);
  return data as { id: string; link_id: string | null; user_id: string; organization_id: string; status: string; revision: number; expires_at: string; request_key: string };
};
const plansOn = async (world: World, planDate: string) => {
  const { data, error } = await world.db.from('production_plans').select('id, status, production_plan_items(batch_count)')
    .eq('organization_id', world.orgId).eq('plan_date', planDate).neq('status', 'cancelled');
  if (error) throw new Error(error.message);
  return (data ?? []).map((p) => (p as { production_plan_items: { batch_count: number }[] }).production_plan_items.map((i) => i.batch_count).join('+'));
};
const appDrafts = (world: World, userId: string) => count(world, 'whatsapp_proposals', (q) => q.eq('user_id', userId).is('link_id', null));

let w: World;
let other: World;
let baker: Member;
let viewer: Member;
let solo: Member;

beforeAll(async () => {
  w = await createWorld('bozza');
  other = await createWorld('bozza-b');
  baker = await addMember(w, 'baker');
  viewer = await addMember(w, 'viewer');
  // Chi non ha collegato Telegram: nessuna chat, lavora solo nell'app.
  solo = await addMember(w, 'baker', { link: false });
});

describe('nata nell\'app, interrotta, ripresa in chat', () => {
  let id: string;
  const D = day(1);

  it('la prima correzione la fa nascere sul server: riga senza chat, del titolare, revisione 1, 12 ore; il doppio tocco ritrova la stessa', async () => {
    const before = await appDrafts(w, w.ownerId);
    const requestKey = key();
    const sim = await start(w, w, D, 60, requestKey);
    id = sim.proposalId;
    expect(sim).toMatchObject({ status: 'live', where: 'app', revision: 1 });
    const r = await row(w, id);
    expect(r).toMatchObject({ link_id: null, user_id: w.ownerId, organization_id: w.orgId, status: 'open', revision: 1, request_key: requestKey });
    const hours = (new Date(r.expires_at).getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(11.9);
    expect(hours).toBeLessThanOrEqual(12);
    // Stessa pagina, stesso tocco ripetuto: nessuna seconda riga.
    expect((await start(w, w, D, 60, requestKey)).proposalId).toBe(id);
    expect(await appDrafts(w, w.ownerId)).toBe(before + 1);
    // Nessun piano finché non si salva.
    expect(await plansOn(w, D)).toEqual([]);
  });

  it('interruzione: la si ritrova in Oggi e in «Da confermare», come bozza dell\'app', async () => {
    expect(await w.site(() => myOpenSimulation(D))).toMatchObject({ proposalId: id, where: 'app' });
    const listed = await w.site(() => listMyProposals());
    expect(listed.find((p) => p.id === id)).toMatchObject({ where: 'app', actionId: 'production.plan_check' });
  });

  it('«riprendi» in chat: la lega a questa chat, la rifà con i dati di adesso, sale di revisione e mostra i pulsanti', async () => {
    const out = await w.chat.say('riprendi');
    const said = body(out);
    expect(said).toMatch(/Riprendo la simulazione per domani, .+, aperta nell'app: l'ho rifatta con saldo, piano e arrivi di adesso\./u);
    expect(said).toMatch(/60 brioche/u);
    expect(buttonsOf(out).buttons.map((b) => b.title)).toEqual(['Salva piano', 'Modifica quantità', 'Apri nell\'app']);
    const r = await row(w, id);
    expect(r.link_id).not.toBeNull();
    expect(r.revision).toBe(3);
    expect(await w.site(() => getLinkedSimulation(id))).toMatchObject({ where: 'chat', status: 'live', revision: 3 });
  });

  it('la pagina rimasta aperta con la revisione vecchia non corregge e non salva: riceve la versione di adesso', async () => {
    const revised = await w.site(() => reviseLinkedSimulation(id, 1, brioche(w, D, 80)));
    expect(revised).toMatchObject({ outcome: 'changed', simulation: { revision: 3, where: 'chat' } });
    expect(await w.site(() => saveLinkedSimulation(id, 1))).toMatchObject({ outcome: 'changed' });
    expect(await plansOn(w, D)).toEqual([]);
  });

  it('il tocco in chat salva una volta; il secondo dice «Già fatto»; la pagina vede l\'esito', async () => {
    const out = await w.chat.say('riprendi');
    const confirm = verbId(out, 'confirm');
    expect(body(await w.chat.tap(confirm))).toMatch(/salvato in bozza/u);
    expect(body(await w.chat.tap(confirm))).toMatch(/Già fatto/u);
    expect(await plansOn(w, D)).toEqual(['3']);
    expect(await w.site(() => getLinkedSimulation(id))).toMatchObject({ status: 'applied' });
    // Niente più da riprendere per quel giorno.
    expect(body(await w.chat.say(`riprendi ${'domani'}`))).toMatch(/Non hai simulazioni da riprendere/u);
  });
});

describe('due dispositivi sulla stessa bozza', () => {
  const D = day(2);
  let id: string;

  it('il secondo dispositivo riprende la bozza aperta per quel giorno (revisione nuova): il primo non sovrascrive e non salva la versione vecchia', async () => {
    const a = await start(w, w, D, 20);
    const b = await start(w, w, D, 40);
    id = a.proposalId;
    expect(b.proposalId).toBe(id);
    expect(b.revision).toBe(2);
    const stale = await w.site(() => reviseLinkedSimulation(id, 1, brioche(w, D, 60)));
    expect(stale).toMatchObject({ outcome: 'changed', simulation: { revision: 2 } });
    expect((stale as { simulation: { payload: CheckPayload } }).simulation.payload.items[0].requestedPieces).toBe(40);
    expect(await w.site(() => saveLinkedSimulation(id, 1))).toMatchObject({ outcome: 'changed' });
  });

  it('salva chi ha la revisione di adesso; l\'altro, ripetendo, trova l\'esito già scritto: un piano solo', async () => {
    expect(await w.site(() => saveLinkedSimulation(id, 2))).toMatchObject({ outcome: 'applied' });
    expect(await w.site(() => saveLinkedSimulation(id, 2))).toMatchObject({ outcome: 'applied' });
    expect(await plansOn(w, D)).toEqual(['2']);
  });
});

describe('nata in chat, corretta nell\'app: il pulsante vecchio in chat non salva', () => {
  const D = day(3);

  it('la correzione nell\'app è una revisione nuova; il tocco vecchio mostra la versione di adesso e non salva', async () => {
    const asked = await w.chat.say(`Per il ${dm(3)} riesco a fare 20 brioche?`);
    const old = verbId(asked, 'confirm');
    const id = old.split(':')[1] ?? '';
    const sim = await w.site(() => getLinkedSimulation(id));
    expect(sim).toMatchObject({ where: 'chat', status: 'live' });
    expect(sim.payload.planDate).toBe(D);
    const revised = await w.site(() => reviseLinkedSimulation(id, sim.revision!, brioche(w, D, 40)));
    expect(revised).toMatchObject({ outcome: 'revised' });
    const tap = await w.chat.tap(old);
    expect(body(tap)).toMatch(/Questa simulazione è stata cambiata nell'app: il pulsante di prima non vale più/u);
    expect(body(tap)).toMatch(/40 brioche/u);
    expect(await plansOn(w, D)).toEqual([]);
    // Il pulsante della versione di adesso salva, una volta.
    const now = verbId(tap, 'confirm');
    expect(body(await w.chat.tap(now))).toMatch(/salvato in bozza/u);
    expect(body(await w.chat.tap(now))).toMatch(/Già fatto/u);
    expect(await plansOn(w, D)).toEqual(['2']);
  });
});

describe('chi consulta, il collega, chi non ha Telegram, un\'altra pasticceria', () => {
  const D = day(4);
  let bakerDraft: string;

  it('chi consulta simula nella pagina ma non fa nascere righe; in chat non ha nulla da riprendere', async () => {
    const before = await count(w, 'whatsapp_proposals', (q) => q.eq('user_id', viewer.userId));
    const fp = await seen(viewer, w, D);
    const out = await viewer.site(() => startAppSimulation(brioche(w, D, 20), key(), fp));
    expect(out.outcome).toBe('closed');
    expect(await count(w, 'whatsapp_proposals', (q) => q.eq('user_id', viewer.userId))).toBe(before);
    expect(body(await viewer.chat.say('riprendi'))).toMatch(/Non hai simulazioni da riprendere/u);
    // Simulare sì, in sola lettura.
    expect(body(await viewer.chat.say('Per domani riesco a fare 20 brioche?'))).toMatch(/sola lettura/u);
  });

  it('la bozza del collega non esiste per il titolare (né per indirizzo né con «riprendi»); il piano confermato sì', async () => {
    bakerDraft = (await start(baker, w, D, 20)).proposalId;
    await expect(w.site(() => getLinkedSimulation(bakerDraft))).rejects.toBeInstanceOf(NotFoundError);
    expect((await w.site(() => listMyProposals())).map((p) => p.id)).not.toContain(bakerDraft);
    expect(body(await w.chat.say('riprendi'))).not.toMatch(new RegExp(D));
    const saved = await baker.site(() => saveLinkedSimulation(bakerDraft, 1));
    expect(saved).toMatchObject({ outcome: 'applied' });
    expect((await w.site(() => production.getPlanForDate(D)))?.items.map((i) => i.batchCount)).toEqual([1]);
  });

  it('un\'altra pasticceria non legge la bozza, nemmeno conoscendone l\'indirizzo', async () => {
    const mine = (await start(w, w, day(5), 20)).proposalId;
    await expect(other.site(() => getLinkedSimulation(mine))).rejects.toBeInstanceOf(NotFoundError);
    await expect(other.site(() => reviseLinkedSimulation(mine, 1, brioche(other, day(5), 40)))).rejects.toBeInstanceOf(NotFoundError);
  });

  it('chi non ha collegato Telegram lavora nell\'app uguale: bozza, interruzione, salvataggio con la stessa chiave una volta sola', async () => {
    const S = day(6);
    const requestKey = key();
    const sim = await start(solo, w, S, 20, requestKey);
    expect(await solo.site(() => myOpenSimulation(S))).toMatchObject({ proposalId: sim.proposalId, where: 'app' });
    const fp = await seen(solo, w, S);
    expect(await solo.site(() => saveAppSimulation(brioche(w, S, 20), requestKey, fp))).toMatchObject({ outcome: 'applied' });
    expect(await solo.site(() => saveAppSimulation(brioche(w, S, 20), requestKey, fp))).toMatchObject({ outcome: 'applied' });
    expect(await plansOn(w, S)).toEqual(['1']);
    expect((await row(w, sim.proposalId)).status).toBe('applied');
  });
});

describe('scadenza, cambio di ruolo, collegamento revocato', () => {
  it('bozza scaduta: «riprendi» lo dice e non la lega; la pagina la mostra come copia', async () => {
    const S = day(7);
    const id = (await start(w, w, S, 20)).proposalId;
    const { error } = await w.db.from('whatsapp_proposals').update({ expires_at: new Date(Date.now() - 60_000).toISOString() }).eq('id', id);
    if (error) throw new Error(error.message);
    expect(body(await w.chat.say(`riprendi ${dm(7)}`))).toMatch(/è scaduta \(le bozze dell'app valgono 12 ore\)/u);
    expect((await row(w, id)).link_id).toBeNull();
    expect(await w.site(() => getLinkedSimulation(id))).toMatchObject({ status: 'closed', note: expect.stringMatching(/La bozza è scaduta/u) });
  });

  it('cambio di ruolo: chi è passato a consultare non riprende la bozza e non la salva; il rifiuto è l\'esito, nulla è scritto', async () => {
    const S = day(8);
    const id = (await start(baker, w, S, 20)).proposalId;
    const set = async (role: string) => {
      const { error } = await w.db.from('org_members').update({ role }).eq('organization_id', w.orgId).eq('user_id', baker.userId);
      if (error) throw new Error(error.message);
    };
    await set('viewer');
    try {
      // In chat: rifiuto, e la bozza resta com'era (senza chat, aperta).
      expect(body(await baker.chat.say(`riprendi ${dm(8)}`))).toMatch(/sola lettura|non puoi|Non posso/u);
      expect(await row(w, id)).toMatchObject({ link_id: null, status: 'open' });
      // Dalla pagina rimasta aperta: la stessa conferma della chat rifiuta e scrive l'esito; nessun piano.
      expect(await baker.site(() => saveLinkedSimulation(id, 1))).toMatchObject({ outcome: 'closed' });
      expect((await row(w, id)).status).toBe('failed');
      expect(await plansOn(w, S)).toEqual([]);
    } finally {
      await set('baker');
    }
    // Di nuovo chi produce: la pagina mostra la copia con le stesse quantità e una bozza nuova riparte da lì.
    expect(await baker.site(() => getLinkedSimulation(id))).toMatchObject({ status: 'closed', note: expect.stringMatching(/non era riuscito/u) });
    const again = await start(baker, w, S, 20);
    expect(again.proposalId).not.toBe(id);
    expect(await baker.site(() => saveLinkedSimulation(again.proposalId, again.revision!))).toMatchObject({ outcome: 'applied' });
    expect(await plansOn(w, S)).toEqual(['1']);
  });

  it('collegamento revocato: la proposta legata alla chat si chiude, la bozza dell\'app resta e si salva dall\'app', async () => {
    const inChat = await baker.chat.say(`Per il ${dm(16)} riesco a fare 24 cornetti?`);
    const chatId = verbId(inChat, 'confirm').split(':')[1] ?? '';
    const appId = (await start(baker, w, day(9), 20)).proposalId;
    await baker.site(() => revokeLink('whatsapp'));
    expect((await row(w, chatId)).status).toBe('revoked');
    expect((await row(w, appId)).status).toBe('open');
    expect(await baker.site(() => getLinkedSimulation(chatId))).toMatchObject({ status: 'closed', note: expect.stringMatching(/revocato/u) });
    expect(await baker.site(() => saveLinkedSimulation(appId, 1))).toMatchObject({ outcome: 'applied' });
    expect(await plansOn(w, day(9))).toEqual(['1']);
  });

  it('tetto: oltre cinque bozze aperte nell\'app le più vecchie smettono di valere', async () => {
    const ids: string[] = [];
    for (let n = 10; n < 16; n++) ids.push((await start(solo, w, day(n), 20)).proposalId);
    const statuses = await Promise.all(ids.map(async (id) => (await row(w, id)).status));
    expect(statuses.filter((s) => s === 'open')).toHaveLength(5);
    expect(statuses[0]).toBe('superseded');
  });
});

describe('l\'agente nelle pagine: le risposte della chat, con la sessione del sito', () => {
  it('«Verifica i ritiri di domani» e «Verifica cosa manca»: righe della chat, azioni dell\'app, nessuna scrittura', async () => {
    await w.site(async () => {
      const { id } = await customers.createCustomerOrder({ customerName: 'Bar Centrale', pickupDate: day(1), pickupTime: '07:30', items: [{ recipeId: w.recipes.brioche, description: 'Brioche', quantity: 30 }] });
      await customers.changeCustomerOrderStatus(id, { status: 'confirmed' });
    });
    const before = await count(w, 'whatsapp_proposals', (q) => q.eq('organization_id', w.orgId));
    const pickups = await w.site(() => askAgent({ question: 'ritiri.domani' }));
    expect(pickups.lines[0]).toMatch(/Ritiri di domani/u);
    expect(pickups.lines.join('\n')).toMatch(/07:30 Bar Centrale 30/u);
    // Stessa risposta che in chat alla stessa domanda (stesse righe, senza l'indirizzo pubblico).
    const chatSaid = body(await w.chat.say('Ho coperto tutti i ritiri di domani?'));
    for (const line of pickups.lines) expect(chatSaid).toContain(line);
    expect(pickups.lines.join('\n')).not.toMatch(/https?:/u);
    expect(pickups.actions.at(-1)).toEqual({ label: 'Apri i ritiri del giorno', href: `/inventory/ritiri?data=${day(1)}` });
    const plan = await w.site(() => production.getPlanForDate(day(1)));
    const gaps = await w.site(() => askAgent({ question: 'piano.manca', planId: plan!.id }));
    expect(gaps.lines[0]).toMatch(/brioche/iu);
    expect(gaps.lines.join('\n')).not.toMatch(/sola lettura/u);
    expect(gaps.actions).toEqual([{ label: 'Apri la verifica completa', href: `/production/simula?piano=${plan!.id}` }]);
    // Chi consulta riceve le stesse righe, con la nota della sola lettura.
    expect((await viewer.site(() => askAgent({ question: 'piano.manca', planId: plan!.id }))).lines.join('\n')).toMatch(/sola lettura/u);
    // Un'altra pasticceria non legge il piano.
    await expect(other.site(() => askAgent({ question: 'piano.manca', planId: plan!.id }))).rejects.toThrow();
    expect(await count(w, 'whatsapp_proposals', (q) => q.eq('organization_id', w.orgId))).toBe(before);
  });
});
