// =============================================================================
// <ChannelChip> — accesso al canale, riconoscibile e discreto.
// Mostra solo ciò che è vero in questo ambiente (modules/whatsapp/access.ts):
// il banco di prova Telegram (chat del titolare), WhatsApp collegato, oppure l'invito
// a collegare il proprio numero (ogni membro, ADR 015). Se non c'è nulla da dire non occupa spazio: la home si
// consulta comunque. Server component.
// =============================================================================

import Link from 'next/link';
import { MessageCircle } from 'lucide-react';
import type { ChannelAccess } from '@/modules/whatsapp/access';

// Discreto: una riga di testo con icona. Il bersaglio resta di 44 px in altezza.
const chip = 'f0b-label inline-flex min-h-[44px] items-center gap-1.5 font-medium';

export function ChannelChip({ access }: { access: ChannelAccess }) {
  if (access.kind === 'none') return null;
  const icon = <MessageCircle size={16} aria-hidden="true" className="shrink-0" />;
  if (access.kind === 'telegram_test') {
    return <p data-testid="home-channel" data-channel="telegram-test" className={`${chip} text-ink-muted`}>{icon} Chat di prova: Telegram</p>;
  }
  if (access.kind === 'whatsapp_link') {
    return <Link href="/settings" data-testid="home-channel" data-channel="whatsapp-link" className={`${chip} text-primary hover:underline`}>{icon} Collega WhatsApp</Link>;
  }
  return access.href ? (
    <a href={access.href} target="_blank" rel="noopener noreferrer" data-testid="home-channel" data-channel="whatsapp" className={`${chip} text-primary hover:underline`}>{icon} Scrivi su WhatsApp</a>
  ) : (
    <p data-testid="home-channel" data-channel="whatsapp" className={`${chip} text-ink-muted`}>{icon} WhatsApp collegato</p>
  );
}
