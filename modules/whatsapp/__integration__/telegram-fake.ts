// Finto Telegram locale per i collaudi che passano dalla ROUTE vera del webhook: risponde a
// sendMessage e answerCallbackQuery e conserva ciò che il bot ha inviato. Nessuna rete esterna,
// nessun token reale: token e segreto sono sintetici e vivono solo nel processo del collaudo.
import { randomInt } from 'node:crypto';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect } from 'vitest';
import { POST } from '@/app/api/webhooks/telegram/route';
import { captureNotice } from './telegram-notice';
import { startLink } from '../link';
import { drainTelegramBackground } from '../telegram-updates';
import type { World } from './world';

export interface Sent { chatId: number; text: string; buttons: { text: string; callback_data: string }[] }

const KEYS = ['TELEGRAM_CHANNEL', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET', 'TELEGRAM_BOT_USERNAME', 'TELEGRAM_API_URL',
  'TELEGRAM_TEST_ENGINE', 'TELEGRAM_PILOT_ORG_ID', 'TELEGRAM_PILOT_CHAT_IDS'] as const;

export function fakeTelegram(token: string, secret: string, bot: string) {
  const sent: Sent[] = [];
  const saved: Partial<Record<(typeof KEYS)[number], string | undefined>> = {};
  let server: http.Server | null = null;
  let updateId = randomInt(1_000_000, 900_000_000);

  const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const json = (status: number, payload: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(payload)); };
      const url = req.url ?? '';
      const method = url.startsWith(`/bot${token}/`) ? url.slice(`/bot${token}/`.length) : null;
      const payload = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      if (method === 'sendMessage') {
        const plain = String(payload.text).replace(/<\/?[bi]>/gu, '').replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&amp;/gu, '&');
        sent.push({ chatId: payload.chat_id, text: plain, buttons: (payload.reply_markup?.inline_keyboard ?? []).flat() });
        return json(200, { ok: true, result: { message_id: sent.length } });
      }
      if (method === 'answerCallbackQuery') return json(200, { ok: true, result: true });
      return json(404, { ok: false });
    });
  };

  const api = {
    sent,
    async start() {
      server = http.createServer(handler);
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      for (const key of KEYS) { saved[key] = process.env[key]; delete process.env[key]; }
      Object.assign(process.env, {
        TELEGRAM_CHANNEL: 'production', TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET: secret, TELEGRAM_BOT_USERNAME: bot,
        TELEGRAM_API_URL: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`,
      });
    },
    async stop() {
      for (const key of KEYS) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    },
    newChat: () => 830_000_000 + randomInt(0, 69_000_000),
    textUpdate: (chat: number, text: string) => ({ update_id: ++updateId, message: { chat: { id: chat, type: 'private' }, from: { id: chat, is_bot: false }, text } }),
    callbackUpdate: (chat: number, data: string) => ({ update_id: ++updateId, callback_query: { id: `cb-${updateId}`, from: { id: chat, is_bot: false }, message: { message_id: 1, chat: { id: chat, type: 'private' } }, data } }),
    async post(update: unknown, withSecret: string | null = secret): Promise<{ status: number; replies: Sent[]; text: string }> {
      const from = sent.length;
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (withSecret !== null) headers['x-telegram-bot-api-secret-token'] = withSecret;
      const response = await POST(new Request('http://localhost/api/webhooks/telegram', { method: 'POST', headers, body: JSON.stringify(update) }));
      await captureNotice(response, sent);
      await drainTelegramBackground();
      const replies = sent.slice(from);
      return { status: response.status, replies, text: replies.map((r) => r.text).join('\n---\n') };
    },
    async link(site: World['site'], chat: number) {
      const { code } = await site(() => startLink('telegram'));
      const { status, text } = await api.post(api.textUpdate(chat, `COLLEGA ${code.slice(0, 4)} ${code.slice(4)}`));
      expect(status).toBe(200);
      expect(text).toMatch(/Collegamento riuscito/);
    },
  };
  return api;
}
