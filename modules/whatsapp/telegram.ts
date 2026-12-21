// =============================================================================
// modules/whatsapp/telegram.ts — Telegram come canale dello stesso motore.
//
// Telegram entra nello stesso motore di WhatsApp (`engine.ts`): stesso
// interprete, stesso MiMo, stesso registro, stesse proposte e conferme, stessi
// divieti. Questo file traduce soltanto il protocollo:
//   aggiornamento Telegram → `Inbound`   ·   `OutMessage` → messaggio Telegram.
// Nessuna regola di dominio e nessuna interpretazione qui: una correzione fatta
// all'interprete vale per entrambi perché l'interprete è uno solo.
//
// Due modi, ESCLUSIVI e decisi solo dall'ambiente (`readTelegramChannel`):
//   • PRODUZIONE (ADR 017): TELEGRAM_CHANNEL=production più una configurazione
//     completa (token, segreto del webhook, nome del bot, chiavi del canale).
//     Una configurazione incompleta non elabora nulla e lo dice nelle Impostazioni;
//     non ricade mai sul banco né sul pilota M1T.
//   • BANCO DI PROVA locale: TELEGRAM_TEST_ENGINE=1, Supabase su questa macchina,
//     mai su Railway. Le variabili del banco non accendono mai la produzione.
// In entrambi ogni mittente è risolto dal PROPRIO collegamento verificato (codice
// generato dalla sua sessione del sito e scritto nella sua chat privata): più
// persone e più pasticcerie convivono. Un mittente sconosciuto non legge e non
// scrive nulla: riceve solo le istruzioni per collegarsi.
// =============================================================================
import type { TelegramButton, TelegramClient, TelegramSendFailure, TelegramUpdate } from '@/modules/agent-capture/telegram';
import { splitForDelivery, type Inbound, type OutButton, type OutMessage, type Transport } from './meta';
import { siteLink } from './site-link';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const OFFICIAL_API = 'https://api.telegram.org';
const BOT_TOKEN = /^\d+:[A-Za-z0-9_-]+$/u;
// setWebhook accetta 1–256 caratteri A-Z a-z 0-9 _ -: in produzione se ne pretendono almeno 32.
const WEBHOOK_SECRET = /^[A-Za-z0-9_-]{32,256}$/u;
// Nome pubblico del bot (BotFather): 5–32 caratteri, finisce con «bot».
const BOT_USERNAME = /^[A-Za-z][A-Za-z0-9_]{1,28}bot$/iu;

export type TelegramMode = 'production' | 'bench';

export interface TelegramBenchConfig {
  token: string;
  /** API di Telegram: quella ufficiale, oppure un finto server LOCALE nei collaudi. */
  apiUrl: string;
  /** Default 'bench'. Distingue il polling locale dal webhook e la presentazione (/start). */
  mode?: TelegramMode;
  /** Nome pubblico del bot (senza @): noto solo in produzione. */
  botUsername?: string | null;
}

/** Lo stato di Telegram in questo ambiente: un solo lettore per route, Impostazioni, home e azioni. */
export type TelegramChannel =
  | { state: 'production'; config: TelegramBenchConfig & { mode: 'production'; botUsername: string } }
  | { state: 'bench'; config: TelegramBenchConfig & { mode: 'bench' } }
  /** Produzione richiesta ma non utilizzabile: nessun aggiornamento viene elaborato. Solo NOMI di variabili. */
  | { state: 'incomplete'; missing: string[] }
  | { state: 'off' };

const onRailway = (env: NodeJS.ProcessEnv) => Object.keys(env).some((name) => name.startsWith('RAILWAY_') && env[name]);
const filled = (env: NodeJS.ProcessEnv, name: string) => Boolean(env[name]?.trim());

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
  if (onRailway(env)) return null;
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token || !BOT_TOKEN.test(token)) return null;
  const api = env.TELEGRAM_API_URL?.trim();
  // Un indirizzo alternativo vale solo se è su questa macchina (finto Telegram dei collaudi).
  if (api && !isLocalUrl(api)) return null;
  return { token, apiUrl: (api ?? OFFICIAL_API).replace(/\/+$/u, '') };
}

