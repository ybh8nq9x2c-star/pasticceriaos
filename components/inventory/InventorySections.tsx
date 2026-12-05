// =============================================================================
// V7 Magazzino — toggle «Materie prime / Banco» e «Contati oggi» (nota
// vincolante 3 del firm-off S3). Server components.
//   «Contati oggi» = rettifiche del giorno (ora di Roma): materie prime =
//   movimenti `manual_adjustment` di oggi; banco = rettifiche manuali dei finiti
//   e scarti registrati con la chiusura banco (072).
// =============================================================================

import Link from 'next/link';
import { LinkPending } from '@/components/ui/LinkPending';
import { SourceStamp } from '@/components/ui/SourceStamp';
import type { SectionSource } from '@/lib/source-status';
import { romeTime } from '@/lib/source-status';
import { formatQuantity } from '@/components/ui/QuantityFact';
import { UNIT_SHORT, cn } from '@/lib/utils';

export type InventorySection = 'materie' | 'banco';

export function InventorySectionToggle({ current }: { current: InventorySection }) {
  const tabs: { key: InventorySection; label: string; href: string }[] = [
    { key: 'materie', label: 'Materie prime', href: '/inventory' },
    { key: 'banco', label: 'Banco', href: '/inventory?sezione=banco' },
  ];
  return (
    <nav aria-label="Cosa cerchi" className="grid grid-cols-2 gap-1 rounded-xl bg-surface-offset p-1 sm:inline-grid sm:w-auto" data-testid="inventory-section-toggle">
      {tabs.map((t) => (
        <Link
          key={t.key}
          href={t.href}
          aria-current={t.key === current ? 'page' : undefined}
          className={cn(
            'relative flex min-h-[44px] items-center justify-center rounded-lg px-5 text-sm transition-colors',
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

export interface TodayCountRow {
  id: string;
  itemId: string;
  name: string;
  delta: number;
  unit: string;
  note: string | null;
  at: string;
  kind: 'rettifica' | 'chiusura';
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
  return (
    <div data-testid="today-counts" className="rounded-xl border border-border bg-surface-2">
      <details>
        <summary className="min-h-[44px] rounded-xl px-4 py-2.5 text-sm font-semibold text-primary hover:bg-surface-offset">
          Contati oggi · {rows === null ? 'non disponibile' : `${rows.length} ${rows.length === 1 ? 'rettifica' : 'rettifiche'}`}
        </summary>
        <p className="px-4 py-2 text-xs text-ink-muted">
          {section === 'materie'
            ? 'Rettifiche del giorno: conteggi che hanno portato il registrato a quanto c’era davvero.'
            : 'Rettifiche del giorno al banco e invenduto registrato con la chiusura.'}
        </p>
        {rows && rows.length === 0 && <p className="px-4 py-4 text-sm text-ink-muted">Nessun conteggio registrato oggi.</p>}
        {rows && rows.length > 0 && (
          <ul className="divide-y divide-divider">
            {rows.map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                <span className="shrink-0 font-mono text-xs text-ink-muted tnum">{romeTime(r.at)}</span>
                <Link
                  href={`/inventory/scheda/${section === 'materie' ? 'materia' : 'finito'}/${r.itemId}`}
                  className="flex min-h-[44px] min-w-0 flex-1 flex-col justify-center break-words font-medium text-ink hover:text-primary"
                >
                  {r.name}
                  <span className="block text-xs font-normal text-ink-muted">
                    {r.kind === 'chiusura' ? 'Chiusura banco' : 'Rettifica'}
                    {r.note && r.kind === 'rettifica' ? ` · ${r.note}` : ''}
                  </span>
                </Link>
                <span className={cn('font-mono font-semibold tnum whitespace-nowrap', r.delta < 0 ? 'text-warning-strong' : 'text-ink')}>
                  {r.delta > 0 ? '+' : r.delta < 0 ? '−' : ''}{formatQuantity(Math.abs(r.delta))} {unit(r.unit)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </details>
      <SourceStamp source={source} retryHref={retryHref} section="contati-oggi" className="px-4 py-2 border-t border-divider" />
    </div>
  );
}
