import { getOrder, getLinkedPurchaseOrderId } from '@/modules/marketplace/service';
import { OrderDetail } from '@/components/marketplace/OrderDetail';
import { ReceiveIntoInventory } from '@/components/marketplace/ReceiveIntoInventory';
import { ClearDeviceDraft } from '@/components/shared/ClearDeviceDraft';
import { requireSession } from '@/modules/identity/service';
import { draftStorageKey, legacyDraftStorageKey } from '@/lib/device-draft';

export default async function CustomerOrderPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ inviato?: string }>;
}) {
  const params = await props.params;
  const { inviato } = await props.searchParams;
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
          legacyStorageKey={legacyDraftStorageKey('cart', orgId, inviato)}
          note="Ordine inviato: la bozza del carrello su questo dispositivo è stata chiusa."
        />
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
