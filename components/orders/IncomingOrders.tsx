'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { PurchaseOrderListItem } from '@/modules/ordering/types';
import { OrderReceiveSheet } from './OrderReceiveSheet';

export function IncomingOrders({ orders, receipts }: {
  orders: (PurchaseOrderListItem & { contents: string })[] | null;
  receipts: Record<string, string> | null;
}) {
  const [selected, setSelected] = useState<string>();
  const [message, setMessage] = useState('');
  const current = selected && receipts && !receipts[selected] ? orders?.find(o => o.id === selected) ?? null : null;
  return (
    <>
      {message && <p role="status" className="text-success-strong">{message}</p>}
      {!orders || !receipts ? <p>Apri Ordini per verificare gli arrivi.</p> : orders.map(order => (
        <div key={order.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-border py-3">
          <Link className="min-w-0 flex-1 text-sm" href={`/orders/${order.id}`}>
            <strong className="block break-words">{order.supplierName}</strong>
            <span>{order.expectedDate ? 'Arrivo previsto' : 'Ordine del'} {(order.expectedDate ?? order.orderDate).split('-').reverse().join('/')}</span>
            <span className="block break-words text-ink-muted">{order.contents}</span>
          </Link>
          {receipts[order.id] ?
            <Link className="py-3 font-semibold text-primary" href={`/receipts/${receipts[order.id]}`}>Riprendi ricezione</Link> :
            <button type="button" className="min-h-11 rounded-lg bg-primary px-3 text-sm font-semibold text-primary-fg"
              onClick={() => { setMessage(''); setSelected(order.id); }}>
              {order.status === 'partial' ? 'Ricevi il resto' : 'Ricevuto'}
            </button>}
        </div>
      ))}
      <OrderReceiveSheet key={selected} order={current} open={!!current} onClose={() => setSelected(undefined)}
        onReceived={setMessage} contents={current?.contents} />
      {message && <Link className="inline-flex min-h-11 items-center font-semibold text-primary" href="/production">Vai in produzione</Link>}
    </>
  );
}
