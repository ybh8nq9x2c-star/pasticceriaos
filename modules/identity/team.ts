// =============================================================================
// modules/identity/team.ts — «Persone e accessi»: inviti, ruoli, rimozioni.
//
// Ogni persona entra con il PROPRIO account BakeryOs:
//   • il titolare crea un invito legato a un'email e a un ruolo. Il token (32
//     byte casuali) esiste in chiaro solo nel link mostrato una volta; nel
//     database resta la sua impronta. Vale 7 giorni e si usa una volta sola;
//   • il destinatario apre il link, accede (o si registra) con QUELLA email e
//     accetta. Nessuna password passa dal titolare, nessun codice inserito al
//     posto di un altro;
//   • ruoli, rimozioni e revoca dei collegamenti passano solo dalle RPC team_*
//     (095): solo il titolare, solo la propria pasticceria, mai dalla chat.
// Qui non c'è logica di autorizzazione: la decide il database. Questo file
// valida l'ingresso (Zod), genera il token e traduce gli esiti.
// =============================================================================
import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import { AuthError, mapSupabaseError } from '@/lib/errors';
import type { Database as GeneratedDatabase } from '@/lib/database.generated';
import type { OrgRole } from '@/lib/database.types';
import { createClient } from '@/lib/supabase/server';
import {
  inviteMemberSchema, inviteTokenSchema, removeMemberSchema, revokeInviteSchema, revokeMemberLinkSchema, setMemberRoleSchema,
} from './team-schemas';

export type InviteRole = 'baker' | 'viewer';

export interface TeamLink {
  id: string;
  channel: 'whatsapp' | 'telegram';
  /** Etichetta («•••• 4567»): mai il numero o l'identificativo interi. */
  displayHint: string | null;
  verifiedAt: string | null;
  lastSeenAt: string | null;
}
export interface TeamMember {
  userId: string;
  email: string;
  role: OrgRole;
  joinedAt: string;
  isSelf: boolean;
  links: TeamLink[];
}
export interface TeamInvite {
  id: string;
  email: string;
  role: InviteRole;
  status: 'pending' | 'expired';
  createdAt: string;
  expiresAt: string;
}
export interface TeamOverview { members: TeamMember[]; invites: TeamInvite[] }

export interface CreatedInvite {
  inviteId: string;
  email: string;
  role: InviteRole;
  expiresAt: string;
  /** Percorso del link («/invite/<token>»): l'unico momento in cui il token è leggibile. */
  path: string;
}

export type InvitePreviewStatus =
  | 'valid' | 'unknown' | 'wrong_account' | 'expired' | 'revoked' | 'used' | 'already_accepted'
  | 'unverified_email' | 'already_member' | 'already_in_org';
export interface InvitePreview {
  status: InvitePreviewStatus;
  organizationName: string | null;
  role: InviteRole | null;
  expiresAt: string | null;
}
export type InviteAcceptOutcome =
  | 'accepted' | 'unknown' | 'wrong_account' | 'expired' | 'revoked' | 'used' | 'already_accepted'
  | 'unverified_email' | 'already_member' | 'already_in_org';

const db = () => createClient<GeneratedDatabase>();
export const hashInviteToken = (token: string) => createHash('sha256').update(token).digest('hex');

interface OverviewJson {
  members: { user_id: string; email: string; role: OrgRole; joined_at: string; is_self: boolean;
    links: { id: string; channel: 'whatsapp' | 'telegram'; display_hint: string | null; verified_at: string | null; last_seen_at: string | null }[] }[];
  invites: { id: string; email: string; role: InviteRole; status: 'pending' | 'expired'; created_at: string; expires_at: string }[];
}

/** Persone, inviti in attesa e collegamenti della PROPRIA pasticceria. Solo il titolare (P0325 altrimenti). */
export async function getTeamOverview(): Promise<TeamOverview> {
  const supabase = await db();
  const { data, error } = await supabase.rpc('team_overview');
  if (error) throw mapSupabaseError(error);
  const json = data as unknown as OverviewJson;
  return {
    members: (json.members ?? []).map((m) => ({
      userId: m.user_id, email: m.email, role: m.role, joinedAt: m.joined_at, isSelf: m.is_self,
      // La chat dell'agente nel sito (canale `web`, 100) non è un collegamento da gestire: è la sessione stessa.
      links: (m.links ?? []).filter((l) => (l.channel as string) !== 'web').map((l) => ({ id: l.id, channel: l.channel, displayHint: l.display_hint, verifiedAt: l.verified_at, lastSeenAt: l.last_seen_at })),
    })),
    invites: (json.invites ?? []).map((i) => ({ id: i.id, email: i.email, role: i.role, status: i.status, createdAt: i.created_at, expiresAt: i.expires_at })),
  };
}

