// =============================================================================
// modules/whatsapp/repository.ts — SOLO accesso alle tabelle del canale (088).
//
// Le tabelle whatsapp_* non sono leggibili né scrivibili dai client: ci arriva
// soltanto il service role, da qui. Nessuna regola di dominio in questo file e
// nessuna tabella di dominio: le operazioni del gestionale passano dai servizi
// dei moduli, eseguiti come la PERSONA collegata (session.ts). Il service role
// qui serve solo a riconoscere il mittente e a tenere eventi e proposte.
// =============================================================================
import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/admin';
import { mapSupabaseError } from '@/lib/errors';

// Le tabelle 088 non sono nei tipi generati (lib/database.types.ts si rigenera
// dal DB, non si edita a mano): qui il client è volutamente non tipizzato.
const db = (): SupabaseClient => createAdminClient() as unknown as SupabaseClient;

/** Canale del collegamento (095): WhatsApp è il prodotto, Telegram il banco di prova locale. */
export type LinkChannel = 'whatsapp' | 'telegram';

export interface LinkRow {
  id: string;
  organization_id: string;
  user_id: string;
  channel: LinkChannel;
  status: 'pending' | 'active' | 'revoked';
  revoked_reason: 'self' | 'owner' | 'member_removed' | 'expired_code' | 'replaced' | null;
  wa_user_id: string | null;
  wa_phone: string | null;
  phone_number_id: string | null;
  display_hint: string | null;
}

export interface EventRow {
  id: string;
  wamid: string;
  link_id: string | null;
  organization_id: string | null;
  kind: string;
  status: 'received' | 'done' | 'failed';
  media_id: string | null;
  media_mime: string | null;
  media_sha256: string | null;
  transcript: Record<string, unknown> | null;
  transcript_status: string | null;
  reply: unknown[] | null;
  reply_sent: boolean;
  created_at: string;
}

