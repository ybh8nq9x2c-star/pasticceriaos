import type { ReactNode } from 'react';
import Link from 'next/link';
import { ChevronRight, Handshake } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { LinkPending } from '@/components/ui/LinkPending';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { ORDER_STATUS_LABELS } from '@/modules/marketplace/types';
import type { SharedReceiptOrder } from '@/modules/marketplace/receiving';
import type { SectionSource } from '@/lib/source-status';

type OrderSummary = Pick<SharedReceiptOrder, 'id' | 'supplierName' | 'createdAt' | 'purchaseStatus' | 'status'> & {
  lines: { name: string }[];
};

const orderDate = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric' });

export function SharedOrdersForReceipt({ orders, source, arrivalsHref, canWrite = true, total = orders.length, children }: {
  orders: OrderSummary[];
  source: SectionSource;
  arrivalsHref?: string;
  canWrite?: boolean;
  total?: number;
  children?: ReactNode;
}) {
  if (!orders.length && source.state === 'ok') return null;
  const Heading = arrivalsHref ? 'h3' : 'h2';
  // Da ricevere passa soltanto la pagina corrente. Nel modulo di nuova consegna
  // restano visibili i primi tre ordini per lasciare spazio al carico senza ordine.
  const preview = arrivalsHref ? orders.length : 3;
  const row = (order: OrderSummary) => (
    <li key={order.id}>
      <Link href={'/marketplace/orders/' + order.id + '#ricevimento'} prefetch={false}
        className="group relative grid min-h-11 grid-cols-1 items-center gap-x-3 gap-y-1 px-3 py-2.5 hover:bg-surface-offset focus-visible:bg-surface-offset sm:px-4 md:grid-cols-[minmax(0,1fr)_auto]">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <strong className="min-w-0 [overflow-wrap:anywhere]">{order.supplierName}</strong>
          <span className="tnum text-xs text-ink-muted">
            Ordine #{order.id.slice(0, 8)} del <time dateTime={order.createdAt}>{orderDate.format(new Date(order.createdAt))}</time>
          </span>
        </span>
        {order.lines.length > 0 && (
          <span className="min-w-0 text-sm [overflow-wrap:anywhere] md:col-start-1 md:row-start-2">
            {order.lines.slice(0, 3).map(line => line.name).join(' · ')}
            {order.lines.length > 3 && ' · +' + (order.lines.length - 3)}
          </span>
        )}
        <span className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 md:col-start-2 md:row-span-2 md:row-start-1 md:max-w-64 md:flex-col md:items-end md:text-right">
          <span className="text-xs text-ink-muted">{ORDER_STATUS_LABELS[order.status]}</span>
          <span className="inline-flex items-center gap-1 font-bold group-hover:underline">
            {canWrite && order.purchaseStatus === 'partial' ? 'Ricevi residuo' : 'Apri ordine'}
            <ChevronRight className="shrink-0" size={17} aria-hidden="true" />
          </span>
        </span>
        <LinkPending />
      </Link>
    </li>
  );
  return (
    <Card as="section" aria-labelledby="shared-receipt-orders" className="col-span-full min-w-0">
      <div className="border-b border-divider px-3 py-2 sm:px-4">
        <Heading id="shared-receipt-orders" className="flex scroll-mt-24 items-center gap-2 font-bold">
          <Handshake size={18} aria-hidden="true" className="shrink-0 text-ink-muted" />
          Ordini condivisi da ricevere {total > 0 && <Badge size="sm" className="tnum">{total}</Badge>}
        </Heading>
        {(!arrivalsHref || source.state !== 'ok') && <SourceStamp source={source} retryHref={arrivalsHref ?? '/receipts/new'} />}
        {orders.length > 0 && (
          <p className="text-xs text-ink-muted">
            Puoi aprire l’ordine anche prima della risposta del fornitore.
            {!arrivalsHref && ' Per un acquisto fatto fuori da BakeryOS usa il modulo senza ordine qui sotto.'}
          </p>
        )}
      </div>
      {orders.length > 0 && <ul className="divide-y divide-divider">{orders.slice(0, preview).map(row)}</ul>}
      {orders.length > preview && (
        <details className="border-t border-divider">
          <summary className="min-h-11 cursor-pointer px-3 py-2.5 font-semibold sm:px-4">
            Altri ordini condivisi ({orders.length - preview})
          </summary>
          <ul className="divide-y divide-divider">{orders.slice(preview).map(row)}</ul>
        </details>
      )}
      {children}
    </Card>
  );
}
