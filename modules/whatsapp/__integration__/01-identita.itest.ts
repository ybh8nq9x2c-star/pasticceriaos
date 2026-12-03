// Identità del mittente, collegamento, deduplica, organizzazioni diverse, revoca.
import { randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { runWithChannelClient } from '@/lib/supabase/channel-context';
import { getLinkStatus, revokeLink, startLink } from '../link';
import { Chat, body, count, createWorld, linkChat, stockOf, verbId, type World } from './world';

let a: World;
let b: World;
beforeAll(async () => {
  a = await createWorld('ida');
  b = await createWorld('idb');
});

describe('collegamento del numero', () => {
  it('un numero non collegato non ottiene dati e non costa letture', async () => {
    const stranger = new Chat({ phone: '393330000001', userId: `IT.${randomBytes(6).toString('hex')}` });
    expect(body(await stranger.say('Quanti kg di burro mi restano?'))).toMatch(/non è collegato/);
    expect(body(await stranger.voice({ text: 'quanto burro resta' }))).toMatch(/non è collegato/);
    expect(stranger.mimoCalls).toBe(0);
    expect(stranger.mediaDownloads).toBe(0);
  });

  it('un codice inventato non collega nessuno', async () => {
    const stranger = new Chat({ phone: '393330000002', userId: `IT.${randomBytes(6).toString('hex')}` });
    expect(body(await stranger.say('COLLEGA 0000 0000'))).toMatch(/Codice non valido/);
    expect(body(await stranger.say('quanto burro resta'))).toMatch(/non è collegato/);
  });

  it('il collegamento nasce dal sito e mostra solo le ultime cifre', async () => {
    const status = await a.site(() => getLinkStatus());
    expect(status.status).toBe('active');
    expect(status.displayHint).toBe(`•••• ${a.chat.sender.phone!.slice(-4)}`);
    // Il codice è monouso: riscriverlo non cambia nulla.
    expect(body(await a.chat.say('COLLEGA 1234 5678'))).toMatch(/già collegato/);
  });

  it('un collaboratore collega il PROPRIO numero, con la sua sessione (Reduction System, decisione 2)', async () => {
    const email = `wa.baker.${randomBytes(4).toString('hex')}@example.test`;
    const password = randomBytes(12).toString('hex');
    const user = await a.db.auth.admin.createUser({ email, password, email_confirm: true });
    await a.db.from('org_members').insert({ organization_id: a.orgId, user_id: user.data.user!.id, role: 'baker' });
    const session = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
    await session.auth.signInWithPassword({ email, password });
    const started = await runWithChannelClient({ client: session, channel: 'whatsapp' }, () => startLink());
    expect(started.code).toMatch(/^\d{8}$/);
    // Il codice lega il numero a LUI: il collegamento del titolare resta quello di prima.
    const { data } = await a.db.from('whatsapp_links').select('user_id, status').eq('organization_id', a.orgId).eq('status', 'pending');
    expect((data ?? []).map((l) => l.user_id)).toEqual([user.data.user!.id]);
    expect((await a.site(() => getLinkStatus())).status).toBe('active');
  });

  it('chi non è membro di nessuna pasticceria non avvia un collegamento', async () => {
    const email = `wa.estraneo.${randomBytes(4).toString('hex')}@example.test`;
    const password = randomBytes(12).toString('hex');
    await a.db.auth.admin.createUser({ email, password, email_confirm: true });
    const session = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
    await session.auth.signInWithPassword({ email, password });
    await expect(runWithChannelClient({ client: session, channel: 'whatsapp' }, () => startLink())).rejects.toThrow();
  });

  it('dal canale non ci si collega né scollega (impostazione)', async () => {
    await expect(a.channel(() => startLink())).rejects.toThrow(/impostazioni/i);
    await expect(a.channel(() => revokeLink())).rejects.toThrow(/impostazioni/i);
    expect((await a.site(() => getLinkStatus())).status).toBe('active');
  });
});

describe('organizzazioni diverse', () => {
  it('ognuno vede solo la propria pasticceria', async () => {
    await b.site(async () => {
      const inventory = await import('@/modules/inventory/service');
      await inventory.adjustStockToCount({ ingredientProductId: b.ingredients.burro, countedQuantity: '3', unit: 'kg' });
    });
    expect(body(await a.chat.say('quanto burro resta?'))).toMatch(/12 kg/);
    expect(body(await b.chat.say('quanto burro resta?'))).toMatch(/3 kg/);
  });

  it('il pulsante di una proposta altrui non vale', async () => {
    const proposal = await a.chat.say('ho contato 9 kg di mandorle');
    const stolen = await b.chat.tap(verbId(proposal, 'confirm'));
    expect(body(stolen)).toMatch(/non è valido/);
    expect(await stockOf(a, a.ingredients.mandorle)).toBe(5);
    expect(await stockOf(b, b.ingredients.mandorle)).toBe(5);
    await a.chat.tap(verbId(proposal, 'cancel'));
  });
});

describe('deduplica e risposte perse', () => {
  it('la riconsegna dello stesso messaggio non rielabora nulla', async () => {
    const message = a.chat.textMessage('ho contato 7 kg di mandorle');
    const first = await a.chat.deliver(message);
    expect(first).toHaveLength(1);
    const again = await a.chat.deliver(message);
    expect(again).toHaveLength(0);
    expect(await count(a, 'whatsapp_proposals', (q) => q.eq('status', 'open'))).toBe(1);
    await a.chat.tap(verbId(first, 'cancel'));
  });

  it('una risposta scritta («ok») non conferma: serve il pulsante', async () => {
    const proposal = await a.chat.say('ho contato 7 kg di mandorle');
    expect(body(await a.chat.say('ok'))).toMatch(/tocca il pulsante/);
    expect(body(await a.chat.say('sì'))).toMatch(/tocca il pulsante/);
    expect(await stockOf(a, a.ingredients.mandorle)).toBe(5);
    expect(body(await a.chat.say('annulla'))).toMatch(/non faccio nulla/);
    expect(body(await a.chat.tap(verbId(proposal, 'confirm')))).toMatch(/annullata/);
    expect(await stockOf(a, a.ingredients.mandorle)).toBe(5);
  });

  it('risposta persa da WhatsApp: la riconsegna rimanda la ricevuta originale, senza rifare', async () => {
    const proposal = await a.chat.say('ho contato 6 kg di mandorle');
    const tap = a.chat.buttonMessage(verbId(proposal, 'confirm'));
    a.chat.dropReplies = true;
    expect(await a.chat.deliver(tap)).toHaveLength(0);
    a.chat.dropReplies = false;
    expect(await stockOf(a, a.ingredients.mandorle)).toBe(6);
    const movements = await count(a, 'inventory_movements');
    const redelivered = await a.chat.deliver(tap);
    expect(body(redelivered)).toMatch(/6 kg/);
    expect(await count(a, 'inventory_movements')).toBe(movements);
    // Un nuovo tap sullo stesso pulsante: ricevuta originale, nessun secondo movimento.
    const second = await a.chat.tap(verbId(proposal, 'confirm'));
    expect(body(second)).toMatch(/Già fatto/);
    expect(await count(a, 'inventory_movements')).toBe(movements);
  });
});

describe('revoca e ruolo', () => {
  it('revocare il collegamento invalida le proposte aperte', async () => {
    const proposal = await b.chat.say('ho contato 9 kg di mandorle');
    await b.site(() => revokeLink());
    expect(body(await b.chat.tap(verbId(proposal, 'confirm')))).toMatch(/non è collegato/);
    expect(await stockOf(b, b.ingredients.mandorle)).toBe(5);
    const { data } = await b.db.from('whatsapp_proposals').select('status').eq('organization_id', b.orgId).order('created_at', { ascending: false }).limit(1).single();
    expect(data!.status).toBe('revoked');
    // Ricollegato: la vecchia proposta resta revocata.
    expect(body(await linkChat(b, b.chat))).toMatch(/Collegamento riuscito/);
    expect(body(await b.chat.tap(verbId(proposal, 'confirm')))).toMatch(/non (?:è valido|vale più)/);
    expect(await stockOf(b, b.ingredients.mandorle)).toBe(5);
  });

  it('declassato a sola lettura, la proposta vecchia non si applica; da collaboratore sì (il ruolo è quello di ADESSO)', async () => {
    const proposal = await b.chat.say('ho contato 9 kg di mandorle');
    await b.db.from('org_members').update({ role: 'viewer' }).eq('organization_id', b.orgId).eq('user_id', b.ownerId);
    try {
      expect(body(await b.chat.tap(verbId(proposal, 'confirm')))).toMatch(/sola lettura/);
      expect(await stockOf(b, b.ingredients.mandorle)).toBe(5);
      // Il viewer continua a consultare.
      expect(body(await b.chat.say('quante mandorle abbiamo?'))).toMatch(/5\s?kg/);
      await b.db.from('org_members').update({ role: 'baker' }).eq('organization_id', b.orgId).eq('user_id', b.ownerId);
      const again = await b.chat.say('ho contato 9 kg di mandorle');
      expect(body(await b.chat.tap(verbId(again, 'confirm')))).toMatch(/conteggio salvato/);
      expect(await stockOf(b, b.ingredients.mandorle)).toBe(9);
    } finally {
      await b.db.from('org_members').update({ role: 'owner' }).eq('organization_id', b.orgId).eq('user_id', b.ownerId);
    }
  });
});
