'use client';

import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { ButtonLink } from '@/components/ui/Button';
import { LinkPending } from '@/components/ui/LinkPending';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { orderDetailHref } from '@/lib/orders-links';
import { orderStatusBadge } from '@/modules/ordering/status-display';
import type { PendingDeliveryOrder } from '@/modules/ordering/types';
import styles from './ArrivalRows.module.css';

// Un solo confine React per pagina. Nella risposta di navigazione viaggiano
// solo i dati delle righe, senza ripetere l'albero di icone e pulsanti.
export function PendingOrderRows({ orders, returnHref, canReceive }: {
  orders: PendingDeliveryOrder[];
  returnHref: string;
  canReceive: boolean;
}) {
  return (
    <ul className="divide-y divide-divider">
      {orders.map(order => {
        const { orderId, marketplaceOrderId, orderStatus, dispatchOutcome, expectedDate } = order;
        const detail = orderDetailHref(orderId, returnHref);
        const status = marketplaceOrderId && orderStatus === 'sent'
          ? { label: 'Condiviso', variant: 'blue' as const }
          : orderStatusBadge(orderStatus, dispatchOutcome);
        const check = !canReceive || !!marketplaceOrderId || orderStatus === 'sent' && ['pending', 'failed'].includes(dispatchOutcome ?? '');
        return (
          <li key={orderId} className={styles.row}>
            <Link prefetch={false} className={styles.detail} href={detail} id={'ordine-' + orderId}>
              <span>{order.supplierName ?? 'Ordine'} <span className="tnum text-xs font-normal text-ink-muted">#{orderId.slice(0, 8)}</span></span>
              <ChevronRight size={16} aria-hidden /><LinkPending />
            </Link>
            <div className={styles.info}>
              <StatusBadge label={status.label} variant={status.variant} className="max-w-full !whitespace-normal" />
              {expectedDate ? <time className="tnum" dateTime={expectedDate}>{expectedDate.split('-').reverse().join('/')}</time> : 'Data da definire'}
            </div>
            <ButtonLink className={styles.action} prefetch={false} aria-describedby={'ordine-' + orderId}
              href={check ? detail : '/receipts/new?order=' + orderId}>
              {check ? 'Controlla' : 'Ricevi'}<LinkPending />
            </ButtonLink>
          </li>
        );
      })}
    </ul>
  );
}
