// Telegram in PRODUZIONE: foto, PDF e vocali ACQUISITI (ADR 017, runbook §34). La route vera risponde appena
// l'evento è registrato nel database; la lettura parte dopo la risposta, presa in carico nel database; ciò che un
// riavvio interrompe lo riprende il recupero (`sweepTelegram`), che legge solo il database.
//
// Telegram e OpenCode sono finti server LOCALI (uno solo): Telegram raccoglie i messaggi e può perderli o dare un
// esito incerto a comando; OpenCode conta le letture e può tenerle ferme. Motore, servizi, RPC, RLS e trigger sono
// veri, sullo stack Supabase locale. Nessun messaggio esce dalla macchina; solo dati @example.test.
//
// Si prova:
//   • il 200 non aspetta la lettura; riscontro in chat subito; nulla si registra senza il tap;
//   • riconsegne durante la lettura, dopo la conclusione e dopo un riavvio: una lettura, una risposta;
//   • riavvio prima della lettura e durante (presa scaduta): un solo tentativo risponde e lascia proposte;
//   • invio parziale ed esito incerto: la risposta salvata si rimanda UNA volta, stessa proposta e revisione,
//     un solo movimento (i messaggi possono ripetersi, le operazioni no); se anche il nuovo invio non parte,
//     nessun terzo invio e la proposta resta confermabile dal sito;
//   • tentativo interrotto con la proposta già confermata dal sito, o ancora aperta: nessuna seconda confermabile;
//   • revoca prima della lettura (nessun download, nessuna AI) e durante (solo l'avviso); persona rimossa;
//   • titolare, collaboratore, sola lettura, altra pasticceria, chat revocata, vecchi pulsanti;
//   • rilascio: un media lasciato a metà dal codice di prima, riconsegnato, si adotta e rientra nel recupero.
import { randomBytes, randomInt } from 'node:crypto';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/webhooks/telegram/route';
import { captureNotice } from './telegram-notice';
import * as team from '@/modules/identity/team';
import * as engine from '../engine';
import { revokeLink, startLink } from '../link';
import { acquiredConfirmedNotice, acquiredGiveUpNotice, acquiredNotice, linkClosedNotice, notMemberNotice } from '../render';
import * as repo from '../repository';
import { confirmFromSite, listMyProposals } from '../site';
import type { TelegramUpdate } from '@/modules/agent-capture/telegram';
import { readTelegramChannel, telegramSender, telegramToInbound } from '../telegram';
import { drainTelegramBackground, sweepTelegram } from '../telegram-updates';
import { addMember, aiCalls, count, createWorld, png, stockOf, type World } from './world';

// ── Finti Telegram e OpenCode locali ──────────────────────────────────────────
const TOKEN = '730000011:sintetico-acquisizione';
const SECRET = 'sintetico_segreto_webhook_acquisizione_0123456789';
const BOT = 'BakeryOsAcquisizioneBot';

interface Sent { chatId: number; text: string; buttons: { text: string; callback_data: string }[] }
const sent: Sent[] = [];
const files = new Map<string, { dir: string; ext: string; bytes: Buffer }>();
/** Esito dei prossimi sendMessage, in ordine: ok · fail (non consegnato, 502) · uncertain (consegnato, ma 502). */
const sendPlan: ('ok' | 'fail' | 'uncertain' | 'busy' | 'blocked')[] = [];
const sendTimes: number[] = [];
let downloads = 0;
const mimoQueue: string[] = [];
let mimoCalls = 0;
/** Se impostata, ogni lettura aspetta questa promessa: la lettura «lenta» che il webhook non deve attendere. */
let mimoGate: Promise<void> | null = null;
let server: http.Server;

function fake(req: http.IncomingMessage, res: http.ServerResponse) {
  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => {
    const json = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const url = req.url ?? '';
    if (url === '/v1/chat/completions') {
      mimoCalls++;
      void (async () => {
        if (mimoGate) await mimoGate;
        const reading = mimoQueue.shift();
        if (reading === undefined) return json(500, { error: 'nessuna lettura preparata' });
        const content = JSON.stringify({ text: reading, issues: [], status: 'leggibile' });
        json(200, { choices: [{ finish_reason: 'stop', message: { content } }], usage: { prompt_tokens: 1200, completion_tokens: 80 } });
      })();
      return;
    }
    if (url.startsWith(`/file/bot${TOKEN}/`)) {
      const name = url.split('/').pop() ?? '';
      const file = files.get(name.replace(/\.\w+$/u, ''));
      if (!file) return json(404, { ok: false });
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      return res.end(file.bytes);
    }
    const method = url.startsWith(`/bot${TOKEN}/`) ? url.slice(`/bot${TOKEN}/`.length) : null;
    const payload = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    if (method === 'sendMessage') {
      sendTimes.push(performance.now());
      const outcome = sendPlan.shift() ?? 'ok';
      if (outcome === 'busy') return json(429, { ok: false, error_code: 429, parameters: { retry_after: 120 } });
      if (outcome === 'blocked') return json(403, { ok: false, error_code: 403 });
      const plain = String(payload.text).replace(/<\/?[bi]>/gu, '').replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&amp;/gu, '&');
      if (outcome !== 'fail') sent.push({ chatId: payload.chat_id, text: plain, buttons: (payload.reply_markup?.inline_keyboard ?? []).flat() });
      return outcome === 'ok' ? json(200, { ok: true, result: { message_id: sent.length } }) : json(502, { ok: false, description: 'Bad Gateway' });
    }
    if (method === 'answerCallbackQuery') return json(200, { ok: true, result: true });
    if (method === 'getFile') {
      const file = files.get(payload.file_id);
      if (!file) return json(400, { ok: false });
      downloads++;
      return json(200, { ok: true, result: { file_id: payload.file_id, file_path: `${file.dir}/${payload.file_id}.${file.ext}`, file_size: file.bytes.length } });
    }
    return json(404, { ok: false });
  });
}

