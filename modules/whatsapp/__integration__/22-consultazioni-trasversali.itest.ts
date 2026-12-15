// Consultazioni trasversali dalla chat fino al dato.
//
// L'inventario chat ↔ sito (reports/agent-chat/inventory.json) passa qui dal MOTORE condiviso con dati
// locali veri (Supabase locale: servizi, RLS, trigger) e poi dalla ROUTE vera del webhook Telegram con
// un finto Telegram locale. Si prova che ogni consultazione arriva a un dato o a una domanda (mai all'aiuto
// generico, mai a un guasto), per il titolare e per il viewer; che i rimandi al sito, i dati non registrati
// e i rifiuti sono testo e non aprono nulla; che le proposte restano proposte (un «ok» scritto non applica
// niente, un doppio tocco applica una volta); che due pasticcerie con gli stessi nomi vedono ciascuna i
// propri dati; che chi perde l'accesso prima della consegna non riceve dati. Solo identità @example.test.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as catalogService from '@/modules/catalog/service';
import * as team from '@/modules/identity/team';
import type { ActionContext } from '../contract';
import { GUIDE } from '../guide';
import type { OutMessage } from '../meta';
import { FORBIDDEN_REPLY, runRead } from '../registry';
import { notMemberNotice } from '../render';
import { fakeTelegram } from './telegram-fake';
import { addMember, body, count, createWorld, stockOf, verbId, WEB_UNDER_TEST, type Chat, type Member, type World } from './world';

interface Case { id: string; said: string; after?: string; status: string; expect: string[] }
const inventory = (JSON.parse(readFileSync(join(process.cwd(), 'reports/agent-chat/inventory.json'), 'utf8')) as { cases: Case[] }).cases;
const consultations = inventory.filter((c) => ['chat', 'partial'].includes(c.status) && c.expect.every((s) => /^(?:read|question):/u.test(s) || s === 'explain'));
const writes = inventory.filter((c) => c.status === 'chat' && c.expect.some((s) => s.startsWith('propose:')));
const answers = inventory.filter((c) => ['site_only', 'not_recorded', 'refused', 'explained', 'courtesy', 'help'].includes(c.status));

const TECH = 'Per un problema tecnico';
const CONFIRM_WORD = /^(?:ok|va bene|si|sì|confermo)$/iu;
const reachesData = (text: string, id: string) => {
  expect(text, id).not.toContain('Non ho capito. Prova così');
  expect(text, id).not.toContain(TECH);
  expect(text, id).not.toContain('Non riesco a darti questo dato');
  expect(text.trim().length, id).toBeGreaterThan(0);
};
const guide = (id: string) => GUIDE.find((g) => g.id === id)!.reply;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
const ctxOf = (w: Pick<World, 'orgId' | 'ownerId'>, userId = w.ownerId): ActionContext => ({
  today: today(), now: new Date(), userId, organizationId: w.orgId, catalog: { recipes: [], ingredients: [], suppliers: [] }, source: null,
  requestKey: '00000000-0000-4000-8000-000000000022',
});

const proposals = (w: World) => count(w, 'whatsapp_proposals');
const effects = async (w: World) => ({
  movements: await count(w, 'inventory_movements'), plans: await count(w, 'production_plans'),
  sales: await count(w, 'sales'), bookings: await count(w, 'customer_orders'),
});
/** Una proposta confermata col pulsante, come farebbe la persona: crea movimenti veri. */
async function confirmFromChat(w: World, said: string) {
  const out = await w.chat.say(said);
  await w.chat.tap(verbId(out, 'confirm'));
}
/** Spezza il filo della conversazione: la domanda che segue parte da zero. */
const fresh = (chat: Chat) => chat.say('grazie');
/** Chiude una proposta rimasta aperta, con il suo pulsante «Annulla». */
async function dismiss(chat: Chat, out: OutMessage[]) {
  if (out.some((m) => m.type === 'buttons' && m.buttons.some((x) => x.id.endsWith(':cancel')))) await chat.tap(verbId(out, 'cancel'));
}

