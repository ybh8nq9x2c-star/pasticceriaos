// Telegram in PRODUZIONE, provato dalla route vera (POST del webhook) con la
// configurazione di produzione: flag esplicito, segreto del webhook, nome del bot,
// chiavi del canale. Telegram è un finto server LOCALE (consentito solo fuori da
// Railway, vedi readTelegramChannel): raccoglie messaggi e risposte ai tap, serve i
// file e può fallire a comando. Motore, servizi, RPC, RLS e trigger sono veri, sullo
// stack Supabase locale. Nessun messaggio esce dalla macchina; solo dati @example.test.
//
// Ciò che qui si prova in più rispetto a 09/18 (che chiamano il gestore direttamente):
// segreto e configurazione prima di ogni lettura, esito HTTP (200 solo con un esito
// salvato, 503 per farsi riconsegnare), riconsegne senza doppi effetti, aggiornamenti
// rimasti in coda dal banco locale che in produzione non toccano nulla.
import { randomInt, randomUUID } from 'node:crypto';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/webhooks/telegram/route';
import * as team from '@/modules/identity/team';
import * as pdfText from '@/modules/goods-receipts/pdf-text';
import { revokeLink, startLink } from '../link';
import { notMemberNotice } from '../render';
import * as repo from '../repository';
import { PRODUCTION_START, drainTelegramBackground } from '../telegram-updates';
import { addMember, count, createWorld, pdf, stockOf, type Member, type World } from './world';

// ── Finto Telegram locale ─────────────────────────────────────────────────────
const TOKEN = '730000009:sintetico-produzione';
const SECRET = 'sintetico_segreto_webhook_produzione_0123456789';
const BOT = 'BakeryOsCollaudoBot';

interface Sent { chatId: number; text: string; buttons: { text: string; callback_data: string }[] }
const sent: Sent[] = [];
const answered: string[] = [];
const files = new Map<string, Buffer>();
let failSends = 0;
let telegram: http.Server;

function fakeTelegram(req: http.IncomingMessage, res: http.ServerResponse) {
  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => {
    const json = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const url = req.url ?? '';
    if (url.startsWith(`/file/bot${TOKEN}/documents/`)) {
      const bytes = files.get(url.split('/').pop()!.replace(/\.pdf$/u, ''));
      if (!bytes) return json(404, { ok: false });
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      return res.end(bytes);
    }
    const method = url.startsWith(`/bot${TOKEN}/`) ? url.slice(`/bot${TOKEN}/`.length) : null;
    const payload = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    if (method === 'sendMessage') {
      if (failSends > 0) { failSends--; return json(502, { ok: false, description: 'Bad Gateway' }); }
      const plain = String(payload.text).replace(/<\/?[bi]>/gu, '').replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&amp;/gu, '&');
      sent.push({ chatId: payload.chat_id, text: plain, buttons: (payload.reply_markup?.inline_keyboard ?? []).flat() });
      return json(200, { ok: true, result: { message_id: sent.length } });
    }
    if (method === 'answerCallbackQuery') { answered.push(payload.callback_query_id); return json(200, { ok: true, result: true }); }
    if (method === 'getFile') {
      const bytes = files.get(payload.file_id);
      return bytes ? json(200, { ok: true, result: { file_id: payload.file_id, file_path: `documents/${payload.file_id}.pdf`, file_size: bytes.length } }) : json(400, { ok: false });
    }
    return json(404, { ok: false });
  });
}

// ── Ambiente di produzione (valori sintetici) ─────────────────────────────────
const KEYS = ['TELEGRAM_CHANNEL', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET', 'TELEGRAM_BOT_USERNAME', 'TELEGRAM_API_URL',
  'TELEGRAM_TEST_ENGINE', 'TELEGRAM_PILOT_ORG_ID', 'TELEGRAM_PILOT_CHAT_IDS'] as const;
const saved: Partial<Record<(typeof KEYS)[number], string | undefined>> = {};
let productionEnv: Record<string, string>;
const applyEnv = (env: Record<string, string | undefined>) => {
  for (const key of KEYS) delete process.env[key];
  for (const [key, value] of Object.entries(env)) if (value !== undefined) process.env[key] = value;
};

