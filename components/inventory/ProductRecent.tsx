import { Suspense } from 'react';
import { ArrowDownLeft, ArrowUpRight, History } from 'lucide-react';
import { Card } from '@/components/ui/Card';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { MovementSourceLink } from '@/components/inventory/MovementSourceLink';
import { sectionSource } from '@/lib/source-status';
import { formatQuantityFull } from '@/lib/units';
import { cn, UNIT_SHORT } from '@/lib/utils';
import { movementTypeLabel } from '@/modules/inventory/answer';
import { movementSource } from '@/modules/inventory/provenance';
import type { getStockCard } from '@/modules/inventory/service';

type Recent = NonNullable<Awaited<ReturnType<typeof getStockCard>>>['recent'];
type Read = NonNullable<Recent>;
const dateTime = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

async function Source({ row, references }: { row: Read['rows'][number]; references: Read['references'] }) {
  const { index } = await references;
  return <MovementSourceLink source={movementSource(row, index)} visibleLabel={movementTypeLabel(row.movementType)}
    className="block max-w-full [overflow-wrap:anywhere]" />;
}

async function Stamp({ recent, at, href }: { recent: Recent; at: string; href: string }) {
  const refs = await recent?.references;
  return <SourceStamp className="border-t border-divider px-4 py-2.5 sm:px-5" source={sectionSource([
    { label: 'registro movimenti', ok: recent !== null, at },
    { label: 'riferimenti dei movimenti', ok: !!refs && !refs.partial, at },
  ])} section="movimenti-scheda" retryHref={href} />;
}

export function ProductRecent({ recent, unit, href, at }: {
  recent: Recent; unit: string; href: string; at: string;
}) {
  return (
    <Card>
      {recent && !recent.rows.length && <p className="flex items-center gap-3 p-5 text-ink-muted">
        <History size={22} aria-hidden /> Nessun movimento registrato.
      </p>}
      {recent && recent.rows.length > 0 && (
        <ul className="divide-y divide-divider" data-testid="product-recent">
          {recent.rows.map(row => {
            const delta = Number(row.quantityDelta);
            const incoming = delta > 0;
            const Icon = incoming ? ArrowDownLeft : ArrowUpRight;
            const symbol = row.unit ? UNIT_SHORT[row.unit as keyof typeof UNIT_SHORT] ?? row.unit : unit;
            return (
              <li key={row.id} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 px-4 py-3.5 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:px-5">
                <span aria-hidden className={cn('hidden size-9 items-center justify-center rounded-full sm:flex',
                  incoming ? 'bg-success-light text-success-strong' : 'bg-surface-offset text-ink-muted')}>
                  <Icon size={19} />
                </span>
                <div className="flex min-w-0 flex-col [overflow-wrap:anywhere]">
                  <strong className="text-sm">{movementTypeLabel(row.movementType)}</strong>
                  <time className="tnum text-xs text-ink-muted" dateTime={row.createdAt}>{dateTime.format(new Date(row.createdAt))}</time>
                </div>
                <span className={cn('text-right text-lg font-bold tnum [overflow-wrap:anywhere] max-w-32 sm:max-w-44',
                  incoming ? 'text-success-strong' : 'text-ink')}>
                  {incoming && '+'}{formatQuantityFull(delta)} <span className="text-xs font-medium text-ink-muted">{symbol}</span>
                </span>
                <div className="col-span-full min-w-0 empty:hidden sm:col-start-2 sm:col-end-4">
                  <Suspense fallback={null}><Source row={row} references={recent.references} /></Suspense>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <Suspense fallback={null}><Stamp recent={recent} href={href} at={at} /></Suspense>
    </Card>
  );
}
