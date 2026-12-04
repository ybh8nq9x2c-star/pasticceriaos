// =============================================================================
// modules/whatsapp/telegram.ts — Telegram come BANCO DI PROVA del canale.
//
// Telegram non è un canale del prodotto: al lancio i clienti useranno WhatsApp.
// Qui serve solo a provare dal telefono lo stesso motore (`engine.ts`): stesso
// interprete, stesso MiMo, stesso registro, stesse proposte e conferme, stessi
// divieti. Questo file traduce soltanto il protocollo:
//   aggiornamento Telegram → `Inbound`   ·   `OutMessage` → messaggio Telegram.
// Nessuna regola di dominio e nessuna interpretazione qui: una correzione fatta
// all'interprete vale per entrambi perché l'interprete è uno solo.
//
// È SPENTO per costruzione fuori da un ambiente di prova locale:
//   • serve TELEGRAM_TEST_ENGINE=1 (assente = spento);
//   • Supabase deve essere su questa macchina (127.0.0.1 / localhost): con il
//     database di produzione, che è nel cloud, la configurazione è sempre null;
//   • su Railway (RAILWAY_* presenti) è spento comunque.
// Dalla 095 il banco non è più legato a UNA chat e a UNA pasticceria dichiarate
// nell'ambiente: ogni mittente è risolto dal PROPRIO collegamento verificato
// (codice generato dalla sua sessione del sito e scritto nella sua chat privata),
// quindi si provano più persone e più pasticcerie. Un mittente sconosciuto non
// legge e non scrive nulla: riceve solo le istruzioni per collegarsi.
// =============================================================================
import type { TelegramButton, TelegramClient, TelegramUpdate } from '@/modules/agent-capture/telegram';
import { splitForDelivery, type Inbound, type OutMessage, type Transport } from './meta';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const OFFICIAL_API = 'https://api.telegram.org';

export interface TelegramBenchConfig {
  token: string;
  /** API di Telegram: quella ufficiale, oppure un finto server LOCALE nei collaudi. */
  apiUrl: string;
}

function isLocalUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && LOCAL_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

/** null = banco di prova spento (il caso normale, e sempre in produzione). */
export function readTelegramBenchConfig(env: NodeJS.ProcessEnv): TelegramBenchConfig | null {
  if (env.TELEGRAM_TEST_ENGINE?.trim() !== '1') return null;
  // Mai sul database di produzione: il banco di prova vive solo su uno stack locale.
  if (!isLocalUrl(env.NEXT_PUBLIC_SUPABASE_URL)) return null;
  if (Object.keys(env).some((name) => name.startsWith('RAILWAY_') && env[name])) return null;
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token || !/^\d+:[A-Za-z0-9_-]+$/u.test(token)) return null;
  const api = env.TELEGRAM_API_URL?.trim();
  // Un indirizzo alternativo vale solo se è su questa macchina (finto Telegram dei collaudi).
  if (api && !isLocalUrl(api)) return null;
  return { token, apiUrl: (api ?? OFFICIAL_API).replace(/\/+$/u, '') };
}

/**
 * Identità del mittente nel collegamento del canale (colonna `wa_user_id`): l'identificativo numerico
 * della chat PRIVATA, che nel protocollo coincide con quello dell'utente ed è stabile. Mai lo username,
 * mai un numero di telefono, mai qualcosa scritto nel messaggio.
 */
export const telegramSender = (chatId: number) => `telegram:${chatId}`;

/**
 * La chat privata di una persona: tipo `private`, identificativo positivo e, quando Telegram dichiara
 * il mittente, lo stesso identificativo e non un bot. Gruppi, canali e inoltri di bot restano fuori.
 */
export function telegramPrivateSender(update: TelegramUpdate): number | null {
  const callback = update.callback_query;
  const chat = update.message?.chat ?? callback?.message?.chat;
  if (!chat || chat.type !== 'private' || chat.id <= 0) return null;
  const from = update.message?.from ?? callback?.from;
  if (from && (from.is_bot === true || from.id !== chat.id)) return null;
  return chat.id;
}

const IMAGE_MIME = /^image\/(?:jpeg|png|webp)$/u;
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

