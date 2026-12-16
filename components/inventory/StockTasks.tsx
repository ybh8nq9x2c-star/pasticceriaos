import { Suspense } from 'react';
import Form from 'next/form';
import Link from 'next/link';
import { CalendarClock, CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, ClipboardList, History, PackageOpen, Search, Truck } from 'lucide-react';
import { RefreshStock } from './RefreshStock';
import { Badge } from '@/components/ui/Badge';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { FormPending } from '@/components/ui/FormPending';
import { LinkPending } from '@/components/ui/LinkPending';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { PendingOrderRows } from './PendingOrderRows';
import styles from './ArrivalRows.module.css';
import { ordersHref } from '@/lib/orders-links';
import { sectionSource, settleSources } from '@/lib/source-status';
import { normalizeSearch } from '@/lib/supabase/paging';
import { FACT_LABELS } from '@/lib/fact-state';
import { expiryPhrase } from '@/lib/expiry';
import { formatQuantityFull } from '@/lib/units';
import { UNIT_SHORT } from '@/lib/utils';
import { getExpiringBatches } from '@/modules/inventory/service';
import { listReceipts } from '@/modules/goods-receipts/service';
import { listSharedReceiptOrders } from '@/modules/marketplace/receiving';
import { SharedOrdersForReceipt } from '@/components/marketplace/SharedOrdersForReceipt';
import { listPendingDeliveryOrders } from '@/modules/ordering/service';

const list = 'divide-y divide-divider rounded-xl border border-border bg-surface-2';
const row = 'flex flex-wrap items-center justify-between gap-2 p-3 sm:px-4';
const text = 'min-w-0 grow basis-48 break-words';
const link = 'link inline-flex min-h-[44px] items-center';
export const ARRIVALS_HREF = '/orders?stato=da-ricevere';

function taskPage<T>(items: T[], raw: string | undefined, view: 'ricevi' | 'lotti') {
  const size = 25;
  const pages = Math.ceil(items.length / size);
  const requested = raw && /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Math.max(1, Number(raw)) : 1;
  const number = Math.max(1, Math.min(pages, requested));
  const base = view === 'ricevi' ? ARRIVALS_HREF : '/inventory?vista=lotti';
  const href = (n: number) => `${base}&pagina=${n}#elenco-${view}`;
  return {
    rows: items.slice((number - 1) * size, number * size),
    retryHref: requested > 1 ? `${base}&pagina=${requested}` : base,
    controls: pages > 1 && <nav aria-label="Pagine elenco" className="flex flex-wrap items-center justify-between gap-2 text-xs">
      {number > 1 && <ButtonLink className="min-h-11" href={href(number - 1)}>Precedenti</ButtonLink>}
      <span className="tnum">Pagina {number} di {pages}</span>
      {number < pages && <ButtonLink className="min-h-11" href={href(number + 1)}>Successive</ButtonLink>}
    </nav>,
  };
}

type ArrivalProps = { canWrite: boolean; q?: string; page?: string; pratiche?: string; condivisi?: string };
type ArrivalPages = Record<'pratiche' | 'condivisi' | 'pagina', number>;
const ARRIVAL_SIZE = 25;
const openedDate = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric' });
const arrivalTitle = 'flex scroll-mt-24 items-center gap-2 border-b border-divider px-3 py-2 font-bold sm:px-4';

function requestedPage(value?: string) {
  return typeof value === 'string' && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Math.max(1, Number(value)) : 1;
}

function arrivalsHref(q: string, pages: ArrivalPages) {
  return ordersHref('da-ricevere', q, pages.pagina)
    + (pages.pratiche > 1 ? '&pratiche=' + pages.pratiche : '')
    + (pages.condivisi > 1 ? '&condivisi=' + pages.condivisi : '');
}

