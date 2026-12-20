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
import { noteProposal, publishObservation } from './learning';
import type { Receipt } from './contract';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/admin';
import { BusinessRuleError, DatabaseError, mapSupabaseError } from '@/lib/errors';

// Le tabelle 088 non sono nei tipi generati (lib/database.types.ts si rigenera
// dal DB, non si edita a mano): qui il client è volutamente non tipizzato.
const db = (): SupabaseClient => createAdminClient() as unknown as SupabaseClient;

/**
 * Canale del collegamento (095): WhatsApp e Telegram si collegano con un codice; `web` (101) è la chat dell'agente
 * nel sito, aperta dal server con la sessione della persona (`ensureWebLink`), senza codice né numero.
 */
export type LinkChannel = 'whatsapp' | 'telegram' | 'web';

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
  /**
   * Fine elaborazione (`done` / `failed`). Per un evento ACQUISITO e ancora `received` (Telegram, media: vedi
   * `claimEvent`) è l'istante della presa in carico: chi lo elabora lo tiene per `leaseMs`, poi può riprenderlo
   * un altro. Per testo e pulsanti Telegram conclusi con risposta da inviare, data anche l'ultimo tentativo
   * di consegna. Un esito negativo esplicito libera subito la presa (null).
   */
  processed_at?: string | null;
}

/** Piano del reinvio Telegram, conservato in `transcript.acquired.delivery`. */
export interface TelegramDelivery {
  /** ISO UTC. Assente per un rifiuto definitivo, da non ritentare. */
  retryAt?: string;
  /** Posizioni delle sole parti senza conferma, escluso l'avviso iniziale. */
  pending: number[];
}

/**
 * Ciò che serve a rielaborare un media acquisito senza Telegram, in `transcript.acquired` (resta anche dopo la
 * lettura). `resends` conta i nuovi invii automatici di una risposta non partita: il recupero ne fa al più uno.
 */
export interface Acquisition {
  delivery?: TelegramDelivery;
  caption: string | null; filename: string | null; resends?: number;
  /** Chat del sito (101): anche testo e tocchi si acquisiscono, perché lì nessuno riconsegna il messaggio. */
  text?: string;
  buttonId?: string;
  /** Risposta a una domanda della chat web, verificata nel motore anche al recupero. */
  replyTo?: { id: string; revision: number };
  /** Giorno di riferimento della pagina da cui è partita la richiesta (ISO), già verificato dal server. */
  day?: string;
}

