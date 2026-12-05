// =============================================================================
// <ChannelChip> — accesso al canale, riconoscibile e discreto.
// Mostra solo ciò che è vero in questo ambiente (modules/whatsapp/access.ts):
// Telegram (produzione o banco di prova: chat collegata o da collegare), WhatsApp
// collegato, oppure l'invito a collegare il proprio numero (ogni membro, ADR 015). Se non
// c'è nulla da dire non occupa spazio: la console si consulta comunque.
//
// Due forme, stesse parole (redesign §8): `chip` sulla home, `nav` nel piede della
// sidebar e nel menu «Altro» del telefono. Nessun banner permanente.
// =============================================================================

import Link from 'next/link';
import { MessageCircle } from 'lucide-react';
import type { ChannelAccess } from '@/modules/whatsapp/access';
import { cn } from '@/lib/utils';

type Copy = { text: string; href: string | null; external?: boolean; channel: string; action: boolean };

/** Le parole del canale: uniche per home, sidebar e menu, così dicono la stessa cosa. */
export function channelCopy(access: ChannelAccess): Copy | null {
  switch (access.kind) {
    case 'none':
      return null;
    case 'telegram_test':
      return { text: 'Chat di prova: Telegram', href: null, channel: 'telegram-test', action: false };
    case 'telegram_link':
      return { text: 'Collega la chat di prova', href: '/settings', channel: 'telegram-link', action: true };
    case 'telegram_active':
      return { text: 'Scrivi su Telegram', href: access.href, external: true, channel: 'telegram', action: true };
    case 'telegram_connect':
      return { text: 'Collega Telegram', href: '/settings', channel: 'telegram-connect', action: true };
    case 'whatsapp_link':
      return { text: 'Collega WhatsApp', href: '/settings', channel: 'whatsapp-link', action: true };
    case 'whatsapp_active':
      return access.href
        ? { text: 'Scrivi su WhatsApp', href: access.href, external: true, channel: 'whatsapp', action: true }
        : { text: 'WhatsApp collegato', href: null, channel: 'whatsapp', action: false };
  }
}

// Discreto: una riga di testo con icona. Il bersaglio resta di 44 px in altezza.
const chip = 'f0b-label inline-flex min-h-[44px] items-center gap-1.5 font-medium';

export function ChannelChip({
  access,
  variant = 'chip',
  collapsed = false,
}: {
  access: ChannelAccess;
  variant?: 'chip' | 'nav';
  /** Sidebar a icone (lg): solo icona, il testo resta nel nome accessibile. */
  collapsed?: boolean;
}) {
  const copy = channelCopy(access);
  if (!copy) return null;
  const icon = <MessageCircle size={variant === 'nav' ? 18 : 16} aria-hidden="true" className="shrink-0" />;
  const testId = variant === 'chip' ? 'home-channel' : 'nav-channel';
  const className = variant === 'chip'
    ? cn(chip, copy.action ? 'text-primary link' : 'text-ink-muted')
    : cn(
      'flex min-h-[44px] items-center gap-2.5 rounded-lg px-3 text-sm',
      collapsed && 'justify-center',
      copy.action ? 'font-semibold text-ink hover:bg-surface-offset' : 'text-ink-muted',
    );
  const label = collapsed ? <span className="sr-only">{copy.text}</span> : <span className="min-w-0 break-words">{copy.text}</span>;

  if (!copy.href) {
    return <p data-testid={testId} data-channel={copy.channel} title={collapsed ? copy.text : undefined} className={className}>{icon}{label}</p>;
  }
  if (copy.external) {
    return <a href={copy.href} target="_blank" rel="noopener noreferrer" data-testid={testId} data-channel={copy.channel} title={collapsed ? copy.text : undefined} className={className}>{icon}{label}</a>;
  }
  return <Link href={copy.href} data-testid={testId} data-channel={copy.channel} title={collapsed ? copy.text : undefined} className={className}>{icon}{label}</Link>;
}
