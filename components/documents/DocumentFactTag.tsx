// =============================================================================
// <DocumentFactTag> — stato di un documento con le etichette uniformi (V1):
// «Da verificare» (da confrontare / N differenze), «Registrato» (confrontato
// con l'ordine). Archiviato resta fuori dai tre stati. Badge + motivo testuale.
// =============================================================================

import type { DocumentStatus } from '@/lib/database.types';
import { FACT_BADGE, documentFact } from '@/lib/fact-state';
import { Badge } from '@/components/ui/Badge';
import { cn } from '@/lib/utils';

export function DocumentFactTag({
  status,
  openAnomalies,
  size = 'md',
  align = 'start',
  className,
}: {
  status: DocumentStatus;
  openAnomalies: number;
  size?: 'sm' | 'md';
  align?: 'start' | 'end';
  className?: string;
}) {
  const f = documentFact(status, openAnomalies);
  return (
    <span
      className={cn(
        'inline-flex flex-col gap-0.5',
        align === 'end' ? 'items-end text-right' : 'items-start',
        className,
      )}
    >
      <Badge variant={f ? (status === 'anomaly' ? 'danger' : FACT_BADGE[f.state]) : 'neutral'} size={size}>
        {f ? f.label : 'Archiviato'}
      </Badge>
      {f && <span className="text-xs text-ink-muted">{f.detail}</span>}
    </span>
  );
}
