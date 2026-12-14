// =============================================================================
// <ActivityLink> — accesso al feed «Avvisi» (UX-21) con il numero di messaggi
// non letti. Distinto dalla campanella, che resta per le scorte sotto soglia.
// =============================================================================

import Link from 'next/link';
import { CUSTOMER_NOTICES } from '@/components/layout/navConfig';
import { cn } from '@/lib/utils';

export function ActivityLink({ unread, active }: { unread: number; active: boolean }) {
  const { href, label, icon: Icon } = CUSTOMER_NOTICES;
  return (
    <Link
      href={href}
      aria-label={unread > 0 ? `${label}: ${unread} da leggere` : label}
      aria-current={active ? 'page' : undefined}
      title={label}
      className={cn(
        'relative inline-flex items-center justify-center min-w-10 h-10 coarse:min-w-11 coarse:h-11 rounded-lg text-sm transition-colors xl:gap-1.5 xl:px-2',
        active ? 'bg-primary-light text-ink' : 'text-ink-muted hover:text-ink hover:bg-surface-offset',
      )}
    >
      <Icon size={18} aria-hidden="true" />
      <span className="hidden xl:inline">{label}</span>
      {unread > 0 && (
        <span
          aria-hidden="true"
          className="absolute -top-0.5 -right-0.5 min-w-5 h-5 px-1 rounded-full bg-primary text-primary-fg text-xs font-bold leading-5 text-center xl:static"
        >
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </Link>
  );
}