export type ProposalStatus = 'open' | 'applying' | 'applied' | 'failed' | 'cancelled' | 'expired' | 'superseded' | 'revoked';
export interface ProposalRow {
  id: string;
  organization_id: string;
  link_id: string;
  user_id: string;
  kind: 'write' | 'choice' | 'question';
  action_id: string;
  payload: Record<string, unknown>;
  summary: string;
  pending: Record<string, unknown> | null;
  fingerprint: string | null;
  source_event_id: string | null;
  revision: number;
  status: ProposalStatus;
  request_key: string;
  receipt: { lines: string[] } | null;
  error: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

// ── Collegamenti ─────────────────────────────────────────────────────────────
export async function findActiveLink(sender: { channel?: LinkChannel; waUserId: string | null; waPhone: string | null }): Promise<LinkRow | null> {
  const channel = sender.channel ?? 'whatsapp';
  // Prima l'identificativo business-scoped (sempre presente), poi il numero. Sempre dentro il canale del mittente.
  for (const [column, value] of [['wa_user_id', sender.waUserId], ['wa_phone', sender.waPhone]] as const) {
    if (!value) continue;
    const { data, error } = await db().from('whatsapp_links').select('*').eq('status', 'active').eq('channel', channel).eq(column, value).maybeSingle();
    if (error) throw mapSupabaseError(error);
    if (data) return data as LinkRow;
  }
  return null;
}

/** L'ultimo collegamento CHIUSO di questa identità: serve solo a dire al mittente perché non vale più. */
export async function findLastRevokedLink(sender: { channel?: LinkChannel; waUserId: string | null; waPhone: string | null }): Promise<LinkRow | null> {
  const channel = sender.channel ?? 'whatsapp';
  for (const [column, value] of [['wa_user_id', sender.waUserId], ['wa_phone', sender.waPhone]] as const) {
    if (!value) continue;
    const { data, error } = await db().from('whatsapp_links').select('*').eq('status', 'revoked').eq('channel', channel).eq(column, value)
      .order('revoked_at', { ascending: false }).limit(1).maybeSingle();
    if (error) throw mapSupabaseError(error);
    if (data) return data as LinkRow;
  }
  return null;
}

export async function getLink(id: string): Promise<LinkRow | null> {
  const { data, error } = await db().from('whatsapp_links').select('*').eq('id', id).maybeSingle();
  if (error) throw mapSupabaseError(error);
  return (data as LinkRow | null) ?? null;
}

/** Completa le identità mancanti (il numero può arrivare dopo il BSUID e viceversa). */
export async function touchLink(id: string, patch: { waUserId?: string | null; waPhone?: string | null }): Promise<void> {
  const update: Record<string, unknown> = { last_seen_at: new Date().toISOString() };
  if (patch.waUserId) update.wa_user_id = patch.waUserId;
  if (patch.waPhone) update.wa_phone = patch.waPhone;
  const { error } = await db().from('whatsapp_links').update(update).eq('id', id).eq('status', 'active');
  // Un'identità già usata da un altro collegamento attivo non blocca il messaggio.
  if (error && error.code !== '23505') throw mapSupabaseError(error);
}

export async function claimLink(args: {
  channel?: LinkChannel; codeHash: string; waUserId: string | null; waPhone: string | null; phoneNumberId: string; displayHint: string | null;
}): Promise<{ outcome: string; link_id?: string }> {
  const { data, error } = await db().rpc('channel_link_claim', {
    p_channel: args.channel ?? 'whatsapp', p_code_hash: args.codeHash, p_wa_user_id: args.waUserId, p_wa_phone: args.waPhone,
    p_phone_number_id: args.phoneNumberId, p_display_hint: args.displayHint,
  });
  if (error) throw mapSupabaseError(error);
  return data as { outcome: string; link_id?: string };
}

/** Ruolo CORRENTE dell'utente collegato nella sua organizzazione (ricontrollato a ogni messaggio). */
export async function getMemberRole(userId: string, organizationId: string): Promise<{ role: string; email: string | null } | null> {
  const { data, error } = await db().from('org_members').select('role').eq('user_id', userId).eq('organization_id', organizationId).maybeSingle();
  if (error) throw mapSupabaseError(error);
  if (!data) return null;
  const { data: user } = await db().auth.admin.getUserById(userId);
  return { role: (data as { role: string }).role, email: user?.user?.email ?? null };
}

/** Solo il ruolo, senza passare da GoTrue: il controllo prima di OGNI consegna deve costare una query. */
export async function getMembershipRole(userId: string, organizationId: string): Promise<string | null> {
  const { data, error } = await db().from('org_members').select('role').eq('user_id', userId).eq('organization_id', organizationId).maybeSingle();
  if (error) throw mapSupabaseError(error);
  return data ? (data as { role: string }).role : null;
}

// ── Eventi (deduplica prima di qualsiasi inferenza) ──────────────────────────
export async function insertEvent(row: {
  wamid: string; linkId: string | null; organizationId: string | null; kind: string; mediaId?: string | null; mediaMime?: string | null;
}): Promise<{ event: EventRow; duplicate: boolean }> {
  const { data, error } = await db().from('whatsapp_events').insert({
    wamid: row.wamid, link_id: row.linkId, organization_id: row.organizationId, kind: row.kind,
    media_id: row.mediaId ?? null, media_mime: row.mediaMime ?? null,
  }).select('*').single();
  if (!error) return { event: data as EventRow, duplicate: false };
  if (error.code !== '23505') throw mapSupabaseError(error);
  const existing = await db().from('whatsapp_events').select('*').eq('wamid', row.wamid).single();
  if (existing.error) throw mapSupabaseError(existing.error);
  return { event: existing.data as EventRow, duplicate: true };
}

export async function getEvent(id: string): Promise<EventRow | null> {
  const { data, error } = await db().from('whatsapp_events').select('*').eq('id', id).maybeSingle();
  if (error) throw mapSupabaseError(error);
  return (data as EventRow | null) ?? null;
}

export async function patchEvent(id: string, patch: Partial<{
  status: EventRow['status']; transcript: unknown; transcript_status: string; reply: unknown; reply_sent: boolean; media_sha256: string;
}>): Promise<void> {
  const update: Record<string, unknown> = { ...patch };
  if (patch.status && patch.status !== 'received') update.processed_at = new Date().toISOString();
  const { error } = await db().from('whatsapp_events').update(update).eq('id', id);
  if (error) throw mapSupabaseError(error);
}

/** Foto o PDF dello stesso collegamento arrivato da poco e ancora in lettura. */
export async function findMediaBeingRead(linkId: string, sinceIso: string): Promise<EventRow | null> {
  const { data, error } = await db().from('whatsapp_events').select('*')
    .eq('link_id', linkId).in('kind', ['image', 'document']).eq('status', 'received').gte('created_at', sinceIso)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (error) throw mapSupabaseError(error);
  return (data as EventRow | null) ?? null;
}

/** Foto o PDF già letti dello stesso collegamento, dal più recente: «è arrivato tutto come da DDT» riusa la lettura, senza rimandare la foto. */
export async function listReadMedia(linkId: string, sinceIso: string, limit = 5): Promise<EventRow[]> {
  const { data, error } = await db().from('whatsapp_events').select('*')
    .eq('link_id', linkId).in('kind', ['image', 'document']).in('transcript_status', ['leggibile', 'parziale']).gte('created_at', sinceIso)
    .order('created_at', { ascending: false }).limit(limit);
  if (error) throw mapSupabaseError(error);
  return (data as EventRow[] | null) ?? [];
}

/** Ultimo messaggio di testo scritto dallo stesso collegamento DOPO un certo istante. */
export async function latestTextAfter(linkId: string, afterIso: string): Promise<EventRow | null> {
  const { data, error } = await db().from('whatsapp_events').select('*')
    .eq('link_id', linkId).eq('kind', 'text').gt('created_at', afterIso)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (error) throw mapSupabaseError(error);
  return (data as EventRow | null) ?? null;
}

/** Stessa foto o stesso vocale già letto per questo collegamento: la lettura si riusa. */
export async function findTranscriptBySha(linkId: string, sha256: string): Promise<EventRow | null> {
  const { data, error } = await db().from('whatsapp_events').select('*')
    .eq('link_id', linkId).eq('media_sha256', sha256).in('transcript_status', ['leggibile', 'parziale'])
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (error) throw mapSupabaseError(error);
  return (data as EventRow | null) ?? null;
}

export async function countRecentEvents(linkId: string, sinceIso: string): Promise<number> {
  const { count, error } = await db().from('whatsapp_events').select('id', { count: 'exact', head: true }).eq('link_id', linkId).gte('created_at', sinceIso);
  if (error) throw mapSupabaseError(error);
  return count ?? 0;
}

// ── Chiamate AI: contatori, mai contenuti ────────────────────────────────────
export async function insertAiCall(row: {
  eventId: string | null; organizationId: string | null; mode: 'audio' | 'immagine'; model: string; outcome: string;
  inputTokens: number | null; outputTokens: number | null; latencyMs: number; cost: number | null;
}): Promise<void> {
  const { error } = await db().from('whatsapp_ai_calls').insert({
    event_id: row.eventId, organization_id: row.organizationId, mode: row.mode, model: row.model, outcome: row.outcome,
    input_tokens: row.inputTokens, output_tokens: row.outputTokens, latency_ms: row.latencyMs, cost: row.cost,
  });
  if (error) throw mapSupabaseError(error);
}

// ── Proposte ─────────────────────────────────────────────────────────────────
export async function insertProposal(row: {
  organizationId: string; linkId: string; userId: string; kind: ProposalRow['kind']; actionId: string;
  payload: unknown; summary: string; pending?: unknown; fingerprint?: string | null; sourceEventId?: string | null;
  revision?: number; expiresAt: string; requestKey?: string;
}): Promise<ProposalRow> {
  const { data, error } = await db().from('whatsapp_proposals').insert({
    organization_id: row.organizationId, link_id: row.linkId, user_id: row.userId, kind: row.kind, action_id: row.actionId,
    payload: row.payload, summary: row.summary, pending: row.pending ?? null, fingerprint: row.fingerprint ?? null,
    source_event_id: row.sourceEventId ?? null, revision: row.revision ?? 1, expires_at: row.expiresAt,
    ...(row.requestKey ? { request_key: row.requestKey } : {}),
  }).select('*').single();
  if (error) throw mapSupabaseError(error);
  return data as ProposalRow;
}

export async function getProposal(id: string): Promise<ProposalRow | null> {
  const { data, error } = await db().from('whatsapp_proposals').select('*').eq('id', id).maybeSingle();
  if (error) throw mapSupabaseError(error);
  return (data as ProposalRow | null) ?? null;
}

/** Proposte rimaste «in applicazione»: la scrittura è partita, la ricevuta non è stata salvata. */
export async function listApplyingProposals(linkId: string): Promise<ProposalRow[]> {
  const { data, error } = await db().from('whatsapp_proposals').select('*')
    .eq('link_id', linkId).eq('status', 'applying').order('created_at', { ascending: true }).limit(5);
  if (error) throw mapSupabaseError(error);
  return (data ?? []) as ProposalRow[];
}

/** Scritture in attesa di conferma (o con conferma rimasta a metà) aperte in chat da questa persona: le mostra il sito. */
export async function listMemberProposals(userId: string, organizationId: string): Promise<ProposalRow[]> {
  const { data, error } = await db().from('whatsapp_proposals').select('*')
    .eq('user_id', userId).eq('organization_id', organizationId).eq('kind', 'write').is('pending', null)
    .or(`status.eq.applying,and(status.eq.open,expires_at.gt.${new Date().toISOString()})`)
    .order('created_at', { ascending: false }).limit(10);
  if (error) throw mapSupabaseError(error);
  return (data ?? []) as ProposalRow[];
}

export async function listOpenProposals(linkId: string): Promise<ProposalRow[]> {
  const { data, error } = await db().from('whatsapp_proposals').select('*')
    .eq('link_id', linkId).eq('status', 'open').gt('expires_at', new Date().toISOString())
    .order('created_at', { ascending: false }).limit(10);
  if (error) throw mapSupabaseError(error);
  return (data ?? []) as ProposalRow[];
}

/**
 * Passaggio di stato CONDIZIONATO: riesce solo se la proposta è ancora nello
 * stato e nella revisione attesi. È il punto che rende innocuo il doppio tap.
 */
export async function transitionProposal(
  id: string,
  from: { status: ProposalStatus; revision: number; notExpired?: boolean },
  to: Partial<{ status: ProposalStatus; revision: number; payload: unknown; summary: string; pending: unknown; fingerprint: string | null; receipt: unknown; error: string | null; applied_at: string; expires_at: string }>,
): Promise<ProposalRow | null> {
  let query = db().from('whatsapp_proposals').update({ ...to, updated_at: new Date().toISOString() })
    .eq('id', id).eq('status', from.status).eq('revision', from.revision);
  if (from.notExpired) query = query.gt('expires_at', new Date().toISOString());
  const { data, error } = await query.select('*').maybeSingle();
  if (error) throw mapSupabaseError(error);
  return (data as ProposalRow | null) ?? null;
}

/** Chi non è più autorizzato non lascia proposte confermabili: i pulsanti già mostrati smettono di valere. */
export async function revokeOpenProposals(linkId: string): Promise<void> {
  const { error } = await db().from('whatsapp_proposals').update({ status: 'revoked', updated_at: new Date().toISOString() })
    .eq('link_id', linkId).eq('status', 'open');
  if (error) throw mapSupabaseError(error);
}

export async function expireProposals(linkId: string): Promise<void> {
  const { error } = await db().from('whatsapp_proposals').update({ status: 'expired', updated_at: new Date().toISOString() })
    .eq('link_id', linkId).eq('status', 'open').lte('expires_at', new Date().toISOString());
  if (error) throw mapSupabaseError(error);
}
