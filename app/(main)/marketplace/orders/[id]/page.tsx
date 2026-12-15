import { getOrder } from '@/modules/marketplace/service';
import { sharedReceiptOrder } from '@/modules/marketplace/receiving';
import { listIngredients } from '@/modules/catalog/service';
import { settleSources, sectionSource } from '@/lib/source-status';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { OrderDetail } from '@/components/marketplace/OrderDetail';
import { ReceiveIntoInventory } from '@/components/marketplace/ReceiveIntoInventory';
import { OrderDocuments } from '@/components/marketplace/OrderDocuments';
import { listMarketplaceOrderDocuments } from '@/modules/documents/service';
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
  const [order, session] = await Promise.all([getOrder(params.id), requireSession()]);
  const orgId = session.organizationId;
  const canWrite = session.role !== 'viewer';
  const receivable = order.status !== 'draft' && order.status !== 'cancelled';
  const receipt = receivable ? sharedReceiptOrder(order.id) : Promise.resolve(null);
  async function loadIngredients() {
    const current = await receipt;
    if (!current || current.purchaseOrderId || !canWrite) return [];
    return (await listIngredients()).filter(i => !i.isPreparation)
      .map(({ id, name, sku, unit, supplierName }) => ({ id, name, sku, unit, supplierName }));
  }
  const { values, reads } = await settleSources({
    documents: listMarketplaceOrderDocuments(order.id),
    receipt,
    ingredients: loadIngredients(),
  }, { documents: 'documenti del fornitore', receipt: 'ricevimenti', ingredients: 'ingredienti' });
  const documents = values.documents ?? [];

  return (
    <>
    {orgId && inviato && (
      <div className="px-4 pt-4 sm:px-6 lg:px-8">
        <ClearDeviceDraft
          storageKey={draftStorageKey('cart', orgId, session.userId, inviato)}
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
      showActions={canWrite && (!receivable || (reads.receipt.ok && values.receipt?.purchaseStatus !== 'partial'
        && values.receipt?.purchaseStatus !== 'received'))}
      footer={
        !reads.documents.ok || documents.length > 0 || receivable ? (
          <div className="space-y-4">
            <OrderDocuments documents={documents} />
            {!reads.documents.ok && <SourceStamp source={sectionSource([reads.documents])} retryHref={`/marketplace/orders/${order.id}`} />}
            {receivable && (
              <section id="ricevimento" className="scroll-mt-20 space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5">
                <h2 className="font-semibold">Ricevimento merce</h2>
                <SourceStamp source={sectionSource(reads.receipt.ok ? [reads.receipt, reads.ingredients] : [reads.receipt])}
                  retryHref={`/marketplace/orders/${order.id}#ricevimento`} />
                {values.receipt && <ReceiveIntoInventory order={values.receipt} ingredients={values.ingredients ?? []}
                  canWrite={canWrite && reads.ingredients.ok} hasOriginal={documents.some(d => d.hasFile)} />}
              </section>
            )}
          </div>
        ) : undefined
      }
    />
    </>
  );
}