// ── Aiuti ─────────────────────────────────────────────────────────────────────
let updateId = randomInt(1_000_000, 900_000_000);
const chatId = () => 810_000_000 + randomInt(0, 89_000_000);
const message = (chat: number, part: Record<string, unknown>) => ({ update_id: ++updateId, message: { chat: { id: chat, type: 'private' }, from: { id: chat, is_bot: false }, ...part } });
const textUpdate = (chat: number, text: string) => message(chat, { text });
const tapUpdate = (chat: number, data: string) => ({
  update_id: ++updateId, callback_query: { id: `cb-${updateId}`, from: { id: chat }, message: { chat: { id: chat, type: 'private' } }, data },
});

/** POST vero; poi aspetta il lavoro partito dopo la risposta (lettura dei media, recupero) e raccoglie le risposte. */
async function post(update: unknown, secret: string | null = SECRET): Promise<{ status: number; replies: Sent[] }> {
  const from = sent.length;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (secret !== null) headers['x-telegram-bot-api-secret-token'] = secret;
  const response = await POST(new Request('http://localhost/api/webhooks/telegram', { method: 'POST', headers, body: JSON.stringify(update) }));
  await drainTelegramBackground();
  return { status: response.status, replies: sent.slice(from) };
}
const textOf = (replies: Sent[]) => replies.map((r) => r.text).join('\n---\n');
const verb = (replies: Sent[], v: 'confirm' | 'cancel') => {
  const found = [...replies].reverse().flatMap((r) => r.buttons).find((b) => b.callback_data.endsWith(`:${v}`));
  if (!found) throw new Error(`Nessun pulsante «${v}» in: ${textOf(replies)}`);
  return found.callback_data;
};
const codeText = (code: string) => `COLLEGA ${code.slice(0, 4)} ${code.slice(4)}`;
const eventsOf = async (world: World, chat: number) => {
  const { data, error } = await world.db.from('whatsapp_events').select('id, status, reply_sent, created_at').like('wamid', `telegram:${chat}:%`);
  if (error) throw new Error(error.message);
  return data as { id: string; status: string; reply_sent: boolean; created_at: string }[];
};
const movements = async (world: World) => count(world, 'inventory_movements');
const activeTelegramLinks = async (world: World, userId: string) => {
  const { data, error } = await world.db.from('whatsapp_links').select('wa_user_id').eq('user_id', userId).eq('channel', 'telegram').eq('status', 'active');
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => (row as { wa_user_id: string }).wa_user_id);
};
/** Collegamento vero: codice generato dalla sessione del sito di QUELLA persona, scritto nella sua chat privata. */
async function linkFromSite(site: World['site'], chat: number): Promise<Sent[]> {
  const { code } = await site(() => startLink('telegram'));
  const { status, replies } = await post(textUpdate(chat, codeText(code)));
  expect(status).toBe(200);
  return replies;
}

let a: World;
let b: World;
let ownerChat: number;
let baker: Member;
let bakerChat: number;

beforeAll(async () => {
  telegram = http.createServer(fakeTelegram);
  await new Promise<void>((resolve) => telegram.listen(0, '127.0.0.1', resolve));
  for (const key of KEYS) saved[key] = process.env[key];
  productionEnv = {
    TELEGRAM_CHANNEL: 'production', TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_WEBHOOK_SECRET: SECRET, TELEGRAM_BOT_USERNAME: BOT,
    TELEGRAM_API_URL: `http://127.0.0.1:${(telegram.address() as AddressInfo).port}`,
  };
  applyEnv(productionEnv);
  a = await createWorld('tgprod-a', { link: false });
  b = await createWorld('tgprod-b', { link: false });
  baker = await addMember(a, 'baker', { link: false });
  ownerChat = chatId();
  bakerChat = chatId();
});
afterEach(() => {
  vi.restoreAllMocks();
  failSends = 0;
  applyEnv(productionEnv);
});
afterAll(async () => {
  applyEnv(saved);
  await new Promise<void>((resolve) => telegram.close(() => resolve()));
});

