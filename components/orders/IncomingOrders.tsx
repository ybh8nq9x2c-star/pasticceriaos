'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useDialogFocus } from '@/components/ui/useDialogFocus';
import type { PurchaseOrderListItem } from '@/modules/ordering/types';
import { OrderReceiveSheet } from './OrderReceiveSheet';

export type IncomingOrder = PurchaseOrderListItem & { contents: string };

type ReceiveProps = {
  order: IncomingOrder;
  className: string;
  onReceived: (message: string) => void;
  showSupplier?: boolean;
};

/** Un solo percorso per confermare il residuo o controllare le righe, sia dalle attività sia dagli arrivi. */
function ReceiveArrival({ order, className, onReceived, showSupplier }: ReceiveProps) {
  const [open, setOpen] = useState(false);
  const sheet = useRef<HTMLDivElement>(null);
  useDialogFocus(sheet, open);
  useEffect(() => {
    if (open) sheet.current?.querySelector('button')?.focus({ preventScroll: true });
  }, [open]);

  const partial = order.status === 'partial';
  const label = showSupplier
    ? `${partial ? 'Ricevi il resto' : 'Ricevi'} da ${order.supplierName}`
    : partial ? 'Ricevi il resto' : 'Ricevuto';
  if (order.marketplaceOrderId) {
    return (
      <Link href={`/marketplace/orders/${order.marketplaceOrderId}#ricevimento`} className={className}>
        Controlla ricevimento{showSupplier ? ` da ${order.supplierName}` : ''}
      </Link>
    );
  }
  return (
    <>
      <button type="button" className={className} aria-haspopup="dialog" aria-expanded={open}
        onClick={() => { onReceived(''); setOpen(true); }}>
        {label}
      </button>
      {open && (
        <div ref={sheet} className="contents">
          <OrderReceiveSheet order={order} open={open} onClose={() => setOpen(false)}
            onReceived={message => onReceived(`${order.supplierName} · ${message}`)} contents={order.contents} />
        </div>
      )}
    </>
  );
}

/** Gli arrivi rapidi sono solo i tre restituiti da incomingOrders. Un altro ordine, anche dello
 * stesso fornitore, resta raggiungibile nel suo dettaglio senza inventare un riepilogo. */
export function FocusArrival({ orderId, orders, className, label, onReceived }: {
  orderId: string;
  orders: readonly IncomingOrder[];
  className: string;
  label: string;
  onReceived: (message: string) => void;
}) {
  const order = orders.find(item => item.id === orderId);
  return order
    ? <ReceiveArrival key={order.id} order={order} className={className} onReceived={onReceived} showSupplier />
    : <Link className={className} href={`/orders/${orderId}`}>{label}</Link>;
}

export function IncomingOrders({ orders, receipts }: {
  orders: IncomingOrder[] | null;
  receipts: Record<string, string> | null;
}) {
  const [message, setMessage] = useState('');
  return (
    <>
      {message && <p role="status" className="text-success-strong">{message}</p>}
      {!orders || !receipts ? <p>Apri Ordini per verificare gli arrivi.</p> : orders.map((order, index) => (
        <div key={order.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-border py-3">
          <Link className="min-w-0 flex-1 text-sm" href={`/orders/${order.id}`}>
            <strong className="block break-words">{order.supplierName}</strong>
            <span>{order.expectedDate ? 'Arrivo previsto' : 'Ordine del'} {(order.expectedDate ?? order.orderDate).split('-').reverse().join('/')}</span>
            <span className="block break-words text-ink-muted">{order.contents}</span>
          </Link>
          {receipts[order.id] && !order.marketplaceOrderId ?
            <Link className="inline-flex min-h-11 items-center py-2 font-semibold text-primary link" href={`/receipts/${receipts[order.id]}`}>Riprendi ricezione</Link> :
            <ReceiveArrival order={order} onReceived={setMessage} className={index === 0
              ? 'min-h-11 rounded-lg bg-primary px-3 py-2 text-sm font-semibold text-primary-fg hover:bg-primary-hover'
              : 'min-h-11 rounded-lg border border-border px-3 py-2 text-sm font-semibold hover:bg-surface-offset'} />}
        </div>
      ))}
      {message && <Link className="inline-flex min-h-11 items-center font-semibold text-primary" href="/production">Vai in produzione</Link>}
    </>
  );
}
