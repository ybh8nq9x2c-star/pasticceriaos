import type { Metadata } from 'next';
import { ButtonLink } from '@/components/ui/Button';
import { documentsReturnHref } from '@/lib/documents-links';
import { MAX_UPLOAD_BYTES } from '@/lib/upload-validation';
import { listSuppliers } from '@/modules/catalog/service';
import { requireSession } from '@/modules/identity/service';
import { listDocumentOrders } from '@/modules/ordering/service';
import { NewDocumentForm } from './NewDocumentForm';
import { readDocumentOrder } from './order';

export const metadata: Metadata = { title: 'Registra documento' };

export default async function NewDocumentPage({ searchParams }: {
  searchParams: Promise<{ order?: string | string[]; ritorno?: string | string[] }>;
}) {
  const [query, { role }] = await Promise.all([searchParams, requireSession()]);
  const backHref = documentsReturnHref(query.ritorno);
  if (role === 'viewer') return (
    <div className="mx-auto max-w-6xl space-y-3 px-3 py-5 sm:px-6 lg:px-8">
      <h1 className="text-2xl font-bold">Registra documento</h1>
      <p>Hai accesso in sola lettura. Puoi consultare i documenti già in archivio.</p>
      <ButtonLink href={backHref}>Torna ai documenti</ButtonLink>
    </div>
  );

  const [suppliers, recent, source] = await Promise.all([
    listSuppliers(),
    listDocumentOrders({ limit: 50 }).catch(() => null),
    typeof query.order === 'string' && query.order ? readDocumentOrder(query.order) : null,
  ]);

  // Un collegamento storico può indicare un ordine fuori dai 50 più recenti
  // o un fornitore che nel frattempo non è più attivo.
  const orders = [...(recent ?? [])];
  const options = suppliers.map(({ id, name }) => ({ id, name }));
  if (source) {
    const { id, supplierId, supplierName, orderDate, lineItemsCount } = source;
    if (!orders.some(o => o.id === id)) orders.unshift({ id, supplierId, supplierName, orderDate, lineItemsCount });
    if (!options.some(s => s.id === supplierId)) options.unshift({ id: supplierId, name: supplierName });
  }

  return <NewDocumentForm key={source?.id ?? 'manual'} backHref={backHref}
    suppliers={options} orders={orders} maxUploadBytes={MAX_UPLOAD_BYTES}
    prefillOrderId={source?.id} prefillSupplierId={source?.supplierId} prefillLines={source?.lines}
    orderUnavailable={!!query.order && !source} listUnavailable={recent === null} />;
}
