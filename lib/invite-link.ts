// =============================================================================
// lib/invite-link.ts — forma del link di invito e promemoria sul dispositivo.
//
// Puro (usato dal middleware, dalle pagine e dai test). Il token dell'invito è
// 32 byte casuali in base64url: 43 caratteri. Chi apre il link senza sessione
// deve prima accedere o registrarsi; per non perdere l'invito lungo la conferma
// dell'email, il middleware lo ricorda in un cookie httpOnly di un'ora sullo
// STESSO dispositivo. Il cookie non autorizza nulla: è solo il percorso da
// riaprire. Chi può accettare lo decide il database (team_invite_accept).
// =============================================================================

export const INVITE_PREFIX = '/invite/';
export const INVITE_COOKIE = 'bos_invite';
export const INVITE_COOKIE_MAX_AGE_S = 3600;
const TOKEN = /^[A-Za-z0-9_-]{43}$/u;

export const isInviteToken = (value: unknown): value is string => typeof value === 'string' && TOKEN.test(value);

/** Il token di «/invite/<token>», oppure null se il percorso non è un link di invito ben formato. */
export function inviteTokenFromPath(pathname: string): string | null {
  if (!pathname.startsWith(INVITE_PREFIX)) return null;
  const token = pathname.slice(INVITE_PREFIX.length);
  return isInviteToken(token) ? token : null;
}

export const invitePath = (token: string) => `${INVITE_PREFIX}${token}`;

/** true = `next` porta a un invito: login e registrazione lo conservano. */
export const isInvitePath = (path: string) => inviteTokenFromPath(path) !== null;