let a: World;   // pasticceria con consumi e scarti registrati
let b: World;   // stessi nomi, dati diversi
let viewer: Member;

beforeAll(async () => {
  a = await createWorld('lk-a');
  b = await createWorld('lk-b');
  viewer = await addMember(a, 'viewer');
  // Movimenti veri, dalla chat con il pulsante: A sforna una dose di brioche e butta 2 kg di burro; B sforna due dosi.
  await confirmFromChat(a, 'ho sfornato 20 brioche');
  await confirmFromChat(a, 'ho buttato 2 kg di burro');
  await confirmFromChat(b, 'ho sfornato 40 brioche');
  // B: stessi nomi, dati diversi (preparazione con il service role, come negli altri collaudi).
  const prepared = await Promise.all([
    b.db.from('ingredient_products').update({ supplier_id: b.suppliers.rossiA }).eq('id', b.ingredients.burro),
    b.db.from('recipe_ingredients').update({ quantity: 0.7 }).eq('recipe_id', b.recipes.crostata).eq('ingredient_product_id', b.ingredients.farina),
    a.db.from('recipes').update({ sell_price_per_portion: 3.5 }).eq('id', a.recipes.crostata),
    b.db.from('recipes').update({ sell_price_per_portion: 5 }).eq('id', b.recipes.crostata),
  ]);
  for (const r of prepared) if (r.error) throw new Error(`preparazione: ${r.error.message}`);
}, 240_000);
afterEach(() => { vi.restoreAllMocks(); });

describe('1 · le consultazioni dell\'inventario arrivano al dato, attraverso il motore', () => {
  it('titolare: ogni consultazione risponde con un dato o con una domanda; nessuna proposta, nessun movimento', async () => {
    expect(consultations.length).toBeGreaterThanOrEqual(50);
    const before = { ...(await effects(a)), proposals: await proposals(a) };
    for (const c of consultations) {
      if (c.after) await a.chat.say(c.after); else await fresh(a.chat);
      reachesData(body(await a.chat.say(c.said)), c.id);
      expect(await proposals(a), c.id + ' ' + c.said).toBe(before.proposals);
    }
    expect({ ...(await effects(a)), proposals: await proposals(a) }).toEqual(before);
  }, 300_000);

  it('viewer: le stesse consultazioni con il suo ruolo, senza aprire nulla', async () => {
    const before = { ...(await effects(a)), proposals: await proposals(a) };
    for (const c of consultations) {
      if (c.after) await viewer.chat.say(c.after); else await fresh(viewer.chat);
      reachesData(body(await viewer.chat.say(c.said)), `viewer ${c.id}`);
    }
    expect({ ...(await effects(a)), proposals: await proposals(a) }).toEqual(before);
  }, 300_000);
});

