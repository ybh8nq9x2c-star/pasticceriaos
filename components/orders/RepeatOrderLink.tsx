import Link from 'next/link';
import { RotateCcw } from 'lucide-react';
import { LinkPending } from '@/components/ui/LinkPending';
import { lastSentOrder } from '@/modules/ordering/service';

export async function RepeatOrderLink() {
  const order = await lastSentOrder().catch(() => null);
  if (!order) return null;
  return (
    <Link href={`/orders/new?repeat=${order.id}`} prefetch={false}
      className="relative flex min-h-11 min-w-0 flex-wrap items-center gap-x-2 py-1 text-sm text-ink hover:underline">
      <span className="inline-flex items-center gap-1.5 font-semibold">
        <RotateCcw size={15} aria-hidden />Ripeti ultimo ordine
      </span>
      <span className="text-xs text-ink-muted [overflow-wrap:anywhere]">{order.supplierName} · {order.orderDate.split('-').reverse().join('/')}</span>
      <LinkPending />
    </Link>
  );
}
