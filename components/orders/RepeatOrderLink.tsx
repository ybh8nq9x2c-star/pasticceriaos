import Link from 'next/link';
import { requireSession } from '@/modules/identity/service';
import { lastSentOrder } from '@/modules/ordering/service';

export async function RepeatOrderLink() {
  const session = await requireSession();
  if (session.role === 'viewer') return null;
  const order = await lastSentOrder().catch(() => null);
  if (!order) return null;
  return (
    <Link href={`/orders/new?repeat=${order.id}`} className="flex min-h-11 flex-wrap items-center gap-x-2 py-2 text-sm text-primary">
      <strong>Ripeti ultimo ordine</strong>
      <span>{order.supplierName} · {order.orderDate.split('-').reverse().join('/')}</span>
    </Link>
  );
}
