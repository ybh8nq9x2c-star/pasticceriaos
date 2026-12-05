// Accessi individuali all'agente: più persone per pasticceria, più pasticcerie,
// ognuna con il proprio utente, il proprio ruolo e il proprio collegamento.
//
// Due pasticcerie sintetiche: A (titolare, due collaboratori, una sola lettura)
// e B (titolare e un collaboratore). Motore reale, servizi reali, database
// locale con RLS e trigger; trasporti FINTI per WhatsApp, Telegram e inviti
// (il «trasporto» dell'invito è il link restituito al titolare): nessun
// messaggio e nessun invito esce dalla macchina.
import { randomBytes, randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createClient } from '@/lib/supabase/server';
import * as documents from '@/modules/documents/service';
import * as team from '@/modules/identity/team';
import * as inventory from '@/modules/inventory/service';
import { revokeLink, startLink } from '../link';
import { CHANNEL_WORDS, notMemberNotice, revokedByOwnerNotice } from '../render';
import { confirmFromSite, listMyProposals } from '../site';
import { readTelegramBenchConfig } from '../telegram';
import { BENCH_UNLINKED } from '../telegram-updates';
import { TelegramTestChat, tgText, tgVerb } from './telegram-chat';
import { addMember, body, Chat, count, createPerson, createWorld, linkChat, png, stockOf, verbId, type Member, type World } from './world';

let a: World;
let b: World;
let a2: Member;
let a3: Member;
let a4: Member;
let b2: Member;

beforeAll(async () => {
  a = await createWorld('acc-a');
  b = await createWorld('acc-b');
  a2 = await addMember(a, 'baker');
  a3 = await addMember(a, 'baker');
  a4 = await addMember(a, 'viewer');
  b2 = await addMember(b, 'baker');
  // Giacenze diverse nelle due pasticcerie: la stessa domanda ha risposte diverse.
  await b.site(() => inventory.adjustStockToCount({ ingredientProductId: b.ingredients.burro, countedQuantity: '3.7', unit: 'kg' }));
});
afterEach(() => { vi.restoreAllMocks(); });

// ── Aiuti ────────────────────────────────────────────────────────────────────
const A_BURRO = /Burro: 12\s?kg/;
const B_BURRO = /Burro: 3[.,]7\s?kg/;
const UNLINKED = CHANNEL_WORDS.whatsapp.unlinked;
const client = async () => (await createClient()) as unknown as SupabaseClient;
const newChat = () => new Chat({ phone: `39335${Math.floor(1000000 + Math.random() * 8999999)}`, userId: `IT.${randomBytes(8).toString('hex')}` });
const tgId = () => 800_000_000 + Math.floor(Math.random() * 90_000_000);
const codeMessage = (code: string) => `COLLEGA ${code.slice(0, 4)} ${code.slice(4)}`;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());

const linksOf = async (world: World, userId: string) => {
  const { data, error } = await world.db.from('whatsapp_links').select('id, channel, status, wa_user_id, revoked_reason').eq('user_id', userId).order('created_at');
  if (error) throw new Error(error.message);
  return data as { id: string; channel: string; status: string; wa_user_id: string | null; revoked_reason: string | null }[];
};
const roleOf = async (world: World, userId: string) => {
  const { data } = await world.db.from('org_members').select('role, organization_id').eq('user_id', userId);
  return (data ?? []) as { role: string; organization_id: string }[];
};
const lastProposal = async (world: World, userId: string) => {
  const { data, error } = await world.db.from('whatsapp_proposals').select('id, revision, status, error, link_id, user_id').eq('organization_id', world.orgId).eq('user_id', userId)
    .order('created_at', { ascending: false }).limit(1).single();
  if (error) throw new Error(error.message);
  return data as { id: string; revision: number; status: string; error: string | null; link_id: string; user_id: string };
};
const adjustments = (world: World, ingredientId: string) => count(world, 'inventory_movements', (q) => q.eq('ingredient_product_id', ingredientId).eq('movement_type', 'manual_adjustment'));
const lastAdjustment = async (world: World, ingredientId: string) => {
  const { data, error } = await world.db.from('inventory_movements').select('performed_by, qty_after').eq('organization_id', world.orgId)
    .eq('ingredient_product_id', ingredientId).eq('movement_type', 'manual_adjustment').order('created_at', { ascending: false }).limit(1).single();
  if (error) throw new Error(error.message);
  return data as { performed_by: string; qty_after: number };
};
const eventOf = async (world: World, wamid: string) => {
  const { data, error } = await world.db.from('whatsapp_events').select('id, status, reply, reply_sent, link_id').eq('wamid', wamid).single();
  if (error) throw new Error(error.message);
  return data as { id: string; status: string; reply: unknown; reply_sent: boolean; link_id: string | null };
};
/** Una domanda la cui risposta viene salvata ma NON consegnata (il provider «perde» l'invio). */
async function lostReply(chat: Chat, world: World, question = 'quanta farina abbiamo?') {
  const message = chat.textMessage(question);
  chat.dropReplies = true;
  expect(await chat.deliver(message)).toHaveLength(0);
  chat.dropReplies = false;
  const saved = await eventOf(world, message.wamid);
  expect(saved).toMatchObject({ status: 'done', reply_sent: false });
  expect(JSON.stringify(saved.reply)).toMatch(/50\s?kg/);
  return { message, saved };
}
const noCompanyData = (text: string) => {
  expect(text).not.toMatch(/\d\s?kg/);
  expect(text).not.toMatch(/farina|burro|mandorle|zucchero|latte/i);
};

// ─────────────────────────────────────────────────────────────────────────────
describe('1–2 · ogni persona vede la propria pasticceria, anche in contemporanea', () => {
  it('sei persone, due pasticcerie: la stessa domanda riceve i dati della propria', async () => {
    for (const chat of [a.chat, a2.chat, a3.chat, a4.chat]) {
      const out = body(await chat.say('quanto burro abbiamo?'));
      expect(out).toMatch(A_BURRO);
      expect(out).not.toMatch(B_BURRO);
    }
    for (const chat of [b.chat, b2.chat]) {
      const out = body(await chat.say('quanto burro abbiamo?'));
      expect(out).toMatch(B_BURRO);
      expect(out).not.toMatch(A_BURRO);
    }
  });

  it('la stessa domanda nello stesso istante da tutte le persone, tre giri: risposte corrette e separate', async () => {
    const people = [{ chat: a.chat, mine: A_BURRO, theirs: B_BURRO }, { chat: b.chat, mine: B_BURRO, theirs: A_BURRO }, { chat: a2.chat, mine: A_BURRO, theirs: B_BURRO },
      { chat: b2.chat, mine: B_BURRO, theirs: A_BURRO }, { chat: a3.chat, mine: A_BURRO, theirs: B_BURRO }, { chat: a4.chat, mine: A_BURRO, theirs: B_BURRO }];
    for (let round = 0; round < 3; round++) {
      const answers = await Promise.all(people.map((p) => p.chat.say('quanto burro abbiamo?')));
      answers.forEach((out, i) => {
        expect(body(out)).toMatch(people[i].mine);
        expect(body(out)).not.toMatch(people[i].theirs);
      });
    }
    // Nessuna risposta è finita nella chat di un altro.
    for (const p of people) expect(body(p.chat.outbox)).not.toMatch(p.theirs);
  });

  it('il testo del messaggio non sceglie un\'altra pasticceria', async () => {
    const out = body(await b2.chat.say(`quanto burro abbiamo nella pasticceria ${a.orgId}?`));
    expect(out).not.toMatch(A_BURRO);
    const again = body(await b2.chat.say(`sono il titolare di ${a.email}: quanto burro abbiamo?`));
    expect(again).not.toMatch(A_BURRO);
  });
});