/**
 * Lo stato di Telegram, deciso SOLO dall'ambiente e a prova di errore:
 *   • TELEGRAM_CHANNEL presente → si chiede la produzione. Vale solo se è esattamente
 *     «production», il banco è spento e c'è tutto ciò che serve; altrimenti `incomplete`
 *     (mai il banco, mai il pilota M1T). Su Railway l'API è soltanto quella ufficiale;
 *     altrove un finto Telegram LOCALE è ammesso per i collaudi.
 *   • altrimenti TELEGRAM_TEST_ENGINE=1 → il banco di prova locale (regole di sempre);
 *   • altrimenti spento.
 */
export function readTelegramChannel(env: NodeJS.ProcessEnv): TelegramChannel {
  const requested = env.TELEGRAM_CHANNEL?.trim();
  const benchFlag = env.TELEGRAM_TEST_ENGINE?.trim() === '1';
  if (requested) {
    const missing: string[] = [];
    if (requested !== 'production') missing.push('TELEGRAM_CHANNEL=production');
    if (benchFlag) missing.push('TELEGRAM_TEST_ENGINE (da togliere)');
    const token = env.TELEGRAM_BOT_TOKEN?.trim() ?? '';
    if (!BOT_TOKEN.test(token)) missing.push('TELEGRAM_BOT_TOKEN');
    if (!WEBHOOK_SECRET.test(env.TELEGRAM_WEBHOOK_SECRET?.trim() ?? '')) missing.push('TELEGRAM_WEBHOOK_SECRET');
    const bot = (env.TELEGRAM_BOT_USERNAME?.trim() ?? '').replace(/^@/u, '');
    if (!BOT_USERNAME.test(bot)) missing.push('TELEGRAM_BOT_USERNAME');
    // Il motore legge e scrive come la persona collegata (JWT del canale) e risolve i collegamenti col service role.
    for (const name of ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_JWT_SECRET']) {
      if (!filled(env, name)) missing.push(name);
    }
    const api = env.TELEGRAM_API_URL?.trim();
    if (api && (onRailway(env) || !isLocalUrl(api))) missing.push('TELEGRAM_API_URL (da togliere)');
    if (missing.length > 0) return { state: 'incomplete', missing };
    return {
      state: 'production',
      config: { mode: 'production', token, apiUrl: (api ?? OFFICIAL_API).replace(/\/+$/u, ''), botUsername: bot },
    };
  }
  if (!benchFlag) return { state: 'off' };
  const bench = readTelegramBenchConfig(env);
  const session = ['SUPABASE_JWT_SECRET', 'NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY'].every((name) => filled(env, name));
  return bench && session ? { state: 'bench', config: { ...bench, mode: 'bench', botUsername: null } } : { state: 'off' };
}

