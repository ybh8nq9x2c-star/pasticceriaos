// =============================================================================
// modules/whatsapp/telegram-bench.ts — un aggiornamento Telegram nel motore.
//
// Usato solo quando `readTelegramBenchConfig` restituisce una configurazione
// (ambiente di prova locale: vedi telegram.ts). Prima di chiamare il motore:
//   1. solo la chat privata dichiarata nell'ambiente;
//   2. il collegamento di quella chat deve esistere ed essere della pasticceria
//      di prova dichiarata (lo crea la preparazione dell'ambiente);
//   3. nessun collegamento via codice dalla chat (`acceptLinkCodes: false`).
// Da lì in poi è `handleInbound`, identico a WhatsApp.
// =============================================================================
import 'server-only';
import { createTelegramClient, type TelegramClient, type TelegramUpdate } from '@/modules/agent-capture/telegram';
import { handleInbound, type EngineDeps } from './engine';
import { mimoDepsFromEnv, type MimoDeps } from './mimo';
import * as repo from './repository';
import { createTelegramTransport, telegramSender, telegramToInbound, type TelegramBenchConfig } from './telegram';

export const BENCH_CLOSED = 'Bot di collaudo di BakeryOs: non è aperto ad altre chat.';
export const BENCH_UNLINKED = 'Questa chat non è collegata alla pasticceria di prova. Rilancia la preparazione dell\'ambiente di collaudo.';
export const BENCH_START = [
  'Collaudo di BakeryOs su Telegram, collegato a una pasticceria di prova.',
  'Scrivimi, dettami o fotografami le operazioni come faresti su WhatsApp: le modifiche partono solo dopo il tuo tap.',
].join('\n');

export interface BenchDeps {
  client?: TelegramClient;
  mimo?: MimoDeps;
  now?: () => Date;
  ratePerMinute?: number;
}

// Una chat estranea riceve l'avviso una volta ogni dieci minuti, non a ogni messaggio.
const refused = new Map<number, number>();

/** true = l'aggiornamento è lento (vocale, foto, PDF): la route può rispondere prima di elaborarlo. */
export function isSlowUpdate(update: TelegramUpdate): boolean {
  const kind = telegramToInbound(update)?.kind;
  return kind === 'audio' || kind === 'image' || kind === 'document';
}

export async function handleTelegramBenchUpdate(config: TelegramBenchConfig, update: TelegramUpdate, deps: BenchDeps = {}): Promise<void> {
  const client = deps.client ?? createTelegramClient(config.token, config.apiUrl);
  const callback = update.callback_query;
  const chat = update.message?.chat ?? callback?.message?.chat;
  // Il tap va sempre chiuso, altrimenti Telegram lascia il pulsante «in attesa».
  if (callback) await client.answer(callback.id);
  if (!chat || chat.type !== 'private') return;

  if (chat.id !== config.chatId) {
    const now = (deps.now ?? (() => new Date()))().getTime();
    if ((refused.get(chat.id) ?? 0) <= now) {
      if (refused.size > 1000) refused.clear();
      refused.set(chat.id, now + 600_000);
      console.info('[telegram-bench] chat_non_ammessa');
      await client.send(chat.id, BENCH_CLOSED);
    }
    return;
  }

  const inbound = telegramToInbound(update);
  if (!inbound) return;
  if (inbound.kind === 'text' && /^\/(?:start|help)(?:@\w+)?\s*$/iu.test(inbound.text ?? '')) {
    await client.send(chat.id, BENCH_START);
    return;
  }

  // La chat ammessa opera SOLO sulla pasticceria di prova dichiarata.
  const link = await repo.findActiveLink({ waUserId: telegramSender(chat.id), waPhone: null });
  if (!link || link.organization_id !== config.organizationId) {
    console.warn('[telegram-bench] collegamento_assente');
    await client.send(chat.id, BENCH_UNLINKED);
    return;
  }

  const engine: EngineDeps = {
    transport: createTelegramTransport(client, chat.id),
    mimo: deps.mimo ?? mimoDepsFromEnv(),
    now: deps.now ?? (() => new Date()),
    acceptLinkCodes: false,
    ...(deps.ratePerMinute ? { ratePerMinute: deps.ratePerMinute } : {}),
  };
  await handleInbound(inbound, engine);
}
