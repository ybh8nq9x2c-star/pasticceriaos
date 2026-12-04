// =============================================================================
// components/catalog/PriceOriginLine.tsx — origine del prezzo (V4 → ADR 007).
// L'origine è l'ultimo evento del registro prezzi (069). Link solo verso un
// documento registrato (fattura o ordine). «Inserito a mano» e «di origine non
// registrata» restano testo: non c'è niente da aprire.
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
    origin.kind === 'missing' || origin.kind === 'unavailable' ? 'text-warning-strong'
      : origin.kind === 'unknown' ? 'text-ink-muted'
      : 'text-ink';
  return (
    <span className={cn('flex flex-col gap-0.5 text-xs', className)} data-testid="price-origin" data-kind={origin.kind}>
      {origin.href ? (
        <Link href={origin.href} className="inline-flex min-h-[44px] items-center font-semibold text-primary link fine:min-h-0" data-testid="price-origin-link">
          {origin.label} →
        </Link>
      ) : (
        <span className={cn('font-semibold', tone)}>{origin.label}</span>
      )}
      {!compact && origin.note && <span className="text-ink-muted">{origin.note}</span>}
    </span>
  );
}
