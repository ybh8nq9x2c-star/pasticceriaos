import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { MAX_VOICE_BYTES } from './transcribe';

const BASE = 'https://api.telegram.org';

const chatSchema = z.object({ id: z.number().int().safe(), type: z.string() });
// Mittente dichiarato dal protocollo (non dal testo del messaggio): serve al banco di prova del motore
// per verificare che in una chat privata chi scrive sia la persona della chat, e non un bot.
const fromSchema = z.object({ id: z.number().int().safe(), is_bot: z.boolean().optional() });
const voiceSchema = z.object({
  file_id: z.string().min(1).max(512),
  duration: z.number().int().nonnegative(),
  file_size: z.number().int().nonnegative().optional(),
});
// Foto e documenti servono al collaudo del motore operativo (modules/whatsapp/telegram.ts);
// il pilota M1T continua a leggere solo testo e note vocali.
const fileSchema = z.object({ file_id: z.string().min(1).max(512), file_size: z.number().int().nonnegative().optional() });
const photoSchema = fileSchema.extend({ width: z.number().int().nonnegative(), height: z.number().int().nonnegative() });
const documentSchema = fileSchema.extend({ file_name: z.string().max(300).optional(), mime_type: z.string().max(120).optional() });
export const telegramUpdateSchema = z.object({
  update_id: z.number().int().safe().nonnegative(),
  message: z.object({
    chat: chatSchema, from: fromSchema.optional(), text: z.string().max(4096).optional(), voice: voiceSchema.optional(),
    caption: z.string().max(1024).optional(), photo: z.array(photoSchema).max(12).optional(), document: documentSchema.optional(),
  }).optional(),
  callback_query: z.object({
    id: z.string().min(1).max(128),
    from: fromSchema.optional(),
    message: z.object({ chat: chatSchema }).optional(),
    data: z.string().max(64).optional(),
  }).optional(),
}).refine(({ message, callback_query }) => !(message && callback_query));

export type TelegramUpdate = z.infer<typeof telegramUpdateSchema>;

export function validWebhookSecret(expected: string | undefined, received: string | null) {
  if (!expected || !received) return false;
  const digest = (secret: string) => createHash('sha256').update(secret).digest();
  return timingSafeEqual(digest(expected), digest(received));
}

export function readPilotConfig(env: NodeJS.ProcessEnv) {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  const org = z.string().uuid().safeParse(env.TELEGRAM_PILOT_ORG_ID?.trim());
  const ids = (env.TELEGRAM_PILOT_CHAT_IDS ?? '').split(',').map((id) => id.trim());
  if (!token || !/^\d+:[A-Za-z0-9_-]+$/u.test(token) || !org.success ||
      ids.some((id) => !/^[1-9]\d*$/u.test(id) || !Number.isSafeInteger(Number(id)))) return null;
  return { token, organizationId: org.data, allowlist: new Set(ids.map(Number)) };
}

export async function readBoundedBody(message: Request | Response, limit: number): Promise<Buffer | null> {
  const reader = message.body?.getReader();
  if (!reader) return null;
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    if (Number(message.headers.get('content-length')) > limit) {
      await reader.cancel();
      return null;
    }
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        return null;
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
}

function requestOptions(timeoutMs = 7_000): RequestInit {
  return { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(timeoutMs) };
}

export type TelegramButton = { text: string; callback_data: string };

/** `base` cambia solo nei collaudi locali (finto server Telegram): il default è l'API ufficiale. */
export function createTelegramClient(token: string, base: string = BASE) {
  async function call(method: string, payload: object): Promise<unknown> {
    try {
      const response = await fetch(base + '/bot' + token + '/' + method, {
        ...requestOptions(),
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!response.ok) return null;
      const body = await response.json();
      return body?.ok === true ? body.result : null;
    } catch {
      return null;
    }
  }

  return {
    async send(chatId: number, text: string, buttons?: TelegramButton[]) {
      return Boolean(await call('sendMessage', {
        chat_id: chatId, text, link_preview_options: { is_disabled: true },
        ...(buttons ? { reply_markup: { inline_keyboard: [buttons] } } : {}),
      }));
    },
    /** Testo già in HTML di Telegram, con un pulsante per riga (etichette lunghe leggibili). */
    async sendHtml(chatId: number, html: string, rows?: TelegramButton[][]) {
      return Boolean(await call('sendMessage', {
        chat_id: chatId, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true },
        ...(rows && rows.length > 0 ? { reply_markup: { inline_keyboard: rows } } : {}),
      }));
    },
    async answer(id: string, text?: string) {
      return Boolean(await call('answerCallbackQuery', { callback_query_id: id, text }));
    },
    async download(fileId: string, maxBytes: number = MAX_VOICE_BYTES): Promise<Buffer | null> {
      const result = await call('getFile', { file_id: fileId });
      const file = z.object({
        file_path: z.string().regex(/^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/u),
        file_size: z.number().nonnegative().max(maxBytes).optional(),
      }).safeParse(result);
      if (!file.success || /\.{1,2}$/u.test(file.data.file_path.split('/')[1])) return null;
      try {
        const response = await fetch(base + '/file/bot' + token + '/' + file.data.file_path, requestOptions(30_000));
        if (!response.ok) {
          await response.body?.cancel();
          return null;
        }
        return await readBoundedBody(response, maxBytes);
      } catch {
        return null;
      }
    },
  };
}

export type TelegramClient = ReturnType<typeof createTelegramClient>;