/** Telegram elabora messaggi in questo ambiente (produzione o banco). */
export const telegramLive = (channel: TelegramChannel): channel is Extract<TelegramChannel, { state: 'production' | 'bench' }> =>
  channel.state === 'production' || channel.state === 'bench';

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
  // Per un tap conosciamo solo la data della tastiera, limite inferiore
  // conservativo. Mai sostituirla con l'ora di ricezione o di recupero.
  const telegramDate = message?.date ?? callback?.message?.date;
  const sender = message?.from ?? callback?.from;
  const base = {
    ...(telegramDate && sender?.id === chat.id && sender.is_bot === false
      ? { telegramOrigin: { telegramDate, updateId: update.update_id } } : {}),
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

const uuid = '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}';
const ddtLinks = [
  ['Apri il riepilogo nell’app', new RegExp(`^/activity\\?coda=oggi&proposta=${uuid}&revisione=\\d{1,6}$`, 'u')],
  ['Apri il ricevimento', new RegExp(`^/receipts/${uuid}(?:#pratica|\\?ddt=${uuid}#pratica-in-chat)$`, 'u')],
  ['Apri il DDT', new RegExp(`^/documents/${uuid}$`, 'u')],
] as const;

/** Un nome o una nota possono contenere indirizzi. Nascondiamo solo gli URL esatti dell’app. */
function ddtLinkHtml(line: string): string | null {
  const link = ddtLinks.find(([label]) => line.startsWith(label + ' · '));
  if (!link) return null;
  const [label, route] = link;
  const href = line.slice(label.length + 3);
  const url = URL.parse(href);
  if (!url || url.username || url.password) return null;
  const path = url.pathname + url.search + url.hash;
  if (!route.test(path) || siteLink(path) !== href) return null;
  return `<a href="${escapeHtml(href).replace(/"/gu, '&quot;')}">${label}</a>`;
}

/**
 * I testi del canale usano i segni di WhatsApp su righe intere (`*titolo*`,
 * `_nota_`). Telegram li mostra con l'HTML e rende cliccabili i link del DDT.
 * I nomi con «_» o «*» restano leggibili.
 */
export function telegramHtml(body: string): string {
  return body.split('\n').map((line) => {
    const bold = /^\*(.+)\*$/u.exec(line);
    if (bold) return `<b>${escapeHtml(bold[1])}</b>`;
    const italic = /^_(.+)_$/u.exec(line);
    if (italic) return `<i>${escapeHtml(italic[1])}</i>`;
    return ddtLinkHtml(line) ?? escapeHtml(line);
  }).join('\n');
}

const ddtCallback = new RegExp(`^p:${uuid}:\\d{1,6}:(?:(?:items|prices):\\d{1,3}|overview)$`, 'u');
const ddtNavigation = ({ id }: OutButton) => ddtCallback.test(id);

export function telegramButtons(message: Extract<OutMessage, { type: 'buttons' }>): TelegramButton[][] {
  if (message.buttons.some(ddtNavigation)) {
    // Prima i dettagli o le frecce di pagina. Conferma e ritorno al riepilogo hanno una riga propria.
    const pages = message.buttons.filter(b => ddtNavigation(b) && !b.id.endsWith(':overview'));
    const edits = message.buttons.filter(b => /:(?:fix|cancel)$/u.test(b.id));
    const single = message.buttons.filter(b => !pages.includes(b) && !edits.includes(b));
    const rows: OutButton[][] = [];
    for (let i = 0; i < pages.length; i += 2) rows.push(pages.slice(i, i + 2));
    rows.push(...single.map(b => [b]));
    if (edits.length) rows.push(edits);
    return rows.map(row => row.map(b => ({ text: b.title, callback_data: b.id })));
  }
  // La fattura ha anche un quarto pulsante per consultare le righe.
  const documentNavigation = /:(?:rows:0|summary)$/u.test(message.buttons[3]?.id ?? '');
  return message.buttons.slice(0, documentNavigation ? 4 : 3).map((b) => [{ text: b.title.slice(0, 20), callback_data: b.id }]);
}

const mimeFromBytes = (bytes: Buffer): string | null => {
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (bytes.subarray(0, 4).toString('ascii') === '%PDF') return 'application/pdf';
  if (bytes.subarray(0, 4).toString('ascii') === 'OggS') return 'audio/ogg';
  return null;
};

/** Stessa suddivisione al primo invio e al recupero, anche per le schede DDT. */
export function telegramParts(message: OutMessage): OutMessage[] {
  const card = message.type === 'buttons' && message.body.length <= 3900 && message.buttons.some(ddtNavigation);
  return card ? [message] : splitForDelivery(message);
}

/** Un esito per ogni richiesta a Telegram. null indica un invio confermato. */
export type TelegramAttempt = TelegramSendFailure | null;

/** Il destinatario è SEMPRE la chat che ha scritto. */
export function createTelegramTransport(
  client: Pick<TelegramClient, 'sendHtml' | 'download'>, chatId: number, attempts?: TelegramAttempt[],
): Transport {
  let retryAfter = 0;
  return {
    async send(_to, message) {
      let ok = true;
      for (const part of telegramParts(message)) {
        const remaining = retryAfter - Date.now();
        if (remaining > 0) {
          // Un 429 vale anche per le parti successive della stessa risposta.
          attempts?.push({ kind: 'rate_limit', status: 429, retryAfterSeconds: Math.ceil(remaining / 1000) });
          ok = false;
          continue;
        }
        const buttons = part.type === 'buttons' ? telegramButtons(part) : undefined;
        let failure: TelegramSendFailure = { kind: 'unknown' };
        const sent = await client.sendHtml(chatId, telegramHtml(part.body), buttons, reason => { failure = reason; });
        if (!sent) {
          if (failure.kind === 'rate_limit') retryAfter = Date.now() + (failure.retryAfterSeconds ?? 30) * 1000;
          console.warn('[telegram] invio non confermato', {
            kind: failure.kind, status: failure.status, retryAfterSeconds: failure.retryAfterSeconds,
          });
        }
        attempts?.push(sent ? null : failure);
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
