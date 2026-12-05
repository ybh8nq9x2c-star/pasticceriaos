// =============================================================================
// modules/whatsapp/access.ts — l'accesso al canale mostrato sulla home.
//
// Puro e testato. La home dice del canale solo ciò che è vero in questo
// ambiente e per QUESTA persona: la chat di prova Telegram quando l'ha collegata
// lei, WhatsApp quando è configurato. Se niente è configurato, o lo stato del
// collegamento non si legge, non mostra nulla: la home resta consultabile.
// Sul solo banco Telegram, a chi non ha collegato la propria chat dice come farlo (telegram_link).
// =============================================================================

export type ChannelAccess =
  | { kind: 'none' }
  /** Banco di prova (solo stack locale): stesso motore, canale di test. */
  | { kind: 'telegram_test' }
  /** Banco di prova acceso, WhatsApp non configurato, chat di QUESTA persona non collegata (stato letto). */
  | { kind: 'telegram_link' }
  /** Numero collegato: si scrive al numero business. `href` null se il numero non è pubblicato. */
  | { kind: 'whatsapp_active'; href: string | null }
  /** Configurato ma non collegato: ognuno collega il proprio numero, dal sito (ADR 015). */
  | { kind: 'whatsapp_link' };

export interface ChannelAccessInput {
  role: string;
  /** Banco di prova Telegram acceso in questo ambiente (solo stack locale). */
  telegramBench: boolean;
  /** Collegamento Telegram di QUESTA persona; null = non letto. */
  telegramLinkStatus: 'none' | 'pending' | 'expired' | 'active' | null;
  whatsappConfigured: boolean;
  /** null = stato non letto (RPC assente o in errore). */
  linkStatus: 'none' | 'pending' | 'expired' | 'active' | null;
  displayNumber: string | null;
}

export function channelAccess(input: ChannelAccessInput): ChannelAccess {
  // Dalla 095 il banco di prova non ha più un mittente predisposto: la chat di prova si annuncia solo
  // a chi l'ha collegata con il proprio account. Agli altri vale ciò che è vero per WhatsApp.
  if (input.telegramBench && input.telegramLinkStatus === 'active') return { kind: 'telegram_test' };
  // Redesign §8 (revocabile, vedi docs/design/DESIGN_HANDOFF.md): dove il solo canale dell'ambiente è il
  // banco di prova, chi non ha collegato la propria chat lo vede detto, con il passo per collegarla.
  // Solo con uno stato LETTO: se la lettura fallisce (null) non si dice nulla, come prima.
  if (!input.whatsappConfigured && input.telegramBench && input.telegramLinkStatus !== null
    && ['owner', 'baker', 'viewer'].includes(input.role)) return { kind: 'telegram_link' };
  if (!input.whatsappConfigured || input.linkStatus === null) return { kind: 'none' };
  if (input.linkStatus === 'active') {
    const digits = (input.displayNumber ?? '').replace(/\D/gu, '');
    return { kind: 'whatsapp_active', href: digits.length >= 8 ? `https://wa.me/${digits}` : null };
  }
  return ['owner', 'baker', 'viewer'].includes(input.role) ? { kind: 'whatsapp_link' } : { kind: 'none' };
}
