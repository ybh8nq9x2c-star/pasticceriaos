// =============================================================================
// modules/whatsapp/access.ts — l'accesso al canale mostrato sulla home.
//
// Puro e testato. La home dice del canale solo ciò che è vero in questo
// ambiente: il banco di prova Telegram quando è acceso per QUESTA pasticceria,
// WhatsApp quando è configurato. Se niente è configurato, o lo stato del
// collegamento non si legge, non mostra nulla: la home resta consultabile.
// =============================================================================

export type ChannelAccess =
  | { kind: 'none' }
  /** Banco di prova (solo stack locale): stesso motore, canale di test. */
  | { kind: 'telegram_test' }
  /** Numero collegato: si scrive al numero business. `href` null se il numero non è pubblicato. */
  | { kind: 'whatsapp_active'; href: string | null }
  /** Configurato ma non collegato: ognuno collega il proprio numero, dal sito (ADR 015). */
  | { kind: 'whatsapp_link' };

export interface ChannelAccessInput {
  organizationId: string;
  role: string;
  /** Pasticceria del banco di prova Telegram, se acceso. */
  telegramBenchOrgId: string | null;
  whatsappConfigured: boolean;
  /** null = stato non letto (RPC assente o in errore). */
  linkStatus: 'none' | 'pending' | 'expired' | 'active' | null;
  displayNumber: string | null;
}

export function channelAccess(input: ChannelAccessInput): ChannelAccess {
  // Il banco di prova ha UN mittente predisposto dall'ambiente: la chat del titolare. Agli altri
  // profili della pasticceria di prova non si mostra un canale che per loro non c'è.
  if (input.telegramBenchOrgId && input.telegramBenchOrgId === input.organizationId) {
    return input.role === 'owner' ? { kind: 'telegram_test' } : { kind: 'none' };
  }
  if (!input.whatsappConfigured || input.linkStatus === null) return { kind: 'none' };
  if (input.linkStatus === 'active') {
    const digits = (input.displayNumber ?? '').replace(/\D/gu, '');
    return { kind: 'whatsapp_active', href: digits.length >= 8 ? `https://wa.me/${digits}` : null };
  }
  return ['owner', 'baker', 'viewer'].includes(input.role) ? { kind: 'whatsapp_link' } : { kind: 'none' };
}