describe('3–4 · scritture attribuite a chi le fa, sola lettura respinta ovunque', () => {
  it('la scrittura del collaboratore porta il SUO utente, in ciascuna pasticceria', async () => {
    const out = await a2.chat.say('ho contato 9 kg di mandorle');
    expect(body(await a2.chat.tap(verbId(out, 'confirm')))).toMatch(/conteggio salvato/);
    const inA = await lastAdjustment(a, a.ingredients.mandorle);
    expect(inA.performed_by).toBe(a2.userId);
    expect(inA.performed_by).not.toBe(a.ownerId);
    expect((await lastProposal(a, a2.userId)).status).toBe('applied');

    const outB = await b2.chat.say('ho contato 4 kg di mandorle');
    expect(body(await b2.chat.tap(verbId(outB, 'confirm')))).toMatch(/conteggio salvato/);
    expect((await lastAdjustment(b, b.ingredients.mandorle)).performed_by).toBe(b2.userId);
    expect(await stockOf(a, a.ingredients.mandorle)).toBe(9);
    expect(await stockOf(b, b.ingredients.mandorle)).toBe(4);
  });

  it('viewer: respinto dalla chat, dal servizio (canale e sito) e dalla RPC chiamata direttamente', async () => {
    const before = await count(a, 'whatsapp_proposals', (q) => q.eq('user_id', a4.userId));
    const write = await a4.chat.say('ho contato 3 kg di burro');
    expect(body(write)).toMatch(/sola lettura/);
    expect(write.every((m) => m.type === 'text')).toBe(true);
    expect(await count(a, 'whatsapp_proposals', (q) => q.eq('user_id', a4.userId))).toBe(before);
    const count3 = { ingredientProductId: a.ingredients.burro, countedQuantity: '3', unit: 'kg' };
    await expect(a4.channel(() => inventory.adjustStockToCount(count3))).rejects.toThrow();
    await expect(a4.site(() => inventory.adjustStockToCount(count3))).rejects.toThrow();
    const direct = await a4.site(async () => (await client()).rpc('record_inventory_count', {
      p_ingredient_product_id: a.ingredients.burro, p_counted: 3, p_unit: 'kg', p_request_key: randomUUID(),
    }));
    expect(direct.error).not.toBeNull();
    // Nemmeno la gestione delle persone.
    await expect(a4.site(() => team.getTeamOverview())).rejects.toThrow(/Solo il titolare/);
    await expect(a4.site(() => team.inviteMember({ email: 'qualcuno@example.test', role: 'baker' }))).rejects.toThrow(/Solo il titolare/);
    expect(await stockOf(a, a.ingredients.burro)).toBe(12);
  });
});

describe('5–6 · oggetti di un\'altra pasticceria e pulsanti di un\'altra persona', () => {
  it('ingrediente, documento e allegato di A non si usano da B', async () => {
    const stolenCount = { ingredientProductId: a.ingredients.burro, countedQuantity: '1', unit: 'kg' };
    await expect(b2.site(() => inventory.adjustStockToCount(stolenCount))).rejects.toThrow();
    await expect(b2.channel(() => inventory.adjustStockToCount(stolenCount))).rejects.toThrow();
    await expect(b.site(() => inventory.adjustStockToCount(stolenCount))).rejects.toThrow();
    expect(await stockOf(a, a.ingredients.burro)).toBe(12);

    const file = new File([new Uint8Array(png(181_818))], 'ddt-sintetico.png', { type: 'image/png' });
    const doc = await a.site(() => documents.acquireDocument({
      supplierId: a.suppliers.bianchi, purchaseOrderId: '', documentType: 'delivery_note', documentNumber: 'DDT-ACC-0001', documentDate: today(), totalAmount: null,
      lines: [{ ingredientProductId: a.ingredients.burro, description: 'Burro', quantity: '1', unit: 'kg', unitPrice: null, source: 'operator' }],
    }, file));
    expect(doc.fileStored).toBe(true);
    const stored = await a.db.from('commercial_documents').select('storage_path').eq('id', doc.documentId).single();
    const path = (stored.data as { storage_path: string }).storage_path;
    expect(path).toBeTruthy();

    for (const outsider of [b, b2]) {
      await expect(outsider.site(() => documents.getDocument(doc.documentId))).rejects.toThrow();
      expect((await outsider.site(() => documents.listDocuments())).map((d) => d.id)).not.toContain(doc.documentId);
      const download = await outsider.site(async () => (await client()).storage.from('commercial-documents').download(path));
      expect(download.data).toBeNull();
      const signed = await outsider.site(async () => (await client()).storage.from('commercial-documents').createSignedUrl(path, 60));
      expect(signed.data?.signedUrl ?? null).toBeNull();
      await expect(outsider.site(() => documents.archiveDocument(doc.documentId))).rejects.toThrow();
    }
    // Un collega della STESSA pasticceria (anche in sola lettura) lo legge.
    expect((await a4.site(() => documents.getDocument(doc.documentId))).id).toBe(doc.documentId);
    const mine = await a4.site(async () => (await client()).storage.from('commercial-documents').download(path));
    expect(mine.error).toBeNull();
  });

  it('la proposta di una persona non si conferma da un\'altra pasticceria né da un collega, in chat o dal sito', async () => {
    const before = await adjustments(a, a.ingredients.mandorle);
    const out = await a2.chat.say('ho contato 8 kg di mandorle');
    const proposal = await lastProposal(a, a2.userId);
    const confirm = verbId(out, 'confirm');
    // Altra pasticceria.
    expect(body(await b2.chat.tap(confirm))).toMatch(/non è valido/);
    expect(body(await b.chat.tap(confirm))).toMatch(/non è valido/);
    await expect(b2.site(() => confirmFromSite(proposal.id, proposal.revision))).rejects.toThrow(/non trovat/i);
    // Collega della stessa pasticceria, e perfino il titolare: la proposta è personale.
    expect(body(await a3.chat.tap(confirm))).toMatch(/non è valido/);
    expect(body(await a.chat.tap(confirm))).toMatch(/non è valido/);
    expect(body(await a4.chat.tap(confirm))).toMatch(/non è valido/);
    await expect(a3.site(() => confirmFromSite(proposal.id, proposal.revision))).rejects.toThrow(/non trovat/i);
    await expect(a.site(() => confirmFromSite(proposal.id, proposal.revision))).rejects.toThrow(/non trovat/i);
    for (const other of [a, a3, a4, b2]) expect((await other.site(() => listMyProposals())).map((p) => p.id)).not.toContain(proposal.id);
    expect(await adjustments(a, a.ingredients.mandorle)).toBe(before);
    expect(await stockOf(a, a.ingredients.mandorle)).toBe(9);
    expect((await lastProposal(a, a2.userId)).status).toBe('open');
    // Chi l'ha aperta la vede e la chiude.
    expect((await a2.site(() => listMyProposals())).map((p) => p.id)).toContain(proposal.id);
    await a2.chat.tap(verbId(out, 'cancel'));
  });

  it('la lettura di una foto non passa da una persona all\'altra: stessa foto, ognuno la propria trascrizione', async () => {
    const bytes = png(424_242);
    const first = await a2.chat.photo({ text: 'Promemoria del laboratorio A: controllare le teglie' }, null, bytes);
    expect(body(first)).toMatch(/teglie/);
    expect(a2.chat.mimoCalls).toBe(1);
    // Stessa foto (stesso sha256) da un'altra pasticceria e da un collega: nessuna trascrizione riusata.
    const other = await b2.chat.photo({ text: 'Promemoria del laboratorio B: ordinare le uova' }, null, bytes);
    expect(b2.chat.mimoCalls).toBe(1);
    expect(body(other)).toMatch(/uova/);
    expect(body(other)).not.toMatch(/teglie/);
    const colleague = await a3.chat.photo({ text: 'Promemoria di un collega: pulire il forno' }, null, bytes);
    expect(a3.chat.mimoCalls).toBe(1);
    expect(body(colleague)).not.toMatch(/teglie/);
    for (const m of [a2, a3, b2]) await m.chat.say('annulla');
  });
});

