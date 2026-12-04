// =============================================================================
// modules/whatsapp/telegram-bench.ts — un aggiornamento Telegram nel motore.
//
// Usato solo quando `readTelegramBenchConfig` restituisce una configurazione
// (ambiente di prova locale: vedi telegram.ts). Prima di chiamare il motore:
//   1. solo chat PRIVATE (gruppi e canali: nessuna risposta, nessun dato);
//   2. il mittente è risolto dal PROPRIO collegamento verificato sul canale
//      'telegram': persona, pasticceria e ruolo vengono da lì, mai dall'ambiente
//      e mai dal messaggio. Più persone e più pasticcerie convivono;
//   3. un mittente senza collegamento non entra nel motore operativo: riceve le
//      istruzioni per collegarsi (una volta ogni dieci minuti) oppure, con un
//      codice generato dalla sua sessione del sito, completa il collegamento.
// Da lì in poi è `handleInbound`, identico a WhatsApp.
// =============================================================================
import 'server-only';
import { createTelegramClient, type TelegramClient, type TelegramUpdate } from '@/modules/agent-capture/telegram';
import { handleInbound, type EngineDeps } from './engine';
import { mimoDepsFromEnv, type MimoDeps } from './mimo';
import { CHANNEL_WORDS, notMemberNotice, revokedByOwnerNotice } from './render';
import * as repo from './repository';
import { createTelegramTransport, telegramPrivateSender, telegramSender, telegramToInbound, type TelegramBenchConfig } from './telegram';

/** Tutto ciò che riceve chi non è collegato: come collegarsi. Nessun dato. */
export const BENCH_UNLINKED = CHANNEL_WORDS.telegram.unlinked;
export const BENCH_START = [
  'Collaudo di BakeryOs su Telegram: questa chat è collegata al tuo account, con il tuo ruolo.',
  'Scrivimi, dettami o fotografami le operazioni come faresti su WhatsApp: le modifiche partono solo dopo il tuo tap.',
].join('\n');

export interface BenchDeps {
  client?: TelegramClient;
  mimo?: MimoDeps;
  now?: () => Date;
  ratePerMinute?: number;
  interruptedAfterMs?: number;
}

const LINK_CODE = /^\s*collega\s+\d{4}\s?\d{4}\s*$/iu;
const COMMAND = /^\/(?:start|help)(?:@\w+)?\s*$/iu;

// Una chat non collegata riceve le istruzioni una volta ogni dieci minuti, non a ogni messaggio.
const instructed = new Map<number, number>();

/** true = l'aggiornamento è lento (vocale, foto, PDF): la route può rispondere prima di elaborarlo. */
export function isSlowUpdate(update: TelegramUpdate): boolean {
  const kind = telegramToInbound(update)?.kind;
  return kind === 'audio' || kind === 'image' || kind === 'document';
}

export async function handleTelegramBenchUpdate(config: TelegramBenchConfig, update: TelegramUpdate, deps: BenchDeps = {}): Promise<void> {
  const client = deps.client ?? createTelegramClient(config.token, config.apiUrl);
  const callback = update.callback_query;
  // Il tap va sempre chiuso, altrimenti Telegram lascia il pulsante «in attesa».
  if (callback) await client.answer(callback.id);
  const chatId = telegramPrivateSender(update);
  if (chatId === null) return;
  const inbound = telegramToInbound(update);
  if (!inbound) return;

  const now = deps.now ?? (() => new Date());
  const isText = inbound.kind === 'text';
  const link = await repo.findActiveLink({ channel: 'telegram', waUserId: telegramSender(chatId), waPhone: null });

  if (!link) {
    // Mittente sconosciuto: l'unica cosa che passa al motore è un codice di collegamento.
    if (!(isText && LINK_CODE.test(inbound.text ?? ''))) {
      const nowMs = now().getTime();
      const command = isText && COMMAND.test(inbound.text ?? '');
      if (command || (instructed.get(chatId) ?? 0) <= nowMs) {
        if (instructed.size > 1000) instructed.clear();
        instructed.set(chatId, nowMs + 600_000);
        console.info('[telegram-bench] chat_non_collegata');
        // Se il collegamento di questa chat è stato chiuso da altri lo si dice, come su WhatsApp: mai un dato.
        const last = await repo.findLastRevokedLink({ channel: 'telegram', waUserId: telegramSender(chatId), waPhone: null });
        await client.send(chatId, last?.revoked_reason === 'member_removed' ? notMemberNotice('telegram')
          : last?.revoked_reason === 'owner' ? revokedByOwnerNotice('telegram') : BENCH_UNLINKED);
      }
      return;
    }
  } else {
    // Chat collegata: se più tardi il collegamento viene chiuso, il primo messaggio riceve subito l'avviso.
    instructed.delete(chatId);
    if (isText && COMMAND.test(inbound.text ?? '')) {
      await client.send(chatId, BENCH_START);
      return;
    }
  }

  const engine: EngineDeps = {
    transport: createTelegramTransport(client, chatId),
    mimo: deps.mimo ?? mimoDepsFromEnv(),
    now,
    channel: 'telegram',
    ...(deps.ratePerMinute ? { ratePerMinute: deps.ratePerMinute } : {}),
    ...(deps.interruptedAfterMs !== undefined ? { interruptedAfterMs: deps.interruptedAfterMs } : {}),
  };
  await handleInbound(inbound, engine);
}
