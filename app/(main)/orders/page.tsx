// =============================================================================
// app/(main)/orders/page.tsx
// Lista ordini d'acquisto — Server Component.
// =============================================================================

import type { Metadata } from 'next';
import Link from 'next/link';
import { listOrders } from '@/modules/ordering/service';
import { listSuppliersWithChannel } from '@/modules/catalog/service';
import { PageHeader } from '@/components/ui/PageHeader';
import { EmptyState } from '@/components/ui/EmptyState';
import { OrdersMobileList } from '@/components/orders/OrdersMobileList';
import { OrdersDesktopTable } from '@/components/orders/OrdersDesktopTable';
import { WarehouseTabs } from '@/components/warehouse/WarehouseTabs';
import { filtersQuery } from '@/lib/warehouse-views';
import type { OrderStatus } from '@/lib/database.types';
import { ShoppingCart } from 'lucide-react';

export const metadata: Metadata = { title: 'Ordini · Magazzino' };

// Viste per stato: un ordine sta in una sola. «In arrivo» = inviato e non ancora tutto ricevuto.
const STATES: { key: string; label: string; statuses: readonly OrderStatus[] }[] = [
  { key: 'bozze', label: 'Bozze', statuses: ['draft'] },
  { key: 'in_arrivo', label: 'In arrivo', statuses: ['sent', 'confirmed', 'partial'] },
  { key: 'ricevuti', label: 'Ricevuti', statuses: ['received'] },
  { key: 'annullati', label: 'Annullati', statuses: ['cancelled'] },
];
const norm = (v: string) => v.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

export default async function OrdersPage(props: { searchParams: Promise<{ stato?: string; q?: string }> }) {
  const searchParams = await props.searchParams;
  const state = STATES.find((s) => s.key === searchParams.stato) ?? null;
  const q = (searchParams.q ?? '').trim().slice(0, 80);
  const [allOrders, suppliersWithChannel] = await Promise.all([
    listOrders(),
    listSuppliersWithChannel().catch(() => []),
  ]);
  // Fornitori COLLEGATI: le loro bozze non si inviano via email (si convertono
  // in ordini condivisi dal dettaglio) → escluse dall'invio massivo.
  const connectedSupplierIds = suppliersWithChannel
    .filter((s) => s.channel === 'bakeryos')
    .map((s) => s.id);

  const orders = allOrders.filter((o) => (!state || state.statuses.includes(o.status)) && (!q || norm(o.supplierName).includes(norm(q))));
  const hrefFor = (key: string | null) => {
    const p = new URLSearchParams();
    if (key) p.set('stato', key);
    if (q) p.set('q', q);
    const s = p.toString();
    return s ? `/orders?${s}` : '/orders';
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-5xl mx-auto">
      <PageHeader
        title="Ordini d'acquisto"
        subtitle={state || q ? `${orders.length} di ${allOrders.length} ordini` : `${orders.length} ordine/i`}
        action={
          <Link
            href="/orders/new"
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2.5 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover transition-colors"
          >
            + Nuovo ordine
          </Link>
        }
      />

      <WarehouseTabs active="ordini" query={filtersQuery('ordini', searchParams)} />

      {allOrders.length > 0 && (
        <div className="mb-4 space-y-3">
          <form method="get" className="flex flex-wrap items-end gap-2" data-testid="orders-search" role="search">
            {state && <input type="hidden" name="stato" value={state.key} />}
            <label className="flex-1 min-w-[min(12rem,100%)] text-xs font-semibold text-ink-muted">
              Cerca per fornitore
              <input type="search" name="q" defaultValue={q} maxLength={80} placeholder="Es. Molino"
                className="mt-1 block h-11 w-full rounded-xl border border-border bg-surface-2 px-3 text-sm text-ink" />
            </label>
            <button type="submit" className="inline-flex items-center justify-center h-11 rounded-lg border border-border bg-surface-2 px-4 text-sm font-semibold text-ink hover:bg-surface-offset">Cerca</button>
            {q && <Link href={hrefFor(state?.key ?? null).replace(/[?&]q=[^&]*/u, '').replace(/\?$/u, '') || '/orders'} className="h-11 inline-flex items-center rounded-lg border border-border px-3 text-sm font-semibold text-ink hover:bg-surface-offset">Azzera</Link>}
          </form>
          <nav aria-label="Filtra per stato" className="flex flex-wrap gap-2" data-testid="orders-status-filter">
            {[{ key: null as string | null, label: `Tutti (${allOrders.length})` }, ...STATES.map((s) => ({ key: s.key as string | null, label: `${s.label} (${allOrders.filter((o) => s.statuses.includes(o.status)).length})` }))].map((f) => (
              <Link key={f.key ?? 'all'} href={hrefFor(f.key)} aria-current={(state?.key ?? null) === f.key ? 'page' : undefined}
                className={`px-3 min-h-[44px] inline-flex items-center rounded-full text-xs font-semibold border transition-colors ${
                  (state?.key ?? null) === f.key ? 'bg-primary-light text-ink font-bold border-[color:var(--color-primary-soft)]' : 'bg-surface-2 text-ink-muted border-border hover:text-ink'}`}>
                {f.label}
              </Link>
            ))}
          </nav>
        </div>
      )}

      {allOrders.length === 0 ? (
        <EmptyState
          icon={ShoppingCart}
          title="Nessun ordine d'acquisto"
          description="Crea ordini per rifornire il magazzino dagli ingredienti."
          ctaHref="/orders/new"
          ctaLabel="Crea ordine"
        />
      ) : orders.length === 0 ? (
        <div className="bg-surface-2 rounded-xl border border-border p-8 text-center" data-testid="orders-empty-filter">
          <p className="text-base font-bold text-ink">Nessun ordine con questi filtri</p>
          <Link href="/orders" className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link">Mostra tutti gli ordini →</Link>
        </div>
      ) : (
        <>
          {/* Mobile: card azionabili, default "da gestire", storico collassato. */}
          <div className="md:hidden">
            <OrdersMobileList orders={orders} connectedSupplierIds={connectedSupplierIds} />
          </div>

          {/* Desktop: tabella con selezione multipla delle bozze per invio in blocco. */}
          <OrdersDesktopTable orders={orders} connectedSupplierIds={connectedSupplierIds} />
        </>
      )}
    </div>
  );
}
