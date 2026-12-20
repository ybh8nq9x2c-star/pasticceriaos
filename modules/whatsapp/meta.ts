// =============================================================================
// modules/whatsapp/meta.ts — bordo verso la WhatsApp Cloud API ufficiale.
//
//   • verifica della challenge (GET) con il token di verifica;
//   • firma X-Hub-Signature-256 calcolata sul CORPO ORIGINALE (HMAC-SHA256 con
//     l'app secret), confronto a tempo costante;
//   • l'evento vale solo se arriva per l'account business e per il numero
//     business configurati;
//   • il mittente è identificato dall'id business-scoped (`user_id`, sempre
//     presente) e dal numero (`wa_id`) quando Meta lo comunica.
// Nessuna regola di dominio qui: solo protocollo.
// =============================================================================
import { channelFetch } from '../agent-capture/channel-fetch';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

export interface MetaConfig {
  appSecret: string;
  verifyToken: string;
  accessToken: string;
  phoneNumberId: string;
  businessAccountId: string;
  graphUrl: string;
  graphVersion: string;
}

export function metaConfigFromEnv(): MetaConfig | null {
  const appSecret = process.env.WHATSAPP_APP_SECRET;
  const verifyToken = process.env.WHATSAPP_VERIFY_TOKEN;
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const businessAccountId = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;
  if (!appSecret || !verifyToken || !accessToken || !phoneNumberId || !businessAccountId) return null;
  return {
    appSecret, verifyToken, accessToken, phoneNumberId, businessAccountId,
    graphUrl: (process.env.WHATSAPP_GRAPH_URL ?? 'https://graph.facebook.com').replace(/\/+$/u, ''),
    graphVersion: process.env.WHATSAPP_GRAPH_VERSION ?? 'v23.0',
  };
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** GET di verifica: restituisce la challenge da rimandare, o null. */
export function verifyChallenge(params: URLSearchParams, config: Pick<MetaConfig, 'verifyToken'>): string | null {
  const token = params.get('hub.verify_token');
  const challenge = params.get('hub.challenge');
  if (params.get('hub.mode') !== 'subscribe' || !token || !challenge) return null;
  return safeEqual(token, config.verifyToken) ? challenge : null;
}

/** Firma del corpo ORIGINALE (byte ricevuti, non il JSON riserializzato). */
export function verifySignature(rawBody: Buffer, header: string | null, config: Pick<MetaConfig, 'appSecret'>): boolean {
  if (!header || !header.startsWith('sha256=')) return false;
  const expected = `sha256=${createHmac('sha256', config.appSecret).update(rawBody).digest('hex')}`;
  return safeEqual(header, expected);
}

export function sign(rawBody: Buffer | string, appSecret: string): string {
  return `sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
}

// ── Payload in ingresso ──────────────────────────────────────────────────────
const media = z.object({ id: z.string().min(1).max(200), mime_type: z.string().max(120).optional(), sha256: z.string().max(200).optional(), caption: z.string().max(4000).optional(), filename: z.string().max(300).optional(), voice: z.boolean().optional() }).passthrough();
const message = z.object({
  id: z.string().min(1).max(300),
  from: z.string().max(40).optional(),
  from_user_id: z.string().max(200).optional(),
  timestamp: z.string().max(20).optional(),
  type: z.string().max(40),
  text: z.object({ body: z.string().max(8000) }).passthrough().optional(),
  audio: media.optional(),
  image: media.optional(),
  document: media.optional(),
  interactive: z.object({
    type: z.string(),
    button_reply: z.object({ id: z.string().max(300), title: z.string().max(100) }).optional(),
  }).passthrough().optional(),
  button: z.object({ payload: z.string().max(300).optional(), text: z.string().max(100).optional() }).passthrough().optional(),
  system: z.object({ type: z.string().optional(), body: z.string().optional() }).passthrough().optional(),
}).passthrough();
const envelope = z.object({
  object: z.string(),
  entry: z.array(z.object({
    id: z.string(),
    changes: z.array(z.object({
      field: z.string(),
      value: z.object({
        messaging_product: z.string().optional(),
        metadata: z.object({ phone_number_id: z.string(), display_phone_number: z.string().optional() }).passthrough().optional(),
        contacts: z.array(z.object({
          wa_id: z.string().max(40).optional(), user_id: z.string().max(200).optional(),
          profile: z.object({ name: z.string().max(200).optional() }).passthrough().optional(),
        }).passthrough()).optional(),
        messages: z.array(message).optional(),
      }).passthrough(),
    }).passthrough()),
  }).passthrough()),
}).passthrough();

export interface InboundMedia { id: string; mime: string | null; sha256: string | null; caption: string | null; filename: string | null }
export interface Inbound {
  wamid: string;
  /** Solo in memoria, dal webhook Telegram privato. */
  telegramOrigin?: { telegramDate: number; updateId: number };
  /** Numero del mittente (wa_id), quando Meta lo comunica. */
  phone: string | null;
  /** Identificativo business-scoped del mittente. */
  userId: string | null;
  phoneNumberId: string;
  profileName: string | null;
  kind: 'text' | 'audio' | 'image' | 'document' | 'button' | 'other';
  text: string | null;
  buttonId: string | null;
  media: InboundMedia | null;
  /** Tipo originale per i messaggi non gestiti (sticker, posizione, sistema…). */
  rawType: string;
  /**
   * Solo dalla chat del sito: giorno di riferimento della pagina da cui si scrive (ISO), già verificato dal server.
   * Vale dove la frase non dice un giorno e solo per piano, fabbisogno e ritiri; una data scritta prevale sempre.
   */
  hintDay?: string | null;
}

export type ParsedWebhook =
  | { ok: true; messages: Inbound[] }
  | { ok: false; reason: 'payload_non_valido' | 'altro_account' };

const BSUID = /^[A-Z]{2}\.[A-Za-z0-9]{1,128}$/u;

export function parseWebhook(json: unknown, config: Pick<MetaConfig, 'businessAccountId' | 'phoneNumberId'>): ParsedWebhook {
  const parsed = envelope.safeParse(json);
  if (!parsed.success || parsed.data.object !== 'whatsapp_business_account') return { ok: false, reason: 'payload_non_valido' };
  const messages: Inbound[] = [];
  let foreign = false;
  for (const entry of parsed.data.entry) {
    // Evento di un altro account business: firma valida o no, non è per noi.
    if (entry.id !== config.businessAccountId) { foreign = true; continue; }
    for (const change of entry.changes) {
      if (change.field !== 'messages') continue;
      const value = change.value;
      if (value.metadata?.phone_number_id !== config.phoneNumberId) { foreign = true; continue; }
      for (const m of value.messages ?? []) {
        const contact = value.contacts?.find((c) => (m.from && c.wa_id === m.from) || (m.from_user_id && c.user_id === m.from_user_id)) ?? value.contacts?.[0];
        const userId = m.from_user_id ?? contact?.user_id ?? null;
        const mediaOf = (part: z.infer<typeof media> | undefined): InboundMedia | null =>
          part ? { id: part.id, mime: part.mime_type?.split(';')[0].trim() ?? null, sha256: part.sha256 ?? null, caption: part.caption ?? null, filename: part.filename ?? null } : null;
        const buttonId = m.interactive?.button_reply?.id ?? m.button?.payload ?? null;
        const kind: Inbound['kind'] =
          m.type === 'text' && m.text ? 'text'
            : m.type === 'audio' && m.audio ? 'audio'
              : m.type === 'image' && m.image ? 'image'
                : m.type === 'document' && m.document ? 'document'
                  : (m.type === 'interactive' || m.type === 'button') && buttonId ? 'button'
                    : 'other';
        messages.push({
          wamid: m.id,
          phone: m.from && /^\d{6,20}$/u.test(m.from) ? m.from : null,
          userId: userId && BSUID.test(userId) ? userId : null,
          phoneNumberId: value.metadata.phone_number_id,
          profileName: contact?.profile?.name ?? null,
          kind, text: m.text?.body ?? null, buttonId,
          media: mediaOf(m.audio ?? m.image ?? m.document),
          rawType: m.type === 'system' && m.system?.type ? `system:${m.system.type}` : m.type,
        });
      }
    }
  }
  if (messages.length === 0 && foreign) return { ok: false, reason: 'altro_account' };
  return { ok: true, messages };
}

// ── Messaggi in uscita ───────────────────────────────────────────────────────
export interface OutButton { id: string; title: string }
// Marcatore generato dal server, salvato insieme al testo per ogni eventuale riconsegna.
export type OutMessage = { type: 'text'; body: string; analyticsAudience?: 'owner' | 'member' } | { type: 'buttons'; body: string; buttons: OutButton[] };

export interface Recipient { phone: string | null; userId: string | null }

export interface Transport {
  send(to: Recipient, message: OutMessage): Promise<boolean>;
  /** Scarica un media per id. null = non disponibile (errore tecnico, non «vuoto»). */
  media(id: string, maxBytes: number): Promise<{ bytes: Buffer; mime: string | null } | null>;
}

const TEXT_LIMIT = 4000;
const INTERACTIVE_LIMIT = 1000;

/** Corpo della richiesta Graph per un messaggio (puro: testato). */
export function outboundBody(to: Recipient, message: OutMessage): Record<string, unknown> {
  // Con il numero si usa `to`; con il solo id business-scoped si usa `recipient`.
  const address = to.phone ? { to: to.phone } : { recipient: to.userId };
  const base = { messaging_product: 'whatsapp', recipient_type: 'individual', ...address };
  if (message.type === 'text') return { ...base, type: 'text', text: { preview_url: false, body: message.body.slice(0, TEXT_LIMIT) } };
  return {
    ...base, type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: message.body.slice(0, INTERACTIVE_LIMIT) },
      action: { buttons: message.buttons.slice(0, 3).map((b) => ({ type: 'reply', reply: { id: b.id, title: b.title.slice(0, 20) } })) },
    },
  };
}

/** Un riepilogo lungo parte come testo, seguito dai pulsanti con un corpo breve. */
export function splitForDelivery(message: OutMessage): OutMessage[] {
  if (message.type === 'text') {
    const parts: OutMessage[] = [];
    for (let at = 0; at < message.body.length; at += TEXT_LIMIT) parts.push({ type: 'text', body: message.body.slice(at, at + TEXT_LIMIT) });
    return parts.length > 0 ? parts : [message];
  }
  if (message.body.length <= INTERACTIVE_LIMIT) return [message];
  const [title] = message.body.split('\n');
  // «Confermi?» solo se fra i pulsanti c'è una conferma: un'offerta («Simula 1 dose in più») si sceglie, non si conferma.
  const asks = message.buttons.some((b) => /:confirm$/u.test(b.id)) ? 'Confermi?' : 'Scegli qui sotto.';
  return [...splitForDelivery({ type: 'text', body: message.body }), { type: 'buttons', body: `${title.slice(0, 200)}\n${asks}`, buttons: message.buttons }];
}

/** Legge un corpo fino a `limit` byte; null = troppo grande o assente. */
export async function readBounded(message: Request | Response, limit: number): Promise<Buffer | null> {
  if (Number(message.headers.get('content-length') ?? 0) > limit) { await message.body?.cancel().catch(() => undefined); return null; }
  const reader = message.body?.getReader();
  if (!reader) return null;
  const chunks: Buffer[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks, size);
    size += value.byteLength;
    if (size > limit) { await reader.cancel().catch(() => undefined); return null; }
    chunks.push(Buffer.from(value));
  }
}

export function createTransport(config: MetaConfig, fetcher: typeof fetch = channelFetch): Transport {
  const root = `${config.graphUrl}/${config.graphVersion}`;
  const auth = { authorization: `Bearer ${config.accessToken}` };
  return {
    async send(to, message) {
      if (!to.phone && !to.userId) return false;
      try {
        let ok = true;
        for (const part of splitForDelivery(message)) {
          const response = await fetcher(`${root}/${config.phoneNumberId}/messages`, {
            method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
            body: JSON.stringify(outboundBody(to, part)), signal: AbortSignal.timeout(15_000),
          });
          await response.body?.cancel().catch(() => undefined);
          ok = ok && response.ok;
        }
        return ok;
      } catch {
        return false;
      }
    },
    async media(id, maxBytes) {
      try {
        const meta = await fetcher(`${root}/${encodeURIComponent(id)}?phone_number_id=${config.phoneNumberId}`, { headers: auth, signal: AbortSignal.timeout(15_000) });
        if (!meta.ok) { await meta.body?.cancel().catch(() => undefined); return null; }
        const info = await meta.json() as { url?: string; mime_type?: string; file_size?: number };
        if (!info.url || (info.file_size ?? 0) > maxBytes) return null;
        // L'URL del file arriva da Graph: si accetta solo https verso l'host configurato o i CDN Meta.
        const target = new URL(info.url);
        const graphHost = new URL(config.graphUrl).host;
        if (target.host !== graphHost && !/(?:^|\.)(?:fbsbx\.com|facebook\.com|fbcdn\.net|whatsapp\.net)$/u.test(target.hostname)) return null;
        const file = await fetcher(info.url, { headers: auth, signal: AbortSignal.timeout(30_000) });
        if (!file.ok) { await file.body?.cancel().catch(() => undefined); return null; }
        const bytes = await readBounded(file, maxBytes);
        return bytes ? { bytes, mime: info.mime_type?.split(';')[0].trim() ?? null } : null;
      } catch {
        return null;
      }
    },
  };
}
