// =============================================================================
// components/catalog/PriceOriginLine.tsx — origine del prezzo (V4).
// Link solo verso una fonte registrata (ordine o listino). «Inserito a mano o
// di origine non registrata» resta testo: non c'è niente da aprire.
// =============================================================================

import Link from 'next/link';
import type { PriceOrigin } from '@/modules/catalog/price-origin';
import { cn } from '@/lib/utils';

export function PriceOriginLine({
  origin,
  compact = false,
  className,
}: {
  origin: PriceOrigin;
  /** In tabella: solo la riga principale, senza nota. */
  compact?: boolean;
  className?: string;
}) {
  const tone =
    origin.kind === 'order' || origin.kind === 'price_list' ? 'text-ink'
      : origin.kind === 'missing' || origin.kind === 'unavailable' ? 'text-warning-strong'
      : 'text-ink-muted';
  return (
    <span className={cn('flex flex-col gap-0.5 text-xs', className)} data-testid="price-origin" data-kind={origin.kind}>
      {origin.href ? (
        <Link href={origin.href} className="font-semibold text-primary hover:underline" data-testid="price-origin-link">
          {origin.label} →
        </Link>
      ) : (
        <span className={cn('font-semibold', tone)}>{origin.label}</span>
      )}
      {!compact && origin.note && <span className="text-ink-muted">{origin.note}</span>}
    </span>
  );
}