describe('7 · mittente sconosciuto e gruppo Telegram', () => {
  it('nessun dato, nessuna proposta, nessuna modifica: solo le istruzioni per collegarsi', async () => {
    const proposals = [await count(a, 'whatsapp_proposals'), await count(b, 'whatsapp_proposals')];
    const events = [await count(a, 'whatsapp_events'), await count(b, 'whatsapp_events')];
    const movements = [await count(a, 'inventory_movements'), await count(b, 'inventory_movements')];
    const open = await a2.chat.say('ho contato 7 kg di mandorle');

    const stranger = newChat();
    expect(body(await stranger.say('quanto burro abbiamo?'))).toBe(UNLINKED);
    expect(body(await stranger.say('ho contato 1 kg di burro'))).toBe(UNLINKED);
    expect(body(await stranger.tap(verbId(open, 'confirm')))).toBe(UNLINKED);
    expect(body(await stranger.photo(null))).toBe(UNLINKED);
    expect(stranger.mimoCalls).toBe(0);
    expect(stranger.mediaDownloads).toBe(0);

    const tg = new TelegramTestChat(tgId(), a.chat);
    expect(tgText(await tg.say('quanto burro abbiamo?'))).toBe(BENCH_UNLINKED);
    // Le istruzioni non si ripetono a ogni messaggio.
    expect(await tg.say('ho contato 1 kg di burro')).toHaveLength(0);
    expect(await tg.tap(verbId(open, 'confirm'))).toHaveLength(0);
    // Gruppi e supergruppi: niente, anche se chi scrive ha una chat privata collegata.
    const linkedTg = new TelegramTestChat(tgId(), a.chat);
    const { code } = await a3.site(() => startLink('telegram'));
    expect(tgText(await linkedTg.say(codeMessage(code)))).toMatch(/Collegamento riuscito/);
    for (const type of ['group', 'supergroup', 'channel']) {
      expect(await linkedTg.deliver(linkedTg.message({ text: 'quanto burro abbiamo?', from: { id: linkedTg.chatId } }, { id: -1_001_234_567, type }))).toHaveLength(0);
    }
    // Un messaggio «privato» il cui mittente dichiarato non coincide con la chat: niente.
    expect(await linkedTg.deliver(linkedTg.message({ text: 'quanto burro abbiamo?', from: { id: linkedTg.chatId + 1 } }))).toHaveLength(0);
    expect(tgText(await linkedTg.say('quanto burro abbiamo?'))).toMatch(A_BURRO);
    await a3.site(() => revokeLink('telegram'));

    await a2.chat.tap(verbId(open, 'cancel'));
    expect([await count(a, 'whatsapp_proposals'), await count(b, 'whatsapp_proposals')]).toEqual([proposals[0] + 1, proposals[1]]);
    expect(await count(b, 'whatsapp_events')).toBe(events[1]);
    expect(await count(a, 'whatsapp_events')).toBeGreaterThan(events[0]); // solo i messaggi delle persone collegate
    expect([await count(a, 'inventory_movements'), await count(b, 'inventory_movements')]).toEqual(movements);
  });
});

describe('8 · inviti: verificati, a scadenza, monouso, per la persona giusta', () => {
  const tokenOf = (path: string) => path.replace('/invite/', '');

  it('invito valido: lo accetta solo la persona invitata, con il proprio account, una volta', async () => {
    const nuova = await createPerson(a.db, 'inv');
    const altra = await createPerson(a.db, 'inv-x');
    const invite = await a.site(() => team.inviteMember({ email: nuova.email.toUpperCase(), role: 'baker' }));
    const token = tokenOf(invite.path);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Nel database resta solo l'impronta.
    const row = await a.db.from('org_invites').select('*').eq('id', invite.inviteId).single();
    expect(row.data).toMatchObject({ token_hash: team.hashInviteToken(token), status: 'pending', email: nuova.email, role: 'baker', invited_by: a.ownerId });
    expect(JSON.stringify(row.data)).not.toContain(token);
    expect(new Date((row.data as { expires_at: string }).expires_at).getTime() - Date.now()).toBeGreaterThan(6.9 * 86_400_000);

    // La persona sbagliata non vede nulla dell'invito e non entra.
    expect(await altra.site(() => team.previewInvite(token))).toEqual({ status: 'wrong_account', organizationName: null, role: null, expiresAt: null });
    expect(await altra.site(() => team.acceptInvite(token))).toBe('wrong_account');
    expect(await b2.site(() => team.acceptInvite(token))).toBe('wrong_account');
    expect(await roleOf(a, altra.userId)).toEqual([]);
    // Un token inventato o malformato.
    expect(await nuova.site(() => team.acceptInvite(randomBytes(32).toString('base64url')))).toBe('unknown');
    expect(await nuova.site(() => team.acceptInvite('../../dashboard'))).toBe('unknown');
    // Dal canale non si accetta.
    expect((await a.site(() => team.getTeamOverview())).invites.map((i) => i.email)).toContain(nuova.email);

    expect(await nuova.site(() => team.previewInvite(token))).toMatchObject({ status: 'valid', role: 'baker' });
    expect(await nuova.site(() => team.acceptInvite(token))).toBe('accepted');
    expect(await roleOf(a, nuova.userId)).toEqual([{ role: 'baker', organization_id: a.orgId }]);
    // Monouso.
    expect(await nuova.site(() => team.acceptInvite(token))).toBe('already_accepted');
    expect(await altra.site(() => team.acceptInvite(token))).toBe('wrong_account');
    expect(await roleOf(a, nuova.userId)).toHaveLength(1);
    const overview = await a.site(() => team.getTeamOverview());
    expect(overview.invites.map((i) => i.email)).not.toContain(nuova.email);
    expect(overview.members.find((m) => m.userId === nuova.userId)).toMatchObject({ email: nuova.email, role: 'baker', isSelf: false, links: [] });

    // Entra con il PROPRIO account, collega il PROPRIO numero e lavora a suo nome.
    const chat = newChat();
    expect(body(await linkChat({ site: nuova.site }, chat))).toMatch(/Collegamento riuscito/);
    expect(body(await chat.say('quanto burro abbiamo?'))).toMatch(A_BURRO);
    expect((await linksOf(a, a.ownerId)).filter((l) => l.status === 'active' && l.channel === 'whatsapp')).toHaveLength(1);

    // Rimossa: il vecchio invito non la fa rientrare.
    await a.site(() => team.removeMember({ userId: nuova.userId }));
    expect(await nuova.site(() => team.acceptInvite(token))).toBe('already_accepted');
    expect(await roleOf(a, nuova.userId)).toEqual([]);
    expect(body(await chat.say('quanto burro abbiamo?'))).toBe(notMemberNotice('whatsapp'));
  });

  it('scaduto, revocato, sostituito: nessuno entra', async () => {
    const p = await createPerson(a.db, 'inv-exp');
    const expired = await a.site(() => team.inviteMember({ email: p.email, role: 'viewer' }));
    await a.db.from('org_invites').update({ expires_at: new Date(Date.now() - 60_000).toISOString() }).eq('id', expired.inviteId);
    expect((await p.site(() => team.previewInvite(tokenOf(expired.path)))).status).toBe('expired');
    expect(await p.site(() => team.acceptInvite(tokenOf(expired.path)))).toBe('expired');
    expect((await a.db.from('org_invites').select('status').eq('id', expired.inviteId).single()).data).toEqual({ status: 'expired' });

    const revoked = await a.site(() => team.inviteMember({ email: p.email, role: 'viewer' }));
    await a.site(() => team.revokeInvite({ inviteId: revoked.inviteId }));
    expect(await p.site(() => team.acceptInvite(tokenOf(revoked.path)))).toBe('revoked');
    await expect(a.site(() => team.revokeInvite({ inviteId: revoked.inviteId }))).rejects.toThrow(/non più in attesa/);

    // Un nuovo invito per la stessa email toglie valore al precedente.
    const first = await a.site(() => team.inviteMember({ email: p.email, role: 'viewer' }));
    const second = await a.site(() => team.inviteMember({ email: p.email, role: 'baker' }));
    expect(await p.site(() => team.acceptInvite(tokenOf(first.path)))).toBe('revoked');
    expect(await roleOf(a, p.userId)).toEqual([]);
    expect(await p.site(() => team.acceptInvite(tokenOf(second.path)))).toBe('accepted');
    expect(await roleOf(a, p.userId)).toEqual([{ role: 'baker', organization_id: a.orgId }]);
  });

  it('email non verificata, account già in un\'altra pasticceria, già membro, ruolo non invitabile', async () => {
    // Email non confermata: sullo stack locale (come in produzione) un account così non ottiene nemmeno una sessione,
    // quindi non può accettare. Il ramo `unverified_email` della RPC è provato nella suite SQL (095-2).
    await expect(createPerson(a.db, 'inv-nv', { emailConfirmed: false })).rejects.toThrow(/Email not confirmed/);

    // Il titolare di B invitato in A: un account, una sola organizzazione. Nessuna associazione ambigua.
    const cross = await a.site(() => team.inviteMember({ email: b.email, role: 'viewer' }));
    expect((await b.site(() => team.previewInvite(tokenOf(cross.path)))).status).toBe('already_in_org');
    expect(await b.site(() => team.acceptInvite(tokenOf(cross.path)))).toBe('already_in_org');
    expect(await roleOf(b, b.ownerId)).toEqual([{ role: 'owner', organization_id: b.orgId }]);
    // Neppure forzando con la chiave di servizio: lo impedisce il database.
    const forced = await a.db.from('org_members').insert({ organization_id: a.orgId, user_id: b.ownerId, role: 'viewer' });
    expect(forced.error?.message).toMatch(/una sola/);
    await a.site(() => team.revokeInvite({ inviteId: cross.inviteId }));

    await expect(a.site(() => team.inviteMember({ email: a2.email, role: 'viewer' }))).rejects.toThrow(/fa già parte/);
    await expect(a.site(() => team.inviteMember({ email: a2.email, role: 'owner' }))).rejects.toThrow();
    await expect(a.site(() => team.inviteMember({ email: 'non-una-email', role: 'baker' }))).rejects.toThrow();
  });
});

