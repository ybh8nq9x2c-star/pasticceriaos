// =============================================================================
// <PageHeader> — intestazione pagina: titolo (unico h1), sottotitolo, azioni.
// =============================================================================

import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { cn } from '@/lib/utils';

export function PageHeader({
  title,
  subtitle,
  backHref,
  backLabel,
  action,
  actions,
  className,
}: {
  title: string;
  subtitle?: string;
  backHref?: string;
  backLabel?: string;
  /** Slot azioni a destra (alias storico). */
  action?: React.ReactNode;
  /** Slot azioni a destra. */
  actions?: React.ReactNode;
  className?: string;
}) {
  const right = actions ?? action;
  return (
    <header className={cn('pb-2 mb-6', className)}>
      {backHref && (
        <Link
          href={backHref}
          className="inline-flex min-h-[44px] items-center gap-1.5 text-sm text-ink-muted hover:text-ink transition-colors mb-1"
        >
          <ArrowLeft size={16} aria-hidden="true" />
          {backLabel ?? 'Indietro'}
        </Link>
      )}
      {/* Mobile: titolo sopra, azioni sotto a tutta larghezza (tap col pollice).
          Da sm in su: riga classica titolo a sinistra, azioni a destra. */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-ink leading-tight break-words lg:text-3xl">{title}</h1>
          {subtitle && <p className="text-sm text-ink-muted mt-1 break-words">{subtitle}</p>}
        </div>
        {right && (
          <div className="flex flex-col items-stretch gap-2 sm:shrink-0 sm:flex-row sm:items-center [&_a]:text-center">
            {right}
          </div>
        )}
      </div>
    </header>
  );
}
