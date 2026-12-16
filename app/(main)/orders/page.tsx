import { Suspense } from 'react';
import type { Metadata } from 'next';
import Form from 'next/form';
import Link from 'next/link';
import { PackageCheck, Plus, Search, ShoppingCart } from 'lucide-react';
import { requireSession } from '@/modules/identity/service';
import { listOrdersPage } from '@/modules/ordering/service';
import { listConnectedSuppliers } from '@/modules/marketplace/service';
import { ORDER_LIST_STATES } from '@/modules/ordering/list-views';
import { needsManualSend } from '@/modules/ordering/status-display';
import { RepeatOrderLink } from '@/components/orders/RepeatOrderLink';
import { OrdersList } from '@/components/orders/OrdersList';
import type { ListedOrder } from '@/components/orders/OrderRow';
import { Arrivals, ARRIVALS_HREF } from '@/components/inventory/StockTasks';
import { Button, ButtonLink } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { EmptyState } from '@/components/ui/EmptyState';
import { FormPending } from '@/components/ui/FormPending';
import { LinkPending } from '@/components/ui/LinkPending';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { WarehouseTabs } from '@/components/warehouse/WarehouseTabs';
import { businessToday } from '@/lib/business-calendar';
import { filtersQuery } from '@/lib/warehouse-views';
import { ordersHref } from '@/lib/orders-links';
import { connectionMap } from '@/lib/supplier-channel';

export const metadata: Metadata = { title: 'Ordini · Magazzino' };

type Order = Awaited<ReturnType<typeof listOrdersPage>>['items'][number];

function actionFor(o: Order, canWrite: boolean, connections: Map<string, string> | null): ListedOrder['action'] {
  if (!canWrite || o.status === 'cancelled') return 'open';
  const localSupplier = o.supplierActive && (!o.supplierOrgId || (connections && !connections.has(o.supplierOrgId)));
  if (o.status === 'draft') {
    if (!o.supplierActive || o.marketplaceOrderId || !o.lineItemsCount) return 'open';
    if (o.supplierOrgId && connections?.has(o.supplierOrgId)) return 'convert';
    return localSupplier ? 'draft' : 'open';
  }
  if (o.status === 'received') {
    return localSupplier && !o.marketplaceOrderId && o.lineItemsCount && !['pending', 'failed'].includes(o.dispatchOutcome ?? '')
      ? 'repeat' : 'open';
  }
  if (o.marketplaceOrderId) return 'shared';
  if (needsManualSend(o.status, o.dispatchOutcome)) return 'check';
  return 'receive';
}

type Params = { stato?: string; q?: string; pagina?: string; pratiche?: string; condivisi?: string };

export default async function OrdersPage(props: { searchParams: Promise<Params> }) {
  const [params, { role }] = await Promise.all([props.searchParams, requireSession()]);
  const canWrite = role !== 'viewer';
  const q = typeof params.q === 'string' ? params.q.trim().slice(0, 80) : '';
  const arrivals = params.stato === 'da-ricevere';
  const state = ORDER_LIST_STATES.find(view => view.key === params.stato)?.key ?? null;
  const result = arrivals ? null : listOrdersPage({ state, q, page: params.pagina ?? 1 });

  return (
    <div className="mx-auto max-w-6xl px-3 py-4 sm:p-6 lg:p-8">
      <PageHeader title="Ordini d'acquisto" className="!mb-1"
        backHref={arrivals ? '/orders' : undefined} backLabel="Tutti gli ordini"
        actions={!arrivals && (
          <div className="flex flex-wrap gap-2">
            <ButtonLink className="relative min-h-11 grow px-3" prefetch={false} href={ARRIVALS_HREF}>
              <PackageCheck size={17} className="max-[359px]:hidden" aria-hidden />Da ricevere<LinkPending />
            </ButtonLink>
            {canWrite && (
              <ButtonLink className="relative min-h-11 grow px-3" variant="primary" href="/orders/new">
                <Plus size={17} className="max-[359px]:hidden" aria-hidden />Nuovo ordine<LinkPending />
              </ButtonLink>
            )}
          </div>
        )}
      />
      <WarehouseTabs active="ordini" query={filtersQuery('ordini', params)} />
      {!result ? (
        <section aria-labelledby="ordini-da-ricevere" className="flex flex-col gap-3">
          <Arrivals canWrite={canWrite} page={params.pagina} q={q} pratiche={params.pratiche} condivisi={params.condivisi} />
        </section>
      ) : (
        <>
          <div className="mb-2 flex flex-col gap-x-5 gap-y-1 lg:flex-row lg:items-center lg:justify-between">
            <Form action="/orders" prefetch={false} key={q} className="flex min-w-0 flex-1 items-center gap-2 lg:max-w-lg" data-testid="orders-search" role="search">
              {state && <input type="hidden" name="stato" value={state} />}
              <label className="relative min-w-0 flex-1">
                <Search size={17} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-muted" />
                <span className="sr-only">Cerca per fornitore</span>
                <input type="search" name="q" defaultValue={q} maxLength={80} placeholder="Cerca per fornitore"
                  className="block h-11 w-full rounded-lg border border-border bg-surface-2 pl-9 pr-2 text-base text-ink" />
              </label>
              <Button type="submit" variant="secondary" className="relative min-h-11 px-3">Cerca<FormPending /></Button>
              {q && <ButtonLink href={ordersHref(state)} variant="ghost" prefetch={false} className="relative min-h-11 px-1">Azzera<LinkPending /></ButtonLink>}
            </Form>
            {canWrite && !q && !state && <Suspense fallback={null}><RepeatOrderLink /></Suspense>}
          </div>
          <Results result={result} state={state} canWrite={canWrite} q={q} />
        </>
      )}
    </div>
  );
}