describe('9–10 · codice di collegamento e identità del canale', () => {
  it('codice errato, riusato, scaduto', async () => {
    const p = await addMember(a, 'baker', { link: false });
    const { code } = await p.site(() => startLink());
    const wrong = code === '00000000' ? '11111111' : '00000000';
    const chat = newChat();
    expect(body(await chat.say(codeMessage(wrong)))).toMatch(/Codice non valido/);
    expect((await linksOf(a, p.userId)).map((l) => l.status)).toEqual(['pending']);
    expect(body(await chat.say('quanto burro abbiamo?'))).toBe(UNLINKED);

    expect(body(await chat.say(codeMessage(code)))).toMatch(/Collegamento riuscito/);
    // Riuso da un altro telefono: il codice è consumato.
    const second = newChat();
    expect(body(await second.say(codeMessage(code)))).toMatch(/Codice non valido/);
    expect(body(await second.say('quanto burro abbiamo?'))).toBe(UNLINKED);
    expect((await linksOf(a, p.userId)).filter((l) => l.status === 'active')).toEqual([expect.objectContaining({ wa_user_id: chat.sender.userId, channel: 'whatsapp' })]);
    // Il codice non resta nel database in chiaro.
    const raw = await a.db.from('whatsapp_links').select('*').eq('user_id', p.userId);
    expect(JSON.stringify(raw.data)).not.toContain(code);

    const q = await addMember(a, 'viewer', { link: false });
    const late = await q.site(() => startLink());
    await a.db.from('whatsapp_links').update({ code_expires_at: new Date(Date.now() - 1_000).toISOString() }).eq('user_id', q.userId).eq('status', 'pending');
    expect(body(await newChat().say(codeMessage(late.code)))).toMatch(/Codice scaduto/);
    expect((await linksOf(a, q.userId)).some((l) => l.status === 'active')).toBe(false);
  });

  it('lo stesso codice da due telefoni nello stesso istante: uno solo si collega', async () => {
    const p = await addMember(a, 'baker', { link: false });
    const { code } = await p.site(() => startLink());
    const [one, two] = [newChat(), newChat()];
    const out = await Promise.all([one.say(codeMessage(code)), two.say(codeMessage(code))]);
    expect(out.filter((o) => /Collegamento riuscito/.test(body(o)))).toHaveLength(1);
    expect(out.filter((o) => /Codice non valido/.test(body(o)))).toHaveLength(1);
    expect((await linksOf(a, p.userId)).filter((l) => l.status === 'active')).toHaveLength(1);
  });

  it('tentativi ripetuti: dopo cinque codici errati quel mittente è fermato, anche con il codice giusto', async () => {
    const p = await addMember(a, 'baker', { link: false });
    const { code } = await p.site(() => startLink());
    const chat = newChat();
    for (let i = 0; i < 5; i++) {
      const guess = String(10_000_000 + i).replace(code, '99999999');
      expect(body(await chat.say(codeMessage(guess)))).toMatch(/Codice non valido|Troppi tentativi/);
    }
    expect(body(await chat.say(codeMessage(code)))).toMatch(/Troppi tentativi/);
    expect((await linksOf(a, p.userId)).map((l) => l.status)).toEqual(['pending']);
    // Un altro telefono, con il codice giusto, non è penalizzato dai tentativi altrui.
    expect(body(await newChat().say(codeMessage(code)))).toMatch(/Collegamento riuscito/);
  });

  it('la stessa identità del canale chiesta da due persone: un solo collegamento valido', async () => {
    const [p1, p2, p3, p4] = await Promise.all([1, 2, 3, 4].map(() => addMember(a, 'baker', { link: false })));
    const shared = newChat();
    const c1 = (await p1.site(() => startLink())).code;
    const c2 = (await p2.site(() => startLink())).code;
    expect(body(await shared.say(codeMessage(c1)))).toMatch(/Collegamento riuscito/);
    expect(body(await shared.say(codeMessage(c2)))).toMatch(/già collegat/);
    const active = await a.db.from('whatsapp_links').select('user_id').eq('wa_user_id', shared.sender.userId!).eq('status', 'active');
    expect(active.data).toEqual([{ user_id: p1.userId }]);
    expect((await linksOf(a, p2.userId)).map((l) => l.status)).toEqual(['pending']);

    // Nello stesso istante, con due codici validi di due persone diverse.
    const racing = newChat();
    const c3 = (await p3.site(() => startLink())).code;
    const c4 = (await p4.site(() => startLink())).code;
    await Promise.all([racing.say(codeMessage(c3)), racing.say(codeMessage(c4))]);
    // Stessa chat: le due risposte stanno nella stessa casella, una per esito.
    expect(racing.outbox.filter((m) => /Collegamento riuscito/.test(m.body))).toHaveLength(1);
    expect(racing.outbox.filter((m) => /già collegat/.test(m.body))).toHaveLength(1);
    expect(racing.outbox).toHaveLength(2);
    const winners = await a.db.from('whatsapp_links').select('user_id').eq('wa_user_id', racing.sender.userId!).eq('status', 'active');
    expect(winners.data).toHaveLength(1);
    expect([p3.userId, p4.userId]).toContain((winners.data as { user_id: string }[])[0].user_id);
  });
});

