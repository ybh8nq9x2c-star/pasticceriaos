'use client';

import Link from 'next/link';
import dynamic from 'next/dynamic';
import { Suspense, use, useCallback, useMemo, useState, type ReactNode } from 'react';
import { AlertTriangle, ArrowDown, Check, ChevronDown, ChevronRight, PackageCheck, ShoppingCart } from 'lucide-react';
import { Button, ButtonLink } from '@/components/ui/Button';
import { LinkPending } from '@/components/ui/LinkPending';
import { Skeleton } from '@/components/ui/Skeleton';
import { QuantityFact } from '@/components/ui/QuantityFact';
import { FACT_LABELS, expectedStock, unconfirmedExpectedFact } from '@/lib/fact-state';
import { sortStockRows, stockRowState } from '@/lib/inventory-row-state';
import { UNIT_SHORT, cn } from '@/lib/utils';
import { formatQuantityFull as fmt } from '@/lib/units';
import type { SupplyLine } from '@/modules/ordering/replenishment';
import type { InventoryStockOverview } from '@/modules/reporting/repository';
import type { InventoryStockFull } from '@/modules/reporting/types';

function Opening() {
  return <p role="status" className="fixed inset-x-0 top-16 z-50 mx-auto w-fit rounded-xl border border-border bg-surface-2 px-4 py-2 shadow-sm">Apertura in corso…</p>;
}

const CountSheet = dynamic(() => import('./QuickCount').then(m => m.CountSheet), { loading: Opening });
const ReorderSheet = dynamic(() => import('./BulkDraftOrdersButton').then(m => m.ReorderSheet), { loading: Opening });

const grid = 'grid min-w-0 items-center gap-x-3 px-3 sm:px-4 md:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,0.9fr)_10.5rem]';
const summary = 'flex min-h-11 cursor-pointer items-center justify-between rounded-lg bg-surface-offset px-3 py-2 font-semibold text-ink';
const groupSize = 30;
type Row = ReturnType<typeof sortStockRows>[number];

type Supply = Map<string, SupplyLine[]> | null;
type SupplyRead = Supply | Promise<Supply>;

function useSupply(supply: SupplyRead) {
  return supply === null || supply instanceof Map ? supply : use(supply);
}

function SupplySlot({ supply, children }: { supply: SupplyRead; children: (data: Supply) => ReactNode }) {
  return children(useSupply(supply));
}

const incomingCell = 'col-start-2 row-start-2 max-w-[42vw] text-right text-xs text-ink-muted [overflow-wrap:anywhere] md:col-auto md:row-auto md:max-w-none';
const actionCell = 'col-start-2 row-start-3 max-w-[42vw] md:col-auto md:row-auto md:max-w-none';

function Incoming({ stock, supply }: { stock: InventoryStockFull; supply: SupplyRead }) {
  const index = useSupply(supply);
  const incoming = index?.get(stock.ingredientProductId) ?? [];
  const expected = index ? expectedStock(incoming, stock.unit) : null;
  const warning = expected && unconfirmedExpectedFact(expected);
  const draft = incoming.some(l => l.orderStatus === 'draft');
  return <div className={incomingCell}>
    {!expected && <p className="text-warning-strong">Atteso non disponibile</p>}
    {expected && expected.quantity > 0 && <p className="tnum text-ink">
      <span className="md:sr-only">{FACT_LABELS.expected} </span>{fmt(expected.quantity)} {UNIT_SHORT[stock.unit]}</p>}
    {expected?.quantity === 0 && !draft && !warning && <span className="hidden md:inline" aria-label="Nessun arrivo atteso">–</span>}
    {warning && <p className="text-warning-strong">{warning.detail}</p>}
    {draft && <p>Bozza aperta</p>}
  </div>;
}

