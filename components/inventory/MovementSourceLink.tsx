// =============================================================================
// components/inventory/MovementSourceLink.tsx — fonte di un movimento (V4).
// Uno solo per tutti gli elenchi: lista movimenti, scheda ingrediente, scheda
// risposta V3, resoconto di produzione. Server Component.
//
// Link SOLO quando la fonte è stata riletta (stessa org, RLS): altrimenti
// l'etichetta resta testo. Rettifica e scarto non hanno pagina: si vede il motivo.
// =============================================================================

import Link from 'next/link';
import type { MovementSource } from '@/modules/inventory/provenance';
import { cn } from '@/lib/utils';

export function MovementSourceLink({
  source,
  visibleLabel,
  showNote = true,
  className,
}: {
  source: MovementSource;
  /** Etichetta già presente nella stessa riga. I riferimenti restano sempre visibili. */
  visibleLabel?: string;
  showNote?: boolean;
  className?: string;
}) {
  const repeated = visibleLabel === source.label && !source.href && !source.document?.href && !source.unresolved;
  if (repeated && !(showNote && source.note)) return null;
  return (
    <span className={cn('inline-flex flex-col gap-0.5 text-xs', className)} data-testid="movement-source">
      {!repeated && <span className="inline-flex flex-wrap items-center gap-x-2">
        {source.href ? (
          <Link href={source.href} prefetch={false} className="inline-flex min-h-[44px] items-center font-semibold text-primary link fine:min-h-0" data-testid="movement-source-link">
            {source.label} →
          </Link>
        ) : (
          <span className={cn('font-semibold', source.unresolved ? 'text-warning-strong' : 'text-ink')}>{source.label}</span>
        )}
        {source.document?.href && (
          <Link href={source.document.href} prefetch={false} className="text-primary link" data-testid="movement-source-document">
            {source.document.label} →
          </Link>
        )}
      </span>}
      {showNote && source.note && (
        <span className="text-ink-muted" data-testid="movement-source-note">
          {source.kind === 'adjustment' || source.kind === 'waste' ? 'Motivo: ' : ''}
          {source.note}
        </span>
      )}
    </span>
  );
}
