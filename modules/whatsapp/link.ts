// =============================================================================
// modules/whatsapp/link.ts — collegamento del PROPRIO canale, avviato DAL SITO.
//
// Ogni persona della pasticceria (titolare, collaboratore, sola lettura), con la
// SUA sessione BakeryOs, genera un codice a 8 cifre che vale 10 minuti e lo
// scrive nella propria chat («COLLEGA 1234 5678»). Il DB conserva solo l'hash
// del codice; l'identità del canale viene legata a chi ha generato il codice
// quando il webhook autenticato lo riceve (channel_link_claim, solo service
// role, consumo atomico). Un collegamento aperto per persona e per canale (095):
// WhatsApp e Telegram (produzione, ADR 017, o banco di prova locale).
// Avvio e revoca sono vietati dal canale stesso (P0261): dalla chat non ci si
// collega né scollega, e nessuno collega il canale di un'altra persona.
// =============================================================================
import 'server-only';
import { createHash, randomInt } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { mapSupabaseError } from '@/lib/errors';
import { createClient } from '@/lib/supabase/server';
import { requireSession } from '@/modules/identity/service';

export type LinkChannel = 'whatsapp' | 'telegram';

export interface LinkStatus {
  status: 'none' | 'pending' | 'expired' | 'active';
  displayHint: string | null;
  verifiedAt: string | null;
  codeExpiresAt: string | null;
  lastSeenAt: string | null;
}

// Client non tipizzato solo qui: le RPC del canale non sono nei tipi storici (lib/database.types.ts).
const rpcClient = async (): Promise<SupabaseClient> => (await createClient()) as unknown as SupabaseClient;

export const hashLinkCode = (code: string) => createHash('sha256').update(code.replace(/\D/gu, '')).digest('hex');

export async function getLinkStatus(channel: LinkChannel = 'whatsapp'): Promise<LinkStatus> {
  await requireSession();
  const supabase = await rpcClient();
  const { data, error } = await supabase.rpc('channel_link_status', { p_channel: channel });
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

/** Genera il codice (mostrato una volta sola) e ne registra l'hash, per il canale indicato. */
export async function startLink(channel: LinkChannel = 'whatsapp'): Promise<{ code: string; expiresAt: string }> {
  await requireSession();
  const code = String(randomInt(0, 100_000_000)).padStart(8, '0');
  const supabase = await rpcClient();
  const { data, error } = await supabase.rpc('channel_link_start', { p_channel: channel, p_code_hash: hashLinkCode(code) });
  if (error) throw mapSupabaseError(error);
  return { code, expiresAt: (data as { expires_at: string }).expires_at };
}

/** Chiude il PROPRIO collegamento su quel canale e invalida le proposte ancora aperte (stessa transazione, lato DB). */
export async function revokeLink(channel: LinkChannel = 'whatsapp'): Promise<number> {
  await requireSession();
  const supabase = await rpcClient();
  const { data, error } = await supabase.rpc('channel_link_revoke', { p_channel: channel });
  if (error) throw mapSupabaseError(error);
  return Number(data ?? 0);
}