export type ProposalStatus = 'open' | 'applying' | 'applied' | 'failed' | 'cancelled' | 'expired' | 'superseded' | 'revoked';
export interface ProposalRow {
  whatsapp_links?: { channel: LinkChannel } | null;
  id: string;
  organization_id: string;
  /** Chat in cui vive la proposta; null = bozza nata nell'app (098), che «riprendi» lega alla chat di chi l'ha aperta. */
  link_id: string | null;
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
  receipt: Receipt | null;
  error: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

// ── Collegamenti ─────────────────────────────────────────────────────────────
// Le identità esterne viaggiano solo nel corpo POST. In caso di errore non
// ripetere la ricerca con filtri GET né propagare dettagli restituiti dal gateway.
type Sender = { channel?: LinkChannel; waUserId: string | null; waPhone: string | null };
type Lookup = 'channel_sender_lookup' | 'channel_delivery_lookup' | 'channel_media_lookup';

async function privateLookup<T>(name: Lookup, params: Record<string, unknown>): Promise<T | null> {
  try {
    const { data, error } = await db().rpc(name, params, { get: false });
    if (!error) return (data as T | null) ?? null;
  } catch { /* Il trasporto può includere la richiesta nell'eccezione. */ }
  throw new DatabaseError('Ricerca del canale non riuscita.');
}

function findSender(sender: Sender, revoked: boolean): Promise<LinkRow | null> {
  const channel = sender.channel ?? 'whatsapp';
  const phone = channel === 'whatsapp' ? sender.waPhone : null;
  if (!sender.waUserId && !phone) return Promise.resolve(null);
  return privateLookup<LinkRow>('channel_sender_lookup', {
    p_channel: channel, p_sender: sender.waUserId ?? null, p_phone: phone ?? null, p_revoked: revoked,
  });
}

export function findActiveLink(sender: Sender): Promise<LinkRow | null> {
  return findSender(sender, false);
}

/** L'ultimo collegamento chiuso spiega al mittente perché deve collegarsi di nuovo. */
export function findLastRevokedLink(sender: Sender): Promise<LinkRow | null> {
  return findSender(sender, true);
}

export async function getLink(id: string): Promise<LinkRow | null> {
  const { data, error } = await db().from('whatsapp_links').select('*').eq('id', id).maybeSingle();
  if (error) throw mapSupabaseError(error);
  return (data as LinkRow | null) ?? null;
}

/** Identità di una persona sul canale `web`: l'utente stesso, mai un valore scelto dal browser. */
export const webSender = (userId: string): string => `web:${userId}`;

/**
 * La conversazione dell'agente nel sito per questa persona in questa pasticceria (101). Chi chiama ha già la
 * sessione del sito (`requireSession`): persona e organizzazione vengono da lì. Nessun codice: il collegamento
 * nasce attivo. Se la persona ha cambiato pasticceria, quello di prima si chiude (le sue proposte aperte sono
 * revocate) e ne nasce uno nuovo: una conversazione non passa da un'organizzazione all'altra.
 */
export async function ensureWebLink(userId: string, organizationId: string): Promise<LinkRow> {
  const sender = webSender(userId);
  for (let attempt = 0; attempt < 2; attempt++) {
    const current = await findActiveLink({ channel: 'web', waUserId: sender, waPhone: null });
    if (current && current.organization_id === organizationId && current.user_id === userId) return current;
    if (current) {
      const { error: closeError } = await db().rpc('whatsapp_close_links', { p_link_ids: [current.id], p_reason: 'replaced' });
      if (closeError) throw mapSupabaseError(closeError);
    }
    const now = new Date().toISOString();
    const { data, error } = await db().from('whatsapp_links').insert({
      organization_id: organizationId, user_id: userId, channel: 'web', status: 'active', wa_user_id: sender,
      phone_number_id: 'web', display_hint: 'Sito', verified_at: now, last_seen_at: now,
    }).select('*').single();
    if (!error) return data as LinkRow;
    // Due aperture insieme (due schede): la seconda trova il collegamento della prima.
    if (error.code !== '23505') throw mapSupabaseError(error);
  }
  const settled = await findActiveLink({ channel: 'web', waUserId: sender, waPhone: null });
  if (settled && settled.organization_id === organizationId) return settled;
  throw new BusinessRuleError('Non riesco ad aprire la conversazione con l\'agente: riprova tra poco.');
}

/** Gli ultimi eventi di una conversazione, dal più vecchio: il sito ne ricostruisce la chat. */
export async function listThreadEvents(linkId: string, limit: number): Promise<EventRow[]> {
  const { data, error } = await db().from('whatsapp_events').select('*')
    .eq('link_id', linkId).order('created_at', { ascending: false }).limit(limit);
  if (error) throw mapSupabaseError(error);
  return ((data ?? []) as EventRow[]).reverse();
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
  /** Solo per un media acquisito (Telegram): didascalia e nome del file, per rielaborarlo dopo un riavvio. */
  acquired?: Acquisition;
  /** Evento elaborato subito da chi lo inserisce: nasce già preso in carico (`processed_at`), vedi `handleInbound`. */
  claimedAt?: string;
}): Promise<{ event: EventRow; duplicate: boolean }> {
  const values = {
    wamid: row.wamid, link_id: row.linkId, organization_id: row.organizationId, kind: row.kind,
    media_id: row.mediaId ?? null, media_mime: row.mediaMime ?? null,
    ...(row.acquired ? { transcript: { acquired: row.acquired } } : {}),
    ...(row.claimedAt ? { processed_at: row.claimedAt } : {}),
  };
  // Evita che l'errore di unicità scriva nei log PostgreSQL il codice di chat incluso nel wamid.
  const { data, error } = await db().from('whatsapp_events')
    .upsert(values, { onConflict: 'wamid', ignoreDuplicates: true }).select('*').maybeSingle();
  if (error) throw new DatabaseError('Acquisizione del messaggio non riuscita.');
  if (data) return { event: data as EventRow, duplicate: false };
  const existing = await getEventByWamid(row.wamid);
  if (!existing) throw new DatabaseError('Consegna già acquisita non disponibile.');
  return { event: existing, duplicate: true };
}

/** L'evento con questo identificativo di consegna, se c'è già (un invio ripetuto dal sito). */
export async function getEventByWamid(wamid: string): Promise<EventRow | null> {
  return privateLookup<EventRow>('channel_delivery_lookup', { p_delivery: wamid });
}

/** Un evento concluso senza risultato che la persona può far ripartire: fallito, o file non letto per un problema tecnico. */
export const isRetryable = (event: Pick<EventRow, 'status' | 'transcript_status' | 'media_id' | 'transcript'>): boolean =>
  event.status === 'failed'
  || (event.status === 'done' && event.transcript_status === 'errore_tecnico' && !!event.media_id && typeof event.transcript?.text !== 'string');

/**
 * Riapre un evento concluso senza risultato (`isRetryable`): torna `received`, senza presa in carico e senza la
 * risposta di prima. Riesce per uno solo (stato e fine elaborazione letti restano la condizione).
 */
export async function reopenConcluded(id: string): Promise<boolean> {
  const current = await getEvent(id);
  if (!current || !isRetryable(current)) return false;
  let query = db().from('whatsapp_events')
    .update({ status: 'received', processed_at: null, reply: null, reply_sent: false, transcript_status: null })
    .eq('id', id).eq('status', current.status);
  query = current.processed_at ? query.eq('processed_at', current.processed_at) : query.is('processed_at', null);
  const { data, error } = await query.select('id').maybeSingle();
  if (error) throw mapSupabaseError(error);
  return !!data;
}

export async function getEvent(id: string): Promise<EventRow | null> {
  const { data, error } = await db().from('whatsapp_events').select('*').eq('id', id).maybeSingle();
  if (error) throw mapSupabaseError(error);
  return (data as EventRow | null) ?? null;
}

/**
 * L'evento che precede `event` nella STESSA chat (stesso collegamento), qualunque esso sia. Serve al filo delle
 * domande consecutive: se il messaggio di prima non era una consultazione, non c'è nessun filo da riprendere.
 */
export async function previousEvent(event: Pick<EventRow, 'id' | 'created_at'>, linkId: string): Promise<EventRow | null> {
  const { data, error } = await db().from('whatsapp_events').select('*')
    .eq('link_id', linkId).neq('id', event.id).lte('created_at', event.created_at)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (error) throw mapSupabaseError(error);
  return (data as EventRow | null) ?? null;
}