async function Results({ result, state, canWrite, q }: {
  result: ReturnType<typeof listOrdersPage>; state: string | null; canWrite: boolean; q: string;
}) {
  const { items, total, page, pageSize, counts, supplierSearchTooBroad } = await result;
  const at = new Date().toISOString();
  // Solo bozze e riordini di un fornitore associato richiedono la verifica del collegamento.
  const check = canWrite && items.some(o => o.supplierOrgId && !o.marketplaceOrderId && (o.status === 'draft' || o.status === 'received'));
  const connections = check ? await listConnectedSuppliers().then(connectionMap).catch(() => null) : new Map<string, string>();
  const orders = items.map((o): ListedOrder => ({
    id: o.id, supplierName: o.supplierName, status: o.status, orderDate: o.orderDate,
    expectedDate: o.expectedDate, lineItemsCount: o.lineItemsCount, totalAmount: o.totalAmount,
    dispatchOutcome: o.dispatchOutcome, marketplaceOrderId: o.marketplaceOrderId, action: actionFor(o, canWrite, connections),
  }));
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const returnHref = ordersHref(state, q, page);
  const filters = [{ key: null, label: 'Tutti' }, ...ORDER_LIST_STATES];
  const empty = !counts.all && !q && !supplierSearchTooBroad;
  if (empty) return (
    <EmptyState icon={ShoppingCart} title="Nessun ordine d'acquisto"
      description={canWrite ? 'Scegli un fornitore e aggiungi i prodotti da ordinare.' : undefined}
      ctaHref={canWrite ? '/orders/new' : undefined} ctaLabel="Crea ordine" />
  );

  return (
    <>
      {!supplierSearchTooBroad && (
        <nav aria-label="Filtra per stato" data-testid="orders-status-filter"
          className="grid grid-cols-[repeat(5,auto)] rounded-xl border border-border bg-surface-2 p-1 bigtext:grid-cols-2 min-[380px]:grid-cols-5 min-[380px]:gap-1 sm:gap-2">
          {filters.map(f => (
            <Link key={f.key ?? 'all'} href={ordersHref(f.key, q)} prefetch={false} aria-current={state === f.key ? 'page' : undefined}
              className={`relative flex min-h-11 flex-col items-center justify-center gap-x-2 rounded-lg py-1 font-semibold [overflow-wrap:anywhere] sm:flex-row-reverse sm:flex-wrap ${state === f.key ? 'bg-primary-light text-ink ring-1 ring-inset ring-border' : 'text-ink-muted hover:bg-surface-offset'}`}>
              <span className="tnum text-base font-bold text-ink">{counts[f.key ?? 'all']}</span>
              <span className="text-center text-xs sm:text-sm"> {f.label}</span>
              <LinkPending />
            </Link>
          ))}
        </nav>
      )}
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 py-1 text-xs text-ink-muted">
        <span role="status" className="tnum [overflow-wrap:anywhere]">
          {!supplierSearchTooBroad && <>{total} {total === 1 ? 'ordine' : 'ordini'}{q && ` per «${q}»`}{pages > 1 && ` · Pagina ${page} di ${pages}`}</>}
        </span>
        <SourceStamp compact source={{ state: 'ok', at }} section="ordini" />
      </div>
      {!connections && <p role="status" className="mb-3 text-sm text-warning-strong">Non riesco a verificare alcuni collegamenti. Per questi fornitori apri la scheda prima di inviare o ripetere l’ordine.</p>}
      {supplierSearchTooBroad ? (
        <p role="status" className="rounded-xl border border-border bg-surface-2 p-4 text-sm text-ink" data-testid="orders-search-broad">
          Troppi fornitori corrispondono alla ricerca. Aggiungi qualche lettera al nome.
        </p>
      ) : !orders.length ? (
        <div className="rounded-xl border border-border bg-surface-2 p-6 text-center" data-testid="orders-empty-filter">
          <p className="font-bold text-ink">Nessun ordine con questi filtri</p>
          <ButtonLink href="/orders" prefetch={false} className="mt-3 min-h-11">Mostra tutti gli ordini</ButtonLink>
        </div>
      ) : (
        <>
          <OrdersList key={returnHref} orders={orders} returnHref={returnHref} today={businessToday()}
            openTotal={state ? total : counts.bozze + counts.in_arrivo}
            closedTotal={state ? total : counts.annullati + counts.ricevuti} />
          <nav aria-label="Pagine degli ordini" className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm text-ink-muted" data-testid="orders-pages">
            <p className="tnum">Ordini {(page - 1) * pageSize + 1}–{(page - 1) * pageSize + orders.length} di {total}</p>
            {pages > 1 && (
              <div className="flex flex-wrap items-center gap-2">
                {page > 1 && <ButtonLink prefetch={false} href={ordersHref(state, q, page - 1)} rel="prev" className="relative min-h-11 px-3">Precedenti<LinkPending /></ButtonLink>}
                <span>Pagina {page} di {pages}</span>
                {page < pages && <ButtonLink prefetch={false} href={ordersHref(state, q, page + 1)} rel="next" className="relative min-h-11 px-3">Successivi<LinkPending /></ButtonLink>}
              </div>
            )}
          </nav>
        </>
      )}
    </>
  );
}
