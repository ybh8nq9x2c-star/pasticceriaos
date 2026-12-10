// =============================================================================
// modules/whatsapp/web-recovery.ts — recupero dei messaggi della chat del sito anche senza traffico.
//
// Un messaggio dell'agente nel sito è acquisito nel database prima di essere elaborato (`web.ts`). Se il server
// si riavvia a metà, nessuno lo riconsegna: lo riprende questo passaggio, all'avvio e poi a intervalli, leggendo
// solo il database (`sweepWeb`). Attivo dove il canale può agire come la persona (`SUPABASE_JWT_SECRET` e service
// role), mai durante `next build`.
// =============================================================================
import 'server-only';
import { isAdminClientConfigured } from '@/lib/supabase/admin';
import { isChannelSessionConfigured } from './session';
import { sweepWebSoon } from './web';

const FIRST_MS = 8_000;
const EVERY_MS = 60_000;
let started = false;

export function startWebRecovery(env: NodeJS.ProcessEnv = process.env): boolean {
  if (started || env.NEXT_PHASE === 'phase-production-build') return false;
  if (!isChannelSessionConfigured() || !isAdminClientConfigured()) return false;
  started = true;
  const tick = () => { void sweepWebSoon(); };
  setTimeout(tick, FIRST_MS).unref();
  setInterval(tick, EVERY_MS).unref();
  console.info('[web-agent] recupero dei messaggi acquisiti attivo');
  return true;
}
