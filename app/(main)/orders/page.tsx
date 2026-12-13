// =============================================================================
// app/(main)/orders/page.tsx
// Lista ordini d'acquisto — Server Component.
// =============================================================================

import type { Metadata } from 'next';
import Link from 'next/link';
import { listOrdersPage } from '@/modules/ordering/service';
import { ORDER_LIST_STATES, OPEN_ORDER_STATUSES } from '@/modules/ordering/list-views';
import { listSuppliersWithChannel } from '@/modules/catalog/service';
import { RepeatOrderLink } from '@/components/orders/RepeatOrderLink';
import { PageHeader } from '@/components/ui/PageHeader';
import { EmptyState } from '@/components/ui/EmptyState';
import { OrdersMobileList } from '@/components/orders/OrdersMobileList';
import { OrdersDesktopTable } from '@/components/orders/OrdersDesktopTable';
import { WarehouseTabs } from '@/components/warehouse/WarehouseTabs';
import { filtersQuery } from '@/lib/warehouse-views';
import { ShoppingCart } from 'lucide-react';

export const metadata: Metadata = { title: 'Ordini · Magazzino' };

export default async function OrdersPage(props: { searchParams: Promise<{ stato?: string; q?: string; pagina?: string }> }) {
  const searchParams = await props.searchParams;
  const state = ORDER_LIST_STATES.find((s) => s.key === searchParams.stato) ?? null;
  const q = (searchParams.q ?? '').trim().slice(0, 80);
  // Stato, ricerca, pagina e conteggi nel DB (prima: tutto l'archivio letto e filtrato qui, con il
  // troncamento silenzioso a 1000 ordini del max_rows di PostgREST).
  const [{ items: orders, total, segmentTotals, page, pageSize, counts, supplierSearchTooBroad }, suppliersWithChannel] = await Promise.all([
    listOrdersPage({ state: state?.key ?? null, q, page: searchParams.pagina ?? 1 }),
    listSuppliersWithChannel().catch(() => []),
  ]);
  // Fornitori COLLEGATI: le loro bozze non si inviano via email (si convertono
  // in ordini condivisi dal dettaglio) → escluse dall'invio massivo.
  const connectedSupplierIds = suppliersWithChannel
    .filter((s) => s.channel === 'bakeryos')
    .map((s) => s.id);

  const pages = Math.max(1, Math.ceil(total / pageSize));
  // Da gestire / storico dell'elenco filtrato (non della pagina), per le sezioni dei componenti.
  const stateIsOpen = state ? state.statuses.every((st) => OPEN_ORDER_STATUSES.includes(st)) : null;
  const openTotal = state ? (stateIsOpen ? total : 0) : segmentTotals[0] ?? 0;
  const closedTotal = state ? (stateIsOpen ? 0 : total) : segmentTotals[1] ?? 0;
  const hrefFor = (key: string | null, pagina?: number) => {
    const p = new URLSearchParams();
    if (key) p.set('stato', key);
    if (q) p.set('q', q);
    if (pagina && pagina > 1) p.set('pagina', String(pagina));
    const s = p.toString();
    return s ? `/orders?${s}` : '/orders';
  };
  const pageLink = 'inline-flex min-h-[44px] items-center rounded-lg border border-border px-3 font-semibold text-ink hover:bg-surface-offset';

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-5xl mx-auto">
      <PageHeader
        title="Ordini d'acquisto"
        subtitle={supplierSearchTooBroad ? `${counts.all} ordine/i` : state || q ? `${total} di ${counts.all} ordini` : `${counts.all} ordine/i`}
        action={
          <Link
            href="/orders/new"
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2.5 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover transition-colors"
          >
            + Nuovo ordine
          </Link>
        }
      />

      <RepeatOrderLink />
      <WarehouseTabs active="ordini" query={filtersQuery('ordini', searchParams)} />

      {counts.all > 0 && (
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
            {[{ key: null as string | null, label: `Tutti (${counts.all})` }, ...ORDER_LIST_STATES.map((s) => ({ key: s.key as string | null, label: `${s.label} (${counts[s.key] ?? 0})` }))].map((f) => (
              <Link key={f.key ?? 'all'} href={hrefFor(f.key)} aria-current={(state?.key ?? null) === f.key ? 'page' : undefined}
                className={`px-3 min-h-[44px] inline-flex items-center rounded-full text-xs font-semibold border transition-colors ${
                  (state?.key ?? null) === f.key ? 'bg-primary-light text-ink font-bold border-[color:var(--color-primary-soft)]' : 'bg-surface-2 text-ink-muted border-border hover:text-ink'}`}>
                {f.label}
              </Link>
            ))}
          </nav>
        </div>
      )}

      {supplierSearchTooBroad && (
        <p role="status" className="mb-4 rounded-xl border border-border bg-surface-2 p-4 text-sm text-ink" data-testid="orders-search-broad">
          Troppi fornitori corrispondono a «{q}»: aggiungi lettere al nome del fornitore per vedere i suoi ordini.
        </p>
      )}

      {counts.all === 0 ? (
        <EmptyState
          icon={ShoppingCart}
          title="Nessun ordine d'acquisto"
          description="Crea ordini per rifornire il magazzino dagli ingredienti."
          ctaHref="/orders/new"
          ctaLabel="Crea ordine"
        />
      ) : supplierSearchTooBroad ? null : orders.length === 0 ? (
        <div className="bg-surface-2 rounded-xl border border-border p-8 text-center" data-testid="orders-empty-filter">
          <p className="text-base font-bold text-ink">Nessun ordine con questi filtri</p>
          <Link href="/orders" className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link">Mostra tutti gli ordini →</Link>
        </div>
      ) : (
        <>
          {/* Mobile: card azionabili, default "da gestire", storico collassato. */}
          <div className="md:hidden">
            <OrdersMobileList orders={orders} connectedSupplierIds={connectedSupplierIds} openTotal={openTotal} closedTotal={closedTotal} />
          </div>

          {/* Desktop: tabella con selezione multipla delle bozze per invio in blocco. */}
          <OrdersDesktopTable orders={orders} connectedSupplierIds={connectedSupplierIds} openTotal={openTotal} closedTotal={closedTotal} />

          <nav aria-label="Pagine degli ordini" className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm" data-testid="orders-pages">
            <p className="text-ink-muted">
              {total === orders.length
                ? `${total} ordin${total === 1 ? 'e' : 'i'}`
                : `Ordini ${(page - 1) * pageSize + 1}–${(page - 1) * pageSize + orders.length} di ${total}`}
            </p>
            {pages > 1 && (
              <div className="flex items-center gap-2">
                {page > 1 && <Link href={hrefFor(state?.key ?? null, page - 1)} rel="prev" className={pageLink}>← Precedenti</Link>}
                <span className="text-ink-muted">Pagina {page} di {pages}</span>
                {page < pages && <Link href={hrefFor(state?.key ?? null, page + 1)} rel="next" className={pageLink}>Successivi →</Link>}
              </div>
            )}
          </nav>
        </>
      )}
    </div>
  );
}
