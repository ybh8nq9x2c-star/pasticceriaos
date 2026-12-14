'use client';

import Link from 'next/link';
import { useCallback, useState } from 'react';
import { Button, ButtonLink } from '@/components/ui/Button';
import { QuantityFact } from '@/components/ui/QuantityFact';
import { CountSheet } from './QuickCount';
import { ReorderSheet } from './BulkDraftOrdersButton';
import { FACT_LABELS, expectedStock, unconfirmedExpectedFact } from '@/lib/fact-state';
import { sortStockRows } from '@/lib/inventory-row-state';
import { UNIT_SHORT, cn } from '@/lib/utils';
import { formatQuantityFull as fmt } from '@/lib/units';
import { indexSupply, type SupplyLine } from '@/modules/ordering/replenishment';
import type { InventoryStockOverview } from '@/modules/reporting/repository';
import type { InventoryStockFull } from '@/modules/reporting/types';

const list = 'divide-y divide-divider rounded-xl border border-border bg-surface-2';
const summary = 'flex min-h-[44px] cursor-pointer items-center justify-between rounded-lg bg-surface-offset px-3 py-2 font-semibold text-ink';
type Row = ReturnType<typeof sortStockRows>[number];

export function StockQueue({ overview, lines, today, view, canWrite }: {
  overview: InventoryStockOverview & { pageSize: number }; lines: SupplyLine[] | null;
  today: string; view: string; canWrite: boolean;
}) {
  const [queue, setQueue] = useState<InventoryStockFull[]>([]);
  const [order, setOrder] = useState<string | null | undefined>();
  const [message, setMessage] = useState('');
  const closeCount = useCallback(() => setQueue([]), []);
  const closeOrder = useCallback(() => setOrder(undefined), []);
  const exceptions = sortStockRows(overview.exceptions);
  const recorded = sortStockRows(overview.recorded);
  const inactive = sortStockRows(overview.inactive);
  const count = view === 'conta';
  const low = exceptions.filter(r => r.status.action === 'order');
  const supply = indexSupply(lines ?? []);
  const page = overview.recordedPage;
  const pages = Math.ceil(overview.recordedTotal / overview.pageSize);
  const pageHref = (n: number) => `/inventory?vista=${count ? 'conta' : 'tutti'}&pagina=${n}`;
  const current = queue[0] && [...overview.exceptions, ...overview.recorded, ...overview.inactive]
    .find(s => s.ingredientProductId === queue[0].ingredientProductId);

  function renderRows(rows: Row[], label: string) {
    return <ul className={list} aria-label={label}>{rows.map(({ stock: s, status }, i) => {
      const id = s.ingredientProductId;
      const unit = UNIT_SHORT[s.unit];
      const incoming = supply.get(id) ?? [];
      const expected = lines ? expectedStock(incoming, s.unit) : null;
      const warning = expected && unconfirmedExpectedFact(expected);
      const draft = incoming.find(l => l.orderStatus === 'draft');
      const reorder = !count && status.action === 'order' && s.isActive;
      const href = `/inventory/scheda/materia/${id}`;
      return <li key={id} data-testid="inventory-row" data-state={status.state}
        className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-3 py-3 sm:px-4 md:grid-cols-[minmax(0,1fr)_minmax(0,0.6fr)_11rem]">
        <div className="min-w-0 break-words">
          <Link className="inline-flex min-h-[44px] max-w-full items-center font-bold text-ink hover:underline [overflow-wrap:anywhere]" href={href}>{s.ingredientName}</Link>
          {s.supplierName && <p className="text-xs text-ink-muted" data-testid="inventory-row-supplier">{s.supplierName}</p>}
          <p className="text-xs text-ink-muted">
            <span data-testid="inventory-row-state" className={cn('font-semibold', status.state === 'to_verify' ? 'text-warning-strong' : status.state === 'to_do' ? 'text-todo' : 'text-success-strong')}>{status.label}</span>
            {' · '}{status.reason}{!s.isActive && ' · Disattivato'}
          </p>
        </div>
        <div className="min-w-0 max-w-[40vw] text-right">
          <QuantityFact quantity={s.currentQuantity} unit={unit} danger={s.currentQuantity < 0} size="display" />
          {!expected && <p className="text-xs text-warning-strong">Atteso non disponibile</p>}
          {expected && expected.quantity > 0 && <p className="text-xs text-ink-muted">{FACT_LABELS.expected} {fmt(expected.quantity)} {unit}</p>}
          {warning && <p className="text-xs text-warning-strong">{warning.detail}</p>}
          {draft && <p className="text-xs text-ink-muted">Bozza aperta</p>}
        </div>
        {!canWrite || (reorder && !lines) ?
          <ButtonLink data-testid="inventory-row-action" className="col-span-2 min-h-[44px] md:col-span-1" variant="secondary" href={href}>Apri scheda</ButtonLink> :
          <Button data-testid="inventory-row-action" className="col-span-2 min-h-[44px] md:col-span-1"
            variant={i === 0 && (count || status.state === 'to_verify') ? 'primary' : 'secondary'}
            onClick={() => {
              setMessage('');
              if (reorder) setOrder(id);
              else setQueue(rows.slice(i, count ? undefined : i + 1).map(r => r.stock));
            }}>{reorder ? 'Verifica riordino' : 'Conta adesso'}</Button>}
      </li>;
    })}</ul>;
  }
  return <>
    {message && <p role="status" className="rounded-lg bg-success-light p-2 text-sm text-success-strong">{message}</p>}
    {view === 'riordino' && canWrite && lines && low.length > 0 &&
      <Button fullWidth size="lg" onClick={() => setOrder(null)}>Prepara bozze per fornitore</Button>}
    {count ? renderRows([...(page === 1 ? exceptions : []), ...recorded], 'Conteggio delle scorte') :
      (view === 'riordino' ? low : exceptions).length ?
        renderRows(view === 'riordino' ? low : exceptions, 'Scorte da fare o da verificare') :
        <p className="py-2 text-ink-muted">{view === 'riordino' ? 'Nessuna scorta da riordinare.' : 'Nessuna scorta da fare o da verificare'}</p>}
    {!count && view !== 'riordino' && canWrite && lines && low.length > 0 &&
      <Button fullWidth variant="secondary" className="min-h-[44px]" onClick={() => setOrder(null)}>Prepara le bozze per fornitore</Button>}
    {!count && view !== 'riordino' && overview.recordedTotal > 0 &&
      <details open={view === 'tutti'} data-testid="inventory-all-stock" className="group space-y-2">
        <summary className={summary}>Scorte regolari ({overview.recordedTotal}) <span aria-hidden className="group-open:rotate-180">⌄</span></summary>
        {renderRows(recorded, 'Scorte registrate')}
        {pagination()}
      </details>}
    {count && pagination()}
    {!!inactive.length && view !== 'riordino' && <details className="space-y-2">
      <summary className={summary}>Disattivati con giacenza ({inactive.length})</summary>
      {renderRows(inactive, 'Disattivati')}
    </details>}
    {queue[0] && <CountSheet key={queue[0].ingredientProductId} item={current ?? queue[0]} next={queue[1]}
      onClose={closeCount} onDone={(text, advance) => { setMessage(text); setQueue(advance ? queue.slice(1) : []); }} />}
    {order !== undefined && lines && <ReorderSheet stocks={overview.exceptions} lines={lines} today={today} ingredient={order} onClose={closeOrder} />}
  </>;

  function pagination() {
    return pages > 1 && <nav aria-label="Pagine delle scorte" data-testid="inventory-stock-pages" className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <span>Scorte {(page - 1) * overview.pageSize + 1}–{(page - 1) * overview.pageSize + recorded.length} di {overview.recordedTotal}</span>
      {page > 1 && <ButtonLink variant="secondary" href={pageHref(page - 1)}>← Precedenti</ButtonLink>}
      <span>Pagina {page} di {pages}</span>
      {page < pages && <ButtonLink variant="secondary" href={pageHref(page + 1)}>Successive →</ButtonLink>}
    </nav>;
  }
}
