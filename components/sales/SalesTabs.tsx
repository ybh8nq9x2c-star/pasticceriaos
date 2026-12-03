// =============================================================================
// components/sales/SalesTabs.tsx — collegamenti fra le tre letture commerciali.
// Vendite (in Analytics: scontrini, passato) · Ordini cliente (prenotazioni,
// futuro, dal Banco) · Cassa. Non è una voce di menu: «Vendite» non esiste più
// nella navigazione (ADR 015).
// =============================================================================

import Link from 'next/link';
import { cn } from '@/lib/utils';

const TABS = [
  { key: 'overview', href: '/analytics#vendite', label: 'Vendite' },
  { key: 'customers', href: '/customers', label: 'Ordini cliente' },
  { key: 'pos', href: '/sales/pos', label: 'Cassa' },
] as const;

export type SalesTabKey = (typeof TABS)[number]['key'];

export function SalesTabs({ active }: { active: SalesTabKey }) {
  return (
    <nav aria-label="Vendite, prenotazioni e cassa" className="flex gap-1.5 overflow-x-auto -mx-1 px-1 mb-5">
      {TABS.map((t) => (
        <Link
          key={t.key}
          href={t.href}
          data-testid={`sales-tab-${t.key}`}
          aria-current={t.key === active ? 'page' : undefined}
          className={cn(
            'whitespace-nowrap rounded-full px-3.5 min-h-[44px] inline-flex items-center text-sm border transition-colors',
            t.key === active
              ? 'bg-primary-light text-primary border-primary-soft font-semibold'
              : 'border-border text-ink-muted hover:bg-surface-offset',
          )}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
