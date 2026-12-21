// =============================================================================
// modules/whatsapp/telegram-updates.ts — un aggiornamento Telegram nel motore.
//
// Usato dalla route quando `readTelegramChannel` dice «produzione» o «banco di
// prova» (vedi telegram.ts): le regole sono le stesse, cambiano la consegna degli avvisi e le parole di
// presentazione. Prima di chiamare il motore:
//   1. solo chat PRIVATE (gruppi e canali: nessuna risposta, nessun dato);
//   2. il mittente è risolto dal PROPRIO collegamento verificato sul canale
//      'telegram': persona, pasticceria e ruolo vengono da lì, mai dall'ambiente
//      e mai dal messaggio. Più persone e più pasticcerie convivono;
//   3. un mittente senza collegamento non entra nel motore operativo: riceve le
//      istruzioni per collegarsi (una volta ogni dieci minuti) oppure, con un
//      codice generato dalla sua sessione del sito, completa il collegamento.
// Testo e pulsanti si elaborano PRIMA della risposta HTTP (`handleInbound`, identico
// a WhatsApp): l'esito dice alla route se chiedere a Telegram di riconsegnare.
// Foto, PDF e vocali di una chat collegata si ACQUISISCONO: l'evento si registra con
// ciò che serve a rielaborarlo, la route risponde subito e la lettura parte dopo
// (`runTelegramJob`), presa in carico nel database. Ciò che un riavvio interrompe lo
// riprende il recupero (`sweepTelegram`), che legge solo il database.
// =============================================================================
import 'server-only';
import { diagnosticKind } from './errors';
import { setTimeout as wait } from 'node:timers/promises';
import { createTelegramClient, type TelegramClient, type TelegramUpdate } from '@/modules/agent-capture/telegram';
import { acquireInbound, ACQUIRED_LEASE_MS, expireAcquired, handleInbound, processAcquired, resendAcquired, type EngineDeps } from './engine';
import type { Inbound, OutMessage } from './meta';
import { mimoDepsFromEnv, type MimoDeps } from './mimo';
import { claudeDepsFromEnv, type ClaudeDeps } from './claude';
import { CHANNEL_WORDS, notMemberNotice, revokedByOwnerNotice } from './render';
import * as repo from './repository';
import { linkIntent, linkNotice, LINK_UNCERTAIN } from './telegram-link';
import { createTelegramTransport, telegramParts, type TelegramAttempt, telegramPrivateSender, telegramSender, telegramToInbound, type TelegramBenchConfig } from './telegram';

/** Tutto ciò che riceve chi non è collegato: come collegarsi. Nessun dato. */
export const BENCH_UNLINKED = CHANNEL_WORDS.telegram.unlinked;
export const BENCH_START = [
  'Collaudo di BakeryOs su Telegram: questa chat è collegata al tuo account, con il tuo ruolo.',
  'Scrivimi, dettami o fotografami le operazioni come faresti su WhatsApp: le modifiche partono solo dopo il tuo tap.',
].join('\n');
export const PRODUCTION_START = [
  'BakeryOs su Telegram: questa chat è collegata al tuo account, con il tuo ruolo.',
  'Chiedimi i dati della pasticceria oppure scrivimi, dettami o fotografami le operazioni: le modifiche partono solo dopo il tuo tap di conferma.',
].join('\n');

export interface BenchDeps {
  client?: TelegramClient;
  mimo?: MimoDeps;
  claude?: ClaudeDeps;
  now?: () => Date;
  ratePerMinute?: number;
  interruptedAfterMs?: number;
}

/** done = nulla da riconsegnare · retry = la route risponde non 2xx e Telegram riconsegna lo stesso aggiornamento. */
export type TelegramOutcome = 'done' | 'retry';

/** Media acquisito da elaborare dopo la risposta HTTP. */
export interface TelegramJob { eventId: string; chatId: number; message: Inbound }
export interface TelegramAccepted {
  outcome: TelegramOutcome;
  job: TelegramJob | null;
  /** Unica richiesta di invio, senza ricevuta da Telegram. Solo per avvisi senza dati gestionali. */
  notice?: { method: 'sendMessage'; chat_id: number; text: string };
}

const COMMAND = /^\/(?:start|help)(?:@\w+)?\s*$/iu;
/** Ciò che chiede un download e, per foto e vocali, una lettura MiMo: non si fa aspettare il webhook. */
const ACQUIRED_KINDS: ReadonlySet<Inbound['kind']> = new Set(['audio', 'image', 'document']);

// Una chat non collegata riceve le istruzioni una volta ogni dieci minuti, non a ogni messaggio.
const instructed = new Map<number, number>();

