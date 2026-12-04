// =============================================================================
// modules/identity/team-schemas.ts — Zod per «Persone e accessi» (migration 095).
// =============================================================================
import { z } from 'zod';

/** Ruoli assegnabili con un invito: mai un titolare (la promozione è un cambio di ruolo esplicito). */
export const INVITE_ROLES = ['baker', 'viewer'] as const;
export const MEMBER_ROLES = ['owner', 'baker', 'viewer'] as const;

export const inviteMemberSchema = z.object({
  email: z.string().trim().toLowerCase().email('Email non valida').max(254, 'Email troppo lunga'),
  role: z.enum(INVITE_ROLES, { errorMap: () => ({ message: 'Scegli un ruolo: collaboratore o sola lettura' }) }),
}).strict();

export const revokeInviteSchema = z.object({ inviteId: z.string().uuid('Invito non valido') }).strict();

export const setMemberRoleSchema = z.object({
  userId: z.string().uuid('Persona non valida'),
  role: z.enum(MEMBER_ROLES, { errorMap: () => ({ message: 'Ruolo non valido' }) }),
}).strict();

export const removeMemberSchema = z.object({ userId: z.string().uuid('Persona non valida') }).strict();

export const revokeMemberLinkSchema = z.object({ linkId: z.string().uuid('Collegamento non valido') }).strict();

/** Token dell'invito: 32 byte casuali in base64url (43 caratteri). */
export const inviteTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/u, 'Invito non valido');

export type InviteMemberInput = z.infer<typeof inviteMemberSchema>;
export type SetMemberRoleInput = z.infer<typeof setMemberRoleSchema>;
