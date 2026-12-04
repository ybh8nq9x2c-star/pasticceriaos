// =============================================================================
// <ActivityLink> — accesso al feed «Attività» (UX-21) con il numero di avvisi
// non letti. Distinto dalla campanella, che resta per le scorte sotto soglia.
// =============================================================================

import Link from 'next/link';
import { Activity } from 'lucide-react';
import { cn } from '@/lib/utils';

export function ActivityLink({ unread, className }: { unread: number; className?: string }) {
  return (
    <Link
      href="/activity"
      aria-label={unread > 0 ? `Attività: ${unread} da leggere` : 'Attività'}
      title="Attività"
      className={cn(
        'relative inline-flex items-center justify-center w-10 h-10 coarse:w-11 coarse:h-11 rounded-lg text-ink-muted',
        'hover:text-ink hover:bg-surface-offset transition-colors',
        className,
      )}
    >
      <Activity size={18} aria-hidden="true" />
      {unread > 0 && (
        <span
          aria-hidden="true"
          className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-primary text-primary-fg text-micro font-bold leading-[18px] text-center"
        >
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </Link>
  );
}