// ── Ambiente di produzione (valori sintetici) ─────────────────────────────────
const KEYS = ['TELEGRAM_CHANNEL', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET', 'TELEGRAM_BOT_USERNAME', 'TELEGRAM_API_URL',
  'TELEGRAM_TEST_ENGINE', 'TELEGRAM_PILOT_ORG_ID', 'TELEGRAM_PILOT_CHAT_IDS', 'OPENCODE_BASE_URL', 'OPENCODE_API_KEY', 'OPENCODE_TIMEOUT_MS'] as const;
const saved: Partial<Record<(typeof KEYS)[number], string | undefined>> = {};
let productionEnv: Record<string, string>;
const applyEnv = (env: Record<string, string | undefined>) => {
  for (const key of KEYS) delete process.env[key];
  for (const [key, value] of Object.entries(env)) if (value !== undefined) process.env[key] = value;
};
const config = () => {
  const channel = readTelegramChannel(process.env);
  if (channel.state !== 'production') throw new Error(`canale: ${channel.state}`);
  return channel.config;
};
/** Un passaggio del recupero come se fosse `offsetMs` più tardi (riavvio, presa scaduta, rinuncia). */
const sweepAt = (offsetMs: number) => sweepTelegram(config(), { now: () => new Date(Date.now() + offsetMs) });

// ── Aiuti ─────────────────────────────────────────────────────────────────────
let updateId = randomInt(1_000_000, 900_000_000);
const newChat = () => 820_000_000 + randomInt(0, 89_000_000);
type Update = { update_id: number };
const message = (chat: number, part: Record<string, unknown>) => ({ update_id: ++updateId, message: { chat: { id: chat, type: 'private' }, from: { id: chat, is_bot: false }, ...part } });
const textUpdate = (chat: number, text: string) => message(chat, { text });
const tapUpdate = (chat: number, data: string) => ({
  update_id: ++updateId, callback_query: { id: `cb-${updateId}`, from: { id: chat }, message: { chat: { id: chat, type: 'private' } }, data },
});
/** Foto con la lettura che OpenCode restituirà (null = nessuna lettura attesa). */
function photoUpdate(chat: number, reading: string | null, caption?: string) {
  const fileId = `ph${randomBytes(6).toString('hex')}`;
  const bytes = png(randomInt(1, 2 ** 24));
  files.set(fileId, { dir: 'photos', ext: 'jpg', bytes });
  if (reading !== null) mimoQueue.push(reading);
  return message(chat, { photo: [{ file_id: fileId, width: 1280, height: 960, file_size: bytes.length }], ...(caption ? { caption } : {}) });
}
function voiceUpdate(chat: number, reading: string) {
  const fileId = `vo${randomBytes(6).toString('hex')}`;
  const bytes = randomBytes(256);
  files.set(fileId, { dir: 'voice', ext: 'oga', bytes });
  mimoQueue.push(reading);
  return message(chat, { voice: { file_id: fileId, duration: 3, file_size: bytes.length } });
}