describe('segreto e configurazione prima di ogni lettura', () => {
  it('senza segreto o con un segreto sbagliato: 403, nessuna risposta, nessun evento', async () => {
    const chat = chatId();
    for (const secret of [null, 'un-altro-segreto', `${SECRET}x`, '']) {
      const { status, replies } = await post(textUpdate(chat, 'quanto burro abbiamo?'), secret);
      expect(status).toBe(403);
      expect(replies).toHaveLength(0);
    }
    expect(await eventsOf(a, chat)).toHaveLength(0);
  });

  it('produzione richiesta ma incompleta, o insieme al banco: 503 anche con il segreto giusto, mai il pilota', async () => {
    const chat = chatId();
    const incomplete = [
      { ...productionEnv, TELEGRAM_BOT_USERNAME: undefined },
      { ...productionEnv, TELEGRAM_CHANNEL: 'prod' },
      { ...productionEnv, TELEGRAM_TEST_ENGINE: '1' },
      // Il pilota M1T configurato non diventa il ripiego di una produzione incompleta.
      { ...productionEnv, TELEGRAM_BOT_USERNAME: 'nome-sbagliato', TELEGRAM_PILOT_ORG_ID: a.orgId, TELEGRAM_PILOT_CHAT_IDS: String(chat) },
    ];
    for (const env of incomplete) {
      applyEnv(env);
      const { status, replies } = await post(textUpdate(chat, '/start'));
      expect(status).toBe(503);
      expect(replies).toHaveLength(0);
    }
    applyEnv(productionEnv);
    const { status, replies } = await post(textUpdate(chat, '/start'));
    expect(status).toBe(200);
    expect(replies).toHaveLength(1);
  });

  it('corpo non valido o troppo grande: scartato senza elaborare e senza chiederne la riconsegna', async () => {
    const chat = chatId();
    for (const update of [{ update_id: 'x' }, { update_id: 1, message: { chat: { id: chat, type: 'private' }, text: 'x'.repeat(70_000) } }]) {
      const { status, replies } = await post(update);
      expect(status).toBe(200);
      expect(replies).toHaveLength(0);
    }
    expect(await eventsOf(a, chat)).toHaveLength(0);
    // Senza il segreto giusto resta 403, prima di leggere il corpo.
    expect((await post({ update_id: 'x' }, 'sbagliato')).status).toBe(403);
  });
});

describe('aggiornamenti rimasti in coda dal banco locale: in produzione non toccano nulla', () => {
  it('testo, vecchio codice e vecchia conferma da chat non collegate in produzione: solo le istruzioni', async () => {
    const stranger = chatId();
    const moved = await movements(a);
    const proposals = await count(a, 'whatsapp_proposals');
    const text = await post(textUpdate(stranger, 'ho contato 9 kg di burro'));
    expect(text.status).toBe(200);
    expect(text.replies).toHaveLength(1);
    expect(text.replies[0].chatId).toBe(stranger);
    expect(textOf(text.replies)).toContain('apri Impostazioni → Telegram, genera il codice');
    expect(textOf(text.replies)).not.toMatch(/di prova|\d\s*kg/);
    // Un codice del banco locale non vale qui: nessun collegamento nasce.
    const oldCode = await post(textUpdate(stranger, 'COLLEGA 1234 5678'));
    expect(oldCode.status).toBe(200);
    expect(textOf(oldCode.replies)).toMatch(/Codice non valido/);
    // Una conferma premuta su una vecchia proposta locale (id inesistente qui): risposta al tap, nessun movimento,
    // nessuna proposta, nessun collegamento.
    const tap = tapUpdate(stranger, `p:${randomUUID()}:1:confirm`);
    const tapped = await post(tap);
    expect(tapped.status).toBe(200);
    expect(answered).toContain(tap.callback_query.id);
    expect(textOf(tapped.replies)).not.toMatch(/\d\s*kg|registrat|caricat/i);
    expect(await movements(a)).toBe(moved);
    expect(await count(a, 'whatsapp_proposals')).toBe(proposals);
    const { data } = await a.db.from('whatsapp_links').select('id').eq('wa_user_id', `telegram:${stranger}`);
    expect(data).toEqual([]);
  });
});

