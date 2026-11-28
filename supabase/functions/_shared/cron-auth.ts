// =============================================================================
// supabase/functions/_shared/cron-auth.ts — P7 (Chiusura P0): autorizzazione dei
// job notturni, FAIL-CLOSED. Puro (niente API Deno): testato con vitest
// (lib/__tests__/cron-auth.test.ts) e importato dalle Edge Function.
//
// Prima: se CRON_SECRET non era configurato l'handler non controllava nulla e il
// solo JWT del gateway (anche l'anon key, pubblica) innescava scritture su TUTTE
// le organizzazioni. Ora un segreto mancante o corto è un errore di
// configurazione (500, nessun effetto) e il confronto è a tempo costante.
// =============================================================================

export type CronAuth = 'ok' | 'misconfigured' | 'unauthorized';

/** Lunghezza minima del segreto: sotto, è come non averlo. */
export const CRON_SECRET_MIN_LENGTH = 32;

function timingSafeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  const n = Math.max(ea.length, eb.length);
  for (let i = 0; i < n; i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

export function checkCronSecret(configured: string | undefined | null, provided: string | null): CronAuth {
  if (!configured || configured.length < CRON_SECRET_MIN_LENGTH) return 'misconfigured';
  if (!provided) return 'unauthorized';
  return timingSafeEqual(configured, provided) ? 'ok' : 'unauthorized';
}

/** Chiave di deduplica giornaliera delle notifiche scadenze (insert-first, migration 079). */
export function expiryDedupKey(dayIso: string): string {
  return `expiry-alerts:${dayIso}`;
}