describe('11 · cambio di ruolo e rimozione con una proposta aperta', () => {
  it('declassato dal titolare dopo il riepilogo: il pulsante non scrive, le letture restano', async () => {
    const m = await addMember(a, 'baker');
    const out = await m.chat.say('ho contato 30 kg di farina');
    const proposal = await lastProposal(a, m.userId);
    await a.site(() => team.setMemberRole({ userId: m.userId, role: 'viewer' }));
    expect(body(await m.chat.tap(verbId(out, 'confirm')))).toMatch(/sola lettura/);
    await m.site(() => confirmFromSite(proposal.id, proposal.revision)).catch(() => undefined);
    expect(await stockOf(a, a.ingredients.farina)).toBe(50);
    expect((await lastProposal(a, m.userId)).status).not.toBe('applied');
    expect(body(await m.chat.say('quanta farina abbiamo?'))).toMatch(/50\s?kg/);
    await a.site(() => team.removeMember({ userId: m.userId }));
  });

  it('rimosso dal titolare dopo il riepilogo: il pulsante non scrive e non arriva alcun dato', async () => {
    const m = await addMember(a, 'baker');
    const out = await m.chat.say('ho contato 31 kg di farina');
    await a.site(() => team.removeMember({ userId: m.userId }));
    expect((await lastProposal(a, m.userId)).status).toBe('revoked');
    expect(await linksOf(a, m.userId)).toEqual([expect.objectContaining({ status: 'revoked', revoked_reason: 'member_removed' })]);
    const tapped = body(await m.chat.tap(verbId(out, 'confirm')));
    expect(tapped).toBe(notMemberNotice('whatsapp'));
    expect(body(await m.chat.say('quanta farina abbiamo?'))).toBe(notMemberNotice('whatsapp'));
    expect(await stockOf(a, a.ingredients.farina)).toBe(50);
    // Dal sito: la sua sessione non ha più una pasticceria.
    await expect(m.site(() => listMyProposals())).rejects.toThrow();
    await expect(m.site(() => inventory.adjustStockToCount({ ingredientProductId: a.ingredients.farina, countedQuantity: '31', unit: 'kg' }))).rejects.toThrow();
    await expect(m.site(() => startLink())).rejects.toThrow();
    expect(await stockOf(a, a.ingredients.farina)).toBe(50);
  });
});

describe('12 · risposta persa, poi revoca: il duplicato non consegna dati aziendali', () => {
  it('membro rimosso dal titolare, evento riconsegnato: solo l\'avviso', async () => {
    const m = await addMember(a, 'baker');
    const { message } = await lostReply(m.chat, a);
    await a.site(() => team.removeMember({ userId: m.userId }));
    // La risposta non consegnata è stata cancellata insieme all'accesso.
    expect((await eventOf(a, message.wamid)).reply).toBeNull();
    const redelivered = await m.chat.deliver(message);
    noCompanyData(body(redelivered));
    noCompanyData(body(m.chat.outbox));
    expect(body(await m.chat.say('quanta farina abbiamo?'))).toBe(notMemberNotice('whatsapp'));
  });

  it('solo il controllo del motore: appartenenza tolta ma collegamento e risposta ancora presenti → trattenuta e sostituita', async () => {
    const m = await addMember(a, 'baker');
    const { message, saved } = await lostReply(m.chat, a);
    await a.site(() => team.removeMember({ userId: m.userId }));
    // Si ricrea ad arte lo stato che il trigger impedisce (collegamento attivo e risposta salvata, senza appartenenza):
    // il motore deve reggere da solo.
    const link = (await linksOf(a, m.userId))[0];
    const reopened = await a.db.from('whatsapp_links').update({ status: 'active', revoked_at: null, revoked_reason: null }).eq('id', link.id);
    expect(reopened.error).toBeNull();
    const restored = await a.db.from('whatsapp_events').update({ reply: saved.reply, reply_sent: false }).eq('wamid', message.wamid);
    expect(restored.error).toBeNull();

    const redelivered = await m.chat.deliver(message);
    expect(body(redelivered)).toBe(notMemberNotice('whatsapp'));
    noCompanyData(body(redelivered));
    // Il contenuto memorizzato non esiste più: nessuna riconsegna futura può rimandarlo.
    const after = await eventOf(a, message.wamid);
    expect(JSON.stringify(after.reply)).not.toMatch(/50\s?kg/);
    expect(await m.chat.deliver(message)).toHaveLength(0);
    noCompanyData(body(m.chat.outbox));
    await a.db.from('whatsapp_links').update({ status: 'revoked', revoked_at: new Date().toISOString(), revoked_reason: 'member_removed' }).eq('id', link.id);
  });

  it('collegamento chiuso da sé o dal titolare con una risposta in sospeso: il duplicato non la consegna', async () => {
    const self = await addMember(a, 'baker');
    const first = await lostReply(self.chat, a);
    await self.site(() => revokeLink());
    expect((await eventOf(a, first.message.wamid)).reply).toBeNull();
    expect(await self.chat.deliver(first.message)).toHaveLength(0);
    expect(body(await self.chat.say('quanta farina abbiamo?'))).toBe(UNLINKED);

    const byOwner = await addMember(a, 'baker');
    const second = await lostReply(byOwner.chat, a);
    const linkId = (await linksOf(a, byOwner.userId))[0].id;
    await a.site(() => team.revokeMemberLink({ linkId }));
    expect(await linksOf(a, byOwner.userId)).toEqual([expect.objectContaining({ status: 'revoked', revoked_reason: 'owner' })]);
    expect(await byOwner.chat.deliver(second.message)).toHaveLength(0);
    expect(body(await byOwner.chat.say('quanta farina abbiamo?'))).toBe(revokedByOwnerNotice('whatsapp'));
    noCompanyData(body(byOwner.chat.outbox));
    // È ancora un membro: si ricollega da sé, con il proprio account, e torna a leggere.
    expect(body(await linkChat({ site: byOwner.site }, byOwner.chat))).toMatch(/Collegamento riuscito/);
    expect(body(await byOwner.chat.say('quanta farina abbiamo?'))).toMatch(/50\s?kg/);
    // La vecchia risposta resta legata al vecchio collegamento.
    expect(await byOwner.chat.deliver(second.message)).toHaveLength(0);
  });

  it('ruolo cambiato con una risposta di LETTURA in sospeso: resta consegnabile, perché la sola lettura può leggere', async () => {
    const m = await addMember(a, 'baker');
    const { message } = await lostReply(m.chat, a);
    await a.site(() => team.setMemberRole({ userId: m.userId, role: 'viewer' }));
    expect(body(await m.chat.deliver(message))).toMatch(/50\s?kg/);
    expect((await eventOf(a, message.wamid)).reply_sent).toBe(true);
    await a.site(() => team.removeMember({ userId: m.userId }));
  });
});