/** Le proposte di un'azione nate da `sinceIso` su questo collegamento, la più recente per prima (qualunque stato). */
export async function recentProposals(linkId: string, actionId: string, sinceIso: string, limit = 5): Promise<ProposalRow[]> {
  const { data, error } = await db().from('whatsapp_proposals').select('*')
    .eq('link_id', linkId).eq('action_id', actionId).gte('created_at', sinceIso)
    .order('created_at', { ascending: false }).limit(limit);
  if (error) throw mapSupabaseError(error);
  return (data ?? []) as ProposalRow[];
}

/** Gli ultimi messaggi del collegamento da `sinceIso` (il più recente per primo), escluso quello in corso. */
export async function recentEvents(event: Pick<EventRow, 'id' | 'created_at'>, linkId: string, sinceIso: string, limit = 10): Promise<EventRow[]> {
  const { data, error } = await db().from('whatsapp_events').select('*')
    .eq('link_id', linkId).neq('id', event.id).lte('created_at', event.created_at).gte('created_at', sinceIso)
    .order('created_at', { ascending: false }).limit(limit);
  if (error) throw mapSupabaseError(error);
  return (data ?? []) as EventRow[];
}

export async function patchEvent(id: string, patch: Partial<{
  status: EventRow['status']; transcript: unknown; transcript_status: string; reply: unknown; reply_sent: boolean; media_sha256: string; processed_at: string;
}>): Promise<void> {
  const update: Record<string, unknown> = { ...patch };
  if (patch.status && patch.status !== 'received') update.processed_at = patch.processed_at ?? new Date().toISOString();
  const { error } = await db().from('whatsapp_events').update(update).eq('id', id);
  if (error) throw mapSupabaseError(error);

  if (patch.status && patch.status !== 'received') await publishObservation('whatsapp_events', id, patch.status, null);
  else if (patch.reply_sent) await publishObservation('delivery', id, 'done', null);
}

/**
 * Presa in carico ATOMICA di un evento acquisito ancora da elaborare: riesce solo se nessuno lo tiene (mai preso, o
 * presa più vecchia di `leaseMs`). Due processi in gara: l'UPDATE condizionato sullo stesso `processed_at` letto
 * passa per uno solo. `retake` = c'era già stata una presa (un tentativo precedente si è interrotto).
 */
export async function claimEvent(
  id: string, leaseMs: number, now: Date, from: readonly EventRow['status'][] = ['received'],
): Promise<{ event: EventRow; retake: boolean } | null> {
  const current = await getEvent(id);
  if (!current || !from.includes(current.status)) return null;
  const held = current.processed_at ?? null;
  if (held && new Date(held).getTime() > now.getTime() - leaseMs) return null;
  // Un evento `failed` ripreso torna `received`: è di nuovo in lavorazione, con la presa di chi lo riprende.
  let query = db().from('whatsapp_events').update({ status: 'received', processed_at: now.toISOString() }).eq('id', id).eq('status', current.status);
  query = held ? query.eq('processed_at', held) : query.is('processed_at', null);
  const { data, error } = await query.select('*').maybeSingle();
  if (error) throw mapSupabaseError(error);
  return data ? { event: data as EventRow, retake: held !== null } : null;
}

/**
 * Media registrato dal codice di PRIMA dell'acquisizione (ADR 017, addendum) e rimasto a metà: `received`, mai preso
 * in carico, senza `transcript.acquired`. Alla sua riconsegna lo si adotta con ciò che serve a rielaborarlo, così da
 * lì in poi lo copre anche il recupero. La lettura che quel codice avesse già salvato resta. Riesce per uno solo, e
 * solo se nel frattempo la lettura non è cambiata (stesso `transcript_status` letto).
 */
export async function adoptAcquired(event: EventRow, acquired: Acquisition): Promise<boolean> {
  const transcript = (event.transcript ?? null) as Record<string, unknown> | null;
  if (event.status !== 'received' || event.processed_at || transcript?.acquired) return false;
  let query = db().from('whatsapp_events').update({ transcript: { ...(transcript ?? {}), acquired } })
    .eq('id', event.id).eq('status', 'received').is('processed_at', null).is('transcript->acquired', null);
  query = event.transcript_status === null ? query.is('transcript_status', null) : query.eq('transcript_status', event.transcript_status);
  const { data, error } = await query.select('id').maybeSingle();
  if (error) throw mapSupabaseError(error);
  return Boolean(data);
}

/**
 * Chiude un evento preso in carico, solo se la presa è ancora quella di chi lo chiude: un tentativo superato da una
 * ripresa (presa scaduta) non lo chiude e non risponde.
 */
export async function completeClaimed(id: string, claimedAt: string, patch: { status: 'done' | 'failed'; reply?: unknown; reply_sent?: boolean }, completedAt = new Date().toISOString()): Promise<boolean> {
  const { data, error } = await db().from('whatsapp_events').update({ ...patch, processed_at: completedAt })
    .eq('id', id).eq('status', 'received').eq('processed_at', claimedAt).select('id').maybeSingle();
  if (error) throw mapSupabaseError(error);
  if (data) await publishObservation('whatsapp_events', id, patch.status, null);
  return Boolean(data);
}

/** La chiusura del turno riserva il primo invio. Solo una riconsegna può riprendere la risposta
 * dopo un rifiuto del trasporto o l'interruzione del processo. Nessuna riapertura del turno. */