export function StockQueue({ overview, supply, today, view, canWrite }: {
  overview: InventoryStockOverview & { pageSize: number }; supply: SupplyRead;
  today: string; view: string; canWrite: boolean;
}) {
  const [queue, setQueue] = useState<InventoryStockFull[]>([]);
  const [order, setOrder] = useState<string | null | undefined>();
  const [message, setMessage] = useState('');
  const [filter, setFilter] = useState<'order' | 'verify' | null>(null);
  const [limit, setLimit] = useState(groupSize);
  const closeCount = useCallback(() => setQueue([]), []);
  const closeOrder = useCallback(() => setOrder(undefined), []);
  const count = view === 'conta';
  const reorderView = view === 'riordino';
  const { exceptions, recorded, inactive, low, verify } = useMemo(() => {
    const exceptions = sortStockRows(overview.exceptions);
    // La sequenza della conta segue la pagina del server anche quando cambia lo stato.
    const pageRows = (rows: InventoryStockFull[]) => count
      ? rows.map(stock => ({ stock, status: stockRowState(stock) }))
      : sortStockRows(rows);
    return {
      exceptions, recorded: pageRows(overview.recorded), inactive: pageRows(overview.inactive),
      low: exceptions.filter(r => r.status.action === 'order'),
      verify: exceptions.filter(r => r.status.action === 'verify'),
    };
  }, [overview, count]);
  const page = overview.recordedPage;
  const pages = Math.ceil(overview.recordedTotal / overview.pageSize);
  const pageHref = (n: number) => `/inventory?vista=${count ? 'conta' : 'regolari'}&pagina=${n}`;
  const current = queue[0] && [...overview.recorded, ...overview.inactive, ...overview.exceptions]
    .find(s => s.ingredientProductId === queue[0].ingredientProductId);
  const active = filter === 'order' && low.length || filter === 'verify' && verify.length ? filter : null;
  const regular = view === 'regolari' && !active;
  const showRecorded = regular || view === 'tutti' && !active;
  const tasks = reorderView || active === 'order' ? low : active === 'verify' ? verify : exceptions;
  const regularTotal = overview.recordedTotal + inactive.length;
  const bulk = canWrite && low.length > 0 && active !== 'verify' && !count && !regular && (
    <Suspense fallback={null}><SupplySlot supply={supply}>{index => index &&
      <Button variant={reorderView ? 'primary' : 'secondary'} className="!h-auto min-h-11 !whitespace-normal" onClick={() => setOrder(null)}>
        <ShoppingCart size={18} aria-hidden="true" />{reorderView ? 'Prepara bozze per fornitore' : 'Prepara le bozze per fornitore'}
      </Button>}
    </SupplySlot></Suspense>
  );

  function renderRows(rows: Row[], label: string) {
    return <div className="rounded-xl border border-border bg-surface-2">
      <div aria-hidden="true" className={cn(grid, 'hidden rounded-t-xl border-b border-divider bg-surface-offset py-2 text-xs font-semibold text-ink-muted md:grid')}>
        <span>Ingrediente</span><span>Stato</span><span className="text-right">Giacenza</span>
        <span className="text-right">{FACT_LABELS.expected}</span><span className="text-center">Azione</span>
      </div>
      <ul className="divide-y divide-divider" aria-label={label}>{rows.map(({ stock: s, status }, i) => {
        const id = s.ingredientProductId;
        const unit = UNIT_SHORT[s.unit];
        const reorder = !count && status.action === 'order' && s.isActive;
        const href = `/inventory/scheda/materia/${id}`;
        const button = (available: boolean) => !canWrite || !available ?
          <ButtonLink prefetch={false} data-testid="inventory-row-action" fullWidth className="!h-auto min-h-11 !whitespace-normal !px-2 !text-xs" href={href}>Apri scheda</ButtonLink> :
          <Button data-testid="inventory-row-action" fullWidth className="!h-auto min-h-11 !whitespace-normal !px-2 py-1 !text-xs"
            variant={i === 0 && (count || status.state === 'to_verify') ? 'primary' : 'secondary'}
            onClick={() => {
              setMessage('');
              if (reorder) setOrder(id);
              else setQueue(rows.slice(i, count ? undefined : i + 1).map(r => r.stock));
            }}>{reorder ? 'Verifica riordino' : 'Conta adesso'}</Button>;
        const Icon = status.state === 'to_verify' ? AlertTriangle : status.state === 'to_do' ? ArrowDown : Check;
        return <li key={id} data-testid="inventory-row" data-state={status.state}
          className={cn(grid, 'grid-cols-[minmax(0,1fr)_auto] gap-y-1 py-2 first:rounded-t-xl last:rounded-b-xl hover:bg-surface-offset/50 md:py-3')}>
          <Link prefetch={false} href={href} className="group relative row-span-2 flex min-h-11 md:row-span-1 min-w-0 flex-col justify-center break-words [overflow-wrap:anywhere]">
            <span className="font-bold text-ink group-hover:underline">{s.ingredientName}</span>
            {s.supplierName && <span className="text-xs text-ink-muted" data-testid="inventory-row-supplier">{s.supplierName}</span>}
            {!s.isActive && <span className="text-xs text-warning-strong">Disattivato</span>}
            <LinkPending />
          </Link>
          <div className="col-start-1 row-start-3 text-xs md:col-auto md:row-auto">
            <span className={cn('inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-semibold',
              status.state === 'to_verify' ? 'bg-warning-light text-warning-strong' :
              status.state === 'to_do' ? 'bg-surface-offset text-todo' : 'bg-success-light text-success-strong')}>
              <Icon size={15} aria-hidden="true" className="shrink-0" />
              <span data-testid="inventory-row-state">{status.label}</span>
            </span>
            <p className="mt-0.5 break-words text-ink-muted">{status.reason}</p>
          </div>
          <div className="col-start-2 row-start-1 max-w-[42vw] self-end text-right md:col-auto md:self-center md:row-auto md:max-w-none">
            <span className="sr-only">Giacenza </span>
            <QuantityFact quantity={s.currentQuantity} unit={unit} danger={s.currentQuantity < 0} size="display"
              className="max-w-full [overflow-wrap:anywhere]" />
          </div>
          <Suspense fallback={<span className={incomingCell}><Skeleton className="ml-auto h-4 w-14" /></span>}>
            <Incoming stock={s} supply={supply} />
          </Suspense>
          <div className={actionCell}>
            {canWrite && reorder ?
              <Suspense fallback={<Button disabled variant="secondary" className="min-h-11 !whitespace-normal !px-2 !text-xs" fullWidth>Verifica riordino</Button>}>
                <SupplySlot supply={supply}>{index => button(!!index)}</SupplySlot>
              </Suspense> : button(true)}
          </div>
        </li>;
      })}</ul>
    </div>;
  }

  return <>
    {message && <p role="status" className="rounded-lg bg-success-light p-2 text-sm text-success-strong">{message}</p>}
    {!count && !reorderView && overview.shownTotal > 0 && <div className="grid grid-cols-3 gap-1.5 sm:gap-3" role="group" aria-label="Filtra le scorte">
      {([['verify', FACT_LABELS.to_verify, verify.length, AlertTriangle], ['order', 'Sotto soglia', low.length, ArrowDown]] as const).map(([key, label, n, Icon]) =>
        <button type="button" key={key} aria-pressed={active === key} disabled={!n} onClick={() => {
          setFilter(active === key ? null : key);
          setLimit(groupSize);
        }} className={cn('flex min-h-11 flex-col items-center justify-center gap-x-2 rounded-xl border py-1.5 text-xs font-semibold disabled:text-ink-muted sm:flex-row sm:justify-start sm:px-4 sm:py-2',
          active === key ? 'border-ink bg-primary-light ring-1 ring-ink' : 'border-border bg-surface-2 enabled:hover:bg-surface-offset')}>
          <Icon aria-hidden="true" size={18} className={cn('hidden sm:block', n > 0 && key === 'verify' && 'text-warning-strong')} />
          <span className={cn('text-xl font-bold tnum', n > 0 && key === 'verify' && 'text-warning-strong')}>{n}</span>
          <span>{label}</span>
          {active === key && <Check size={16} aria-hidden="true" className="ml-auto hidden sm:block" />}
        </button>)}
      <Link aria-label={`Scorte regolari (${regularTotal})`} prefetch={false} aria-current={regular ? 'page' : undefined}
        className={cn('relative flex min-h-11 flex-col items-center justify-center gap-x-2 rounded-xl border py-1.5 text-xs font-semibold sm:flex-row sm:justify-start sm:px-4 sm:py-2',
          regular ? 'border-ink bg-primary-light ring-1 ring-ink' : 'border-border bg-surface-2 hover:bg-surface-offset')}
        onClick={() => setFilter(null)} href={regular ? '/inventory' : '/inventory?vista=regolari'}>
        <PackageCheck aria-hidden="true" size={18} className="hidden text-success-strong sm:block" />
        <span className="text-xl font-bold tnum">{regularTotal}</span>
        <span className="inline-flex items-center gap-1">Regolari <ChevronRight size={15} aria-hidden="true" /></span>
        <LinkPending />
      </Link>
    </div>}
    {reorderView && bulk}
    {regular ? null : count ? (recorded.length ? renderRows(recorded, 'Conteggio delle scorte') : <p>Nessuna scorta attiva da contare.</p>) :
      tasks.length ? renderRows(tasks.slice(0, limit), 'Scorte da fare o da verificare') :
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-surface-2 p-5">
          <PackageCheck className="text-success-strong" size={24} aria-hidden="true" />
          <p>{reorderView ? 'Nessuna scorta da riordinare.' : overview.shownTotal ? 'Nessuna scorta da fare o da verificare' : 'Non ci sono ancora ingredienti in magazzino.'}</p>
          {!overview.shownTotal && <ButtonLink href="/ingredients" className="min-h-11">Vai agli ingredienti</ButtonLink>}
        </div>}
    {!regular && !count && tasks.length > limit && <Button fullWidth className="min-h-11" variant="secondary" onClick={() => setLimit(limit + groupSize)}>
      Mostra altre {Math.min(groupSize, tasks.length - limit)} ({limit} di {tasks.length})
    </Button>}
    {!reorderView && bulk}
    {showRecorded && regularTotal === 0 && <p id="regolari">Nessuna scorta regolare.</p>}
    {showRecorded && recorded.length > 0 && <details open id="regolari" data-testid="inventory-all-stock" className="group scroll-mt-24 space-y-2">
      <summary className={summary}>Scorte regolari ({overview.recordedTotal}) <ChevronDown size={18} aria-hidden="true" className="group-open:rotate-180" /></summary>
      {renderRows(recorded, 'Scorte registrate')}
      {pagination()}
    </details>}
    {count && pagination()}
    {(count || showRecorded) && !!inactive.length && <details id={recorded.length ? undefined : 'regolari'} className="space-y-2">
      <summary className={summary}>Disattivati con giacenza ({inactive.length})</summary>
      {renderRows(inactive, 'Disattivati')}
    </details>}
    {queue[0] && <CountSheet key={queue[0].ingredientProductId} item={current ?? queue[0]} next={queue[1]}
      onClose={closeCount} onDone={(text, advance) => { setMessage(text); setQueue(advance ? queue.slice(1) : []); }} />}
    {order !== undefined && <Suspense fallback={<Opening />}>
      <SupplySlot supply={supply}>{index => index &&
        <ReorderSheet stocks={overview.exceptions} lines={Array.from(index.values()).flat()} today={today} ingredient={order} onClose={closeOrder} />}
      </SupplySlot>
    </Suspense>}
  </>;

  function pagination() {
    return pages > 1 && <nav aria-label="Pagine delle scorte" data-testid="inventory-stock-pages" className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <span>Scorte {(page - 1) * overview.pageSize + 1}–{(page - 1) * overview.pageSize + recorded.length} di {overview.recordedTotal}</span>
      {page > 1 && <ButtonLink className="min-h-11" href={pageHref(page - 1)}>← Precedenti</ButtonLink>}
      <span>Pagina {page} di {pages}</span>
      {page < pages && <ButtonLink className="min-h-11" href={pageHref(page + 1)}>Successive →</ButtonLink>}
    </nav>;
  }
}
