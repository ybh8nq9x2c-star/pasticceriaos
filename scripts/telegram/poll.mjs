#!/usr/bin/env node
// =============================================================================
// scripts/telegram/poll.mjs — ponte fra Telegram e l'app LOCALE del banco di prova.
//
// L'app gira su questa macchina e non è raggiungibile da Internet: invece di un
// webhook pubblico, questo processo chiede a Telegram gli aggiornamenti del bot
// (getUpdates) e li consegna alla route locale /api/webhooks/telegram con il
// segreto del webhook, esattamente come farebbe Telegram. Non interpreta nulla e
// non scrive mai il contenuto dei messaggi nei log.
//
//   node scripts/telegram/poll.mjs run    → consegna gli aggiornamenti all'app
//
// Consegna gli aggiornamenti di QUALSIASI chat: chi può operare lo decide l'app,
// dal collegamento verificato del mittente (codice generato dalla sua sessione
// del sito). Qui non c'è nessun elenco di chat ammesse e nessun abbinamento.
//
// Variabili: TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET e TELEGRAM_BENCH_TARGET
// (URL locale della route).
// Se il bot ha un webhook attivo altrove (es. un altro ambiente) si ferma e lo
// dice: non lo rimuove, perché potrebbe servire a quell'ambiente.
// =============================================================================
const mode = process.argv[2];
const token = (process.env.TELEGRAM_BOT_TOKEN ?? '').trim();
const api = (process.env.TELEGRAM_API_URL ?? 'https://api.telegram.org').replace(/\/+$/u, '');
const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);
const die = (message) => { console.error(`✗ ${message}`); process.exit(1); };

if (!/^\d+:[A-Za-z0-9_-]+$/u.test(token)) die('TELEGRAM_BOT_TOKEN mancante o non valido.');
if (mode !== 'run') die('uso: poll.mjs run');

async function call(method, payload, timeoutMs = 15_000) {
  const response = await fetch(`${api}/bot${token}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload ?? {}), signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await response.json().catch(() => null);
  if (!body?.ok) throw new Error(`${method}: ${body?.description ?? `HTTP ${response.status}`}`);
  return body.result;
}

async function ensurePolling() {
  const me = await call('getMe');
  const hook = await call('getWebhookInfo');
  if (hook.url) {
    let host = 'un altro indirizzo';
    try { host = new URL(hook.url).host; } catch { /* resta generico */ }
    die(`il bot @${me.username} ha un webhook attivo verso ${host}. Il banco di prova locale usa getUpdates e non lo tocca: usa un bot dedicato al collaudo (BotFather → /newbot) oppure rimuovi tu quel webhook.`);
  }
  return me;
}

/** Scarta gli aggiornamenti arrivati prima dell'avvio: si lavora solo su ciò che scrivi da adesso. */
async function skipBacklog() {
  const [last] = await call('getUpdates', { offset: -1, limit: 1, timeout: 0 });
  return last ? last.update_id + 1 : undefined;
}

async function* updates(offset) {
  let next = offset;
  for (;;) {
    let batch;
    try {
      batch = await call('getUpdates', { offset: next, timeout: 25, allowed_updates: ['message', 'callback_query'] }, 40_000);
    } catch (error) {
      log(`Telegram non risponde (${error instanceof Error ? error.message.slice(0, 80) : 'errore'}): riprovo tra 3 secondi`);
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      continue;
    }
    for (const update of batch) {
      next = update.update_id + 1;
      yield update;
    }
  }
}

const kindOf = (update) => update.callback_query ? 'pulsante'
  : update.message?.voice ? 'vocale' : update.message?.photo ? 'foto' : update.message?.document ? 'documento' : update.message?.text ? 'testo' : 'altro';

async function run() {
  const secret = (process.env.TELEGRAM_WEBHOOK_SECRET ?? '').trim();
  const target = (process.env.TELEGRAM_BENCH_TARGET ?? '').trim();
  if (!secret) die('TELEGRAM_WEBHOOK_SECRET mancante.');
  let host = '';
  try { host = new URL(target).hostname; } catch { /* sotto */ }
  if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(host)) die('TELEGRAM_BENCH_TARGET deve essere un indirizzo di questa macchina.');
  const me = await ensurePolling();
  log(`in ascolto per @${me.username} → ${target}`);
  for await (const update of updates(await skipBacklog())) {
    let status = 0;
    for (let attempt = 1; attempt <= 3 && status !== 200; attempt++) {
      try {
        const response = await fetch(target, {
          method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret },
          body: JSON.stringify(update), signal: AbortSignal.timeout(90_000),
        });
        status = response.status;
        await response.body?.cancel().catch(() => undefined);
      } catch {
        status = 0;
      }
      if (status !== 200) await new Promise((resolve) => setTimeout(resolve, 1_500 * attempt));
    }
    // Solo il tipo e l'esito: mai il testo, mai la chat.
    log(`${kindOf(update)} → ${status === 200 ? 'consegnato' : `NON consegnato (${status || 'app non raggiungibile'})`}`);
  }
}

run().catch((error) => die(error instanceof Error ? error.message : 'errore'));
