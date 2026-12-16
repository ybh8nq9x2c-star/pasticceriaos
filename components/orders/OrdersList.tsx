'use client';

import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { OPEN_ORDER_STATUSES } from '@/modules/ordering/list-views';
import { useRowSelection } from '@/lib/hooks/useRowSelection';
import { useToast } from '@/components/ui/Toast';
import { OrderReceiveSheet } from './OrderReceiveSheet';
import { OrdersBulkSend } from './OrdersBulkSend';
import { OrderRow, type ListedOrder } from './OrderRow';

export function OrdersList({ orders, returnHref, today, openTotal, closedTotal }: {
  orders: ListedOrder[];
  returnHref: string;
  today: string;
  openTotal: number;
  closedTotal: number;
}) {
  const { toast } = useToast();
  const [receive, setReceive] = useState<ListedOrder | null>(null);
  const sel = useRowSelection();
  const open = orders.filter(o => OPEN_ORDER_STATUSES.includes(o.status));
  const closed = orders.filter(o => !OPEN_ORDER_STATUSES.includes(o.status));
  const drafts = open.filter(o => o.action === 'draft');
  const ids = drafts.map(o => o.id);
  const all = sel.allSelected(ids);

  function table(rows: ListedOrder[], title: string) {
    return (
      <table className="block w-full table-fixed text-left md:table" aria-label={title}>
        <thead className="hidden border-y border-divider bg-surface-offset text-xs text-ink-muted md:table-header-group">
          <tr>
            <th scope="col" className="py-2 pl-4">Fornitore e ordine</th>
            <th scope="col" className="w-[20%]">Stato e canale</th>
            <th scope="col" className="w-[16%]">Consegna prevista</th>
            <th scope="col" className="w-[16%] pr-4 text-right">Totale</th>
            <th scope="col" className="w-36 pr-4 text-center">Azione</th>
          </tr>
        </thead>
        <tbody className="block divide-y divide-divider md:table-row-group">
          {rows.map(o => (
            <OrderRow key={o.id} order={o} returnHref={returnHref} today={today} checked={sel.has(o.id)}
              toggle={sel.toggle} receive={setReceive} />
          ))}
        </tbody>
      </table>
    );
  }

  return (
    <div className="space-y-3">
      {open.length > 0 && (
        <section className="overflow-hidden rounded-xl border border-border bg-surface-2">
          <div className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 border-b border-divider px-3 sm:px-4 md:border-0">
            <h2 className="py-2 font-bold text-ink">Da gestire <span className="tnum text-sm font-medium text-ink-muted">({openTotal})</span></h2>
            {ids.length > 0 && (
              <button type="button" className="min-h-11 text-sm font-semibold text-ink underline underline-offset-4"
                onClick={() => sel.toggleMany(ids)} aria-pressed={all}>
                {all ? 'Deseleziona bozze' : ids.length === 1 ? 'Seleziona la bozza' : `Seleziona le ${ids.length} bozze`}
              </button>
            )}
          </div>
          {table(open, 'Ordini da gestire')}
        </section>
      )}
      {closed.length > 0 && (
        <details open={!open.length} className="group/history overflow-hidden rounded-xl border border-border bg-surface-2">
          <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between px-3 font-bold text-ink sm:px-4 [&::-webkit-details-marker]:hidden">
            <span>Storico <span className="tnum text-sm font-medium text-ink-muted">({closedTotal})</span></span>
            <ChevronDown size={18} aria-hidden className="group-open/history:rotate-180" />
          </summary>
          {table(closed, 'Storico ordini')}
        </details>
      )}
      {receive && (
        <OrderReceiveSheet order={receive} open onClose={() => setReceive(null)} onReceived={message => toast(message, 'success')} />
      )}
      <OrdersBulkSend selected={drafts.filter(o => sel.has(o.id)).map(({ id, supplierName }) => ({ id, supplierName }))} onClear={sel.clear} />
    </div>
  );
}