function ArrivalsPager({ total, q, pages, group, anchor, label }: {
  total: number; q: string; pages: ArrivalPages; group: keyof ArrivalPages; anchor: string; label: string;
}) {
  if (total <= ARRIVAL_SIZE) return null;
  const number = pages[group];
  const href = (n: number) => arrivalsHref(q, { ...pages, [group]: n }) + '#' + anchor;
  const start = (number - 1) * ARRIVAL_SIZE;
  return (
    <nav aria-label={label} className="flex flex-wrap items-center justify-between gap-2 border-t border-divider px-3 py-2 text-xs sm:px-4">
      <span className="tnum text-ink-muted">{start + 1}–{Math.min(start + ARRIVAL_SIZE, total)} di {total}</span>
      <div className="flex flex-wrap items-center gap-2">
        {number > 1 && <ButtonLink href={href(number - 1)} prefetch={false} size="sm" className="relative min-h-11">
          <ChevronLeft size={16} aria-hidden="true" />Precedenti<LinkPending />
        </ButtonLink>}
        {start + ARRIVAL_SIZE < total && <ButtonLink href={href(number + 1)} prefetch={false} size="sm" className="relative min-h-11">
          Successive<ChevronRight size={16} aria-hidden="true" /><LinkPending />
        </ButtonLink>}
      </div>
    </nav>
  );
}

export function Arrivals({ canWrite, q: raw, page, pratiche, condivisi }: ArrivalProps) {
  const q = typeof raw === 'string' ? raw.trim().slice(0, 80) : '';
  const requested = { pratiche: requestedPage(pratiche), condivisi: requestedPage(condivisi), pagina: requestedPage(page) };
  return <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-2 bigtext:grid-cols-1">
    <div className="col-span-full flex flex-wrap items-center gap-x-4 gap-y-2">
      <h2 className="mr-auto text-xl font-bold" id="ordini-da-ricevere">Da ricevere</h2>
      <Form action="/orders" prefetch={false} role="search" aria-label="Consegne per fornitore"
        className="order-last flex min-w-0 grow basis-full flex-wrap items-center gap-2 md:order-none md:basis-72" data-testid="arrivals-search">
        <input type="hidden" name="stato" value="da-ricevere" />
        <label className="min-w-[min(10rem,100%)] flex-1">
          <span className="sr-only">Cerca per fornitore</span>
          <input key={'fornitore-' + q} type="search" name="q" defaultValue={q} maxLength={80}
            placeholder="Cerca per fornitore"
            className="block h-11 w-full min-w-0 rounded-lg border border-border bg-surface-2 px-3 text-base text-ink focus:border-focus focus:ring-2 focus:ring-focus-ring" />
        </label>
        <Button variant="secondary" type="submit" className="relative min-h-11" size="sm">
          <Search size={17} aria-hidden="true" className="hidden sm:block" />Cerca<FormPending />
        </Button>
        {q && <Link href={ARRIVALS_HREF} prefetch={false} className={link + ' relative text-sm'}>Azzera<LinkPending /></Link>}
      </Form>
      {canWrite && <ButtonLink variant="primary" prefetch={false} className="relative min-h-11" href="/receipts/new">
        <PackageOpen size={18} aria-hidden="true" />Nuova consegna<LinkPending />
      </ButtonLink>}
    </div>
    <Link href="/receipts?tab=all" prefetch={false} className={link + ' relative justify-self-start gap-1.5 text-sm'}>
      <History size={17} aria-hidden="true" />Storico consegne<LinkPending />
    </Link>
    <Suspense key={'arrivi-' + q} fallback={<div className="col-span-full"><SkeletonRows rows={4} cols={3} /></div>}>
      <ArrivalLists canWrite={canWrite} q={q} requested={requested} />
    </Suspense>
  </div>;
}