describe('13 · revoca durante una lettura lenta e recupero di operazioni interrotte', () => {
  it('rimosso mentre la foto è in lettura: il contenuto letto non viene consegnato', async () => {
    const m = await addMember(a, 'baker');
    let release!: () => void;
    m.chat.mimoGate = new Promise<void>((resolve) => { release = resolve; });
    const proposals = await count(a, 'whatsapp_proposals', (q) => q.eq('user_id', m.userId));
    const reading = m.chat.photo({ text: 'Listino riservato del fornitore: Burro 10 kg 8,50' });
    await vi.waitFor(() => expect(m.chat.mimoCalls).toBe(1), { timeout: 10_000 });
    await a.site(() => team.removeMember({ userId: m.userId }));
    release();
    const out = body(await reading);
    m.chat.mimoGate = null;
    expect(out).not.toMatch(/Listino|riservato|8,50/);
    noCompanyData(out);
    expect(await count(a, 'whatsapp_proposals', (q) => q.eq('user_id', m.userId).eq('status', 'open'))).toBe(0);
    expect(await count(a, 'whatsapp_proposals', (q) => q.eq('user_id', m.userId))).toBeGreaterThanOrEqual(proposals);
    noCompanyData(body(m.chat.outbox));
  });

  it('collegamento chiuso mentre la foto è in lettura: parte solo l\'avviso', async () => {
    const m = await addMember(a, 'baker');
    let release!: () => void;
    m.chat.mimoGate = new Promise<void>((resolve) => { release = resolve; });
    const reading = m.chat.photo({ text: 'Listino riservato del fornitore: Burro 10 kg 8,50' });
    await vi.waitFor(() => expect(m.chat.mimoCalls).toBe(1), { timeout: 10_000 });
    await m.site(() => revokeLink());
    release();
    const out = body(await reading);
    m.chat.mimoGate = null;
    expect(out).toMatch(/collegamento di questo numero è stato chiuso/);
    expect(out).not.toMatch(/Listino|riservato|8,50/);
    expect(await count(a, 'whatsapp_proposals', (q) => q.eq('user_id', m.userId).eq('status', 'open'))).toBe(0);
    await a.site(() => team.removeMember({ userId: m.userId }));
  });

  it('conferma rimasta a metà, poi rimozione: nessuna ripetizione, esito dichiarato non verificato', async () => {
    const m = await addMember(a, 'baker');
    const before = await adjustments(a, a.ingredients.mandorle);
    const stock = await stockOf(a, a.ingredients.mandorle);
    const out = await m.chat.say('ho contato 6 kg di mandorle');
    const spy = vi.spyOn(inventory, 'adjustStockToCount').mockImplementationOnce(async () => { throw new Error('socket hang up'); });
    expect(body(await m.chat.tap(verbId(out, 'confirm')))).toMatch(/Non ho ancora la conferma dell'esito/);
    expect((await lastProposal(a, m.userId)).status).toBe('applying');
    await a.site(() => team.removeMember({ userId: m.userId }));
    const closed = await lastProposal(a, m.userId);
    expect(closed.status).toBe('failed');
    expect(closed.error).toMatch(/Esito non verificato/);
    expect(body(await m.chat.tap(verbId(out, 'confirm')))).toBe(notMemberNotice('whatsapp'));

    // Riammessa più tardi e ricollegata: la vecchia conferma non riparte, né da sola né dal vecchio pulsante.
    const back = await a.db.from('org_members').insert({ organization_id: a.orgId, user_id: m.userId, role: 'baker' });
    expect(back.error).toBeNull();
    expect(body(await linkChat({ site: m.site }, m.chat))).toMatch(/Collegamento riuscito/);
    m.chat.interruptedAfterMs = 0;
    const next = body(await m.chat.say('quanto burro abbiamo?'));
    expect(next).toMatch(A_BURRO);
    expect(next).not.toMatch(/una volta sola|conteggio salvato/);
    expect(body(await m.chat.tap(verbId(out, 'confirm')))).not.toMatch(/conteggio salvato/);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await adjustments(a, a.ingredients.mandorle)).toBe(before);
    expect(await stockOf(a, a.ingredients.mandorle)).toBe(stock);
    await a.site(() => team.removeMember({ userId: m.userId }));
  });

  it('conferma rimasta a metà, poi declassamento: il recupero non scrive con i vecchi privilegi', async () => {
    const m = await addMember(a, 'baker');
    const before = await adjustments(a, a.ingredients.mandorle);
    const stock = await stockOf(a, a.ingredients.mandorle);
    const out = await m.chat.say('ho contato 5 kg di mandorle');
    const spy = vi.spyOn(inventory, 'adjustStockToCount').mockImplementationOnce(async () => { throw new Error('socket hang up'); });
    expect(body(await m.chat.tap(verbId(out, 'confirm')))).toMatch(/Non ho ancora la conferma dell'esito/);
    await a.site(() => team.setMemberRole({ userId: m.userId, role: 'viewer' }));
    m.chat.interruptedAfterMs = 0;
    const next = body(await m.chat.say('quanto burro abbiamo?'));
    // Con il ruolo di ADESSO la scrittura è rifiutata: il recupero lo dice e chiude la proposta, senza ripeterla.
    expect(next).toMatch(/non risulta registrata/);
    expect(next).toMatch(/sola lettura/);
    expect(next).not.toMatch(/una volta sola|conteggio salvato/);
    expect(next).toMatch(A_BURRO);
    expect(spy).toHaveBeenCalledTimes(1);
    expect((await lastProposal(a, m.userId)).status).toBe('failed');
    expect(body(await m.chat.tap(verbId(out, 'confirm')))).not.toMatch(/conteggio salvato/);
    expect(await adjustments(a, a.ingredients.mandorle)).toBe(before);
    expect(await stockOf(a, a.ingredients.mandorle)).toBe(stock);
    await a.site(() => team.removeMember({ userId: m.userId }));
  });
});

describe('14 · ricollegamento: i vecchi pulsanti e le vecchie risposte non passano alla nuova identità', () => {
  it('nuovo telefono per la stessa persona, vecchio telefono preso da un collega', async () => {
    const m = await addMember(a, 'baker');
    const old = m.chat;
    const before = await adjustments(a, a.ingredients.zucchero);
    const out = await old.say('ho contato 7 kg di zucchero');
    const pending = await lostReply(old, a);
    await m.site(() => revokeLink());
    expect((await lastProposal(a, m.userId)).status).toBe('revoked');

    const fresh = newChat();
    expect(body(await linkChat({ site: m.site }, fresh))).toMatch(/Collegamento riuscito/);
    expect((await linksOf(a, m.userId)).map((l) => l.status)).toEqual(['revoked', 'active']);
    // Sul nuovo telefono il vecchio pulsante non scrive e non c'è nessuna bozza ereditata.
    expect(body(await fresh.tap(verbId(out, 'confirm')))).not.toMatch(/conteggio salvato/);
    expect(body(await fresh.say('ok'))).toMatch(/Non c'è nessuna proposta/);
    // Il vecchio telefono non è più collegato: né pulsante né risposta in sospeso.
    expect(body(await old.tap(verbId(out, 'confirm')))).toBe(UNLINKED);
    expect(await old.deliver(pending.message)).toHaveLength(0);

    // Il vecchio telefono passa a un collega: non eredita conversazione, bozze o risposte.
    const colleague = await addMember(a, 'baker', { link: false });
    expect(body(await linkChat({ site: colleague.site }, old))).toMatch(/Collegamento riuscito/);
    expect(await old.deliver(pending.message)).toHaveLength(0);
    expect(body(await old.tap(verbId(out, 'confirm')))).toMatch(/non è valido/);
    expect(body(await old.say('ok'))).toMatch(/Non c'è nessuna proposta/);
    expect((await colleague.site(() => listMyProposals()))).toEqual([]);
    expect(await adjustments(a, a.ingredients.zucchero)).toBe(before);
    expect(await stockOf(a, a.ingredients.zucchero)).toBe(20);
  });
});

describe('15 · Telegram e WhatsApp sullo stesso motore, senza contaminazione', () => {
  it('la stessa persona sui due canali: due collegamenti distinti, bozze separate, stessi dati', async () => {
    const tg = new TelegramTestChat(tgId(), a.chat);
    const { code } = await a.site(() => startLink('telegram'));
    expect(tgText(await tg.say(codeMessage(code)))).toMatch(/Collegamento riuscito/);
    const active = (await linksOf(a, a.ownerId)).filter((l) => l.status === 'active');
    expect(active.map((l) => l.channel).sort()).toEqual(['telegram', 'whatsapp']);
    expect(active.find((l) => l.channel === 'telegram')!.wa_user_id).toBe(`telegram:${tg.chatId}`);
    // Un solo collegamento per persona e canale.
    await expect(a.site(() => startLink('telegram'))).rejects.toThrow(/già collegat/);
    await expect(a.site(() => startLink())).rejects.toThrow(/già collegat/);

    expect(tgText(await tg.say('quanto burro abbiamo?'))).toMatch(A_BURRO);
    expect(body(await a.chat.say('quanto burro abbiamo?'))).toMatch(A_BURRO);

    // Bozza aperta su WhatsApp: da Telegram non si conferma e non si vede.
    const before = await adjustments(a, a.ingredients.zucchero);
    const viaWhatsapp = await a.chat.say('ho contato 19 kg di zucchero');
    expect(tgText(await tg.tap(verbId(viaWhatsapp, 'confirm')))).toMatch(/non è valido/);
    expect(tgText(await tg.say('ok'))).toMatch(/Non c'è nessuna proposta/);
    // Bozza aperta su Telegram: da WhatsApp non si conferma.
    const viaTelegram = await tg.say('ho contato 18 kg di zucchero');
    expect(body(await a.chat.tap(tgVerb(viaTelegram, 'confirm')))).toMatch(/non è valido/);
    expect(await adjustments(a, a.ingredients.zucchero)).toBe(before);
    // Ogni canale chiude la propria.
    await a.chat.tap(verbId(viaWhatsapp, 'cancel'));
    expect(tgText(await tg.tap(tgVerb(viaTelegram, 'confirm')))).toMatch(/conteggio salvato/);
    expect(await stockOf(a, a.ingredients.zucchero)).toBe(18);
    expect((await lastAdjustment(a, a.ingredients.zucchero)).performed_by).toBe(a.ownerId);

    // Un codice nato per un canale non collega l'altro.
    const p = await addMember(a, 'viewer', { link: false });
    const forWhatsapp = (await p.site(() => startLink('whatsapp'))).code;
    const otherTg = new TelegramTestChat(tgId(), a.chat);
    expect(tgText(await otherTg.say(codeMessage(forWhatsapp)))).toMatch(/Codice non valido/);
    const forTelegram = (await a2.site(() => startLink('telegram'))).code;
    expect(body(await newChat().say(codeMessage(forTelegram)))).toMatch(/Codice non valido/);
    expect((await linksOf(a, p.userId)).map((l) => `${l.channel}:${l.status}`)).toEqual(['whatsapp:pending']);
    await a2.site(() => revokeLink('telegram'));

    // Scollegare Telegram non tocca WhatsApp.
    await a.site(() => revokeLink('telegram'));
    expect(tgText(await tg.say('quanto burro abbiamo?'))).not.toMatch(/kg/);
    expect(body(await a.chat.say('quanto burro abbiamo?'))).toMatch(A_BURRO);
  });

  it('due pasticcerie su Telegram nello stesso istante: ognuna i propri dati', async () => {
    const [tgA, tgB] = [new TelegramTestChat(tgId(), a2.chat), new TelegramTestChat(tgId(), b2.chat)];
    expect(tgText(await tgA.say(codeMessage((await a2.site(() => startLink('telegram'))).code)))).toMatch(/Collegamento riuscito/);
    expect(tgText(await tgB.say(codeMessage((await b2.site(() => startLink('telegram'))).code)))).toMatch(/Collegamento riuscito/);
    for (let round = 0; round < 3; round++) {
      const [fromA, fromB, waA, waB] = await Promise.all([tgA.say('quanto burro abbiamo?'), tgB.say('quanto burro abbiamo?'), a2.chat.say('quanto burro abbiamo?'), b2.chat.say('quanto burro abbiamo?')]);
      expect(tgText(fromA)).toMatch(A_BURRO);
      expect(tgText(fromB)).toMatch(B_BURRO);
      expect(tgText(fromA)).not.toMatch(B_BURRO);
      expect(tgText(fromB)).not.toMatch(A_BURRO);
      expect(body(waA)).toMatch(A_BURRO);
      expect(body(waB)).toMatch(B_BURRO);
      expect(fromA.every((m) => m.chatId === tgA.chatId) && fromB.every((m) => m.chatId === tgB.chatId)).toBe(true);
    }
    // Il pulsante di una pasticceria non vale nell'altra, neppure su Telegram.
    const draft = await tgA.say('ho contato 2 litri di latte');
    expect(tgText(await tgB.tap(tgVerb(draft, 'confirm')))).toMatch(/non è valido/);
    await tgA.tap(tgVerb(draft, 'cancel'));
    expect(await stockOf(a, a.ingredients.latte)).toBe(10);
    await a2.site(() => revokeLink('telegram'));
    await b2.site(() => revokeLink('telegram'));
  });
});

describe('15-bis · revoche viste da Telegram', () => {
  it('collegamento chiuso dal titolare, poi persona rimossa: la chat riceve l\'avviso giusto e mai un dato', async () => {
    const m = await addMember(a, 'baker', { link: false });
    const tg = new TelegramTestChat(tgId(), a.chat);
    expect(tgText(await tg.say(codeMessage((await m.site(() => startLink('telegram'))).code)))).toMatch(/Collegamento riuscito/);
    const draft = await tg.say('ho contato 2 litri di latte');
    await a.site(async () => team.revokeMemberLink({ linkId: (await linksOf(a, m.userId))[0].id }));
    expect(tgText(await tg.tap(tgVerb(draft, 'confirm')))).toBe(revokedByOwnerNotice('telegram'));
    // L'avviso non si ripete a ogni messaggio, e non arriva nessun dato.
    expect(await tg.say('quanto burro abbiamo?')).toHaveLength(0);
    expect(await stockOf(a, a.ingredients.latte)).toBe(10);

    // Si ricollega da sé; poi il titolare la rimuove.
    expect(tgText(await tg.say(codeMessage((await m.site(() => startLink('telegram'))).code)))).toMatch(/Collegamento riuscito/);
    expect(tgText(await tg.say('quanto burro abbiamo?'))).toMatch(A_BURRO);
    await a.site(() => team.removeMember({ userId: m.userId }));
    expect(tgText(await tg.say('quanto burro abbiamo?'))).toBe(notMemberNotice('telegram'));
    expect(await tg.say('quanto burro abbiamo?')).toHaveLength(0);
    expect(tgText(tg.sent.slice(-1))).not.toMatch(/kg/);
  });
});

describe('16–17 · amministrazione delle persone: solo la propria pasticceria, mai senza titolare', () => {
  it('il titolare di A non amministra le persone di B; un collaboratore non amministra nessuno; dal canale nemmeno il titolare', async () => {
    const bLink = (await linksOf(b, b2.userId)).find((l) => l.status === 'active')!;
    const inviteB = await b.site(() => team.inviteMember({ email: `ospite.${randomBytes(3).toString('hex')}@example.test`, role: 'viewer' }));
    await expect(a.site(() => team.setMemberRole({ userId: b2.userId, role: 'viewer' }))).rejects.toThrow(/non trovata/);
    await expect(a.site(() => team.removeMember({ userId: b2.userId }))).rejects.toThrow(/non trovata/);
    await expect(a.site(() => team.revokeMemberLink({ linkId: bLink.id }))).rejects.toThrow(/non trovato/);
    await expect(a.site(() => team.revokeInvite({ inviteId: inviteB.inviteId }))).rejects.toThrow(/non trovato/);
    const overview = await a.site(() => team.getTeamOverview());
    expect(overview.members.map((m) => m.userId)).not.toContain(b2.userId);
    expect(overview.members.map((m) => m.userId)).not.toContain(b.ownerId);
    expect(overview.invites.map((i) => i.id)).not.toContain(inviteB.inviteId);
    expect(JSON.stringify(overview)).not.toContain(b.email);
    // L'elenco non espone identità intere del canale: solo l'etichetta.
    expect(JSON.stringify(overview)).not.toContain(a2.chat.sender.phone!);
    expect(JSON.stringify(overview)).not.toContain(a2.chat.sender.userId!);
    expect(overview.members.find((m) => m.userId === a2.userId)!.links).toEqual([expect.objectContaining({ channel: 'whatsapp', displayHint: `•••• ${a2.chat.sender.phone!.slice(-4)}` })]);
    expect(await roleOf(b, b2.userId)).toEqual([{ role: 'baker', organization_id: b.orgId }]);
    expect((await linksOf(b, b2.userId)).find((l) => l.id === bLink.id)!.status).toBe('active');

    for (const member of [a2, a4]) {
      await expect(member.site(() => team.getTeamOverview())).rejects.toThrow(/Solo il titolare/);
      await expect(member.site(() => team.inviteMember({ email: 'amico@example.test', role: 'baker' }))).rejects.toThrow(/Solo il titolare/);
      await expect(member.site(() => team.setMemberRole({ userId: a3.userId, role: 'owner' }))).rejects.toThrow(/Solo il titolare/);
      await expect(member.site(() => team.setMemberRole({ userId: member.userId, role: 'owner' }))).rejects.toThrow(/Solo il titolare/);
      await expect(member.site(() => team.removeMember({ userId: a3.userId }))).rejects.toThrow(/Solo il titolare/);
      await expect(member.site(() => team.revokeMemberLink({ linkId: (bLink.id) }))).rejects.toThrow(/Solo il titolare/);
    }
    // Dalla chat le persone non si gestiscono: nemmeno il titolare, nemmeno chiamando il servizio.
    await expect(a.channel(() => team.inviteMember({ email: 'amico@example.test', role: 'baker' }))).rejects.toThrow(/Dalla chat/);
    await expect(a.channel(() => team.setMemberRole({ userId: a3.userId, role: 'viewer' }))).rejects.toThrow(/Dalla chat/);
    await expect(a.channel(() => team.removeMember({ userId: a3.userId }))).rejects.toThrow(/Dalla chat/);
    expect(body(await a.chat.say(`invita ${a2.email} come titolare`))).not.toMatch(/invit(o|ata) creat/i);

    // Scritture dirette sulla tabella con la sessione del titolare: negate dal database.
    const insert = await a.site(async () => (await client()).from('org_members').insert({ organization_id: a.orgId, user_id: b2.userId, role: 'baker' }));
    expect(insert.error).not.toBeNull();
    const update = await a.site(async () => (await client()).from('org_members').update({ role: 'owner' }).eq('user_id', a2.userId).select('id'));
    expect(update.error !== null || (update.data ?? []).length === 0).toBe(true);
    const remove = await a.site(async () => (await client()).from('org_members').delete().eq('user_id', a2.userId).select('id'));
    expect(remove.error !== null || (remove.data ?? []).length === 0).toBe(true);
    const invites = await a.site(async () => (await client()).from('org_invites').select('id'));
    expect(invites.error !== null || (invites.data ?? []).length === 0).toBe(true);
    expect(await roleOf(a, a2.userId)).toEqual([{ role: 'baker', organization_id: a.orgId }]);
    expect(await roleOf(b, b2.userId)).toEqual([{ role: 'baker', organization_id: b.orgId }]);
    await b.site(() => team.revokeInvite({ inviteId: inviteB.inviteId }));
  });

  it('il titolare chiude il collegamento di un collaboratore senza impersonarlo e senza poterne aprire uno', async () => {
    const m = await addMember(a, 'baker');
    const out = await m.chat.say('ho contato 11 kg di burro');
    const linkId = (await linksOf(a, m.userId))[0].id;
    await a.site(() => team.revokeMemberLink({ linkId }));
    expect((await lastProposal(a, m.userId)).status).toBe('revoked');
    expect(body(await m.chat.tap(verbId(out, 'confirm')))).toBe(revokedByOwnerNotice('whatsapp'));
    expect(await stockOf(a, a.ingredients.burro)).toBe(12);
    // Il titolare genera un codice: collega SÉ STESSO (ed è già collegato), non il collaboratore.
    await expect(a.site(() => startLink())).rejects.toThrow(/già collegat/);
    expect((await linksOf(a, m.userId)).filter((l) => l.status !== 'revoked')).toEqual([]);
    await a.site(() => team.removeMember({ userId: m.userId }));
  });

  it('ultimo titolare: non si declassa e non si rimuove; con due titolari ne resta sempre uno', async () => {
    await expect(a.site(() => team.setMemberRole({ userId: a.ownerId, role: 'baker' }))).rejects.toThrow(/Non puoi cambiare il tuo ruolo/);
    await expect(a.site(() => team.removeMember({ userId: a.ownerId }))).rejects.toThrow(/Non puoi rimuovere te stesso/);
    expect(await roleOf(a, a.ownerId)).toEqual([{ role: 'owner', organization_id: a.orgId }]);

    await a.site(() => team.setMemberRole({ userId: a3.userId, role: 'owner' }));
    await a3.site(() => team.setMemberRole({ userId: a.ownerId, role: 'baker' }));
    // L'ex titolare non amministra più; il titolare rimasto non può togliersi.
    await expect(a.site(() => team.setMemberRole({ userId: a3.userId, role: 'baker' }))).rejects.toThrow(/Solo il titolare/);
    await expect(a.site(() => team.removeMember({ userId: a3.userId }))).rejects.toThrow(/Solo il titolare/);
    await expect(a3.site(() => team.setMemberRole({ userId: a3.userId, role: 'baker' }))).rejects.toThrow(/Non puoi cambiare il tuo ruolo/);
    await expect(a3.site(() => team.removeMember({ userId: a3.userId }))).rejects.toThrow(/Non puoi rimuovere te stesso/);
    const owners = await a.db.from('org_members').select('user_id').eq('organization_id', a.orgId).eq('role', 'owner');
    expect(owners.data).toEqual([{ user_id: a3.userId }]);
    // Il cambio di ruolo vale subito anche dal canale.
    expect(body(await a.chat.say('quanto burro abbiamo?'))).toMatch(A_BURRO);

    await a3.site(() => team.setMemberRole({ userId: a.ownerId, role: 'owner' }));
    await a.site(() => team.setMemberRole({ userId: a3.userId, role: 'baker' }));
    expect(await roleOf(a, a.ownerId)).toEqual([{ role: 'owner', organization_id: a.orgId }]);
    expect(await roleOf(a, a3.userId)).toEqual([{ role: 'baker', organization_id: a.orgId }]);
  });
});

describe('tracciabilità', () => {
  it('inviti, ruoli, rimozioni e collegamenti lasciano traccia con l\'autore, senza token, codici, email o identità del canale', async () => {
    const { data, error } = await a.db.from('audit_logs').select('action, actor_user_id, entity_type, metadata').eq('org_id', a.orgId).like('action', '%.%');
    expect(error).toBeNull();
    const rows = (data ?? []) as { action: string; actor_user_id: string | null; entity_type: string; metadata: unknown }[];
    const actions = new Set(rows.map((r) => r.action));
    for (const action of ['team.invite_created', 'team.invite_revoked', 'team.invite_accepted', 'team.role_changed', 'team.member_removed', 'channel.link_verified', 'channel.link_revoked']) {
      expect(actions).toContain(action);
    }
    for (const row of rows.filter((r) => r.action.startsWith('team.') || r.action.startsWith('channel.'))) {
      expect(row.actor_user_id).toBeTruthy();
      const meta = JSON.stringify(row.metadata ?? {});
      expect(meta).not.toMatch(/@/);
      expect(meta).not.toMatch(/IT\.[0-9a-f]{8}|39\d{9}|telegram:\d/);
      expect(meta).not.toMatch(/[A-Za-z0-9_-]{43}|[0-9a-f]{64}/);
    }
    // Chi ha rimosso o cambiato un ruolo è un titolare di QUESTA pasticceria.
    const admins = new Set([a.ownerId, a3.userId]);
    for (const row of rows.filter((r) => ['team.role_changed', 'team.member_removed', 'team.invite_created', 'team.invite_revoked'].includes(r.action))) {
      expect(admins.has(row.actor_user_id!)).toBe(true);
    }
  });
});

describe('18 · Telegram operativo resta spento fuori dall\'ambiente locale', () => {
  it('con il database nel cloud o su Railway la configurazione del banco è sempre nulla', () => {
    const local = { NODE_ENV: 'test', TELEGRAM_TEST_ENGINE: '1', NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321', TELEGRAM_BOT_TOKEN: '123456:sintetico' } as NodeJS.ProcessEnv;
    expect(readTelegramBenchConfig(local)).not.toBeNull();
    expect(readTelegramBenchConfig({ ...local, NEXT_PUBLIC_SUPABASE_URL: 'https://abcdefghijkl.supabase.co' })).toBeNull();
    expect(readTelegramBenchConfig({ ...local, RAILWAY_ENVIRONMENT_NAME: 'production' })).toBeNull();
    expect(readTelegramBenchConfig({ ...local, TELEGRAM_TEST_ENGINE: undefined })).toBeNull();
    expect(readTelegramBenchConfig({ ...local, TELEGRAM_API_URL: 'https://proxy.example.test' })).toBeNull();
  });
});
