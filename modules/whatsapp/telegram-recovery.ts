// =============================================================================
// modules/whatsapp/telegram-recovery.ts — recupero dei media Telegram acquisiti
// anche senza traffico (ADR 017).
//
// La route ne fa partire un passaggio dopo ogni aggiornamento; questo lo fa partire
// all'avvio del server e poi a intervalli, così un riavvio (deploy, crash) non lascia
// una foto acquisita in attesa del prossimo messaggio di qualcuno. Il recupero legge
// solo il database (`sweepTelegram`). Attivo SOLO con Telegram in produzione, mai
// durante `next build`, mai nel banco di prova né nei collaudi.
// =============================================================================
import 'server-only';
import { readTelegramChannel } from './telegram';
import { sweepTelegramSoon } from './telegram-updates';

const FIRST_MS = 5_000;
const EVERY_MS = 60_000;
let started = false;

export function startTelegramRecovery(env: NodeJS.ProcessEnv = process.env): boolean {
  if (started || env.NEXT_PHASE === 'phase-production-build') return false;
  const channel = readTelegramChannel(env);
  if (channel.state !== 'production') return false;
  started = true;
  const config = channel.config;
  const tick = () => { void sweepTelegramSoon(config); };
  setTimeout(tick, FIRST_MS).unref();
  setInterval(tick, EVERY_MS).unref();
  console.info('[telegram] recupero dei media acquisiti attivo');
  return true;
}