async function ArrivalLists({ canWrite, q, requested }: { canWrite: boolean; q: string; requested: ArrivalPages }) {
  const { values, reads } = await settleSources({
    pending: listPendingDeliveryOrders(),
    open: listReceipts({ status: ['draft', 'expected', 'partial'] }),
    shared: listSharedReceiptOrders(),
  }, { pending: 'ordini in attesa', open: 'ricevimenti in corso', shared: 'ordini condivisi' });
  // Prima si escludono le copie sull'intero elenco. Filtrare o paginare prima
  // potrebbe riproporre un ordine la cui pratica è su un'altra pagina.
  const linked = new Set(values.open?.flatMap(r => r.purchaseOrderId ? [r.purchaseOrderId] : []));
  const distinct = (values.shared ?? []).filter(o => !o.purchaseOrderId || !linked.has(o.purchaseOrderId));
  for (const order of distinct) if (order.purchaseOrderId) linked.add(order.purchaseOrderId);
  const needle = normalizeSearch(q);
  const matches = (item: { supplierName: string | null }) => !needle || normalizeSearch(item.supplierName ?? '').includes(needle);
  const receipts = (values.open ?? []).filter(matches);
  const shared = distinct.filter(matches);
  const orders = (values.pending ?? []).filter(o => !linked.has(o.orderId) && matches(o));
  const complete = values.open && values.open.length < 200;
  const source = sectionSource([reads.open, reads.pending, reads.shared]);
  const total = receipts.length + shared.length + orders.length;
  const clamp = (n: number, length: number) => Math.min(n, Math.max(1, Math.ceil(length / ARRIVAL_SIZE)));
  const pages = {
    pratiche: clamp(requested.pratiche, receipts.length),
    condivisi: clamp(requested.condivisi, shared.length),
    pagina: clamp(requested.pagina, orders.length),
  };
  const pageOf = <T,>(items: T[], n: number) => items.slice((n - 1) * ARRIVAL_SIZE, n * ARRIVAL_SIZE);
  const retryHref = arrivalsHref(q, requested);
  const returnHref = arrivalsHref(q, pages);
  const groups = [
    { id: 'elenco-pratiche', title: 'In corso', count: receipts.length },
    { id: 'shared-receipt-orders', title: 'Condivisi', count: shared.length },
    { id: 'elenco-ricevi', title: 'In attesa', count: orders.length },
  ].filter(group => group.count > 0);

  return <>
    <div className="flex min-w-0 items-center justify-end gap-1 bigtext:justify-start">
      <SourceStamp source={source} section="ricevimenti" retryHref={retryHref} compact />
      <RefreshStock />
    </div>
    {groups.length > 1 && total > 5 && (
      <nav aria-label="Vai alle consegne" className="col-span-full flex flex-wrap gap-x-4 text-xs">
        {groups.map(group => <a key={group.id} href={'#' + group.id} className={link + ' gap-1'}>
          {group.title} <span className="tnum">({group.count})</span>
        </a>)}
      </nav>
    )}
    {values.open && !complete && (
      <p className="col-span-full text-sm text-warning-strong">Qui trovi le ultime 200 pratiche. Per le altre, apri la scheda dell’ordine.</p>
    )}
    {!total && source.state === 'ok' && (
      <Card role="status" className="col-span-full flex items-center gap-2 p-4 [overflow-wrap:anywhere]">
        {q ? <>Nessuna consegna per «{q}» tra quelle in elenco.</> : <>
          <CheckCircle2 size={20} aria-hidden="true" className="shrink-0 text-success-strong" />
          Nessun ricevimento aperto o ordine in attesa.
        </>}
      </Card>
    )}
    {!total && source.state !== 'ok' && <p className="col-span-full" role="status">Non posso verificare tutte le consegne. Riprova tra poco.</p>}

    {receipts.length > 0 && (
      <Card as="section" aria-labelledby="elenco-pratiche" className="col-span-full min-w-0">
        <h3 id="elenco-pratiche" className={arrivalTitle}>
          <ClipboardList size={18} aria-hidden="true" className="shrink-0 text-ink-muted" />
          Ricevimenti in corso <Badge size="sm" className="tnum">{receipts.length}</Badge>
        </h3>
        <ul className="divide-y divide-divider">
          {pageOf(receipts, pages.pratiche).map(r => (
            <li className={styles.row} key={r.id}>
              <div id={'pratica-' + r.id} className="min-w-0 [overflow-wrap:anywhere]">
                <strong>{r.supplierName ?? 'Fornitore da indicare'}</strong>
                <p className="tnum text-xs text-ink-muted">
                  {r.ddtNumber ? 'DDT ' + r.ddtNumber : r.invoiceNumber ? 'Fattura ' + r.invoiceNumber : 'Pratica #' + r.id.slice(0, 8)}
                  {' · '}<time dateTime={r.createdAt}>{openedDate.format(new Date(r.createdAt))}</time>
                </p>
              </div>
              <div className={styles.info}>
                <Badge size="sm" variant={r.status === 'partial' ? 'warning' : r.status === 'expected' ? 'info' : 'neutral'}>
                  {r.status === 'partial' ? 'Parziale' : r.status === 'expected' ? FACT_LABELS.expected : 'In corso'}
                </Badge>
                <span className="tnum">{r.linesCount ? r.receivedCount + ' di ' + r.linesCount + (r.linesCount === 1 ? ' riga' : ' righe') : 'Nessuna riga'}</span>
              </div>
              <ButtonLink className={styles.action}
                prefetch={false} aria-describedby={'pratica-' + r.id} href={'/receipts/' + r.id}>
                {canWrite ? 'Riprendi' : 'Apri'}<LinkPending />
              </ButtonLink>
            </li>
          ))}
        </ul>
        <ArrivalsPager total={receipts.length} q={q} pages={pages} group="pratiche" anchor="elenco-pratiche" label="Pagine ricevimenti in corso" />
      </Card>
    )}

    {shared.length > 0 && (
      <SharedOrdersForReceipt orders={pageOf(shared, pages.condivisi)} source={sectionSource([reads.shared])}
        arrivalsHref={retryHref} canWrite={canWrite} total={shared.length}>
        <ArrivalsPager total={shared.length} q={q} pages={pages} group="condivisi" anchor="shared-receipt-orders" label="Pagine ordini condivisi" />
      </SharedOrdersForReceipt>
    )}

    {orders.length > 0 && (
      <Card as="section" aria-labelledby="elenco-ricevi" className="col-span-full min-w-0">
        <h3 id="elenco-ricevi" className={arrivalTitle}>
          <Truck size={19} aria-hidden="true" className="shrink-0 text-ink-muted" />
          Ordini con merce ancora da ricevere <Badge size="sm" className="tnum">{orders.length}</Badge>
        </h3>
        <PendingOrderRows orders={pageOf(orders, pages.pagina)} returnHref={returnHref} canReceive={!!complete && canWrite} />
        <ArrivalsPager total={orders.length} q={q} pages={pages} group="pagina" anchor="elenco-ricevi" label="Pagine ordini in attesa" />
      </Card>
    )}
  </>;
}