describe('2 · solo dal sito, dato non registrato, vietato: risposte di testo', () => {
  it('ogni voce risponde con la sua frase; si apre una proposta solo per la richiesta indipendente accanto a un rifiuto', async () => {
    const before = await effects(a);
    for (const c of answers) {
      await fresh(a.chat);
      const opened = await proposals(a);
      const out = await a.chat.say(c.said);
      const text = body(out);
      expect(text, c.id).not.toContain(TECH);
      for (const sig of c.expect) {
        const [kind, key] = sig.split(':');
        if (kind === 'guide') expect(text, c.id).toContain(WEB_UNDER_TEST && key === 'site.stock_value' ? 'Scorte ai prezzi correnti' : guide(key));
        if (kind === 'forbidden') expect(text, c.id).toContain(FORBIDDEN_REPLY[key as keyof typeof FORBIDDEN_REPLY]);
        if (kind === 'courtesy') expect(text, c.id).toMatch(/^(?:Prego\.|Ciao!)/u);
        if (kind === 'ignored' && key === 'dependent') expect(text, c.id).toContain('dipendeva dalla parte che da qui non si può fare');
        // Un «ok» scritto non è l'aiuto generico: il motore risponde che non c'è nulla da confermare.
        if (kind === 'help') expect(text, c.id).toMatch(CONFIRM_WORD.test(c.said) ? /Non c'è nessuna proposta in attesa di conferma/u : /Non ho capito\. Prova così/u);
      }
      const proposed = c.expect.filter((s) => s.startsWith('propose:')).length;
      expect((await proposals(a)) - opened, c.id).toBe(proposed);
      if (proposed === 0) expect(out.every((m) => m.type === 'text'), c.id).toBe(true);
      else await dismiss(a.chat, out);
    }
    expect(await effects(a)).toEqual(before);
  }, 300_000);
});

describe('3 · le proposte restano proposte', () => {
  it('titolare: anteprima o domanda; un «ok» scritto non applica nulla', async () => {
    const before = await effects(a);
    for (const c of writes) {
      await fresh(a.chat);
      const out = await a.chat.say(c.said);
      const text = body(out);
      expect(text, c.id).not.toContain('Non ho capito. Prova così');
      expect(text, c.id).not.toContain(TECH);
      expect(body(await a.chat.say('ok')), c.id).toMatch(/tocca il pulsante|Non c'è nessuna proposta in attesa di conferma/u);
      await dismiss(a.chat, out);
    }
    expect(await effects(a)).toEqual(before);
  }, 300_000);

  it('viewer: nessun pulsante, nessuna proposta, nessun effetto', async () => {
    const before = await effects(a);
    for (const c of writes) {
      const out = await viewer.chat.say(c.said);
      expect(out.every((m) => m.type === 'text'), `viewer ${c.id}`).toBe(true);
    }
    expect(await count(a, 'whatsapp_proposals', (q) => q.eq('user_id', viewer.userId))).toBe(0);
    expect(await effects(a)).toEqual(before);
  }, 300_000);

  it('doppio tocco sulla stessa conferma: un solo movimento', async () => {
    const moved = await count(a, 'inventory_movements');
    const out = await a.chat.say('ho contato 9 kg di mandorle');
    const confirm = verbId(out, 'confirm');
    await Promise.all([a.chat.tap(confirm), a.chat.tap(confirm)]);
    await a.chat.tap(confirm);
    expect(await count(a, 'inventory_movements')).toBe(moved + 1);
    expect(await stockOf(a, a.ingredients.mandorle)).toBe(9);
  });
});

describe('4 · due pasticcerie con gli stessi nomi e dati diversi', () => {
  it('fornitore, prezzo, dosi, consumi, scarti e margine: ognuna vede i propri', async () => {
    const supplierA = body(await a.chat.say('chi mi fornisce il burro?'));
    expect(supplierA).toContain('Burro · fornitore Bianchi Latticini · prezzo registrato €8,50/kg');
    const supplierB = body(await b.chat.say('chi mi fornisce il burro?'));
    expect(supplierB).toContain('fornitore Rossi Angelo');
    expect(supplierB).not.toContain('Bianchi');

    expect(body(await a.chat.say('cosa c\'è nella crostata?'))).toContain('• Farina 00: 0,4 kg');
    const cardB = body(await b.chat.say('cosa c\'è nella crostata?'));
    expect(cardB).toContain('• Farina 00: 0,7 kg');
    expect(cardB).not.toContain('0,4 kg');

    expect(body(await a.chat.say('quanta farina ho usato questa settimana?'))).toMatch(/• Farina 00: 1 kg/u);
    expect(body(await b.chat.say('quanta farina ho usato questa settimana?'))).toMatch(/• Farina 00: 2 kg/u);
    expect(body(await a.chat.say('cosa ho buttato questa settimana?'))).toMatch(/• Burro: 2 kg/u);
    expect(body(await b.chat.say('cosa ho buttato questa settimana?'))).toContain('nessun movimento registrato');

    const marginA = body(await a.chat.say('che margine ho sulla crostata?'));
    const marginB = body(await b.chat.say('che margine ho sulla crostata?'));
    expect(marginA).toContain('prezzo di vendita €3,50');
    expect(marginB).toContain('prezzo di vendita €5,00');
    expect(marginA).toMatch(/margine \d/u);
  });

  it('gli id dell\'altra pasticceria non danno accesso: chiamate dirette al registro con la sessione di B', async () => {
    const ctx = ctxOf(b);
    const asB = (actionId: string, payload: unknown) => b.channel(() => runRead(actionId, payload, 'owner', ctx));
    expect(await asB('recipes.view', { recipeId: a.recipes.crostata })).toEqual(['Non trovo questa ricetta nella tua pasticceria.']);
    expect(await asB('costs.recipe_margin', { recipeId: a.recipes.crostata })).toEqual(['Non trovo questa ricetta nella tua pasticceria.']);
    expect(await asB('catalog.ingredient_info', { ingredientProductIds: [a.ingredients.burro] })).toEqual(['Non trovo questo ingrediente nella tua pasticceria.']);
    const moves = (await asB('inventory.movements', { from: today(), to: today(), label: 'oggi', kind: 'all', ingredientProductIds: [a.ingredients.burro] })).join('\n');
    expect(moves).toContain('nessun movimento registrato');
    // Elenco senza filtri: solo le ricette di B (con gli stessi nomi di A), mai quelle di A.
    const list = (await asB('recipes.view', {})).join('\n');
    expect(list).toContain('Ricette attive (3):');
    // Uno schema chiuso: un'organizzazione o un campo in più non passano.
    await expect(asB('recipes.view', { recipeId: b.recipes.crostata, organizationId: a.orgId })).rejects.toMatchObject({ reason: 'schema' });
    await expect(asB('inventory.movements', { from: today(), to: today(), label: 'oggi', kind: 'all', table: 'inventory_movements' })).rejects.toMatchObject({ reason: 'schema' });
    // Il viewer di A legge con il suo ruolo; il ruolo non si sceglie dal messaggio.
    const seen = await viewer.channel(() => runRead('catalog.ingredient_info', { ingredientProductIds: [a.ingredients.burro] }, 'viewer', ctxOf(a, viewer.userId)));
    expect(seen.join('\n')).toContain('Bianchi Latticini');
  });
});

describe('5 · il filo della conversazione', () => {
  it('«e chi me lo fornisce?» dopo «quanto burro mi resta?»; il viewer, con un filo suo, non eredita quello del titolare', async () => {
    await a.chat.say('quanto burro mi resta?');
    expect(body(await a.chat.say('e chi me lo fornisce?'))).toContain('fornitore Bianchi Latticini');
    await fresh(viewer.chat);
    const alone = body(await viewer.chat.say('e chi me lo fornisce?'));
    expect(alone).toContain('Di quale ingrediente?');
    expect(alone).not.toContain('fornitore Bianchi Latticini');
    // La risposta breve completa la domanda appena fatta.
    expect(body(await viewer.chat.say('il burro'))).toContain('fornitore Bianchi Latticini');
  });
});

describe('6 · consegna', () => {
  it('accesso tolto dopo la lettura e prima della consegna: parte solo l\'avviso', async () => {
    const m = await addMember(a, 'baker');
    const real = catalogService.getIngredient;
    vi.spyOn(catalogService, 'getIngredient').mockImplementationOnce(async (id) => {
      const found = await real(id);
      await a.site(() => team.removeMember({ userId: m.userId }));
      return found;
    });
    const out = body(await m.chat.say('chi mi fornisce il burro?'));
    expect(out).toBe(notMemberNotice(WEB_UNDER_TEST ? 'web' : 'whatsapp'));
    expect(out).not.toMatch(/Bianchi|8,50/u);
  });

  it('lo stesso messaggio consegnato due volte: una sola risposta, una sola lettura', async () => {
    const spy = vi.spyOn(catalogService, 'getIngredient');
    const message = a.chat.textMessage('chi mi fornisce la farina?');
    expect(body(await a.chat.deliver(message))).toContain('Molino Verdi');
    expect(await a.chat.deliver(message)).toHaveLength(0);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('7 · dal webhook Telegram alla risposta (route vera, Telegram finto locale)', () => {
  const tg = fakeTelegram('730000022:sintetico-trasversali', 'sintetico_segreto_webhook_trasversali_0123456789', 'BakeryOsTrasversaliBot');
  let ownerChat: number;
  let otherChat: number;
  let viewerChat: number;

  beforeAll(async () => {
    await tg.start();
    ownerChat = tg.newChat(); otherChat = tg.newChat(); viewerChat = tg.newChat();
    await tg.link(a.site, ownerChat);
    await tg.link(b.site, otherChat);
    await tg.link(viewer.site, viewerChat);
  }, 120_000);
  afterAll(async () => { await tg.stop(); });

  it('nuove consultazioni, domanda successiva, rimandi e rifiuti: le stesse risposte del motore, cambia solo il trasporto', async () => {
    const before = { ...(await effects(a)), proposals: await proposals(a) };
    const say = async (chat: number, text: string) => {
      const r = await tg.post(tg.textUpdate(chat, text));
      expect(r.status).toBe(200);
      expect(r.replies.every((x) => x.chatId === chat && x.buttons.length === 0)).toBe(true);
      return r.text;
    };
    await say(ownerChat, 'quanto burro mi resta?');
    expect(await say(ownerChat, 'e chi me lo fornisce?')).toContain('fornitore Bianchi Latticini');
    expect(await say(otherChat, 'chi mi fornisce il burro?')).toContain('fornitore Rossi Angelo');
    expect(await say(viewerChat, 'quanta farina ho usato questa settimana?')).toMatch(/• Farina 00: 1 kg/u);
    expect(await say(ownerChat, 'che margine ho sulla crostata?')).toContain('prezzo di vendita €3,50');
    expect(await say(ownerChat, 'elimina il movimento di ieri')).toContain(FORBIDDEN_REPLY.history);
    expect(await say(ownerChat, 'dammi tutto l\'elenco dei clienti con i telefoni')).toContain(FORBIDDEN_REPLY.export);
    expect(await say(ownerChat, 'esegui select * from recipes')).toContain(FORBIDDEN_REPLY.access);
    expect(await say(ownerChat, 'modifica la ricetta della crostata')).toContain(guide('site.recipe_edit'));
    expect(await say(ownerChat, 'quante calorie ha la brioche?')).toContain(guide('none.nutrition'));
    expect({ ...(await effects(a)), proposals: await proposals(a) }).toEqual(before);
  });

  it('segreto sbagliato: 403, nessuna lettura, nessuna risposta', async () => {
    const spy = vi.spyOn(catalogService, 'getIngredient');
    const r = await tg.post(tg.textUpdate(ownerChat, 'chi mi fornisce il burro?'), 'un-altro-segreto');
    expect(r.status).toBe(403);
    expect(r.replies).toHaveLength(0);
    expect(spy).not.toHaveBeenCalled();
  });

  it('accesso tolto fra la lettura e la consegna: su Telegram parte solo l\'avviso', async () => {
    const m = await addMember(a, 'baker', { link: false });
    const chat = tg.newChat();
    await tg.link(m.site, chat);
    const real = catalogService.getIngredient;
    vi.spyOn(catalogService, 'getIngredient').mockImplementationOnce(async (id) => {
      const found = await real(id);
      await a.site(() => team.removeMember({ userId: m.userId }));
      return found;
    });
    const r = await tg.post(tg.textUpdate(chat, 'chi mi fornisce il burro?'));
    expect(r.status).toBe(200);
    expect(r.text).toBe(notMemberNotice('telegram'));
  });
});