/** Aggiornamento Telegram → messaggio del canale. null = niente da elaborare. */
export function telegramToInbound(update: TelegramUpdate): Inbound | null {
  const callback = update.callback_query;
  const message = update.message;
  const chat = message?.chat ?? callback?.message?.chat;
  if (!chat || telegramPrivateSender(update) === null) return null;
  const base = {
    // update_id è unico per bot: una riconsegna dello stesso aggiornamento è un duplicato.
    wamid: `telegram:${chat.id}:${update.update_id}`,
    phone: null, userId: telegramSender(chat.id), phoneNumberId: 'telegram', profileName: null,
    text: null, buttonId: null, media: null,
  } satisfies Partial<Inbound>;
  if (callback) return { ...base, kind: 'button', buttonId: callback.data ?? '', rawType: 'interactive' };
  if (!message) return null;
  const caption = message.caption?.trim() || null;
  if (message.voice) {
    return { ...base, kind: 'audio', rawType: 'audio', media: { id: message.voice.file_id, mime: 'audio/ogg', sha256: null, caption: null, filename: null } };
  }
  if (message.photo && message.photo.length > 0) {
    // Telegram manda più grandezze della stessa foto: la più grande che sta nel limite.
    const sized = [...message.photo].sort((a, b) => b.width * b.height - a.width * a.height);
    const pick = sized.find((p) => (p.file_size ?? 0) <= MAX_PHOTO_BYTES) ?? sized[sized.length - 1];
    return { ...base, kind: 'image', rawType: 'image', media: { id: pick.file_id, mime: 'image/jpeg', sha256: null, caption, filename: null } };
  }
  if (message.document) {
    const mime = message.document.mime_type?.split(';')[0].trim().toLowerCase() ?? null;
    const media = { id: message.document.file_id, mime, sha256: null, caption, filename: message.document.file_name ?? null };
    // Una foto mandata «come file» resta una foto; il resto segue la regola dei documenti (solo PDF).
    return mime && IMAGE_MIME.test(mime) ? { ...base, kind: 'image', rawType: 'image', media } : { ...base, kind: 'document', rawType: 'document', media };
  }
  if (typeof message.text === 'string') return { ...base, kind: 'text', text: message.text, rawType: 'text' };
  return { ...base, kind: 'other', rawType: 'other' };
}

const escapeHtml = (value: string) => value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');

/**
 * I testi del canale usano i segni di WhatsApp su righe intere (`*titolo*`,
 * `_nota_`). Telegram li mostra uguali con l'HTML; tutto il resto è testo
 * letterale, quindi un nome con «_» o «*» non rompe l'invio.
 */
export function telegramHtml(body: string): string {
  return body.split('\n').map((line) => {
    const bold = /^\*(.+)\*$/u.exec(line);
    if (bold) return `<b>${escapeHtml(bold[1])}</b>`;
    const italic = /^_(.+)_$/u.exec(line);
    if (italic) return `<i>${escapeHtml(italic[1])}</i>`;
    return escapeHtml(line);
  }).join('\n');
}

/** Stessi limiti di WhatsApp (tre pulsanti, venti caratteri): si prova ciò che vedrà il cliente. */
export function telegramButtons(message: Extract<OutMessage, { type: 'buttons' }>): TelegramButton[][] {
  return message.buttons.slice(0, 3).map((b) => [{ text: b.title.slice(0, 20), callback_data: b.id }]);
}

const mimeFromBytes = (bytes: Buffer): string | null => {
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (bytes.subarray(0, 4).toString('ascii') === '%PDF') return 'application/pdf';
  if (bytes.subarray(0, 4).toString('ascii') === 'OggS') return 'audio/ogg';
  return null;
};

/** Il trasporto del canale sopra il client del pilota: il destinatario è SEMPRE la chat che ha scritto. */
export function createTelegramTransport(client: Pick<TelegramClient, 'sendHtml' | 'download'>, chatId: number): Transport {
  return {
    async send(_to, message) {
      let ok = true;
      for (const part of splitForDelivery(message)) {
        const sent = part.type === 'text'
          ? await client.sendHtml(chatId, telegramHtml(part.body))
          : await client.sendHtml(chatId, telegramHtml(part.body), telegramButtons(part));
        ok = ok && sent;
      }
      return ok;
    },
    async media(id, maxBytes) {
      const bytes = await client.download(id, maxBytes);
      return bytes ? { bytes, mime: mimeFromBytes(bytes) } : null;
    },
  };
}