export async function claimTelegramReply(event: EventRow, leaseMs: number): Promise<EventRow | null> {
  if (!event.wamid.startsWith('telegram:') || event.status !== 'done' || event.reply_sent ||
      (event.kind !== 'text' && event.kind !== 'button')) return null;
  const now = new Date();
  const held = event.processed_at;
  if (held && Date.parse(held) > now.getTime() - leaseMs) return null;
  let query = db().from('whatsapp_events').update({ processed_at: now.toISOString() })
    .eq('id', event.id).eq('status', 'done').eq('reply_sent', false);
  query = held ? query.eq('processed_at', held) : query.is('processed_at', null);
  const { data, error } = await query.select('*').maybeSingle();
  if (error) throw mapSupabaseError(error);
  return data as EventRow | null;
}

// La chiusura ha già riservato l'invio. Ritira solo la risposta di quel tentativo.
export async function withholdTelegramReply(id: string, claimedAt: string): Promise<void> {
  const { error } = await db().from('whatsapp_events').update({ reply: null })
    .eq('id', id).eq('status', 'done').eq('reply_sent', false).eq('processed_at', claimedAt);
  if (error) throw mapSupabaseError(error);
}

export async function releaseTelegramReply(id: string, claimedAt: string): Promise<void> {
  const { error } = await db().from('whatsapp_events').update({ processed_at: null })
    .eq('id', id).eq('status', 'done').eq('reply_sent', false).eq('processed_at', claimedAt);
  if (error) throw mapSupabaseError(error);
}

/** Il primo invio è terminato. Se il processo si ferma nell'attesa, il controllo periodico conosce già le parti mancanti. */
export async function planTelegramResend(event: EventRow, delivery: TelegramDelivery): Promise<EventRow | null> {
  const transcript = event.transcript as { acquired?: Acquisition } | null;
  const acquired = transcript?.acquired;
  if (!event.wamid.startsWith('telegram:') || !event.processed_at || !acquired || acquired.delivery || acquired.resends) return null;
  const { data, error } = await db().from('whatsapp_events')
    .update({ transcript: { ...transcript, acquired: { ...acquired, delivery } } })
    .eq('id', event.id).eq('status', 'done').eq('reply_sent', false).eq('processed_at', event.processed_at)
    .is('transcript->acquired->resends', null).is('transcript->acquired->delivery', null)
    .select('*').maybeSingle();
  if (error) throw mapSupabaseError(error);
  return data as EventRow | null;
}

/**
 * Nuovo invio automatico di una risposta salvata ma non partita, al più UNO per evento acquisito: lo prende uno solo
 * (stesso `processed_at` letto) e lo conta in `transcript.acquired.resends`.
 */
export async function claimResend(event: EventRow, now: Date): Promise<EventRow | null> {
  const transcript = (event.transcript ?? null) as { acquired?: Acquisition } | null;
  const acquired = transcript?.acquired;
  if (event.status !== 'done' || event.reply_sent || !event.processed_at || !acquired || (acquired.resends ?? 0) >= 1) return null;
  const delivery = acquired.delivery;
  if (delivery && (!delivery.retryAt || delivery.retryAt > now.toISOString() || !delivery.pending.length)) return null;
  let query = db().from('whatsapp_events')
    .update({ processed_at: now.toISOString(), transcript: { ...transcript, acquired: { ...acquired, resends: 1 } } })
    .eq('id', event.id).eq('status', 'done').eq('reply_sent', false).eq('processed_at', event.processed_at)
    .is('transcript->acquired->resends', null);
  // Un controllo iniziato prima della pianificazione non può ignorare un nuovo limite di Telegram.
  query = delivery ? query.eq('transcript->acquired->delivery->>retryAt', delivery.retryAt!) : query.is('transcript->acquired->delivery', null);
  const { data, error } = await query.select('*').maybeSingle();
  if (error) throw mapSupabaseError(error);
  return (data as EventRow | null) ?? null;
}

/** Media acquisito che nessuno ha concluso in tempo: chiuso come `failed` con l'avviso, da uno solo. */
export async function failAcquired(event: EventRow, reply: unknown[]): Promise<EventRow | null> {
  let query = db().from('whatsapp_events').update({ status: 'failed', reply, reply_sent: false, processed_at: new Date().toISOString() })
    .eq('id', event.id).eq('status', 'received');
  query = event.processed_at ? query.eq('processed_at', event.processed_at) : query.is('processed_at', null);
  const { data, error } = await query.select('*').maybeSingle();
  if (error) throw mapSupabaseError(error);
  if (data) await publishObservation('whatsapp_events', event.id, 'failed', null);
  return (data as EventRow | null) ?? null;
}

/**
 * Media acquisiti (Telegram) che chiedono un passaggio del recupero, solo eventi recenti:
 *   • resume — mai presi da oltre `graceMs`, oppure presi da oltre `leaseMs` (il tentativo si è interrotto);
 *   • expired — ancora da concludere dopo `giveUpMs` dall'arrivo;
 *   • resend — ritentabile all’ora stabilita oppure, senza esito del primo invio, dopo la finestra di sicurezza.
 */
