// =============================================================================
// components/warehouse/WarehouseTabs.tsx — le viste interne di «Magazzino».
// Scorte · Ordini · Ricevimenti · Documenti · Movimenti: un solo accesso nel
// menu, cinque viste riconoscibili. Ogni scheda riporta al filtro usato l'ultima
// volta in quella vista; la scheda attiva torna alla vista senza filtri.
// Server Component: i collegamenti funzionano senza JavaScript.
// =============================================================================

import Link from 'next/link';
import { cookies } from 'next/headers';
import { cn } from '@/lib/utils';
import { WAREHOUSE_VIEWS, filterCookieName, rememberedQuery, viewHref, type WarehouseViewKey } from '@/lib/warehouse-views';
import { RememberFilters } from './RememberFilters';

export async function WarehouseTabs({
  active,
  query = '',
  attention = {},
}: {
  active: WarehouseViewKey;
  /** Filtri correnti della vista attiva (lib/warehouse-views.filtersQuery). */
  query?: string;
  /** Quante cose aspettano in una vista (es. documenti da verificare). Solo se > 0. */
  attention?: Partial<Record<WarehouseViewKey, number>>;
}) {
  const jar = await cookies();
  return (
    <>
      <nav aria-label="Viste del magazzino" data-testid="warehouse-tabs" className="flex gap-1.5 overflow-x-auto -mx-1 px-1 pb-1 mb-5">
        {WAREHOUSE_VIEWS.map((v) => {
          const isActive = v.key === active;
          const count = attention[v.key] ?? 0;
          return (
            <Link
              key={v.key}
              href={viewHref(v.key, rememberedQuery(v.key, jar.get(filterCookieName(v.key))?.value), isActive)}
              data-testid={`warehouse-tab-${v.key}`}
              aria-current={isActive ? 'page' : undefined}
              className={cn(
                'whitespace-nowrap rounded-full px-3.5 min-h-[44px] inline-flex items-center gap-1.5 text-sm border transition-colors',
                'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
                isActive
                  ? 'bg-primary-light text-primary border-primary-soft font-semibold'
                  : 'border-border text-ink-muted hover:bg-surface-offset',
              )}
            >
              {v.label}
              {count > 0 && (
                <span className="tnum rounded-full bg-warning-light px-1.5 text-xs font-semibold text-warning-strong" data-testid={`warehouse-tab-${v.key}-count`}>
                  {count}<span className="sr-only"> da guardare</span>
                </span>
              )}
            </Link>
          );
        })}
      </nav>
      <RememberFilters cookie={filterCookieName(active)} query={query} />
    </>
  );
}