/** Crea l'invito e restituisce il link, una volta sola. Nessuna email parte da qui: il link lo consegna il titolare. */
export async function inviteMember(raw: unknown): Promise<CreatedInvite> {
  const input = inviteMemberSchema.parse(raw);
  const token = randomBytes(32).toString('base64url');
  const supabase = await db();
  const { data, error } = await supabase.rpc('team_invite_create', { p_email: input.email, p_role: input.role, p_token_hash: hashInviteToken(token) });
  if (error) throw mapSupabaseError(error);
  const row = data as unknown as { id: string; expires_at: string };
  return { inviteId: row.id, email: input.email, role: input.role, expiresAt: row.expires_at, path: `/invite/${token}` };
}

export async function revokeInvite(raw: unknown): Promise<void> {
  const { inviteId } = revokeInviteSchema.parse(raw);
  const supabase = await db();
  const { error } = await supabase.rpc('team_invite_revoke', { p_invite_id: inviteId });
  if (error) throw mapSupabaseError(error);
}

export async function setMemberRole(raw: unknown): Promise<void> {
  const { userId, role } = setMemberRoleSchema.parse(raw);
  const supabase = await db();
  const { error } = await supabase.rpc('team_member_set_role', { p_user_id: userId, p_role: role });
  if (error) throw mapSupabaseError(error);
}

/** Rimuove la persona dalla pasticceria: collegamenti, proposte aperte e risposte pendenti si chiudono nella stessa transazione. */
export async function removeMember(raw: unknown): Promise<void> {
  const { userId } = removeMemberSchema.parse(raw);
  const supabase = await db();
  const { error } = await supabase.rpc('team_member_remove', { p_user_id: userId });
  if (error) throw mapSupabaseError(error);
}

/** Il titolare chiude il collegamento di una persona. Non può aprirne uno al suo posto. */
export async function revokeMemberLink(raw: unknown): Promise<void> {
  const { linkId } = revokeMemberLinkSchema.parse(raw);
  const supabase = await db();
  const { error } = await supabase.rpc('team_member_revoke_link', { p_link_id: linkId });
  if (error) throw mapSupabaseError(error);
}

async function requireUser(): Promise<void> {
  const supabase = await db();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new AuthError();
}

/** Cosa vede chi apre il link: i dettagli dell'invito solo con l'account a cui è destinato. */
export async function previewInvite(rawToken: unknown): Promise<InvitePreview> {
  await requireUser();
  const token = inviteTokenSchema.safeParse(rawToken);
  if (!token.success) return { status: 'unknown', organizationName: null, role: null, expiresAt: null };
  const supabase = await db();
  const { data, error } = await supabase.rpc('team_invite_preview', { p_token_hash: hashInviteToken(token.data) });
  if (error) throw mapSupabaseError(error);
  const row = data as unknown as { status: InvitePreviewStatus; organization_name?: string; role?: InviteRole; expires_at?: string };
  return { status: row.status, organizationName: row.organization_name ?? null, role: row.role ?? null, expiresAt: row.expires_at ?? null };
}

/** Accetta l'invito con la PROPRIA identità. L'esito lo decide il database, una volta sola. */
export async function acceptInvite(rawToken: unknown): Promise<InviteAcceptOutcome> {
  await requireUser();
  const token = inviteTokenSchema.safeParse(rawToken);
  if (!token.success) return 'unknown';
  const supabase = await db();
  const { data, error } = await supabase.rpc('team_invite_accept', { p_token_hash: hashInviteToken(token.data) });
  if (error) throw mapSupabaseError(error);
  return (data as unknown as { outcome: InviteAcceptOutcome }).outcome;
}

/** Frase per ogni esito che non è un'accettazione: detta alla persona che ha aperto il link. */
export const INVITE_MESSAGES: Record<Exclude<InvitePreviewStatus, 'valid'>, string> = {
  unknown: 'Questo invito non è valido. Controlla di aver aperto il link completo, oppure chiedine uno nuovo al titolare.',
  wrong_account: 'Questo invito è destinato a un altro indirizzo email. Esci e accedi con l\'account a cui è stato mandato.',
  expired: 'Questo invito è scaduto. Chiedi al titolare di mandartene uno nuovo.',
  revoked: 'Questo invito è stato annullato dal titolare. Se serve, chiedigliene uno nuovo.',
  used: 'Questo invito è già stato usato.',
  already_accepted: 'Hai già usato questo invito. Se non vedi più la pasticceria, il tuo accesso è stato tolto: chiedi un nuovo invito al titolare.',
  unverified_email: 'Prima di accettare conferma il tuo indirizzo email: apri il link che ti abbiamo mandato alla registrazione.',
  already_member: 'Fai già parte di questa pasticceria.',
  already_in_org: 'Questo account appartiene già a un\'altra organizzazione. Un account può far parte di una sola: per entrare qui usa un account con un\'altra email e chiedi un invito a quell\'indirizzo.',
};
