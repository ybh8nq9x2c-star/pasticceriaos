// =============================================================================
// e2e/helpers/telegram-sim.ts — il «telefono» di una persona nei collaudi.
//
// Telegram è il banco di prova dello stesso motore di WhatsApp (modules/whatsapp/
// telegram.ts). Qui l'API di Telegram (:4793) e OpenCode/MiMo (:4792) sono due
// server locali finti a cui l'app dello stack locale è puntata da
// scripts/e2e/local.sh: nessuna chiamata esce dalla macchina. Vero è tutto il
// resto: route, segreto del webhook, motore, servizi di dominio, sito.
// Stessa tecnica della spec 86, raccolta qui per la spec 87 e per le misure.
// =============================================================================

import * as http from 'node:http';
import { crc32, deflateSync } from 'node:zlib';
import { expect, type APIRequestContext } from '@playwright/test';

export type Sent = { chat_id: number; text: string; reply_markup?: { inline_keyboard: { text: string; callback_data: string }[][] } };
export interface MimoReply { text: string; issues: { where: string; kind: string }[]; status: string }

const SECRET = process.env.E2E_TELEGRAM_WEBHOOK_SECRET?.trim() ?? '';
const TOKEN = process.env.E2E_TELEGRAM_BOT_TOKEN?.trim() ?? '';
const CHAT = Number(process.env.E2E_TG_CHAT_ID ?? 0);
const WEBHOOK = '/api/webhooks/telegram';

export const telegramSimAvailable = Boolean(SECRET && TOKEN && CHAT);

const readBody = (req: http.IncomingMessage) => new Promise<string>((resolve) => { let data = ''; req.on('data', (c) => { data += c; }); req.on('end', () => resolve(data)); });
const listen = (server: http.Server, port: number) => new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => resolve()); });
const close = (server?: http.Server) => new Promise<void>((resolve) => { if (!server) return resolve(); server.close(() => resolve()); });

/** PNG 1×1 valido: passa dai controlli veri dell'upload. */
export function png(seed: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body) >>> 0, 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.from([0, seed & 255, (seed >> 8) & 255, (seed >> 16) & 255]))), chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Vocale Ogg/Opus minimo e ben formato (RFC 7845) della durata indicata: il contenuto lo «trascrive» il finto MiMo. */
export function oggVoice(seconds: number, seed = 0): Buffer {
  const page = (packet: Buffer, granule: number, flag: number, sequence: number) => {
    const head = Buffer.alloc(28);
    head.write('OggS');
    head[5] = flag;
    head.writeBigInt64LE(BigInt(granule), 6);
    head.writeUInt32LE(42, 14);
    head.writeUInt32LE(sequence, 18);
    head[26] = 1;
    head[27] = packet.length;
    return Buffer.concat([head, packet]);
  };
  const opusHead = Buffer.alloc(19);
  opusHead.write('OpusHead');
  opusHead[8] = 1; opusHead[9] = 1;
  opusHead.writeUInt16LE(312, 10);
  return Buffer.concat([
    page(opusHead, 0, 2, 0),
    page(Buffer.from('OpusTags'), 0, 0, 1),
    page(Buffer.from([0xf8, seed & 255, (seed >> 8) & 255]), 312 + seconds * 48_000, 4, 2),
  ]);
}

export class TelegramSim {
  readonly sent: Sent[] = [];
  readonly answered: string[] = [];
  /** Cosa «legge» MiMo dal prossimo vocale o dalla prossima foto. */
  mimoNext: MimoReply = { text: '', issues: [], status: 'leggibile' };
  mimoCalls = 0;
  private files = new Map<string, { bytes: Buffer; path: string; type: string }>();
  private telegram?: http.Server;
  private opencode?: http.Server;
  // In millisecondi: la spec 86 parte dai secondi e consuma decine di identificativi,
  // quindi un simulatore creato subito dopo ripartirebbe da numeri già visti e il
  // motore li scarterebbe come consegne duplicate (200 senza risposta).
  private updateId = Date.now();

  /** Di norma la chat del titolare predisposta dal seed; la spec 88 usa la chat di un'altra persona. */
  constructor(readonly chatId: number = CHAT) {}