export async function listAcquiredWork(args: {
  now: Date; graceMs: number; leaseMs: number; giveUpMs: number; settleMs: number; windowMs: number;
  /** Prefisso del `wamid` del canale (default Telegram); la chat del sito usa `web:`. */
  prefix?: 'telegram:' | 'web:';
}): Promise<{
  resume: EventRow[]; expired: EventRow[]; resend: EventRow[];
}> {
  const iso = (ms: number) => new Date(args.now.getTime() - ms).toISOString();
  const acquired = () => db().from('whatsapp_events').select('*').like('wamid', args.prefix === 'web:' ? 'web:%' : 'telegram:%').not('link_id', 'is', null)
    .not('transcript->acquired', 'is', null).gt('created_at', iso(args.windowMs));
  const [resume, expired, resend] = await Promise.all([
    acquired().eq('status', 'received').gt('created_at', iso(args.giveUpMs))
      .or(`and(processed_at.is.null,created_at.lt."${iso(args.graceMs)}"),processed_at.lt."${iso(args.leaseMs)}"`)
      .order('created_at', { ascending: true }).limit(5),
    acquired().eq('status', 'received').lte('created_at', iso(args.giveUpMs))
      .or(`processed_at.is.null,processed_at.lt."${iso(args.leaseMs)}"`)
      .order('created_at', { ascending: true }).limit(5),
    acquired().eq('status', 'done').eq('reply_sent', false).not('reply', 'is', null)
      .is('transcript->acquired->resends', null)
      .or(`and(transcript->acquired->delivery.is.null,processed_at.lt."${iso(args.settleMs)}"),transcript->acquired->delivery->>retryAt.lte."${iso(0)}"`)
      .order('created_at', { ascending: true }).limit(5),
  ]);
  for (const r of [resume, expired, resend]) if (r.error) throw mapSupabaseError(r.error);
  return { resume: (resume.data ?? []) as EventRow[], expired: (expired.data ?? []) as EventRow[], resend: (resend.data ?? []) as EventRow[] };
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
  return privateLookup<EventRow>('channel_media_lookup', { p_link: linkId, p_digest: sha256 });
}

export async function countRecentEvents(linkId: string, sinceIso: string): Promise<number> {
  const { count, error } = await db().from('whatsapp_events').select('id', { count: 'exact', head: true }).eq('link_id', linkId).gte('created_at', sinceIso);
  if (error) throw mapSupabaseError(error);
  return count ?? 0;
}

/** File mandati da questo collegamento nel periodo (tetto dei caricamenti dal sito). */
export async function countRecentMedia(linkId: string, sinceIso: string): Promise<number> {
  const { count, error } = await db().from('whatsapp_events').select('id', { count: 'exact', head: true })
    .eq('link_id', linkId).not('media_id', 'is', null).gte('created_at', sinceIso);
  if (error) throw mapSupabaseError(error);
  return count ?? 0;
}

/** Proposte per id (esito definitivo mostrato nel pannello del sito). Chi chiama filtra persona e pasticceria. */
export async function listProposalsByIds(ids: readonly string[]): Promise<ProposalRow[]> {
  if (ids.length === 0) return [];
  const { data, error } = await db().from('whatsapp_proposals').select('*').in('id', [...ids]);
  if (error) throw mapSupabaseError(error);
  return (data ?? []) as ProposalRow[];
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
  organizationId: string; linkId: string | null; userId: string; kind: ProposalRow['kind']; actionId: string;
  payload: unknown; summary: string; pending?: unknown; fingerprint?: string | null; sourceEventId?: string | null;
  revision?: number; expiresAt: string; requestKey?: string;
  /** Evento del turno che ha creato la proposta (in `payload.origin_event_id`): una rielaborazione dello stesso evento la ritrova. */
  originEventId?: string;
}): Promise<ProposalRow> {
  const payload = row.originEventId && row.payload && typeof row.payload === 'object'
    ? { ...(row.payload as Record<string, unknown>), origin_event_id: row.originEventId } : row.payload;
  const { data, error } = await db().from('whatsapp_proposals').insert({
    organization_id: row.organizationId, link_id: row.linkId, user_id: row.userId, kind: row.kind, action_id: row.actionId,
    payload, summary: row.summary, pending: row.pending ?? null, fingerprint: row.fingerprint ?? null,
    source_event_id: row.sourceEventId ?? null, revision: row.revision ?? 1, expires_at: row.expiresAt,
    ...(row.requestKey ? { request_key: row.requestKey } : {}),
  }).select('*').single();
  if (error) throw mapSupabaseError(error);
  noteProposal(data as ProposalRow);
  await publishObservation('whatsapp_proposals', data.id, data.status, data.revision);
  return data as ProposalRow;
}

// Se i permessi sono cambiati, un rifiuto attuale non smentisce il commit precedente.
// Basta la presenza della chiave. Non leggere il risultato con il client privilegiato.
export async function hasStockCommand(p: ProposalRow): Promise<boolean> {
  const { data, error } = await db().from('command_keys').select('request_key')
    .eq('organization_id', p.organization_id).eq('request_key', p.request_key)
    .eq('scope', p.action_id === 'inventory.count' ? 'inventory.count' : 'inventory.exit').maybeSingle();
  if (error) throw mapSupabaseError(error);
  return !!data;
}

export async function getProposal(id: string): Promise<ProposalRow | null> {
  const { data, error } = await db().from('whatsapp_proposals').select('*, whatsapp_links(channel)').eq('id', id).maybeSingle();
  if (error) throw mapSupabaseError(error);
  return (data as ProposalRow | null) ?? null;
}

/** Proposte rimaste «in applicazione»: la scrittura è partita, la ricevuta non è stata salvata. */
export async function listApplyingProposals(linkId: string): Promise<ProposalRow[]> {
  const { data, error } = await db().from('whatsapp_proposals').select('*')
    .eq('link_id', linkId).eq('status', 'applying').is('payload->>manualReview', null).order('created_at', { ascending: true }).limit(5);
  if (error) throw mapSupabaseError(error);
  return (data ?? []) as ProposalRow[];
}

