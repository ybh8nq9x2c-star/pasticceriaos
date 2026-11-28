// =============================================================================
// <SourceStamp> — V7, nota vincolante 2: ogni sezione con dati dice fonte e
// orario. Ok ⇒ «Dati letti alle 07:43»; fonte giù ⇒ «Fonte non disponibile:
// <cosa> · tentativo delle 07:43» + «Riprova» (ricarica la pagina). Mai un
// vuoto che sembra vero. Server component (nessuno stato).
// =============================================================================

import { sourceStampText, type SectionSource } from '@/lib/source-status';
import { cn } from '@/lib/utils';

export function SourceStamp({
  source,
  retryHref,
  className,
  section,
}: {
  /** P8 round 2: nome della sezione a cui appartiene l'indicatore (data-section, verificato in e2e). */
  section?: string;
  source: SectionSource;
  /** Dove riprovare (di norma la pagina stessa). */
  retryHref?: string;
  className?: string;
}) {
  const down = source.state !== 'ok';
  return (
    <p
      data-testid="source-stamp"
      data-state={source.state}
      data-section={section}
      role={down ? 'status' : undefined}
      className={cn(
        'text-xs',
        down ? 'font-medium text-warning-strong' : 'text-ink-muted',
        className,
      )}
    >
      {sourceStampText(source)}
      {down && retryHref && (
        <>
          {' · '}
          <a href={retryHref} className="font-semibold text-primary underline-offset-2 hover:underline">
            Riprova
          </a>
        </>
      )}
    </p>
  );
}
