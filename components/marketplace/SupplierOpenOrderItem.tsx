// =============================================================================
// <SupplierOpenOrderItem> — un ordine aperto visto dal fornitore: pasticceria,
// riferimento, stato e prossimo comando. Stessa riga nella home (code) e nella
// scheda della pasticceria: le due pagine dicono la stessa cosa dello stesso ordine.
// =============================================================================

import Link from 'next/link';
import { StatusBadge } from './StatusBadge';
import { supplierNextStep } from '@/modules/marketplace/types';
import type { MarketplaceOrderFact } from '@/modules/reporting/types';
import { formatCurrency } from '@/lib/utils';

export function orderRef(id: string): string {
  return `#${id.slice(0, 8)}`;
}

export function shortDate(iso: string | null): string {
  return iso ? new Date(iso).toLocaleDateString('it-IT', { day: '2-digit', month: 'short', timeZone: 'Europe/Rome' }) : 'senza data';
}

export function SupplierOpenOrderItem({ order, href, showCustomer = true }: { order: MarketplaceOrderFact; href: string; showCustomer?: boolean }) {
  const step = supplierNextStep(order.status);
  return (
    <li data-testid="open-order" data-order-id={order.orderId}>
      <Link href={href} className="block bg-surface-2 rounded-xl border border-border p-3 sm:p-4 hover:border-[color:var(--color-primary-soft)] active:bg-surface-offset">
        <div className="flex items-start justify-between gap-3">
          <span className="min-w-0">
            {showCustomer && <span className="block font-semibold leading-tight truncate">{order.customerName ?? 'Pasticceria senza nome'}</span>}
            <span className="block text-xs text-ink-muted font-mono">Ordine {orderRef(order.orderId)} · {shortDate(order.submittedAt ?? order.createdAt)}</span>
          </span>
          <StatusBadge status={order.status} />
        </div>
        <div className="mt-2 flex items-center justify-between gap-3 text-sm">
          <span className="font-semibold text-primary">{step ? `${step.action} →` : 'Apri →'}</span>
          <span className="font-mono text-ink-muted">€{formatCurrency(order.totalValue)}</span>
        </div>
      </Link>
    </li>
  );
}
