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
import { LinkPending } from '@/components/ui/LinkPending';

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
      {/* Redesign D1: schede sottolineate (non pillole). La scheda attiva è testo ink 700 con barra 2 px. */}
      <nav aria-label="Viste del magazzino" data-testid="warehouse-tabs" className="flex flex-wrap gap-x-1 sm:flex-nowrap sm:overflow-x-auto border-b border-border mb-5">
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
                'relative -mb-px whitespace-nowrap px-3 min-h-[44px] inline-flex items-center gap-1.5 text-sm border-b-2 transition-colors',
                'focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus',
                isActive
                  ? 'border-ink text-ink font-bold'
                  : 'border-transparent font-semibold text-ink-muted hover:text-ink hover:border-border',
              )}
            >
              {v.label}
              {!isActive && <LinkPending />}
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
