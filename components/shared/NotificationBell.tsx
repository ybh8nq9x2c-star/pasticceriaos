// =============================================================================
// <NotificationBell> — campanella con conteggio alert reali (scorte critiche).
// Il conteggio arriva dal server via props: zero dati inventati.
// =============================================================================

import Link from 'next/link';
import { Bell } from 'lucide-react';
import { cn } from '@/lib/utils';

export function NotificationBell({
  count,
  href,
  label,
  className,
}: {
  count: number;
  href: string;
  /** Descrizione per screen reader, es. "3 ingredienti sotto soglia". */
  label: string;
  className?: string;
}) {
  return (
    <Link
      href={href}
      // UX-21: la campanella indica SOLO le scorte sotto soglia; gli altri avvisi
      // stanno in «Attività». Con zero non diciamo "nessuna notifica".
      aria-label={count > 0 ? label : 'Scorte: nessuna sotto soglia'}
      title="Scorte sotto soglia"
      className={cn(
        'relative inline-flex items-center justify-center w-10 h-10 coarse:w-11 coarse:h-11 rounded-lg text-ink-muted',
        'hover:text-ink hover:bg-surface-offset transition-colors',
        className,
      )}
    >
      <Bell size={18} aria-hidden="true" />
      {count > 0 && (
        <span
          aria-hidden="true"
          className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-danger text-danger-fg text-micro font-bold leading-[18px] text-center"
        >
          {count > 99 ? '99+' : count}
        </span>
      )}
    </Link>
  );
}