describe('collegamento personale dal sito di produzione', () => {
  it('codice della propria sessione → chat collegata al proprio account; lo stesso codice non si riusa', async () => {
    const replies = await linkFromSite(a.site, ownerChat);
    expect(textOf(replies)).toMatch(/Collegamento riuscito/);
    expect(await activeTelegramLinks(a, a.ownerId)).toEqual([`telegram:${ownerChat}`]);
    const { replies: start } = await post(textUpdate(ownerChat, '/start'));
    expect(textOf(start)).toBe(PRODUCTION_START);
    expect(textOf(start)).not.toMatch(/collaudo|di prova/i);
  });

  it('codice scaduto o già usato: nessun collegamento; il codice nuovo collega il collaboratore con il SUO ruolo', async () => {
    const { code } = await baker.site(() => startLink('telegram'));
    await a.db.from('whatsapp_links').update({ code_expires_at: new Date(Date.now() - 1_000).toISOString() })
      .eq('user_id', baker.userId).eq('channel', 'telegram').eq('status', 'pending');
    expect(textOf((await post(textUpdate(bakerChat, codeText(code)))).replies)).toMatch(/Codice scaduto/);
    const fresh = await baker.site(() => startLink('telegram'));
    expect(textOf((await post(textUpdate(bakerChat, codeText(fresh.code)))).replies)).toMatch(/Collegamento riuscito/);
    // Lo stesso codice da un'altra chat: già consumato.
    const thief = chatId();
    expect(textOf((await post(textUpdate(thief, codeText(fresh.code)))).replies)).toMatch(/Codice non valido/);
    expect(await activeTelegramLinks(a, baker.userId)).toEqual([`telegram:${bakerChat}`]);
    // Due persone della stessa pasticceria, ognuna con la propria chat e i propri dati.
    expect(textOf((await post(textUpdate(bakerChat, 'quanto burro abbiamo?'))).replies)).toMatch(/Burro: 12\s?kg/);
    expect(textOf((await post(textUpdate(ownerChat, 'quanto burro abbiamo?'))).replies)).toMatch(/Burro: 12\s?kg/);
  });
});

