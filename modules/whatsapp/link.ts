// =============================================================================
// modules/whatsapp/link.ts — collegamento del numero, avviato DAL SITO.
//
// Il titolare, con la sua sessione BakeryOs, genera un codice a 8 cifre che
// vale 10 minuti e lo scrive nella chat WhatsApp («COLLEGA 1234 5678»). Il DB
// conserva solo l'hash del codice; il numero viene legato al titolare quando il
// webhook firmato lo riceve (whatsapp_link_claim, solo service role).
// Avvio e revoca sono RPC con guardia «solo titolare» e vietate dal canale
// stesso (P0261): da WhatsApp non ci si può collegare né scollegare.
// =============================================================================
import 'server-only';
import { createHash, randomInt } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { mapSupabaseError } from '@/lib/errors';
import { createClient } from '@/lib/supabase/server';
import { requireSession } from '@/modules/identity/service';

export interface LinkStatus {
  status: 'none' | 'pending' | 'expired' | 'active';
  displayHint: string | null;
  verifiedAt: string | null;
  codeExpiresAt: string | null;
  lastSeenAt: string | null;
}

// Le RPC 088 non sono nei tipi generati: client non tipizzato, solo qui.
const rpcClient = async (): Promise<SupabaseClient> => (await createClient()) as unknown as SupabaseClient;

export const hashLinkCode = (code: string) => createHash('sha256').update(code.replace(/\D/gu, '')).digest('hex');

export async function getLinkStatus(): Promise<LinkStatus> {
  await requireSession();
  const supabase = await rpcClient();
  const { data, error } = await supabase.rpc('whatsapp_link_status');
  if (error) throw mapSupabaseError(error);
  const row = (data ?? {}) as Record<string, string | null>;
  return {
    status: (row.status as LinkStatus['status']) ?? 'none',
    displayHint: row.display_hint ?? null,
    verifiedAt: row.verified_at ?? null,
    codeExpiresAt: row.code_expires_at ?? null,
    lastSeenAt: row.last_seen_at ?? null,
  };
}

/** Genera il codice (mostrato una volta sola) e ne registra l'hash. */
export async function startLink(): Promise<{ code: string; expiresAt: string }> {
  await requireSession();
  const code = String(randomInt(0, 100_000_000)).padStart(8, '0');
  const supabase = await rpcClient();
  const { data, error } = await supabase.rpc('whatsapp_link_start', { p_code_hash: hashLinkCode(code) });
  if (error) throw mapSupabaseError(error);
  return { code, expiresAt: (data as { expires_at: string }).expires_at };
}

/** Scollega il numero e invalida le proposte ancora aperte (stessa transazione, lato DB). */
export async function revokeLink(): Promise<number> {
  await requireSession();
  const supabase = await rpcClient();
  const { data, error } = await supabase.rpc('whatsapp_link_revoke');
  if (error) throw mapSupabaseError(error);
  return Number(data ?? 0);
}
