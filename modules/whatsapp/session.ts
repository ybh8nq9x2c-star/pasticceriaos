// =============================================================================
// modules/whatsapp/session.ts — il canale agisce COME la persona collegata (ADR 015:
// titolare, laboratorio, banco… ognuno con la propria identità e il proprio ruolo).
//
// Il webhook non ha cookie di sessione. Invece di aprire un secondo percorso di
// scrittura con il service role, il server firma un JWT di breve durata per
// l'utente collegato (ruolo `authenticated`, claim `bakeryos_channel`) e lo usa
// per un client Supabase che i servizi di dominio ricevono al posto di quello
// dei cookie (lib/supabase/channel-context.ts). Così:
//   • RLS, RPC, assert_org_writer e current_organization_id() valgono identici;
//   • il DB vede il claim e applica i divieti del canale (088: P0260/P0261)
//     anche ai percorsi indiretti;
//   • l'organizzazione attiva è quella dell'utente, mai un valore del messaggio.
// =============================================================================
import 'server-only';
import { createHmac } from 'node:crypto';
import { createClient as createSupabaseClient, type SupabaseClient } from '@supabase/supabase-js';
import { AuthError } from '@/lib/errors';
import { runWithChannelClient } from '@/lib/supabase/channel-context';
import type { LinkChannel } from './repository';

const TTL_SECONDS = 600;

const b64url = (input: Buffer | string) => Buffer.from(input).toString('base64url');

export function isChannelSessionConfigured(): boolean {
  return Boolean(process.env.SUPABASE_JWT_SECRET && process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
}

/** JWT HS256 firmato col segreto del progetto: vale solo lato server, 10 minuti. */
export function mintChannelJwt(userId: string, now: Date = new Date(), surface: LinkChannel = 'whatsapp'): string {
  const secret = process.env.SUPABASE_JWT_SECRET;
  if (!secret) throw new AuthError('Canale WhatsApp non configurato (SUPABASE_JWT_SECRET).');
  const iat = Math.floor(now.getTime() / 1000);
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64url(JSON.stringify({
    aud: 'authenticated', role: 'authenticated', sub: userId,
    // Il claim storico attiva le protezioni della 088 per tutti gli agenti.
    // La superficie distinta viene soltanto dal collegamento verificato.
    iat, exp: iat + TTL_SECONDS, bakeryos_channel: 'whatsapp', bakeryos_surface: surface,
  }));
  const signature = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}

export interface ChannelIdentity {
  userId: string;
  email: string | null;
  surface?: LinkChannel;
}

function ownerClient(identity: ChannelIdentity): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) throw new AuthError('Supabase non configurato.');
  const token = mintChannelJwt(identity.userId, new Date(), identity.surface);
  const client = createSupabaseClient(url, anon, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  // I servizi chiedono «chi sono» con auth.getUser(): risponde l'identità già
  // verificata dal collegamento, senza una chiamata a GoTrue.
  const user = { id: identity.userId, email: identity.email ?? undefined, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '' };
  (client.auth as unknown as { getUser: () => Promise<unknown> }).getUser = async () => ({ data: { user }, error: null });
  return client;
}

/**
 * Esegue `fn` con i servizi di dominio che operano come la persona collegata: il JWT porta il SUO
 * utente, quindi RLS, `assert_org_writer` e i ruoli valgono per lei, mai per il titolare.
 */
export function runAsMember<T>(identity: ChannelIdentity, fn: () => Promise<T>): Promise<T> {
  return runWithChannelClient({ client: ownerClient(identity), channel: 'whatsapp', surface: identity.surface ?? 'whatsapp' }, fn);
}
/** Nome storico (il canale era riservato al titolare): stesso comportamento. */
export const runAsOwner = runAsMember;