describe('lettura, scrittura con conferma e riconsegne senza doppi effetti', () => {
  it('stesso aggiornamento due volte, doppio tap e riconsegna del tap: una proposta, un movimento', async () => {
    const write = textUpdate(ownerChat, 'ho contato 9 kg di mandorle');
    const first = await post(write);
    expect(first.status).toBe(200);
    const confirm = verb(first.replies, 'confirm');
    const proposals = await count(a, 'whatsapp_proposals');
    // Telegram riconsegna lo stesso aggiornamento: nessuna seconda elaborazione, nessuna risposta.
    const again = await post(write);
    expect(again.status).toBe(200);
    expect(again.replies).toHaveLength(0);
    expect(await count(a, 'whatsapp_proposals')).toBe(proposals);
    expect(await stockOf(a, a.ingredients.mandorle)).toBe(5);

    const moved = await movements(a);
    const tap = tapUpdate(ownerChat, confirm);
    const done = await post(tap);
    expect(done.status).toBe(200);
    expect(await stockOf(a, a.ingredients.mandorle)).toBe(9);
    expect(await movements(a)).toBe(moved + 1);
    expect((await post(tap)).replies).toHaveLength(0); // riconsegna dello stesso tap
    const second = await post(tapUpdate(ownerChat, confirm)); // secondo tap
    expect(textOf(second.replies)).toMatch(/Già fatto, non lo ripeto/);
    expect(await movements(a)).toBe(moved + 1);
    expect(await stockOf(a, a.ingredients.mandorle)).toBe(9);
  });

  it('PDF di un DDT: stesso motore, riepilogo e archiviazione solo dopo il tap', async () => {
    const lines = ['BIANCHI LATTICINI - Ingrosso alimentare', 'Via Roma 1, 10100 Torino - P.IVA 01234567890', '', 'DOCUMENTO DI TRASPORTO (DDT)',
      'Numero: DDT-2026-0919    Data: 01/12/2026', 'Destinatario: Pasticceria Sintetica', '', 'RIGA  DESCRIZIONE                  QTA      PREZZO    TOTALE',
      '1     Burro lotto BU26-1201        10 kg    8,50      85,00', '', 'Totale merce: EUR 85,00'];
    // Come in 04: l'estrazione del testo è simulata (il PDF scritto a mano non si apre con pdf.js); il resto è reale.
    vi.spyOn(pdfText, 'extractPdfText').mockResolvedValue(lines.join('\n'));
    const fileId = `doc${randomInt(1, 1e9)}`;
    files.set(fileId, pdf(lines));
    const documentsBefore = await count(a, 'commercial_documents');
    const out = await post(message(ownerChat, { document: { file_id: fileId, file_name: 'ddt.pdf', mime_type: 'application/pdf', file_size: 900 }, caption: 'archivia' }));
    expect(out.status).toBe(200);
    // Acquisito: prima il riscontro (leggere non esegue operazioni), poi il riepilogo letto dopo la risposta HTTP.
    expect(out.replies[0].text).toMatch(/^Ho ricevuto il documento e lo sto leggendo[\s\S]*non esegue nessuna operazione/u);
    expect(textOf(out.replies)).toMatch(/DDT-2026-0919/);
    expect(out.replies.flatMap((r) => r.buttons)[0]?.text).toBe('Archivia DDT');
    expect(await count(a, 'commercial_documents')).toBe(documentsBefore);
    expect((await post(tapUpdate(ownerChat, verb(out.replies, 'confirm')))).status).toBe(200);
    expect(await count(a, 'commercial_documents')).toBe(documentsBefore + 1);
    expect(await count(a, 'commercial_documents', (q) => q.eq('document_number', 'DDT-2026-0919'))).toBe(1);
  });
});