/** POST vero, SENZA aspettare il lavoro dopo la risposta. */
async function post(update: unknown): Promise<{ status: number; ms: number }> {
  const started = performance.now();
  const response = await POST(new Request('http://localhost/api/webhooks/telegram', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': SECRET }, body: JSON.stringify(update),
  }));
  await captureNotice(response, sent);
  return { status: response.status, ms: performance.now() - started };
}
/** POST e lavoro dopo la risposta concluso; le risposte arrivate a QUELLA chat. */
async function send(chat: number, update: unknown): Promise<{ status: number; replies: Sent[] }> {
  const from = sent.length;
  const { status } = await post(update);
  await drainTelegramBackground();
  return { status, replies: sent.slice(from).filter((s) => s.chatId === chat) };
}
const since = (chat: number, from: number) => sent.slice(from).filter((s) => s.chatId === chat);
const textOf = (replies: Sent[]) => replies.map((r) => r.text).join('\n---\n');
const confirmsOf = (replies: Sent[]) => replies.flatMap((r) => r.buttons).filter((b) => b.callback_data.endsWith(':confirm'));
const verb = (replies: Sent[], v: 'confirm' | 'cancel') => {
  const found = [...replies].reverse().flatMap((r) => r.buttons).find((b) => b.callback_data.endsWith(`:${v}`));
  if (!found) throw new Error(`Nessun pulsante «${v}» in: ${textOf(replies)}`);
  return found.callback_data;
};
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}
async function until(check: () => boolean, what: string, ms = 15_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`tempo scaduto: ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
async function eventOf(world: World, chat: number, update: Update): Promise<repo.EventRow | null> {
  const { data, error } = await world.db.from('whatsapp_events').select('*').eq('wamid', `telegram:${chat}:${update.update_id}`).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as repo.EventRow | null) ?? null;
}
async function proposalsOf(world: World, eventId: string): Promise<{ id: string; status: string; revision: number }[]> {
  const { data, error } = await world.db.from('whatsapp_proposals').select('id, status, revision').eq('payload->>origin_event_id', eventId).order('created_at');
  if (error) throw new Error(error.message);
  return data as { id: string; status: string; revision: number }[];
}
const movements = (world: World) => count(world, 'inventory_movements');
const codeText = (code: string) => `COLLEGA ${code.slice(0, 4)} ${code.slice(4)}`;
async function linkFromSite(site: World['site'], chat: number): Promise<void> {
  const { code } = await site(() => startLink('telegram'));
  const { status, replies } = await send(chat, textUpdate(chat, codeText(code)));
  expect(status).toBe(200);
  expect(textOf(replies)).toMatch(/Collegamento riuscito/);
}
/** Un collaboratore di A con la PROPRIA chat collegata: ogni scenario ha la sua, fuori dal limite di messaggi delle altre. */
async function bakerChat(): Promise<{ member: Awaited<ReturnType<typeof addMember>>; chat: number }> {
  const member = await addMember(a, 'baker', { link: false });
  const chat = newChat();
  await linkFromSite(member.site, chat);
  return { member, chat };
}

const DDT = ['BIANCHI LATTICINI - Ingrosso alimentare', 'Via Roma 1, 10100 Torino - P.IVA 01234567890', '', 'DOCUMENTO DI TRASPORTO (DDT)',
  'Numero: DDT-2026-1205    Data: 05/12/2026', 'Destinatario: Pasticceria Sintetica', '', 'RIGA  DESCRIZIONE                  QTA      PREZZO    TOTALE',
  '1     Burro lotto BU26-1205        10 kg    8,50      85,00', '', 'Totale merce: EUR 85,00'].join('\n');

let a: World;
let b: World;
let ownerChat: number;

beforeAll(async () => {
  server = http.createServer(fake);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const key of KEYS) saved[key] = process.env[key];
  productionEnv = {
    TELEGRAM_CHANNEL: 'production', TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_WEBHOOK_SECRET: SECRET, TELEGRAM_BOT_USERNAME: BOT, TELEGRAM_API_URL: base,
    OPENCODE_BASE_URL: `${base}/v1`, OPENCODE_API_KEY: 'sintetica-collaudo', OPENCODE_TIMEOUT_MS: '20000',
  };
  applyEnv(productionEnv);
  a = await createWorld('tgacq-a', { link: false });
  b = await createWorld('tgacq-b', { link: false });
  ownerChat = newChat();
  await linkFromSite(a.site, ownerChat);
});
afterEach(async () => {
  mimoGate = null;
  await drainTelegramBackground();
  vi.restoreAllMocks();
  sendPlan.length = 0;
  mimoQueue.length = 0;
  applyEnv(productionEnv);
});
afterAll(async () => {
  applyEnv(saved);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('acquisizione: il webhook risponde prima della lettura', () => {
  it('foto con lettura lenta: 200 con la lettura ancora ferma, riscontro subito, riepilogo dopo; nulla si registra senza il tap', async () => {
    const reading = deferred();
    mimoGate = reading.promise;
    const before = { proposals: await count(a, 'whatsapp_proposals'), moved: await movements(a), calls: mimoCalls };
    const from = sent.length;
    const photo = photoUpdate(ownerChat, 'ho contato 6 kg di mandorle');
    // La lettura è ferma finché il collaudo non la sblocca: se il webhook la aspettasse, qui non tornerebbe.
    const res = await post(photo);
    expect(res.status).toBe(200);
    console.info('[collaudo] risposta HTTP con la lettura ferma:', Math.round(res.ms), 'ms');
    const event = await eventOf(a, ownerChat, photo);
    expect(event).toMatchObject({ status: 'received', kind: 'image' });
    expect((event!.transcript as { acquired?: unknown }).acquired).toEqual({ caption: null, filename: null });
    await until(() => mimoCalls === before.calls + 1, 'lettura avviata');
    // Mentre legge: solo il riscontro, nessuna proposta.
    expect(since(ownerChat, from).map((s) => s.text)).toEqual([acquiredNotice('image')]);
    // Non «non registra nulla»: acquisizione, lettura e proposta sono già salvate; nessuna OPERAZIONE parte senza tap.
    expect(acquiredNotice('image')).toBe('Sto leggendo la foto. Per le modifiche serve la tua conferma.');
    expect(acquiredNotice('image')).not.toMatch(/registra nulla/u);
    expect(await count(a, 'whatsapp_proposals')).toBe(before.proposals);
    reading.resolve();
    await drainTelegramBackground();
    const replies = since(ownerChat, from);
    expect(replies[0].text).toBe(acquiredNotice('image'));
    expect(textOf(replies.slice(1))).toMatch(/[Mm]andorle/u);
    const confirm = verb(replies, 'confirm');
    expect(await count(a, 'whatsapp_proposals')).toBe(before.proposals + 1);
    expect(await movements(a)).toBe(before.moved);
    expect(await stockOf(a, a.ingredients.mandorle)).toBe(5);
    expect(await eventOf(a, ownerChat, photo)).toMatchObject({ status: 'done', reply_sent: true });
    expect((await send(ownerChat, tapUpdate(ownerChat, confirm))).status).toBe(200);
    expect(await stockOf(a, a.ingredients.mandorle)).toBe(6);
    expect(await movements(a)).toBe(before.moved + 1);
  });

  it('stessa foto riconsegnata mentre è in lettura e dopo la conclusione: 200, nessuna seconda lettura né risposta', async () => {
    const reading = deferred();
    mimoGate = reading.promise;
    const from = sent.length;
    const calls = mimoCalls;
    const photo = photoUpdate(ownerChat, 'ho contato 8 kg di mandorle');
    expect((await post(photo)).status).toBe(200);
    await until(() => mimoCalls === calls + 1, 'in lettura');
    expect((await post(photo)).status).toBe(200); // Telegram riconsegna durante la lettura
    reading.resolve();
    await drainTelegramBackground();
    expect(mimoCalls).toBe(calls + 1);
    const replies = since(ownerChat, from);
    expect(replies.filter((r) => r.text === acquiredNotice('image'))).toHaveLength(1);
    expect(confirmsOf(replies)).toHaveLength(1);
    const event = await eventOf(a, ownerChat, photo);
    expect(await proposalsOf(a, event!.id)).toHaveLength(1);
    const after = await send(ownerChat, photo); // e dopo la conclusione
    expect(after.status).toBe(200);
    expect(after.replies).toHaveLength(0);
    expect(mimoCalls).toBe(calls + 1);
    await send(ownerChat, tapUpdate(ownerChat, verb(replies, 'cancel')));
  });
});

describe('riavvii: il lavoro dopo la risposta non è la garanzia, il database sì', () => {
  it('riavvio prima della lettura: il recupero la riprende dal database, con la didascalia, una volta sola', async () => {
    // Il lavoro dopo la risposta «muore» con il processo: l'evento resta acquisito e mai preso in carico.
    vi.spyOn(engine, 'processAcquired').mockResolvedValueOnce('handled');
    const from = sent.length;
    const calls = mimoCalls;
    const photo = photoUpdate(ownerChat, DDT, 'archivia');
    expect((await send(ownerChat, photo)).status).toBe(200);
    expect(since(ownerChat, from)).toHaveLength(0);
    expect(await eventOf(a, ownerChat, photo)).toMatchObject({ status: 'received', processed_at: null });
    vi.restoreAllMocks();
    // La finestra breve riguarda solo il lavoro mai iniziato, senza presa.
    expect((await sweepAt(5_000)).resumed).toBe(0);
    expect((await sweepAt(16_000)).resumed).toBe(1);
    await drainTelegramBackground();
    const replies = since(ownerChat, from);
    expect(replies[0].text).toBe(acquiredNotice('image')); // il riscontro non era mai partito
    expect(replies.flatMap((r) => r.buttons)[0]?.text).toBe('Archivia DDT'); // la didascalia viene dal database
    expect(mimoCalls).toBe(calls + 1);
    expect(await eventOf(a, ownerChat, photo)).toMatchObject({ status: 'done', reply_sent: true });
    expect((await sweepAt(61_000)).resumed).toBe(0);
    // La stessa foto riconsegnata dopo il riavvio: nessuna seconda lettura, nessuna risposta.
    expect((await send(ownerChat, photo)).replies).toHaveLength(0);
    expect(mimoCalls).toBe(calls + 1);
    await send(ownerChat, tapUpdate(ownerChat, verb(replies, 'cancel')));
  });

  it('riavvio durante la lettura (presa scaduta): un solo tentativo risponde; quello superato non lascia proposte', async () => {
    const reading = deferred();
    mimoGate = reading.promise;
    const from = sent.length;
    const calls = mimoCalls;
    const photo = photoUpdate(ownerChat, 'ho contato 7 kg di mandorle');
    mimoQueue.push('ho contato 7 kg di mandorle'); // la lettura del tentativo che riprende
    expect((await post(photo)).status).toBe(200);
    await until(() => mimoCalls === calls + 1, 'primo tentativo in lettura');
    // Il primo tentativo sembra fermo da oltre la presa: il recupero, sei minuti dopo, lo riprende.
    const sweep = sweepAt(6 * 60_000);
    await until(() => mimoCalls === calls + 2, 'secondo tentativo in lettura');
    reading.resolve();
    expect((await sweep).resumed).toBe(1);
    await drainTelegramBackground();
    const replies = since(ownerChat, from);
    expect(replies.filter((r) => r.text === acquiredNotice('image'))).toHaveLength(1);
    expect(confirmsOf(replies)).toHaveLength(1);
    const event = await eventOf(a, ownerChat, photo);
    expect((await proposalsOf(a, event!.id)).map((p) => p.status).sort()).toEqual(['open', 'superseded']);
    const moved = await movements(a);
    await send(ownerChat, tapUpdate(ownerChat, verb(replies, 'confirm')));
    expect(await movements(a)).toBe(moved + 1);
    expect(await stockOf(a, a.ingredients.mandorle)).toBe(7);
  });

  it('lettura interrotta dopo il riepilogo, proposta confermata dal sito: la ripresa non rilegge e non duplica', async () => {
    const { member, chat } = await bakerChat();
    // Il processo si ferma dopo aver preparato la proposta e prima di chiudere l'evento: risposta mai partita.
    vi.spyOn(repo, 'completeClaimed').mockRejectedValueOnce(new Error('processo interrotto'));
    const from = sent.length;
    const calls = mimoCalls;
    const photo = photoUpdate(chat, 'ho contato 9 kg di zucchero');
    expect((await send(chat, photo)).status).toBe(200);
    expect(since(chat, from).map((r) => r.text)).toEqual([acquiredNotice('image')]);
    const event = await eventOf(a, chat, photo);
    expect(event).toMatchObject({ status: 'received' });
    const [proposal] = await proposalsOf(a, event!.id);
    expect(proposal.status).toBe('open');
    // Dal sito la stessa persona la vede in «Da confermare» e la conferma.
    expect((await member.site(() => listMyProposals())).map((p) => p.id)).toContain(proposal.id);
    const moved = await movements(a);
    expect((await member.site(() => confirmFromSite(proposal.id, proposal.revision))).outcome).toBe('applied');
    expect(await movements(a)).toBe(moved + 1);
    // Il recupero riprende l'evento a presa scaduta: non rilegge, non crea una seconda proposta, lo dice.
    expect((await sweepAt(6 * 60_000)).resumed).toBe(1);
    await drainTelegramBackground();
    expect(since(chat, from).map((r) => r.text)).toEqual([acquiredNotice('image'), acquiredConfirmedNotice('image')]);
    expect(mimoCalls).toBe(calls + 1);
    expect((await proposalsOf(a, event!.id)).map((p) => p.status)).toEqual(['applied']);
    expect(await movements(a)).toBe(moved + 1);
    expect(await stockOf(a, a.ingredients.zucchero)).toBe(9);
  });

  it('lettura interrotta con la proposta ancora aperta: la ripresa la sostituisce, riusa la lettura salvata, una sola resta confermabile', async () => {
    const { member, chat } = await bakerChat();
    vi.spyOn(repo, 'completeClaimed').mockRejectedValueOnce(new Error('processo interrotto'));
    const from = sent.length;
    const calls = mimoCalls;
    const photo = photoUpdate(chat, 'ho contato 6 kg di burro');
    expect((await send(chat, photo)).status).toBe(200);
    const event = await eventOf(a, chat, photo);
    const [first] = await proposalsOf(a, event!.id);
    expect(first.status).toBe('open');
    expect((await sweepAt(6 * 60_000)).resumed).toBe(1);
    await drainTelegramBackground();
    expect(mimoCalls).toBe(calls + 1); // la lettura salvata sull'evento vale: nessuna seconda chiamata
    const after = await proposalsOf(a, event!.id);
    expect(after.find((p) => p.id === first.id)?.status).toBe('superseded');
    expect(after.filter((p) => p.status === 'open')).toHaveLength(1);
    const listed = (await member.site(() => listMyProposals())).filter((p) => after.some((x) => x.id === p.id));
    expect(listed).toHaveLength(1);
    expect((await member.site(() => confirmFromSite(first.id, first.revision))).outcome).toBe('closed');
    const replies = since(chat, from);
    expect(replies.filter((r) => r.text === acquiredNotice('image'))).toHaveLength(1);
    const moved = await movements(a);
    await send(chat, tapUpdate(chat, verb(replies, 'confirm')));
    expect(await movements(a)).toBe(moved + 1);
    expect(await stockOf(a, a.ingredients.burro)).toBe(6);
  });

  it('media mai concluso entro mezz\'ora: chiuso con un avviso, senza lettura; nessuna ripresa dopo', async () => {
    const { chat } = await bakerChat();
    vi.spyOn(engine, 'processAcquired').mockResolvedValueOnce('handled');
    const from = sent.length;
    const calls = mimoCalls;
    const photo = photoUpdate(chat, null);
    expect((await send(chat, photo)).status).toBe(200);
    vi.restoreAllMocks();
    expect((await sweepAt(31 * 60_000)).expired).toBe(1);
    expect(since(chat, from).map((r) => r.text)).toEqual([acquiredGiveUpNotice('image')]);
    expect(await eventOf(a, chat, photo)).toMatchObject({ status: 'failed', reply_sent: true });
    expect(mimoCalls).toBe(calls);
    const again = await sweepAt(31 * 60_000);
    expect(again.expired + again.resumed + again.resent).toBe(0);
  });
});

describe('invio della risposta: i messaggi possono ripetersi, le operazioni no', () => {
  it('foto con errore temporaneo, recupera il menu dopo due secondi senza riletture o altre proposte', async () => {
    const { chat } = await bakerChat();
    const calls = mimoCalls;
    const before = await movements(a);
    const index = sendTimes.length;
    const update = photoUpdate(chat, DDT);
    sendPlan.push('ok', 'fail', 'ok');
    const { status, replies } = await send(chat, update);
    expect(status).toBe(200);
    expect(sendTimes.slice(index)).toHaveLength(3);
    const delay = sendTimes[index + 2] - sendTimes[index + 1];
    expect(delay).toBeGreaterThanOrEqual(1900);
    expect(delay).toBeLessThan(8000);
    expect(replies).toHaveLength(2);
    expect(replies[0].text).toBe(acquiredNotice('image'));
    expect(replies[1].buttons.map(b => b.text)).toContain('Merce arrivata');
    const event = await eventOf(a, chat, update);
    expect(event).toMatchObject({ status: 'done', reply_sent: true, transcript: { acquired: { resends: 1 } } });
    expect(await proposalsOf(a, event!.id)).toHaveLength(1);
    expect((await send(chat, update)).replies).toHaveLength(0);
    expect((await sweepAt(3 * 60_000)).resent).toBe(0);
    expect(mimoCalls).toBe(calls + 1);
    expect(await movements(a)).toBe(before);
  });

  it('limite Telegram, due processi concorrenti e webhook riconsegnato rispettano la stessa attesa', async () => {
    const { chat } = await bakerChat();
    const update = photoUpdate(chat, DDT);
    const from = sent.length;
    const calls = mimoCalls;
    sendPlan.push('ok', 'busy');
    expect((await send(chat, update)).replies).toHaveLength(1);
    const saved = await eventOf(a, chat, update);
    expect(saved).toMatchObject({ status: 'done', reply_sent: false, transcript: { acquired: { delivery: { pending: [0] } } } });
    expect((await send(chat, update)).replies).toHaveLength(0);
    expect((await sweepAt(100_000)).resent).toBe(0);
    expect(since(chat, from)).toHaveLength(1);
    const results = await Promise.all([sweepAt(121_000), sweepAt(121_000)]);
    expect(results[0].resent + results[1].resent).toBe(1);
    expect(since(chat, from)).toHaveLength(2);
    expect(await eventOf(a, chat, update)).toMatchObject({ reply_sent: true, transcript: { acquired: { resends: 1 } } });
    expect(mimoCalls).toBe(calls + 1);
  });

  it('una risposta senza esito persistito può essere ancora in viaggio e conserva i 90 secondi di sicurezza', async () => {
    const { chat } = await bakerChat();
    const update = photoUpdate(chat, DDT);
    const from = sent.length;
    const calls = mimoCalls;
    vi.spyOn(repo, 'planTelegramResend').mockResolvedValueOnce(null); // stop tra il primo invio e il salvataggio del suo esito
    sendPlan.push('ok', 'fail');
    await send(chat, update);
    vi.restoreAllMocks();
    expect((await sweepAt(30_000)).resent).toBe(0);
    expect((await sweepAt(91_000)).resent).toBe(1);
    expect(since(chat, from)).toHaveLength(2);
    expect(mimoCalls).toBe(calls + 1);
    expect(await eventOf(a, chat, update)).toMatchObject({ reply_sent: true });
  });

  it('il limite sulla prima parte del vocale rinvia anche i pulsanti. La revoca annulla il reinvio', async () => {
    const { member, chat } = await bakerChat();
    const voice = voiceUpdate(chat, 'ho contato 7 kg di farina');
    const from = sent.length;
    const start = sendTimes.length;
    const before = await movements(a);
    sendPlan.push('ok', 'busy');
    await send(chat, voice);
    expect(sendTimes.slice(start)).toHaveLength(2);
    expect(await eventOf(a, chat, voice)).toMatchObject({
      status: 'done', reply_sent: false, transcript: { acquired: { delivery: { pending: [0, 1] } } },
    });
    await member.site(() => revokeLink('telegram'));
    expect(await eventOf(a, chat, voice)).toMatchObject({ reply: null, reply_sent: false });
    expect((await sweepAt(121_000)).resent).toBe(0);
    expect(sendTimes.slice(start)).toHaveLength(2);
    const replies = since(chat, from);
    expect(replies.map(r => r.text)).toEqual([acquiredNotice('audio')]);
    expect(confirmsOf(replies)).toHaveLength(0);
    expect(await movements(a)).toBe(before);
  });

  it('anche un media ripreso dopo cinque minuti conserva il limite di invio comunicato da Telegram', async () => {
    const { chat } = await bakerChat();
    const photo = photoUpdate(chat, DDT);
    vi.spyOn(engine, 'processAcquired').mockResolvedValueOnce('handled');
    await send(chat, photo);
    vi.restoreAllMocks();
    sendPlan.push('ok', 'busy');
    expect((await sweepAt(6 * 60_000)).resumed).toBe(1);
    expect(await eventOf(a, chat, photo)).toMatchObject({ reply_sent: false, transcript: { acquired: { delivery: { pending: [0] } } } });
    expect((await sweepAt(7 * 60_000)).resent).toBe(0);
    expect((await sweepAt(9 * 60_000)).resent).toBe(1);
    expect(await eventOf(a, chat, photo)).toMatchObject({ reply_sent: true });
  });

  it('rifiuto permanente, nessun invio a vuoto dal webhook o dal recupero', async () => {
    const { chat } = await bakerChat();
    const update = photoUpdate(chat, DDT);
    const start = sendTimes.length;
    sendPlan.push('ok', 'blocked');
    await send(chat, update);
    expect((await sweepAt(3 * 60_000)).resent).toBe(0);
    await send(chat, update);
    expect(sendTimes.slice(start)).toHaveLength(2);
    expect(await eventOf(a, chat, update)).toMatchObject({ status: 'done', reply_sent: false, transcript: { acquired: { delivery: { pending: [] } } } });
  });

  it('invio parziale: la risposta salvata si rimanda una volta, stessa proposta e stessa revisione; un movimento', async () => {
    const { chat } = await bakerChat();
    const from = sent.length;
    sendPlan.push('ok', 'ok', 'fail'); // riscontro, «Ho sentito», riepilogo NON consegnato
    const voice = voiceUpdate(chat, 'ho contato 30 kg di farina');
    expect((await send(chat, voice)).status).toBe(200);
    const event = await eventOf(a, chat, voice);
    expect(event).toMatchObject({ status: 'done', reply_sent: true, transcript: { acquired: { resends: 1, delivery: { pending: [1] } } } });
    expect((await sweepAt(30_000)).resent).toBe(0);
    expect((await sweepAt(2 * 60_000)).resent).toBe(0);
    const replies = since(chat, from);
    const confirms = confirmsOf(replies);
    expect(confirms).toHaveLength(1);
    expect(replies[0].text).toBe(acquiredNotice('audio'));
    expect(replies.filter((r) => /^🎙️/u.test(r.text))).toHaveLength(1); // non ripete la trascrizione già consegnata
    const proposals = await proposalsOf(a, event!.id);
    expect(proposals).toHaveLength(1);
    expect(confirms[0].callback_data).toBe(`p:${proposals[0].id}:${proposals[0].revision}:confirm`);
    expect(await eventOf(a, chat, voice)).toMatchObject({ reply_sent: true });
    expect((await sweepAt(5 * 60_000)).resent).toBe(0); // una volta sola
    const moved = await movements(a);
    await send(chat, tapUpdate(chat, confirms[0].callback_data));
    expect(textOf((await send(chat, tapUpdate(chat, confirms[0].callback_data))).replies)).toMatch(/Già fatto, non lo ripeto/u);
    expect(await movements(a)).toBe(moved + 1);
    expect(await stockOf(a, a.ingredients.farina)).toBe(30);
  });

  it('esito incerto (consegnato ma con errore): un doppione del riepilogo con lo stesso pulsante; un solo movimento', async () => {
    const { chat } = await bakerChat();
    const from = sent.length;
    sendPlan.push('ok', 'ok', 'uncertain');
    const voice = voiceUpdate(chat, 'ho contato 4 kg di burro');
    expect((await send(chat, voice)).status).toBe(200);
    expect(await eventOf(a, chat, voice)).toMatchObject({ status: 'done', reply_sent: true });
    expect((await sweepAt(2 * 60_000)).resent).toBe(0);
    const confirms = confirmsOf(since(chat, from));
    expect(confirms).toHaveLength(2);
    expect(new Set(confirms.map((c) => c.callback_data)).size).toBe(1); // stessa proposta, stessa revisione
    const moved = await movements(a);
    await send(chat, tapUpdate(chat, confirms[0].callback_data));
    expect(textOf((await send(chat, tapUpdate(chat, confirms[1].callback_data))).replies)).toMatch(/Già fatto, non lo ripeto/u);
    expect(await movements(a)).toBe(moved + 1);
    expect(await stockOf(a, a.ingredients.burro)).toBe(4);
  });

  it('nuovo invio che non parte nemmeno lui: uno solo; poi la risposta resta salvata e la proposta si conferma dal sito', async () => {
    const { member, chat } = await bakerChat();
    const from = sent.length;
    sendPlan.push('ok', 'ok', 'fail', 'fail'); // falliscono il riepilogo e il suo unico recupero
    const voice = voiceUpdate(chat, 'ho contato 6 litri di latte');
    expect((await send(chat, voice)).status).toBe(200);
    const event = await eventOf(a, chat, voice);
    expect(event).toMatchObject({ status: 'done', reply_sent: false });
    expect((await sweepAt(2 * 60_000)).resent).toBe(0);
    const after = await eventOf(a, chat, voice);
    expect(after).toMatchObject({ status: 'done', reply_sent: false });
    expect((after!.transcript as { acquired?: { resends?: number } }).acquired?.resends).toBe(1);
    // Il tetto: nessun terzo invio, né subito né più tardi, finché l'evento resta nella finestra del recupero.
    expect((await sweepAt(5 * 60_000)).resent).toBe(0);
    expect((await sweepAt(20 * 60_000)).resent).toBe(0);
    expect(confirmsOf(since(chat, from))).toHaveLength(0);
    // La proposta resta una sola e confermabile dal sito, dalla stessa persona: un movimento.
    const proposals = await proposalsOf(a, event!.id);
    expect(proposals.map((p) => p.status)).toEqual(['open']);
    expect((await member.site(() => listMyProposals())).map((p) => p.id)).toContain(proposals[0].id);
    const moved = await movements(a);
    expect((await member.site(() => confirmFromSite(proposals[0].id, proposals[0].revision))).outcome).toBe('applied');
    expect(await movements(a)).toBe(moved + 1);
    expect(await stockOf(a, a.ingredients.latte)).toBe(6);
  });
});

describe('revoche e ruoli, con i media acquisiti', () => {
  it('revoca prima della lettura: il recupero non scarica e non legge; solo l\'avviso', async () => {
    const { member, chat } = await bakerChat();
    vi.spyOn(engine, 'processAcquired').mockResolvedValueOnce('handled'); // lavoro dopo la risposta perso
    const from = sent.length;
    const calls = mimoCalls;
    const got = downloads;
    const ai = await aiCalls(a);
    const photo = photoUpdate(chat, null);
    expect((await send(chat, photo)).status).toBe(200);
    await member.site(() => revokeLink('telegram'));
    vi.restoreAllMocks();
    expect((await sweepAt(61_000)).resumed).toBe(1);
    await drainTelegramBackground();
    expect(since(chat, from).map((r) => r.text)).toEqual([linkClosedNotice('telegram')]);
    expect(mimoCalls).toBe(calls);
    expect(downloads).toBe(got);
    expect(await aiCalls(a)).toBe(ai);
    expect(await eventOf(a, chat, photo)).toMatchObject({ status: 'done', reply_sent: true });
  });

  it('revoca durante la lettura: il riepilogo non parte, solo l\'avviso; nessuna proposta confermabile; il vecchio pulsante non scrive', async () => {
    const { member, chat } = await bakerChat();
    const old = await send(chat, textUpdate(chat, 'ho contato 2 kg di mandorle'));
    const oldConfirm = verb(old.replies, 'confirm');
    const reading = deferred();
    mimoGate = reading.promise;
    const from = sent.length;
    const calls = mimoCalls;
    const photo = photoUpdate(chat, 'ho contato 3 kg di mandorle');
    expect((await post(photo)).status).toBe(200);
    await until(() => mimoCalls === calls + 1, 'in lettura');
    await member.site(() => revokeLink('telegram'));
    reading.resolve();
    await drainTelegramBackground();
    expect(since(chat, from).map((r) => r.text)).toEqual([acquiredNotice('image'), linkClosedNotice('telegram')]);
    const event = await eventOf(a, chat, photo);
    expect((await proposalsOf(a, event!.id)).every((p) => p.status === 'revoked')).toBe(true);
    const moved = await movements(a);
    const tapped = await send(chat, tapUpdate(chat, oldConfirm));
    expect(tapped.status).toBe(200);
    expect(textOf(tapped.replies)).not.toMatch(/\d\s*kg/u);
    expect(await movements(a)).toBe(moved);
    expect(await stockOf(a, a.ingredients.mandorle)).toBe(7);
  });

  it('persona rimossa dal titolare mentre la foto è in lettura: nessun dato, solo l\'avviso; nessuna proposta confermabile', async () => {
    const { member, chat } = await bakerChat();
    const reading = deferred();
    mimoGate = reading.promise;
    const from = sent.length;
    const calls = mimoCalls;
    const photo = photoUpdate(chat, 'ho contato 1 kg di mandorle');
    expect((await post(photo)).status).toBe(200);
    await until(() => mimoCalls === calls + 1, 'in lettura');
    await a.site(() => team.removeMember({ userId: member.userId }));
    const moved = await movements(a);
    reading.resolve();
    await drainTelegramBackground();
    expect(since(chat, from).map((r) => r.text)).toEqual([acquiredNotice('image'), notMemberNotice('telegram')]);
    const event = await eventOf(a, chat, photo);
    expect((await proposalsOf(a, event!.id)).every((p) => p.status !== 'open' && p.status !== 'applied')).toBe(true);
    expect(await movements(a)).toBe(moved);
  });

  it('collaboratore: la foto diventa una proposta della SUA identità, confermata dal suo tap', async () => {
    const { member, chat } = await bakerChat();
    const out = await send(chat, photoUpdate(chat, 'ho contato 40 kg di farina'));
    expect(out.replies[0].text).toBe(acquiredNotice('image'));
    const confirm = verb(out.replies, 'confirm');
    const { data: proposal } = await a.db.from('whatsapp_proposals').select('user_id').eq('id', confirm.split(':')[1]).single();
    expect((proposal as { user_id: string }).user_id).toBe(member.userId);
    const moved = await movements(a);
    await send(chat, tapUpdate(chat, confirm));
    expect(await movements(a)).toBe(moved + 1);
    expect(await stockOf(a, a.ingredients.farina)).toBe(40);
    // Il movimento è della persona che ha confermato, con il suo ruolo: mai del titolare né del canale.
    const { data: last } = await a.db.from('inventory_movements').select('performed_by').eq('organization_id', a.orgId)
      .eq('ingredient_product_id', a.ingredients.farina).order('created_at', { ascending: false }).limit(1).single();
    expect((last as { performed_by: string }).performed_by).toBe(member.userId);
  });

  it('sola lettura: la foto si legge, non nasce una scrittura confermabile', async () => {
    const viewer = await addMember(a, 'viewer', { link: false });
    const chat = newChat();
    await linkFromSite(viewer.site, chat);
    const before = await stockOf(a, a.ingredients.farina);
    const out = await send(chat, photoUpdate(chat, 'ho contato 3 kg di farina'));
    expect(out.status).toBe(200);
    expect(out.replies[0].text).toBe(acquiredNotice('image'));
    expect(confirmsOf(out.replies)).toHaveLength(0);
    expect(textOf(out.replies)).toMatch(/sola lettura/u);
    expect(await stockOf(a, a.ingredients.farina)).toBe(before);
  });

  it('altra pasticceria: ognuno i propri dati; il pulsante di una foto premuto dall\'altra chat non scrive', async () => {
    const chatB = newChat();
    await linkFromSite(b.site, chatB);
    const outB = await send(chatB, photoUpdate(chatB, 'ho contato 1 kg di mandorle'));
    const confirmB = verb(outB.replies, 'confirm');
    const outA = await send(ownerChat, photoUpdate(ownerChat, 'ho contato 2 kg di zucchero'));
    const confirmA = verb(outA.replies, 'confirm');
    const movedA = await movements(a);
    const movedB = await movements(b);
    await send(chatB, tapUpdate(chatB, confirmA)); // B preme il pulsante di A
    await send(ownerChat, tapUpdate(ownerChat, confirmB)); // A preme il pulsante di B
    expect(await movements(a)).toBe(movedA);
    expect(await movements(b)).toBe(movedB);
    await send(chatB, tapUpdate(chatB, confirmB));
    expect(await movements(b)).toBe(movedB + 1);
    expect(await stockOf(b, b.ingredients.mandorle)).toBe(1);
    expect(await stockOf(a, a.ingredients.zucchero)).toBe(9);
    await send(ownerChat, tapUpdate(ownerChat, verb(outA.replies, 'cancel')));
  });

  it('chat revocata: la foto non entra nel motore (nessun evento collegato, nessun download, nessuna lettura)', async () => {
    const { member, chat } = await bakerChat();
    await member.site(() => revokeLink('telegram'));
    const calls = mimoCalls;
    const got = downloads;
    const photo = photoUpdate(chat, null);
    const out = await send(chat, photo);
    expect(out.status).toBe(200);
    expect(textOf(out.replies)).not.toMatch(/\d\s*kg/u);
    expect(mimoCalls).toBe(calls);
    expect(downloads).toBe(got);
    expect(await eventOf(a, chat, photo)).toBeNull();
  });
});

describe('rilascio: media lasciato a metà dal codice di prima', () => {
  /**
   * L'evento come lo lascia il codice di prima interrotto (`da828e4`): ricevuto, mai chiuso né preso in carico
   * (`processed_at` si scriveva solo alla chiusura), senza `transcript.acquired`; con `reading`, interrotto dopo la lettura.
   */
  async function oldCodeEvent(chat: number, update: unknown, agoMs: number, reading?: string): Promise<repo.EventRow> {
    const inbound = telegramToInbound(update as TelegramUpdate);
    const link = await repo.findActiveLink({ channel: 'telegram', waUserId: telegramSender(chat), waPhone: null });
    if (!inbound || !link) throw new Error('foto o collegamento mancanti');
    const { event } = await repo.insertEvent({
      wamid: inbound.wamid, linkId: link.id, organizationId: link.organization_id, kind: inbound.kind,
      mediaId: inbound.media?.id ?? null, mediaMime: inbound.media?.mime ?? null,
    });
    const patch: Record<string, unknown> = { created_at: new Date(Date.now() - agoMs).toISOString() };
    if (reading) Object.assign(patch, { transcript: { text: reading, issues: [], status: 'leggibile', source: 'mimo' }, transcript_status: 'leggibile' });
    const { data, error } = await a.db.from('whatsapp_events').update(patch).eq('id', event.id).select('*').single();
    if (error) throw new Error(error.message);
    return data as repo.EventRow;
  }

  it('riconsegnato dopo il rilascio: per due minuti 503 e nessuna lettura; poi adottato prima del 200, e se il lavoro dopo la risposta muore lo riprende il recupero', async () => {
    const { chat } = await bakerChat();
    const from = sent.length;
    const calls = mimoCalls;
    const photo = photoUpdate(chat, 'ho contato 4 kg di zucchero');
    const old = await oldCodeEvent(chat, photo, 30_000);
    // Meno di due minuti: il processo di prima potrebbe ancora leggerla. Come faceva quel codice, si chiede di riconsegnare.
    expect((await send(chat, photo)).status).toBe(503);
    expect(since(chat, from)).toHaveLength(0);
    expect(mimoCalls).toBe(calls);
    expect(await eventOf(a, chat, photo)).toMatchObject({ status: 'received', processed_at: null, transcript: null });
    // Oltre i due minuti: adottata prima del 200; il lavoro dopo la risposta «muore» con il processo.
    const { error } = await a.db.from('whatsapp_events').update({ created_at: new Date(Date.now() - 150_000).toISOString() }).eq('id', old.id);
    if (error) throw new Error(error.message);
    vi.spyOn(engine, 'processAcquired').mockResolvedValue('handled');
    const accepted = await send(chat, photo);
    expect(accepted.status).toBe(200);
    expect(accepted.replies).toHaveLength(0);
    const adopted = await eventOf(a, chat, photo);
    expect(adopted).toMatchObject({ status: 'received', processed_at: null });
    expect((adopted!.transcript as { acquired?: unknown }).acquired).toEqual({ caption: null, filename: null });
    vi.restoreAllMocks();
    // Il 200 non ha lasciato un lavoro senza recupero: l'evento adottato è nella lista del recupero.
    expect((await sweepAt(0)).resumed).toBe(1);
    await drainTelegramBackground();
    const replies = since(chat, from);
    expect(replies[0].text).toBe(acquiredNotice('image'));
    expect(textOf(replies.slice(1))).toMatch(/[Zz]ucchero/u);
    expect(mimoCalls).toBe(calls + 1);
    expect(await eventOf(a, chat, photo)).toMatchObject({ status: 'done', reply_sent: true });
    expect(await proposalsOf(a, old.id)).toHaveLength(1);
    const moved = await movements(a);
    await send(chat, tapUpdate(chat, verb(replies, 'confirm')));
    expect(await movements(a)).toBe(moved + 1);
    expect(await stockOf(a, a.ingredients.zucchero)).toBe(4);
    // Riconsegnata ancora: nessuna seconda lettura, nessuna risposta.
    expect((await send(chat, photo)).replies).toHaveLength(0);
    expect(mimoCalls).toBe(calls + 1);
  });

  it('lettura già salvata dal codice di prima: adottato senza perderla, nessuna seconda lettura; un riepilogo, un movimento', async () => {
    const { chat } = await bakerChat();
    const calls = mimoCalls;
    const photo = photoUpdate(chat, null);
    await oldCodeEvent(chat, photo, 150_000, 'ho contato 3 kg di burro');
    const out = await send(chat, photo);
    expect(out.status).toBe(200);
    expect(mimoCalls).toBe(calls);
    const event = await eventOf(a, chat, photo);
    expect(event).toMatchObject({ status: 'done', reply_sent: true });
    expect(event!.transcript).toMatchObject({ text: 'ho contato 3 kg di burro', acquired: { caption: null, filename: null } });
    expect(out.replies[0].text).toBe(acquiredNotice('image'));
    expect(confirmsOf(out.replies)).toHaveLength(1);
    expect(textOf(out.replies.slice(1))).toMatch(/[Bb]urro/u);
    const moved = await movements(a);
    await send(chat, tapUpdate(chat, verb(out.replies, 'confirm')));
    expect(await movements(a)).toBe(moved + 1);
    expect(await stockOf(a, a.ingredients.burro)).toBe(3);
  });
});