/** Scritture in attesa di conferma (o con conferma rimasta a metà) aperte in chat da questa persona: le mostra il sito. */
export async function listMemberProposals(userId: string, organizationId: string): Promise<ProposalRow[]> {
  const { data, error } = await db().from('whatsapp_proposals').select('*, whatsapp_links(channel)')
    .eq('user_id', userId).eq('organization_id', organizationId).eq('kind', 'write').is('pending', null)
    .or(`status.eq.applying,and(status.eq.open,expires_at.gt.${new Date().toISOString()})`)
    .order('created_at', { ascending: false }).order('id');
  if (error) throw mapSupabaseError(error);
  return (data ?? []) as ProposalRow[];
}

/** Il menu di una consultazione è facoltativo. Non è un incasso o una decisione in attesa. */
const isTask = (p: { kind: string; action_id: string }) =>
  p.kind !== 'choice' || (p.action_id !== 'quotes.query' && p.action_id !== 'bookings.balance');

/** La barra e Oggi leggono solo il lavoro aperto, senza lo storico o il payload. */
export async function memberOpenWork(userId: string, orgId: string) {
  const { data, error } = await db().from('whatsapp_proposals')
    .select('id, revision, kind, action_id, source_event_id, pending, summary, status, updated_at, whatsapp_links(channel)')
    .eq('user_id', userId).eq('organization_id', orgId)
    .or(`status.eq.applying,and(status.eq.open,expires_at.gt.${new Date().toISOString()})`).order('updated_at', { ascending: false });
  if (error) throw mapSupabaseError(error);
  type Open = Pick<ProposalRow, 'id' | 'revision' | 'updated_at' | 'kind' | 'action_id' | 'source_event_id' | 'pending' | 'summary' | 'status' | 'whatsapp_links'>;
  return (data ?? []).filter(isTask) as unknown as Open[];
}

export async function memberReceipts(userId: string, orgId: string) {
  const { data, error } = await db().from('whatsapp_proposals').select('id, receipt, applied_at')
    .eq('user_id', userId).eq('organization_id', orgId).eq('status', 'applied').eq('kind', 'write')
    .not('receipt', 'is', null).order('applied_at', { ascending: false }).limit(5);
  if (error) throw mapSupabaseError(error);
  const receipts = (data ?? []) as { id: string; receipt: Receipt; applied_at: string }[];
  return receipts.map(p => ({ id: p.id, lines: p.receipt.lines, at: p.applied_at, overview: p.receipt.ddt?.overview }));
}

export function memberQuestions(active: Awaited<ReturnType<typeof memberOpenWork>>) {
  return active.filter(p => p.kind !== 'write' || p.pending).map(p => ({
    id: p.id, revision: p.revision, question: p.summary, channel: p.whatsapp_links?.channel,
  }));
}

export async function memberWork(userId: string, orgId: string) {
  const [active, receipts] = await Promise.all([memberOpenWork(userId, orgId), memberReceipts(userId, orgId)]);
  return { active: active.length, questions: memberQuestions(active), receipts };
}

