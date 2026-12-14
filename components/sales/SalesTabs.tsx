// =============================================================================
// components/sales/SalesTabs.tsx — collegamenti fra le tre letture commerciali.
// Vendite (in Analytics: scontrini, passato) · Ordini cliente (prenotazioni,
// futuro, dal Banco) · Cassa. Non è una voce di menu: «Vendite» non esiste più
// nella navigazione (ADR 015).
// =============================================================================

import Link from 'next/link';
import { cn } from '@/lib/utils';

const TABS = [
  { key: 'overview', href: '/analytics?vista=conti#vendite', label: 'Vendite' },
  { key: 'customers', href: '/customers', label: 'Ordini cliente' },
  { key: 'pos', href: '/sales/pos', label: 'Cassa' },
] as const;

export type SalesTabKey = (typeof TABS)[number]['key'];

export function SalesTabs({ active }: { active: SalesTabKey }) {
  return (
    <nav aria-label="Vendite, prenotazioni e cassa" className="flex flex-wrap gap-x-1 sm:flex-nowrap sm:overflow-x-auto border-b border-border mb-5">
      {TABS.map((t) => (
        <Link
          key={t.key}
          href={t.href}
          data-testid={`sales-tab-${t.key}`}
          aria-current={t.key === active ? 'page' : undefined}
          className={cn(
            // Stesse schede sottolineate di WarehouseTabs (docs/design/DESIGN_SYSTEM.md §4).
            'relative -mb-px whitespace-nowrap px-3 min-h-[44px] inline-flex items-center text-sm border-b-2 transition-colors',
            t.key === active
              ? 'border-ink text-ink font-bold'
              : 'border-transparent font-semibold text-ink-muted hover:text-ink hover:border-border',
          )}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
