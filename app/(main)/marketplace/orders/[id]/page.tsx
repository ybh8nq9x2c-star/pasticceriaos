import { getOrder, getLinkedPurchaseOrderId } from '@/modules/marketplace/service';
import { OrderDetail } from '@/components/marketplace/OrderDetail';
import { ReceiveIntoInventory } from '@/components/marketplace/ReceiveIntoInventory';
import Link from 'next/link';
import { ClearDeviceDraft } from '@/components/shared/ClearDeviceDraft';
import { requireSession } from '@/modules/identity/service';
import { draftStorageKey } from '@/lib/device-draft';

export default async function CustomerOrderPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ inviato?: string; bozza?: string }>;
}) {
  const params = await props.params;
  const { inviato, bozza } = await props.searchParams;
  // D12 (086): la conversione non è riuscita ad annullare la bozza d'origine.
  const draftLeftOpen = bozza && /^[0-9a-f-]{36}$/i.test(bozza) ? bozza : null;
  const order = await getOrder(params.id);
  const session = inviato ? await requireSession() : null;
  const orgId = session?.organizationId ?? null;

  // CTA ricezione: solo quando il fornitore ha consegnato. Se già registrato,
  // mostra il link al purchase_order locale (idempotenza visibile in UI).
  const linkedPoId =
    order.status === 'delivered' ? await getLinkedPurchaseOrderId(order.id) : null;

  return (
    <>
    {orgId && inviato && (
      <div className="px-4 pt-4 sm:px-6 lg:px-8">
        <ClearDeviceDraft
          storageKey={draftStorageKey('cart', orgId, session!.userId, inviato)}
          note="Ordine inviato: la bozza del carrello su questo dispositivo è stata chiusa."
        />
      </div>
    )}
    {draftLeftOpen && (
      <div className="px-4 pt-4 sm:px-6 lg:px-8">
        <p role="alert" data-testid="draft-left-open"
          className="rounded-xl border border-warning-soft bg-warning-light px-3 py-2 text-sm text-ink">
          Ordine condiviso creato, ma la bozza d&apos;origine non è stata annullata: è ancora aperta.{' '}
          <Link href={`/orders/${draftLeftOpen}`} className="font-semibold underline">Apri la bozza e annullala →</Link>
        </p>
      </div>
    )}
    <OrderDetail
      order={order}
      side="customer"
      footer={
        order.status === 'delivered' ? (
          <ReceiveIntoInventory orderId={order.id} linkedPurchaseOrderId={linkedPoId} />
        ) : undefined
      }
    />
    </>
  );
}
