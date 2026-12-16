// =============================================================================
// components/warehouse/WarehouseTabs.tsx — le viste interne di «Magazzino».
// Scorte, Ordini e Documenti. Ogni scheda riporta al filtro usato l'ultima
// volta in quella vista; la scheda attiva torna alla vista senza filtri.
// Server Component: i collegamenti funzionano senza JavaScript.
// =============================================================================

import Link from 'next/link';
import { cookies } from 'next/headers';
import { Boxes, Files, ShoppingCart } from 'lucide-react';
import { cn } from '@/lib/utils';
import { WAREHOUSE_VIEWS, filterCookieName, rememberedQuery, viewHref, type WarehouseViewKey } from '@/lib/warehouse-views';
import { RememberFilters } from './RememberFilters';
import { LinkPending } from '@/components/ui/LinkPending';

const icons = { scorte: Boxes, ordini: ShoppingCart, documenti: Files };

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
      <nav aria-label="Viste del magazzino" data-testid="warehouse-tabs" className="mb-4 flex flex-wrap items-end justify-between border-b border-border sm:flex-nowrap sm:justify-start sm:gap-1 sm:overflow-x-auto">
        {WAREHOUSE_VIEWS.map((v) => {
          const Icon = icons[v.key];
          const isActive = v.key === active;
          const count = attention[v.key] ?? 0;
          return (
            <Link
              key={v.key}
              prefetch={false}
              href={viewHref(v.key, rememberedQuery(v.key, jar.get(filterCookieName(v.key))?.value), isActive)}
              data-testid={`warehouse-tab-${v.key}`}
              aria-current={isActive ? 'page' : undefined}
              className={cn(
                'relative inline-flex min-h-11 grow items-center justify-center gap-1.5 border-b-2 px-1 text-sm transition-colors sm:grow-0 sm:px-3',
                'focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus',
                isActive
                  ? 'border-ink text-ink font-bold'
                  : 'border-transparent font-semibold text-ink-muted hover:text-ink hover:border-border',
              )}
            >
              <Icon size={17} aria-hidden="true" className="hidden shrink-0 md:block" />{v.label}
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