// Stessa rappresentazione per il render iniziale e il controllo leggero successivo.
export function workVersion(rows: Pick<ProposalRow, 'id' | 'status' | 'revision' | 'updated_at'>[]) {
  return rows.map(({ id, status, revision, updated_at }) => ({ id, status, revision, updated_at }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export async function memberPulse(userId: string, orgId: string) {
  const { data, error } = await db().from('whatsapp_proposals').select('id,status,revision,updated_at,kind,action_id')
    .eq('user_id', userId).eq('organization_id', orgId)
    .or(`status.eq.applying,and(status.eq.open,expires_at.gt.${new Date().toISOString()})`).order('id');
  if (error) throw mapSupabaseError(error);
  return workVersion(data.filter(isTask));
}

/** Un secondo conteggio completo sostituisce solo quello della stessa persona e della stessa materia prima. */
export async function supersedeCounts(userId: string, orgId: string, productId: string, before: string) {
  const query = db().from('whatsapp_proposals').update({ status: 'superseded', updated_at: new Date().toISOString() })
    .eq('organization_id', orgId).eq('user_id', userId).eq('action_id', 'inventory.count')
    .eq('kind', 'write').eq('status', 'open').is('pending', null)
    .eq('payload->draft->payload->>ingredientProductId', productId)
    .lt('created_at', before).lt('updated_at', before).gt('expires_at', before);
  const { data, error } = await ((process.env.LEARNING_CAPTURE === 'on' || process.env.PILOT_METADATA === 'on')
    ? query.select('id,organization_id,revision,status,updated_at,link_id') : query);
  if (!error && data) for (const row of data) {
    noteProposal(row);
    await publishObservation('whatsapp_proposals', row.id, row.status, row.revision);
  }
  if (error) throw mapSupabaseError(error);
}

/** Chiude soltanto i menu che puntano tutti alla stessa scheda. Le liste di scelta restano utilizzabili. */
export async function supersedeMenus(userId: string, orgId: string, action: string, target: string, before: string) {
  const { data, error } = await db().from('whatsapp_proposals').select('id, revision, pending')
    .eq('organization_id', orgId).eq('user_id', userId).eq('action_id', action)
    .eq('kind', 'choice').eq('status', 'open').lt('created_at', before).gt('expires_at', before);
  if (error) throw mapSupabaseError(error);
  for (const row of data) {
    if (menuTarget(action, row.pending) === target) {
      await transitionProposal(row.id, { status: 'open', revision: row.revision }, { status: 'superseded' });
    }
  }
}

export function menuTarget(action: string, pending: ProposalRow['pending']): string | null {
  const options = pending?.options;
  if (!Array.isArray(options) || !options.length) return null;
  const key = action === 'quotes.query' ? 'id' : 'orderId';
  const ids = options.map(o => o?.draft?.payload?.[key]);
  return typeof ids[0] === 'string' && ids.every(id => id === ids[0]) ? ids[0] : null;
}

/**
 * Bozze che «riprendi» può portare in questa chat: scritture aperte e non scadute della STESSA persona e
 * organizzazione, ancora senza chat (nate nell'app, 098) o già in questa chat. Quelle di un collega non ci sono.
 */
export async function listResumableDrafts(userId: string, organizationId: string, linkId: string): Promise<ProposalRow[]> {
  const { data, error } = await db().from('whatsapp_proposals').select('*')
    .eq('user_id', userId).eq('organization_id', organizationId).eq('kind', 'write').eq('status', 'open').is('pending', null)
    .gt('expires_at', new Date().toISOString()).or(`link_id.is.null,link_id.eq.${linkId}`)
    .order('updated_at', { ascending: false }).limit(10);
  if (error) throw mapSupabaseError(error);
  return (data ?? []) as ProposalRow[];
}

/** Stesso DDT e stessa persona, anche se la bozza non rientra nelle ultime dieci della coda.
 * Le risposte intermedie («Collega», «Salva») non sono proposte di carico. */
export async function findPracticeProposal(
  userId: string, organizationId: string, receiptId: string, documentId: string | null, linkId?: string,
): Promise<ProposalRow | null> {
  let query = db().from('whatsapp_proposals').select('*')
    .eq('user_id', userId).eq('organization_id', organizationId).eq('kind', 'write').is('pending', null)
    .eq('action_id', 'receipts.practice').eq('payload->draft->payload->>receiptId', receiptId)
    .is('payload->draft->payload->>answer', null)
    .or(`status.eq.applying,and(status.eq.open,expires_at.gt.${new Date().toISOString()})`);
  if (linkId) query = query.eq('link_id', linkId);
  const doc = 'payload->draft->payload->>documentId';
  query = documentId ? query.eq(doc, documentId) : query.is(doc, null);
  const { data, error } = await query.order('updated_at', { ascending: false });
  if (error) throw mapSupabaseError(error);
  const rows = (data ?? []) as ProposalRow[];
  return rows.find((p) => p.status === 'applying') ?? rows[0] ?? null;
}

/** La proposta di una persona con quella chiave di richiesta: la pagina dell'app ne usa una per tutta la visita. */
export async function findMemberProposalByRequestKey(userId: string, organizationId: string, requestKey: string): Promise<ProposalRow | null> {
  const { data, error } = await db().from('whatsapp_proposals').select('*')
    .eq('user_id', userId).eq('organization_id', organizationId).eq('request_key', requestKey)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (error) throw mapSupabaseError(error);
  return (data as ProposalRow | null) ?? null;
}

/** L'ultima bozza nata nell'app, anche scaduta: «riprendi» dice che è scaduta invece di «non c'è nulla». */
export async function findLatestAppDraft(userId: string, organizationId: string, actionId: string, day?: string): Promise<ProposalRow | null> {
  let query = db().from('whatsapp_proposals').select('*')
    .eq('user_id', userId).eq('organization_id', organizationId).eq('kind', 'write').eq('action_id', actionId)
    .is('link_id', null).in('status', ['open', 'expired']);
  if (day) query = query.eq('payload->draft->payload->>planDate', day);
  const { data, error } = await query.order('updated_at', { ascending: false }).limit(1).maybeSingle();
  if (error) throw mapSupabaseError(error);
  return (data as ProposalRow | null) ?? null;
}

/** La bozza aperta nell'app per la stessa azione e lo stesso giorno: si riusa (revisione nuova), non se ne apre un'altra. */
export async function findOpenAppDraft(userId: string, organizationId: string, actionId: string, day: string): Promise<ProposalRow | null> {
  const { data, error } = await db().from('whatsapp_proposals').select('*')
    .eq('user_id', userId).eq('organization_id', organizationId).eq('kind', 'write').eq('status', 'open').eq('action_id', actionId)
    .is('link_id', null).gt('expires_at', new Date().toISOString()).eq('payload->draft->payload->>planDate', day)
    .order('updated_at', { ascending: false }).limit(1).maybeSingle();
  if (error) throw mapSupabaseError(error);
  return (data as ProposalRow | null) ?? null;
}

/** Bozze aperte nell'app da una persona (tetto, come `work_drafts`): le più vecchie oltre il tetto smettono di valere. */
export async function listOpenAppDrafts(userId: string, organizationId: string): Promise<ProposalRow[]> {
  const { data, error } = await db().from('whatsapp_proposals').select('*')
    .eq('user_id', userId).eq('organization_id', organizationId).eq('status', 'open').is('link_id', null)
    .order('updated_at', { ascending: false }).limit(50);
  if (error) throw mapSupabaseError(error);
  return (data ?? []) as ProposalRow[];
}

/** Una correzione esplicita può riguardare un DDT precedente alle ultime dieci proposte. */
export async function latestPracticeEdit(linkId: string): Promise<ProposalRow | null> {
  const { data, error } = await db().from('whatsapp_proposals').select('*')
    .eq('link_id', linkId).eq('status', 'open').eq('kind', 'write').eq('action_id', 'receipts.practice')
    .eq('pending->>field', 'amend').gt('expires_at', new Date().toISOString())
    .order('updated_at', { ascending: false }).limit(1).maybeSingle();
  if (error) throw mapSupabaseError(error);
  return data as ProposalRow | null;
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
  from: { status: ProposalStatus; revision: number; notExpired?: boolean; beforeDispatch?: boolean; interrupted?: boolean; inspecting?: boolean; /** solo se è ancora una bozza senza chat (098) */ unlinked?: boolean },
  to: Partial<{ status: ProposalStatus; revision: number; payload: unknown; summary: string; pending: unknown; fingerprint: string | null; receipt: unknown; error: string | null; applied_at: string; expires_at: string; link_id: string }>,
): Promise<ProposalRow | null> {
  let query = db().from('whatsapp_proposals').update({ ...to, updated_at: new Date().toISOString() })
    .eq('id', id).eq('status', from.status).eq('revision', from.revision);
  if (from.notExpired) query = query.gt('expires_at', new Date().toISOString());
  // L'invio e la chiusura prima dell'invio competono sulla stessa riga.
  if (from.inspecting) query = query.or('payload->>interrupted.is.null,payload->>interrupted.eq.false');
  if (from.interrupted) query = query.eq('payload->>interrupted', 'true');
  if (from.beforeDispatch) query = query.is('payload->applying', null);
  if (from.unlinked) query = query.is('link_id', null);
  const { data, error } = await query.select('*').maybeSingle();
  if (error) throw mapSupabaseError(error);
  if (data) {
    noteProposal(data as ProposalRow);
    await publishObservation('whatsapp_proposals', data.id, data.status, data.revision);
  }
  return (data as ProposalRow | null) ?? null;
}

/** Proposte nate da un turno di questo evento (vedi `originEventId`): servono a non duplicarle se l'evento si rielabora. */
export async function listEventProposals(linkId: string, eventId: string): Promise<ProposalRow[]> {
  const { data, error } = await db().from('whatsapp_proposals').select('*')
    .eq('link_id', linkId).eq('payload->>origin_event_id', eventId).order('created_at', { ascending: true }).limit(20);
  if (error) throw mapSupabaseError(error);
  return (data ?? []) as ProposalRow[];
}

/** Proposte ancora aperte di un tentativo che si ritira (presa superata): smettono di valere, in chat e sul sito. */
export async function supersedeProposals(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const query = db().from('whatsapp_proposals').update({ status: 'superseded', updated_at: new Date().toISOString() })
    .in('id', [...ids]).eq('status', 'open');
  const { data, error } = await ((process.env.LEARNING_CAPTURE === 'on' || process.env.PILOT_METADATA === 'on')
    ? query.select('id,organization_id,revision,status,updated_at,link_id') : query);
  if (!error && data) for (const row of data) {
    noteProposal(row);
    await publishObservation('whatsapp_proposals', row.id, row.status, row.revision);
  }
  if (error) throw mapSupabaseError(error);
}

/** Le proposte ancora aperte di un tentativo interrotto smettono di valere (chat e sito) prima di rielaborare l'evento. */
export async function supersedeEventProposals(linkId: string, eventId: string): Promise<void> {
  const query = db().from('whatsapp_proposals').update({ status: 'superseded', updated_at: new Date().toISOString() })
    .eq('link_id', linkId).eq('status', 'open').eq('payload->>origin_event_id', eventId);
  const { data, error } = await ((process.env.LEARNING_CAPTURE === 'on' || process.env.PILOT_METADATA === 'on')
    ? query.select('id,organization_id,revision,status,updated_at,link_id') : query);
  if (!error && data) for (const row of data) {
    noteProposal(row);
    await publishObservation('whatsapp_proposals', row.id, row.status, row.revision);
  }
  if (error) throw mapSupabaseError(error);
}

/** Chi non è più autorizzato non lascia proposte confermabili: i pulsanti già mostrati smettono di valere. */
export async function revokeOpenProposals(linkId: string): Promise<void> {
  const query = db().from('whatsapp_proposals').update({ status: 'revoked', updated_at: new Date().toISOString() })
    .eq('link_id', linkId).eq('status', 'open');
  const { data, error } = await ((process.env.LEARNING_CAPTURE === 'on' || process.env.PILOT_METADATA === 'on')
    ? query.select('id,organization_id,revision,status,updated_at,link_id') : query);
  if (!error && data) for (const row of data) {
    noteProposal(row);
    await publishObservation('whatsapp_proposals', row.id, row.status, row.revision);
  }
  if (error) throw mapSupabaseError(error);
}

export async function expireProposals(linkId: string): Promise<void> {
  const query = db().from('whatsapp_proposals').update({ status: 'expired', updated_at: new Date().toISOString() })
    .eq('link_id', linkId).eq('status', 'open').lte('expires_at', new Date().toISOString());
  const { data, error } = await ((process.env.LEARNING_CAPTURE === 'on' || process.env.PILOT_METADATA === 'on')
    ? query.select('id,organization_id,revision,status,updated_at,link_id') : query);
  if (!error && data) for (const row of data) {
    noteProposal(row);
    await publishObservation('whatsapp_proposals', row.id, row.status, row.revision);
  }
  if (error) throw mapSupabaseError(error);
}
