import Link from 'next/link';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { ORDER_STATUS_LABELS } from '@/modules/marketplace/types';
import type { SharedReceiptOrder } from '@/modules/marketplace/receiving';
import type { SectionSource } from '@/lib/source-status';

export function SharedOrdersForReceipt({ orders, source }: {
  orders: SharedReceiptOrder[];
  source: SectionSource;
}) {
  if (!orders.length && source.state === 'ok') return null;
  const rows = orders.map(order => (
    <li key={order.id}>
      <Link href={`/marketplace/orders/${order.id}#ricevimento`} className="block min-h-11 space-y-1 py-3 hover:underline">
        <span className="flex flex-wrap justify-between gap-x-3">
          <strong className="break-words">{order.supplierName}</strong>
          <span className="font-semibold">{order.purchaseStatus === 'partial' ? 'Ricevi residuo' : 'Apri ordine'}</span>
        </span>
        <span className="block text-sm text-ink-muted">
          Ordine #{order.id.slice(0, 8)} del {new Date(order.createdAt).toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' })}
          {' · '}{ORDER_STATUS_LABELS[order.status]}
        </span>
        <span className="block break-words text-sm">
          {order.lines.slice(0, 3).map(line => line.name).join(' · ')}
          {order.lines.length > 3 && ` · +${order.lines.length - 3}`}
        </span>
      </Link>
    </li>
  ));
  return (
    <section className="rounded-xl border border-border bg-surface-2 p-4 sm:p-5" aria-labelledby="shared-receipt-orders">
      <h2 id="shared-receipt-orders" className="font-semibold">Ordini condivisi da ricevere</h2>
      <SourceStamp source={source} retryHref="/receipts/new" className="my-1" />
      {rows.length > 0 && (
        <>
          <p className="text-sm">Apri l’ordine anche se il fornitore non ha risposto. Per un acquisto fatto fuori da BakeryOS usa il modulo senza ordine qui sotto.</p>
          <ul className="divide-y divide-divider">{rows.slice(0, 3)}</ul>
          {rows.length > 3 && <details>
            <summary className="min-h-11 cursor-pointer py-3 font-semibold">Altri ordini condivisi ({rows.length - 3})</summary>
            <ul className="divide-y divide-divider">{rows.slice(3)}</ul>
          </details>}
        </>
      )}
    </section>
  );
}