describe('quando chiedere a Telegram di riconsegnare', () => {
  it('risposta non partita: 503, poi la riconsegna la rimanda identica senza rielaborare', async () => {
    failSends = 1;
    const ask = textUpdate(ownerChat, 'quanta farina abbiamo?');
    const lost = await post(ask);
    expect(lost.status).toBe(503);
    expect(lost.replies).toHaveLength(0);
    const { data: stored } = await a.db.from('whatsapp_events').select('id, status, reply_sent').eq('wamid', `telegram:${ownerChat}:${ask.update_id}`).single();
    const event = stored as { id: string; status: string; reply_sent: boolean };
    expect(event).toMatchObject({ status: 'done', reply_sent: false });
    const retry = await post(ask);
    expect(retry.status).toBe(200);
    expect(textOf(retry.replies)).toMatch(/50\s?kg/);
    const { data } = await a.db.from('whatsapp_events').select('reply_sent').eq('id', event.id).single();
    expect(data).toEqual({ reply_sent: true });
    expect((await post(ask)).replies).toHaveLength(0);
  });

  it('stesso aggiornamento ancora in lavorazione: 503 e nessuna seconda elaborazione; fermo da oltre due minuti: ripreso una volta', async () => {
    const ask = textUpdate(ownerChat, 'quanto zucchero abbiamo?');
    const { data: link } = await a.db.from('whatsapp_links').select('id').eq('wa_user_id', `telegram:${ownerChat}`).eq('status', 'active').single();
    const wamid = `telegram:${ownerChat}:${ask.update_id}`;
    const inserted = await a.db.from('whatsapp_events').insert({ wamid, link_id: (link as { id: string }).id, organization_id: a.orgId, kind: 'text' }).select('id').single();
    expect(inserted.error).toBeNull();
    const busy = await post(ask);
    expect(busy.status).toBe(503);
    expect(busy.replies).toHaveLength(0);
    await a.db.from('whatsapp_events').update({ created_at: new Date(Date.now() - 180_000).toISOString() }).eq('wamid', wamid);
    const resumed = await post(ask);
    expect(resumed.status).toBe(200);
    expect(textOf(resumed.replies)).toMatch(/20\s?kg/);
    expect((await post(ask)).replies).toHaveLength(0);
  });

  it('errore prima di uno stato salvato: 503, nessun evento; la riconsegna elabora normalmente', async () => {
    const ask = textUpdate(ownerChat, 'quanto latte abbiamo?');
    vi.spyOn(repo, 'findActiveLink').mockRejectedValueOnce(new Error('rete'));
    const failed = await post(ask);
    expect(failed.status).toBe(503);
    expect(failed.replies).toHaveLength(0);
    const { data } = await a.db.from('whatsapp_events').select('id').eq('wamid', `telegram:${ownerChat}:${ask.update_id}`);
    expect(data).toEqual([]);
    const retry = await post(ask);
    expect(retry.status).toBe(200);
    expect(textOf(retry.replies)).toMatch(/10\s?l\b/);
  });

  it('lo stesso errore per dieci minuti sullo stesso aggiornamento: smette di chiederne la riconsegna', async () => {
    const ask = textUpdate(ownerChat, 'quanta farina abbiamo?');
    vi.spyOn(repo, 'findActiveLink').mockRejectedValue(new Error('sempre'));
    expect((await post(ask)).status).toBe(503);
    const start = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(start + 5 * 60_000);
    expect((await post(ask)).status).toBe(503);
    vi.spyOn(Date, 'now').mockReturnValue(start + 11 * 60_000);
    const given = await post(ask);
    expect(given.status).toBe(200);
    expect(given.replies).toHaveLength(0);
    const { data } = await a.db.from('whatsapp_events').select('id').eq('wamid', `telegram:${ownerChat}:${ask.update_id}`);
    expect(data).toEqual([]);
  });

  it('testo con proposta, processo interrotto prima di chiudere: dopo due minuti una sola ripresa; la proposta di prima non vale più', async () => {
    const member = await addMember(a, 'baker', { link: false });
    const chat = chatId();
    await linkFromSite(member.site, chat);
    const say = textUpdate(chat, 'ho contato 6 litri di latte');
    // Il processo si ferma dopo aver preparato la proposta e prima di chiudere l'evento: nessuna risposta, 503.
    const realPatch = repo.patchEvent;
    let stopped = false;
    vi.spyOn(repo, 'patchEvent').mockImplementation(async (id, patch) => {
      if (!stopped && patch.status === 'done') { stopped = true; throw new Error('processo interrotto'); }
      return realPatch(id, patch);
    });
    const lost = await post(say);
    expect(lost.status).toBe(503);
    expect(lost.replies.filter((r) => r.chatId === chat)).toHaveLength(0);
    const wamid = `telegram:${chat}:${say.update_id}`;
    const { data: row } = await a.db.from('whatsapp_events').select('id, status').eq('wamid', wamid).single();
    const event = row as { id: string; status: string };
    expect(event.status).toBe('received');
    const proposalsOf = async () => {
      const { data, error } = await a.db.from('whatsapp_proposals').select('id, status, revision').eq('payload->>origin_event_id', event.id).order('created_at');
      if (error) throw new Error(error.message);
      return data as { id: string; status: string; revision: number }[];
    };
    const [interrupted] = await proposalsOf();
    expect(interrupted.status).toBe('open');
    // Entro due minuti la riconsegna trova l'evento in lavorazione.
    expect((await post(say)).status).toBe(503);
    await a.db.from('whatsapp_events').update({ created_at: new Date(Date.now() - 180_000).toISOString() }).eq('wamid', wamid);
    // Due riconsegne insieme: la presa in carico ne fa rielaborare una sola.
    const from = sent.length;
    const [r1, r2] = await Promise.all([post(say), post(say)]);
    expect([r1.status, r2.status].sort()).toEqual([200, 503]);
    const proposals = await proposalsOf();
    expect(proposals.map((p) => p.status)).toEqual(['superseded', 'open']);
    const confirms = sent.slice(from).filter((r) => r.chatId === chat).flatMap((r) => r.buttons).filter((b) => b.callback_data.endsWith(':confirm'));
    expect(confirms.map((b) => b.callback_data)).toEqual([`p:${proposals[1].id}:${proposals[1].revision}:confirm`]);
    // Il pulsante della proposta interrotta (mai mostrato, ma costruibile) non scrive; quello nuovo sì, una volta.
    const moved = await movements(a);
    expect((await post(tapUpdate(chat, `p:${interrupted.id}:${interrupted.revision}:confirm`))).status).toBe(200);
    expect(await movements(a)).toBe(moved);
    await post(tapUpdate(chat, confirms[0].callback_data));
    expect(await movements(a)).toBe(moved + 1);
    expect(await stockOf(a, a.ingredients.latte)).toBe(6);
  });
});