function engineDeps(client: TelegramClient, chatId: number, deps: BenchDeps): EngineDeps & { attempts: TelegramAttempt[] } {
  const attempts: TelegramAttempt[] = [];
  return {
    attempts,
    transport: createTelegramTransport(client, chatId, attempts),
    mimo: deps.mimo ?? mimoDepsFromEnv(),
    claude: deps.claude ?? claudeDepsFromEnv(),
    now: deps.now ?? (() => new Date()),
    channel: 'telegram',
    ...(deps.ratePerMinute ? { ratePerMinute: deps.ratePerMinute } : {}),
    ...(deps.interruptedAfterMs !== undefined ? { interruptedAfterMs: deps.interruptedAfterMs } : {}),
  };
}

/**
 * Prima della risposta HTTP. Testo e pulsanti: elaborati qui. Media di una chat collegata: solo registrati, con il
 * lavoro da fare dopo (`job`). Il 200 per un media dipende SOLO dalla sua registrazione nel database.
 */
export async function acceptTelegramUpdate(config: TelegramBenchConfig, update: TelegramUpdate, deps: BenchDeps = {}): Promise<TelegramAccepted> {
  const done: TelegramAccepted = { outcome: 'done', job: null };
  const client = deps.client ?? createTelegramClient(config.token, config.apiUrl);
  const callback = update.callback_query;
  // Il tap va sempre chiuso, altrimenti Telegram lascia il pulsante «in attesa».
  if (callback) await client.answer(callback.id);
  const chatId = telegramPrivateSender(update);
  if (chatId === null) return done;
  const inbound = telegramToInbound(update);
  if (!inbound) return done;

  const now = deps.now ?? (() => new Date());
  const isText = inbound.kind === 'text';
  // Un solo mittente per avviso. Prima riserviamo l'update con la stessa chiave del
  // motore, senza testo, allegati o sede. Se il database non risponde, la route
  // chiede la riconsegna senza inviare nulla e senza consumare il codice.
  const notice = async (render: () => Promise<string | null>): Promise<TelegramAccepted> => {
    const { duplicate } = await repo.insertEvent({
      wamid: inbound.wamid, linkId: null, organizationId: null, kind: 'text',
    });
    if (duplicate) return done;
    let body;
    try {
      body = await render();
    } catch {
      // Il collegamento può essere già riuscito. Non ripeterlo e non dichiararne l'esito.
      console.warn('[telegram] collegamento non verificabile');
      body = LINK_UNCERTAIN;
    }
    if (!body) return done;
    if (config.mode === 'production') {
      return { ...done, notice: { method: 'sendMessage', chat_id: chatId, text: body } };
    }
    // Il banco locale usa il polling e non esegue il corpo della risposta HTTP.
    if (!await client.send(chatId, body)) {
      instructed.delete(chatId);
      console.warn('[telegram] avviso del banco non confermato');
    }
    return done;
  };

  // Le riconsegne dopo un collegamento riuscito passano qui, prima di Learning.
  // Una didascalia o un nome file non possono autorizzare il collegamento.
  const intent = isText ? linkIntent(inbound.text) : null;
  if (intent || linkIntent(update.message?.caption) || linkIntent(inbound.media?.filename)) {
    return notice(() => linkNotice(inbound, intent ?? { digits: null }, now()));
  }

  const sender = { channel: 'telegram' as const, waUserId: telegramSender(chatId), waPhone: null };
  const command = isText && COMMAND.test(inbound.text ?? '');
  const instructions = async () => {
    // Solo un limite per gli avvisi generici, mai una conferma di consegna.
    const nowMs = now().getTime();
    const explicit = command || (isText && /^\s*\//u.test(inbound.text ?? ''));
    if (!explicit && (instructed.get(chatId) ?? 0) > nowMs) return null;
    if (instructed.size > 1000) instructed.clear();
    instructed.set(chatId, nowMs + 600_000);
    console.info('[telegram] chat_non_collegata');
    const last = await repo.findLastRevokedLink(sender).catch(() => null);
    return last?.revoked_reason === 'member_removed' ? notMemberNotice('telegram')
      : last?.revoked_reason === 'owner' ? revokedByOwnerNotice('telegram') : BENCH_UNLINKED;
  };
  if (command) {
    return notice(async () => {
      if (!await repo.findActiveLink(sender)) return instructions();
      instructed.delete(chatId);
      return config.mode === 'production' ? PRODUCTION_START : BENCH_START;
    });
  }
  if (!await repo.findActiveLink(sender)) return notice(instructions);
  instructed.delete(chatId);

  const engine = engineDeps(client, chatId, deps);
  if (ACQUIRED_KINDS.has(inbound.kind)) {
    const acquired = await acquireInbound(inbound, engine);
    return {
      outcome: acquired.outcome === 'handled' ? 'done' : 'retry',
      job: acquired.eventId ? { eventId: acquired.eventId, chatId, message: inbound } : null,
    };
  }
  return { outcome: (await handleInbound(inbound, engine)) === 'handled' ? 'done' : 'retry', job: null };
}

const RETRY_DELAY_MS = 2_000;
const MAX_INLINE_WAIT_MS = 10_000;

/** Gli esiti corrispondono alle parti Telegram, non alle righe del documento.
 * L'eventuale avviso iniziale precede la risposta persistita e non va mai ripetuto. */
export function telegramRetryPlan(reply: OutMessage[], attempts: TelegramAttempt[], now: Date): repo.TelegramDelivery | null {
  const count = reply.flatMap(telegramParts).length;
  if (!count || attempts.length < count) return null;
  const pending: number[] = [];
  let delay = RETRY_DELAY_MS;
  for (const [index, problem] of attempts.slice(-count).entries()) {
    if (!problem) continue;
    // Un messaggio respinto (es. bot bloccato) non si corregge riprovando.
    if (problem.kind === 'rejected') return { pending: [] };
    pending.push(index);
    if (problem.kind === 'rate_limit') delay = Math.max(delay, (problem.retryAfterSeconds ?? 30) * 1000);
  }
  return pending.length ? { pending, retryAt: new Date(now.getTime() + delay).toISOString() } : null;
}

async function resendMedia(job: TelegramJob, event: repo.EventRow, engine: EngineDeps) {
  const delivery = (event.transcript as { acquired?: repo.Acquisition } | null)?.acquired?.delivery;
  return resendAcquired(job.message, event, engine, delivery
    ? reply => reply.flatMap(telegramParts).filter((_, i) => delivery.pending.includes(i))
    : undefined);
}

async function processMedia(job: TelegramJob, engine: ReturnType<typeof engineDeps>) {
  const result = await processAcquired(job.message, job.eventId, engine);
  if (result !== 'undelivered') return;
  const event = await repo.getEvent(job.eventId);
  if (!event || event.wamid !== job.message.wamid || event.status !== 'done' || event.reply_sent || !Array.isArray(event.reply)) return;
  const plan = telegramRetryPlan(event.reply as OutMessage[], engine.attempts, engine.now());
  if (!plan) return;
  const saved = await repo.planTelegramResend(event, plan);
  if (!saved || !plan.retryAt) return;
  const delay = Date.parse(plan.retryAt) - engine.now().getTime();
  // Le attese lunghe o un riavvio passano al controllo periodico. La presa è la stessa per i due percorsi.
  if (delay > MAX_INLINE_WAIT_MS) return;
  if (delay > 0) await wait(delay + 1);
  await resendMedia(job, saved, engine);
}

/** Dopo la risposta HTTP: lettura del media acquisito. Un errore lascia l'evento al recupero (presa in carico scaduta). */
export async function runTelegramJob(config: TelegramBenchConfig, job: TelegramJob, deps: BenchDeps = {}): Promise<void> {
  try {
    const client = deps.client ?? createTelegramClient(config.token, config.apiUrl);
    await processMedia(job, engineDeps(client, job.chatId, deps));
  } catch (error) {
    // Mai il contenuto del messaggio nei log ordinari.
    console.error('[telegram] lettura dopo la risposta non conclusa: la riprende il recupero', { error: diagnosticKind(error) });
  }
}

/**
 * Compatibilità (collaudi, simulatore della chat): accettazione e lettura nella stessa chiamata. La route vera non la
 * usa: risponde dopo l'accettazione e legge dopo.
 */
export async function handleTelegramUpdate(config: TelegramBenchConfig, update: TelegramUpdate, deps: BenchDeps = {}): Promise<TelegramOutcome> {
  const accepted = await acceptTelegramUpdate(config, update, deps);
  if (accepted.job) {
    const client = deps.client ?? createTelegramClient(config.token, config.apiUrl);
    await processMedia(accepted.job, engineDeps(client, accepted.job.chatId, deps));
  }
  return accepted.outcome;
}

// ── Recupero: solo dal database ──────────────────────────────────────────────
/** Un media mai preso in carico dopo questo tempo dall'arrivo si riprende (il lavoro dopo la risposta non è partito). */
const RESUME_GRACE_MS = 15_000;
/** Oltre questo tempo dall'arrivo un media non concluso si chiude con un avviso: niente letture a ore di distanza. */
const GIVE_UP_MS = 30 * 60_000;
/** Solo senza esito persistito: il primo invio potrebbe essere ancora in corso, anche in più parti. */
const RESEND_SETTLE_MS = 90_000;
const SWEEP_WINDOW_MS = 2 * 60 * 60_000;

/** Il messaggio di un media acquisito, ricostruito dal solo evento (id della chat nel wamid `telegram:<chat>:<update>`). */
export function inboundFromEvent(event: repo.EventRow): TelegramJob | null {
  const chat = /^telegram:(\d{1,20}):\d+$/u.exec(event.wamid);
  if (!chat || (event.kind !== 'audio' && event.kind !== 'image' && event.kind !== 'document')) return null;
  const chatId = Number(chat[1]);
  if (!Number.isSafeInteger(chatId) || chatId <= 0) return null;
  const acquired = (event.transcript as { acquired?: repo.Acquisition } | null)?.acquired;
  return {
    eventId: event.id, chatId,
    message: {
      wamid: event.wamid, phone: null, userId: telegramSender(chatId), phoneNumberId: 'telegram', profileName: null,
      kind: event.kind, rawType: event.kind, text: null, buttonId: null,
      media: event.media_id
        ? { id: event.media_id, mime: event.media_mime, sha256: null, caption: acquired?.caption ?? null, filename: acquired?.filename ?? null }
        : null,
    },
  };
}

export interface SweepReport { resumed: number; expired: number; resent: number; failed: number }

/**
 * Un passaggio del recupero: media acquisiti fermi (mai presi o presa scaduta) si riprendono con la presa in carico;
 * quelli troppo vecchi si chiudono con un avviso; una risposta salvata e non partita si rimanda una volta. Ogni
 * consegna ripassa dal controllo del destinatario. Un evento che fallisce non blocca gli altri.
 */
export async function sweepTelegram(config: TelegramBenchConfig, deps: BenchDeps = {}): Promise<SweepReport> {
  const client = deps.client ?? createTelegramClient(config.token, config.apiUrl);
  const now = (deps.now ?? (() => new Date()))();
  const work = await repo.listAcquiredWork({
    now, graceMs: RESUME_GRACE_MS, leaseMs: ACQUIRED_LEASE_MS, giveUpMs: GIVE_UP_MS, settleMs: RESEND_SETTLE_MS, windowMs: SWEEP_WINDOW_MS,
  });
  const report: SweepReport = { resumed: 0, expired: 0, resent: 0, failed: 0 };
  const each = async (events: repo.EventRow[], run: (job: TelegramJob, event: repo.EventRow, engine: ReturnType<typeof engineDeps>) => Promise<boolean>, key: keyof SweepReport) => {
    for (const event of events) {
      const job = inboundFromEvent(event);
      if (!job) continue;
      try {
        if (await run(job, event, engineDeps(client, job.chatId, deps))) report[key] += 1;
      } catch (error) {
        report.failed += 1;
        console.error('[telegram] recupero: evento non ripreso', { error: diagnosticKind(error) });
      }
    }
  };
  await each(work.expired, (job, event, engine) => expireAcquired(job.message, event, engine), 'expired');
  await each(work.resume, async (job, _event, engine) => (await processMedia(job, engine), true), 'resumed');
  await each(work.resend, resendMedia, 'resent');
  if (report.resumed + report.expired + report.resent + report.failed > 0) console.info('[telegram] recupero', report);
  return report;
}

// Un passaggio alla volta per processo, e non più spesso di così (lo chiamano la route e l'avvio del server).
const SWEEP_EVERY_MS = 15_000;
let lastSweep = 0;
let sweeping: Promise<unknown> | null = null;
export async function sweepTelegramSoon(config: TelegramBenchConfig, deps: BenchDeps = {}): Promise<void> {
  const nowMs = Date.now();
  if (sweeping || nowMs - lastSweep < SWEEP_EVERY_MS) return;
  lastSweep = nowMs;
  sweeping = sweepTelegram(config, deps).catch((error) => {
    console.error('[telegram] recupero non riuscito', { error: diagnosticKind(error) });
  });
  try {
    await sweeping;
  } finally {
    sweeping = null;
  }
}

// ── Lavoro dopo la risposta, fuori da una richiesta ───────────────────────────
// La route usa `after()` di Next; fuori da una richiesta (collaudi che chiamano la route direttamente) lo stesso
// lavoro parte staccato e si traccia qui, così chi collauda può aspettarlo. Non è una coda: l'evento è nel database.
const background = new Set<Promise<unknown>>();
export function trackTelegramBackground(task: Promise<unknown>): void {
  background.add(task);
  const forget = () => { background.delete(task); };
  task.then(forget, forget);
}
export async function drainTelegramBackground(): Promise<void> {
  while (background.size > 0) await Promise.allSettled([...background]);
}
