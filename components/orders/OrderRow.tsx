import { memo } from 'react';
import styles from './OrderRow.module.css';
import Link from 'next/link';
import { Button, ButtonLink } from '@/components/ui/Button';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { LinkPending } from '@/components/ui/LinkPending';
import { CHANNEL_COPY } from '@/lib/supplier-channel';
import { orderDetailHref } from '@/lib/orders-links';
import { orderStatusBadge, needsManualSend } from '@/modules/ordering/status-display';
import type { PurchaseOrderListItem } from '@/modules/ordering/types';

export type ListedOrder = Omit<PurchaseOrderListItem, 'supplierId' | 'createdAt' | 'sentAt'> & {
  action: 'open' | 'draft' | 'convert' | 'receive' | 'shared' | 'repeat' | 'check';
};

const euro = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });
const deliveryDate = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const actionStyle = 'relative min-h-11 w-full !h-auto !whitespace-normal px-2 py-1 text-center';

function Delivery({ order, today }: { order: ListedOrder; today: string }) {
  const day = order.expectedDate;
  if (!day) return <span className="hidden md:inline">—</span>;
  const active = order.status !== 'received' && order.status !== 'cancelled' && order.status !== 'draft'
    && (order.marketplaceOrderId || !needsManualSend(order.status, order.dispatchOutcome));
  const formatted = day.slice(0, 4) === today.slice(0, 4)
    ? deliveryDate.format(new Date(day)) : day.split('-').reverse().join('/');
  return (
    <time dateTime={day} className={active && day <= today ? 'font-semibold text-warning-strong' : undefined}>
      {active && day < today ? 'In ritardo · ' : <span className="md:sr-only">Consegna </span>}
      {active && day === today ? 'oggi' : formatted}
    </time>
  );
}

function QuickAction({ order, receive }: { order: ListedOrder; receive: (o: ListedOrder) => void }) {
  const { action, id, marketplaceOrderId } = order;
  if (action === 'receive') {
    return (
      <Button variant="secondary" size="sm" className={actionStyle} onClick={() => receive(order)}>
        {order.status === 'partial' ? 'Ricevi il resto' : 'Ricevi'}
        <span className="sr-only"> da {order.supplierName} · #{id.slice(0, 8)}</span>
      </Button>
    );
  }
  if (action === 'shared' || action === 'repeat') {
    return (
      <ButtonLink prefetch={false} size="sm" className={actionStyle}
        href={action === 'shared' ? `/marketplace/orders/${marketplaceOrderId}#ricevimento` : `/orders/new?repeat=${id}`}>
        {action === 'shared' ? 'Controlla' : 'Ripeti'}
        <span className="sr-only"> ordine #{id.slice(0, 8)}</span>
        <LinkPending />
      </ButtonLink>
    );
  }
  // Il collegamento alla scheda copre già la riga, senza una seconda tappa per il tasto Tab.
  const label = { draft: 'Apri bozza', convert: 'Converti', check: 'Verifica invio', open: 'Dettagli' }[action];
  return <span aria-hidden className={styles.open}>{label} →</span>;
}

export const OrderRow = memo(function OrderRow({ order, returnHref, today, checked, toggle, receive }: {
  order: ListedOrder;
  returnHref: string;
  today: string;
  checked: boolean;
  toggle: (id: string) => void;
  receive: (o: ListedOrder) => void;
}) {
  const shared = !!order.marketplaceOrderId;
  const badge = shared && order.status === 'sent'
    ? { label: 'Condiviso', variant: 'blue' as const }
    : orderStatusBadge(order.status, order.dispatchOutcome);
  const number = order.id.slice(0, 8);
  const draft = order.action === 'draft';
  return (
    <tr data-testid="order-row"
      className={checked ? styles.row + ' bg-primary-light' : styles.row}>
      <td className={styles.supplier}>
        <div className="flex items-center">
          {draft && (
            <label className={styles.select}>
              <input aria-label={`Seleziona bozza ${order.supplierName} #${number}`} type="checkbox" checked={checked}
                onChange={() => toggle(order.id)} className="h-5 w-5 rounded border-border accent-primary" />
            </label>
          )}
          <Link prefetch={false} href={orderDetailHref(order.id, returnHref)}
            className={styles.detail}>
            <span className="block text-base font-semibold leading-tight text-ink">{order.supplierName || 'Fornitore non disponibile'}</span>
            <span className="tnum mt-1 block text-xs text-ink-muted">{order.orderDate.split('-').reverse().join('/')} · #{number}</span>
            <LinkPending />
          </Link>
        </div>
      </td>
      <td className={styles.status}>
        <StatusBadge label={badge.label} variant={badge.variant} className="max-w-full !whitespace-normal text-left" />
        <span className="mt-1 block text-xs text-ink-muted">
          {shared || order.action === 'convert' ? CHANNEL_COPY.bakeryos.short : CHANNEL_COPY.email.short}
        </span>
      </td>
      <td className={styles.delivery}>
        <Delivery order={order} today={today} />
      </td>
      <td className={styles.amount + ' tnum'}>
        <span className="font-semibold text-ink">{order.totalAmount === null ? 'Prezzo mancante' : euro.format(order.totalAmount)}</span>
        <span className="text-xs text-ink-muted md:block"><span className="md:hidden"> · </span>{order.lineItemsCount} {order.lineItemsCount === 1 ? 'prodotto' : 'prodotti'}</span>
      </td>
      <td className={styles.action}>
        <QuickAction order={order} receive={receive} />
      </td>
    </tr>
  );
});