describe('ruoli, revoche e pasticcerie separate, dalla route', () => {
  it('sola lettura: legge, non prepara scritture', async () => {
    const viewer = await addMember(a, 'viewer', { link: false });
    const chat = chatId();
    expect(textOf(await linkFromSite(viewer.site, chat))).toMatch(/Collegamento riuscito/);
    expect(textOf((await post(textUpdate(chat, 'quanto burro abbiamo?'))).replies)).toMatch(/Burro: 12\s?kg/);
    const write = await post(textUpdate(chat, 'ho contato 3 kg di farina'));
    expect(write.status).toBe(200);
    expect(write.replies.flatMap((r) => r.buttons).some((x) => x.callback_data.endsWith(':confirm'))).toBe(false);
    expect(textOf(write.replies)).toMatch(/sola lettura/);
    expect(await stockOf(a, a.ingredients.farina)).toBe(50);
  });

  it('un\'altra pasticceria: i propri dati, e un pulsante di A premuto da B non scrive', async () => {
    const chat = chatId();
    expect(textOf(await linkFromSite(b.site, chat))).toMatch(/Collegamento riuscito/);
    const draft = await post(textUpdate(ownerChat, 'ho contato 4 kg di zucchero'));
    const confirmA = verb(draft.replies, 'confirm');
    const moved = await movements(a);
    const tapped = await post(tapUpdate(chat, confirmA));
    expect(tapped.status).toBe(200);
    expect(await movements(a)).toBe(moved);
    expect(await stockOf(a, a.ingredients.zucchero)).toBe(20);
    await post(tapUpdate(ownerChat, verb(draft.replies, 'cancel')));
  });

  it('chat scollegata dal sito con una proposta aperta: il vecchio pulsante non scrive e non arriva alcun dato', async () => {
    const draft = await post(textUpdate(bakerChat, 'ho contato 7 kg di burro'));
    const confirm = verb(draft.replies, 'confirm');
    await baker.site(() => revokeLink('telegram'));
    const moved = await movements(a);
    const tapped = await post(tapUpdate(bakerChat, confirm));
    expect(tapped.status).toBe(200);
    expect(textOf(tapped.replies)).not.toMatch(/\d\s*kg/);
    expect(await movements(a)).toBe(moved);
    expect(await stockOf(a, a.ingredients.burro)).toBe(12);
  });

  it('persona rimossa dal titolare con una proposta aperta: il pulsante non scrive, solo l\'avviso', async () => {
    const m = await addMember(a, 'baker', { link: false });
    const chat = chatId();
    await linkFromSite(m.site, chat);
    const draft = await post(textUpdate(chat, 'ho contato 33 kg di farina'));
    const confirm = verb(draft.replies, 'confirm');
    await a.site(() => team.removeMember({ userId: m.userId }));
    const moved = await movements(a);
    const tapped = await post(tapUpdate(chat, confirm));
    expect(tapped.status).toBe(200);
    expect(textOf(tapped.replies)).toBe(notMemberNotice('telegram'));
    // L'avviso si dà una volta ogni dieci minuti; i messaggi successivi non ricevono comunque alcun dato.
    expect(textOf((await post(textUpdate(chat, 'quanta farina abbiamo?'))).replies)).not.toMatch(/\d\s*kg/);
    expect(await movements(a)).toBe(moved);
    expect(await stockOf(a, a.ingredients.farina)).toBe(50);
  });
});
