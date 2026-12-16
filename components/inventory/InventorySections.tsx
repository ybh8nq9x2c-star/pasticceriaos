// =============================================================================
// V7 Magazzino — toggle «Materie prime / Banco» e «Contati oggi» (nota
// vincolante 3 del firm-off S3). Server components.
//   Materie prime: rettifiche. Banco: una riga per rilevazione in counter_counts (092).
// =============================================================================

import Link from 'next/link';
import { LinkPending } from '@/components/ui/LinkPending';
import { SourceStamp } from '@/components/ui/SourceStamp';
import type { SectionSource } from '@/lib/source-status';
import { romeTime } from '@/lib/source-status';
import { formatQuantityFull } from '@/lib/units';
import { UNIT_SHORT, cn } from '@/lib/utils';
import type { TodayCountRow } from '@/modules/inventory/types';

export type InventorySection = 'materie' | 'banco';

export function InventorySectionToggle({ current }: { current: InventorySection }) {
  const tabs: { key: InventorySection; label: string; href: string }[] = [
    { key: 'materie', label: 'Materie prime', href: '/inventory' },
    { key: 'banco', label: 'Banco', href: '/inventory?sezione=banco' },
  ];
  return (
    <nav aria-label="Cosa cerchi" className="inline-flex min-w-0 items-center rounded-xl bg-surface-offset p-0.5" data-testid="inventory-section-toggle">
      {tabs.map((t) => (
        <Link
          key={t.key}
          prefetch={false}
          href={t.href}
          aria-current={t.key === current ? 'page' : undefined}
          className={cn(
            'relative flex min-h-11 items-center justify-center rounded-lg px-2.5 text-center text-xs transition-colors sm:px-4 sm:text-sm',
            // Segmentato: la scelta attiva è un riquadro chiaro sul binario neutro, testo 700.
            t.key === current ? 'bg-surface-2 font-bold text-ink shadow-sm' : 'font-semibold text-ink-muted hover:text-ink',
          )}
        >
          {t.label}
          <LinkPending />
        </Link>
      ))}
    </nav>
  );
}

export function TodayCounts({
  section,
  rows,
  source,
  retryHref,
}: {
  section: InventorySection;
  rows: TodayCountRow[] | null;
  source: SectionSource;
  retryHref: string;
}) {
  const unit = (u: string) => (u === 'pz' ? 'pz' : (UNIT_SHORT as Record<string, string>)[u] ?? u);
  const countLabel = section === 'banco' ? 'Contati oggi' : 'Rettifiche di oggi';
  const total = rows === null ? 'non disponibile' : section === 'banco'
    ? `${rows.length} ${rows.length === 1 ? 'conteggio' : 'conteggi'}`
    : rows.length;
  return (
    <div data-testid="today-counts" className="rounded-xl border border-border bg-surface-2">
      <details>
        <summary className="min-h-[44px] rounded-xl px-4 py-2.5 text-sm font-semibold text-primary hover:bg-surface-offset">
          {countLabel} · {total}
        </summary>
        <p className="px-4 py-2 text-xs text-ink-muted">
          {section === 'materie'
            ? 'Qui vedi solo i conteggi che hanno modificato la giacenza.'
            : 'Ogni riga riporta un conteggio della chiusura, anche se la giacenza è rimasta invariata.'}
        </p>
        {rows && rows.length === 0 && <p className="px-4 py-4 text-sm text-ink-muted">
          {section === 'banco' ? 'Nessun conteggio registrato oggi.' : 'Nessuna rettifica registrata oggi.'}
        </p>}
        {rows && rows.length > 0 && (
          <ul className="divide-y divide-divider">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm">
                <span className="shrink-0 font-mono text-xs text-ink-muted tnum">{romeTime(r.at)}</span>
                <Link
                  prefetch={false}
                  href={`/inventory/scheda/${section === 'materie' ? 'materia' : 'finito'}/${r.itemId}`}
                  className="flex min-h-[44px] min-w-0 grow basis-36 flex-col justify-center break-words font-medium text-ink hover:text-primary"
                >
                  {r.name}
                  <span className="block text-xs font-normal text-ink-muted">
                    {r.kind === 'chiusura' ? 'Chiusura banco' : 'Rettifica'}
                    {r.kind === 'rettifica' && r.note ? ` · ${r.note}` : ''}
                  </span>
                </Link>
                {r.kind === 'chiusura' ? <span className="tnum">
                  Contati {formatQuantityFull(r.counted)} · scartati {formatQuantityFull(r.wasted)} · conservati {formatQuantityFull(r.kept)}
                  {r.difference !== 0 && <span className="block text-xs text-ink-muted">
                    Rettifica {r.difference > 0 ? '+' : ''}{formatQuantityFull(r.difference)} pz
                  </span>}
                </span> : <span className={cn('font-mono font-semibold tnum whitespace-nowrap', r.delta < 0 ? 'text-warning-strong' : 'text-ink')}>
                  {r.delta > 0 ? '+' : r.delta < 0 ? '−' : ''}{formatQuantityFull(Math.abs(r.delta))} {unit(r.unit)}
                </span>}
              </li>
            ))}
          </ul>
        )}
      </details>
      <SourceStamp source={source} retryHref={retryHref} section="contati-oggi" className="px-4 py-2 border-t border-divider" />
    </div>
  );
}