  async start(): Promise<void> {
    const token = TOKEN.replace(/[^\w:-]/g, '');
    this.telegram = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1:4793');
      const json = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      const method = new RegExp(`^/bot${token}/(\\w+)$`).exec(url.pathname);
      if (req.method === 'POST' && method) {
        const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
        if (method[1] === 'sendMessage') { this.sent.push(body as unknown as Sent); return json(200, { ok: true, result: { message_id: this.sent.length } }); }
        if (method[1] === 'answerCallbackQuery') { this.answered.push(String(body.callback_query_id)); return json(200, { ok: true, result: true }); }
        const file = this.files.get(String(body.file_id));
        if (method[1] === 'getFile' && file) return json(200, { ok: true, result: { file_id: body.file_id, file_size: file.bytes.length, file_path: file.path } });
        return json(400, { ok: false, description: 'non previsto dal collaudo' });
      }
      const wanted = new RegExp(`^/file/bot${token}/(.+)$`).exec(url.pathname);
      const file = wanted ? [...this.files.values()].find((f) => f.path === wanted[1]) : undefined;
      if (req.method === 'GET' && file) { res.writeHead(200, { 'content-type': file.type }); return res.end(file.bytes); }
      json(404, { ok: false });
    });
    this.opencode = http.createServer(async (req, res) => {
      await readBody(req);
      this.mimoCalls++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(this.mimoNext) } }], usage: { prompt_tokens: 900, completion_tokens: 60 } }));
    });
    await listen(this.telegram, 4793);
    await listen(this.opencode, 4792);
  }

  async stop(): Promise<void> { await close(this.telegram); await close(this.opencode); }

  private post(request: APIRequestContext, update: Record<string, unknown>) {
    return request.post(WEBHOOK, { data: JSON.stringify(update), headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': SECRET } });
  }

  /** Consegna un aggiornamento e restituisce i messaggi che il bot ha mandato in risposta. */
  async deliver(request: APIRequestContext, update: Record<string, unknown>): Promise<Sent[]> {
    const from = this.sent.length;
    expect((await this.post(request, update)).status()).toBe(200);
    return this.sent.slice(from);
  }

  textUpdate(text: string): Record<string, unknown> {
    const id = ++this.updateId;
    return { update_id: id, message: { message_id: id, chat: { id: this.chatId, type: 'private' }, text } };
  }

  say(request: APIRequestContext, text: string): Promise<Sent[]> { return this.deliver(request, this.textUpdate(text)); }

  /** Il tocco di un pulsante come aggiornamento: riconsegnarlo identico simula una consegna duplicata. */
  tapUpdate(data: string): Record<string, unknown> {
    const id = ++this.updateId;
    return { update_id: id, callback_query: { id: `cb-${id}`, message: { message_id: 1, chat: { id: this.chatId, type: 'private' } }, data } };
  }

  tap(request: APIRequestContext, data: string): Promise<Sent[]> { return this.deliver(request, this.tapUpdate(data)); }

  /** Vocale: il contenuto è ciò che il finto MiMo «trascrive». Si elabora dopo la risposta al webhook. */
  async voice(request: APIRequestContext, heard: MimoReply): Promise<Sent[]> {
    const id = ++this.updateId;
    const fileId = `voce${id}`;
    this.files.set(fileId, { bytes: oggVoice(6, id), path: `voice/${fileId}.oga`, type: 'audio/ogg' });
    this.mimoNext = heard;
    return this.slow(request, { update_id: id, message: { message_id: id, chat: { id: this.chatId, type: 'private' }, voice: { file_id: fileId, duration: 6, mime_type: 'audio/ogg', file_size: this.files.get(fileId)!.bytes.length } } });
  }

  /** Foto: come sopra, con la lettura di MiMo dichiarata dal collaudo. */
  async photo(request: APIRequestContext, read: MimoReply, caption?: string): Promise<Sent[]> {
    const id = ++this.updateId;
    const fileId = `foto${id}`;
    this.files.set(fileId, { bytes: png(id % 16_000_000), path: `photos/${fileId}.png`, type: 'image/png' });
    this.mimoNext = read;
    return this.slow(request, {
      update_id: id,
      message: { message_id: id, chat: { id: this.chatId, type: 'private' }, ...(caption ? { caption } : {}), photo: [{ file_id: fileId, width: 960, height: 1280, file_size: this.files.get(fileId)!.bytes.length }] },
    });
  }

  /**
   * Vocali e foto si elaborano dopo la risposta al webhook (ADR 017): prima arriva il riscontro («Ho ricevuto…»),
   * poi la risposta vera. Si attende la prima risposta che non sia il riscontro e che la coda si fermi.
   */
  private async slow(request: APIRequestContext, update: Record<string, unknown>): Promise<Sent[]> {
    const from = this.sent.length;
    expect((await this.post(request, update)).status()).toBe(200);
    const isAck = (m: Sent) => /^Ho ricevuto (?:la foto|il vocale|il documento) e /u.test(m.text);
    await expect.poll(() => this.sent.slice(from).filter((m) => !isAck(m)).length, { timeout: 30_000 }).toBeGreaterThan(0);
    let seen = -1;
    await expect.poll(() => { const stable = this.sent.length === seen; seen = this.sent.length; return stable; }, { timeout: 15_000, intervals: [700] }).toBe(true);
    return this.sent.slice(from);
  }
}

export const textOf = (messages: Sent[]) => messages.map((m) => m.text.replace(/<\/?[bi]>/g, '')).join('\n');
export const buttonsOf = (messages: Sent[]) => messages.flatMap((m) => m.reply_markup?.inline_keyboard ?? []).flat();
export const confirmOf = (messages: Sent[]) => buttonsOf(messages).find((b) => b.callback_data.endsWith(':confirm'));