export async function LotTasks({ page }: { page?: string }) {
  const { values, reads } = await settleSources({ lots: getExpiringBatches(7) }, { lots: 'scadenze' });
  const { rows, controls } = taskPage(values.lots ?? [], page, 'lotti');
  return <>
    <div className="flex flex-wrap items-center gap-x-2">
      <h2 className="mr-auto text-xl font-bold" id="inventory-scorte">Scadenze entro 7 giorni</h2>
      <SourceStamp section="scadenze" source={sectionSource([reads.lots])} retryHref="/inventory?vista=lotti" />
      <RefreshStock />
    </div>
    <div className="flex flex-wrap gap-x-5">
      <Link className={link + ' gap-2'} href="/inventory/lotti"><CalendarClock size={17} aria-hidden="true" />Confronta lotti e giacenze</Link>
      <Link className={link + ' gap-2'} href="/inventory/batches"><CalendarDays size={17} aria-hidden="true" />Scadenze e ricette</Link>
    </div>
    {values.lots && (values.lots.length ? <ul id="elenco-lotti" className={list + ' scroll-mt-24'}>{rows.map(l =>
      <li key={l.batchId} className={row}>
        <div className={text}>
          <strong>{l.ingredientName}</strong> · {formatQuantityFull(l.quantityRemaining)} {UNIT_SHORT[l.unit]}
          <p className="text-sm text-ink-muted">{l.supplierName} · Lotto {l.lotNumber ?? 'senza numero'}</p>
          <p className={l.daysToExpiry <= 0 ? 'font-semibold text-warning-strong' : 'text-ink'}>{expiryPhrase(l.daysToExpiry)} · {l.expiryDate.split('-').reverse().join('/')}</p>
        </div>
        <ButtonLink prefetch={false} className="min-h-11" href={`/inventory/scheda/materia/${l.ingredientProductId}/dettaglio?lotto=${l.batchId}`}>Apri lotto</ButtonLink>
      </li>)}</ul> : <p className="flex items-center gap-3 rounded-xl border border-border bg-surface-2 p-5"><CheckCircle2 size={20} className="shrink-0 text-success-strong" aria-hidden="true" />Nessun lotto scaduto o in scadenza entro 7 giorni.</p>)}
    {controls}
  </>;
}
