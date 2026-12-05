// =============================================================================
// lib/supabase/speculative-identity.ts
// Identità speculativa (navigazione rapida, un giro di rete in meno per richiesta).
//
// Prima: verifica dell'utente col server Auth, POI le letture che dipendono dal suo id
// (appartenenza, tipo di account): due giri in sequenza nel middleware e due nella pagina.
// Ora: l'id viene letto dal token della sessione già presente (nessuna rete), la verifica
// col server Auth e le letture partono INSIEME, e il risultato delle letture vale SOLO se
// la verifica riesce per lo stesso id. La decisione non cambia:
//   - verifica fallita (sessione revocata, utente rimosso, token non valido) → nessun utente,
//     il risultato speculativo viene scartato senza log né effetti;
//   - token assente, malformato o vicino alla scadenza → percorso sequenziale di prima;
//   - le letture usano lo STESSO client e lo stesso token (RLS su auth.uid() del token):
//     nessuna cache, nessun header fidato, nessun secondo lettore dei cookie (che potrebbe
//     tentare un secondo refresh dello stesso refresh token).
// `getSession()` esegue lo stesso refresh che `getUser()` senza argomenti eseguiva prima
// (stesso `__loadSession`, stessa soglia), poi `getUser(token)` verifica senza lock: così le
// letture sullo stesso client non restano in coda dietro alla verifica.
// =============================================================================
import type { User } from '@supabase/supabase-js';

/** Margine sotto il quale non si specula: il token deve restare valido per tutta la richiesta. */
export const SPECULATION_MIN_TTL_S = 120;

type SessionLike = { access_token?: string | null } | null | undefined;

/** `sub` del token di accesso se ben formato e lontano dalla scadenza; altrimenti null. Solo un indizio:
 *  il valore conta soltanto dopo che il server Auth ha confermato lo stesso id. */
export function speculativeSubject(session: SessionLike, nowMs: number = Date.now()): { sub: string; token: string } | null {
  const token = session?.access_token;
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  let payload: unknown;
  try {
    // atob: disponibile sia nel runtime edge del middleware sia in Node.
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    payload = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object') return null;
  const { sub, exp } = payload as { sub?: unknown; exp?: unknown };
  if (typeof sub !== 'string' || sub.length === 0) return null;
  if (typeof exp !== 'number' || exp * 1000 - nowMs < SPECULATION_MIN_TTL_S * 1000) return null;
  return { sub, token };
}

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** Client minimo: quello di `@supabase/ssr` o il client del canale (che risponde solo a `getUser`). */
export interface IdentityClient {
  auth: {
    getSession?: () => Promise<{ data: { session: SessionLike }; error: unknown }>;
    getUser: (jwt?: string) => Promise<{ data: { user: User | null }; error: unknown }>;
  };
}

export interface VerifiedIdentity<T> {
  user: User | null;
  error: unknown;
  /** Presente solo se la verifica è riuscita per lo stesso id letto dal token. */
  speculative: Settled<T> | null;
}

/**
 * Verifica l'utente col server Auth e, se possibile, esegue `read(sub)` in parallelo.
 * `read` deve essere una lettura pura (nessuna scrittura, nessun log decisivo): per una sessione
 * revocata con token non ancora scaduto viene eseguita e poi scartata.
 */
export async function verifyUserWithSpeculation<T>(
  supabase: IdentityClient,
  read: (userId: string) => Promise<T>,
  nowMs: number = Date.now(),
): Promise<VerifiedIdentity<T>> {
  if (typeof supabase.auth.getSession !== 'function') {
    const { data: { user }, error } = await supabase.auth.getUser();
    return { user, error, speculative: null };
  }
  const { data: { session }, error: sessionError } = await supabase.auth.getSession();
  // Refresh fallito: stesso esito che `getUser()` dava prima (nessun utente), senza un secondo tentativo.
  if (sessionError) return { user: null, error: sessionError, speculative: null };
  const subject = speculativeSubject(session, nowMs);
  if (!subject) {
    const { data: { user }, error } = await supabase.auth.getUser();
    return { user, error, speculative: null };
  }
  const pending: Promise<Settled<T>> = read(subject.sub).then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  const [{ data: { user }, error }, settled] = await Promise.all([supabase.auth.getUser(subject.token), pending]);
  if (error || !user) return { user: null, error: error ?? null, speculative: null };
  return { user, error: null, speculative: user.id === subject.sub ? settled : null };
}
