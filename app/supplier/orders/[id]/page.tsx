import Link from 'next/link';
import { getOrder } from '@/modules/marketplace/service';
import { listSupplierSentDocuments } from '@/modules/documents/service';
import { OrderDetail } from '@/components/marketplace/OrderDetail';
import { SupplierDocumentUpload } from '@/components/marketplace/SupplierDocumentUpload';

/** Ritorno solo verso pagine del fornitore (niente redirect aperti). */
function backTarget(da: string | undefined): { href: string; label: string } | null {
  if (da && /^\/supplier\/customers\/[0-9a-f-]{36}$/i.test(da)) return { href: da, label: 'Scheda cliente' };
  if (da === '/supplier') return { href: '/supplier', label: 'Home' };
  return null;
}

export default async function SupplierOrderPage(props: { params: Promise<{ id: string }>; searchParams: Promise<{ da?: string }> }) {
  const params = await props.params;
  const { da } = await props.searchParams;
  const order = await getOrder(params.id);

  // DDT/fattura allegabili dagli stati operativi in poi.
  const canAttach = !['draft', 'cancelled'].includes(order.status);
  const sent = canAttach ? await listSupplierSentDocuments(order.id) : [];
  const back = backTarget(da) ?? { href: '/supplier/orders', label: 'Ordini clienti' };

  return (
    <>
      <nav className="px-4 pt-3 sm:px-6 lg:px-8 max-w-3xl mx-auto flex flex-wrap gap-x-4" aria-label="Ritorno">
        <Link href={back.href} className="inline-flex items-center min-h-[44px] text-sm text-ink-muted hover:text-ink" data-testid="order-back">← {back.label}</Link>
        {back.label !== 'Scheda cliente' && (
          <Link href={`/supplier/customers/${order.customerOrgId}`} className="inline-flex items-center min-h-[44px] text-sm text-ink-muted hover:text-ink">Scheda di {order.counterpartyName}</Link>
        )}
      </nav>
      <OrderDetail
        order={order}
        side="supplier"
        footer={canAttach ? <SupplierDocumentUpload orderId={order.id} sent={sent} /> : undefined}
      />
    </>
  );
}
