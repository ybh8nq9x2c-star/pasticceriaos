import { randomUUID } from 'node:crypto';
import { getDdtPriceProposal } from '@/modules/documents/ddt-prices';
import { DdtPricesPanel } from './DdtPricesPanel';
import Link from 'next/link';
import { ArrowUpRight, ExternalLink, Paperclip } from 'lucide-react';
import { LinkPending } from '@/components/ui/LinkPending';
import { SourceStamp } from '@/components/ui/SourceStamp';
import type { ReceiptStatus } from '@/lib/database.types';
import { getDocumentSignedUrl } from '@/lib/storage';
import { getDocumentLinksForView, getInvoicePriceProposalForView } from '@/modules/documents/service';
import type { CommercialDocument } from '@/modules/documents/types';
import { practiceOfDocument } from '@/modules/goods-receipts/practice-state';
import { RECEIPT_STATUS_LABELS } from '@/modules/goods-receipts/types';
import { listDocumentOrders } from '@/modules/ordering/service';
import { InvoicePricesPanel } from './InvoicePricesPanel';
import { MatchPanel } from './MatchPanel';

const link = 'link relative inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-primary';
const orderDate = new Intl.DateTimeFormat('it-IT', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Europe/Rome' });
type SourceProps = { doc: CommercialDocument; retry: string };

export function Pending({ label }: { label: string }) {
  return <p role="status" className="flex min-h-11 items-center text-sm text-ink-muted">{label}…</p>;
}

function Unavailable({ label, retry }: { label: string; retry: string }) {
  return <SourceStamp section={label} retryHref={retry} className="[&_a]:inline-flex [&_a]:min-h-11 [&_a]:items-center"
    source={{ state: 'unavailable', missing: [label], at: new Date().toISOString() }} />;
}

export async function ReceiptLinks({ doc, retry }: SourceProps) {
  const links = await getDocumentLinksForView(doc.id).catch(() => null);
  const direct = links?.receipts ?? [];
  // Per i DDT successivi al primo contano le righe della pratica, mai il solo ordine in comune.
  const shared = doc.documentType === 'delivery_note' && !direct.some(r => r.status !== 'cancelled')
    ? await practiceOfDocument(doc.id).catch(() => undefined) : null;
  const receipts = shared ? [...direct, shared] : direct;
  return <>
    {receipts.map(r => (
      <div key={r.id} className="flex flex-wrap items-center gap-x-2 text-sm text-ink-muted" data-testid="doc-link-receipt">
        <Link prefetch={false}
          href={doc.documentType === 'delivery_note' && r.status !== 'cancelled'
            ? `/receipts/${r.id}?ddt=${doc.id}&da=documenti#pratica-documento`
            : `/receipts/${r.id}`}
          className={link}>
          Apri ricevimento <ArrowUpRight size={16} aria-hidden /><LinkPending />
        </Link>
        <span>{RECEIPT_STATUS_LABELS[r.status as ReceiptStatus] ?? r.status}</span>
      </div>
    ))}
    {(!links || shared === undefined) && <Unavailable label="ricevimenti collegati" retry={retry} />}
  </>;
}

export async function Matching({ doc, retry }: SourceProps) {
  const orders = await listDocumentOrders({ supplierId: doc.supplierId ?? undefined, limit: 30 }).catch(() => null);
  const canRepeat = !!(doc.purchaseOrderId || doc.marketplaceOrderId);
  return (
    <section className="min-w-0 space-y-2 rounded-xl border border-border bg-surface-2 p-4 sm:p-5">
      <h2 className="text-lg font-bold text-ink">Confronto con l’ordine</h2>
      {!orders && <Unavailable label="ordini recenti" retry={retry} />}
      {orders && !orders.length && !canRepeat && (
        <p className="text-sm text-ink-muted">
          {doc.supplierId ? 'Nessun ordine da confrontare per questo fornitore.' : 'Nessun ordine da confrontare.'}
          {' '}Le bozze e gli ordini annullati sono esclusi.
        </p>
      )}
      {(canRepeat || !!orders?.length) && (
        <MatchPanel
          documentId={doc.id}
          currentOrderId={doc.purchaseOrderId}
          sharedOrder={!!doc.marketplaceOrderId}
          orders={(orders ?? []).map(o => ({
            id: o.id,
            label: [orderDate.format(new Date(o.orderDate + 'T00:00:00Z')), !doc.supplierId && o.supplierName,
              o.lineItemsCount === 1 ? '1 riga' : `${o.lineItemsCount} righe`, '#' + o.id.slice(0, 8)].filter(Boolean).join(' · '),
          }))}
        />
      )}
    </section>
  );
}

export async function Prices({ doc, retry, canWrite }: SourceProps & { canWrite: boolean }) {
  const proposal = await getInvoicePriceProposalForView(doc.id).catch(() => null);
  if (proposal) return <InvoicePricesPanel documentId={doc.id} proposal={proposal} canWrite={canWrite} />;
  return (
    <div className="rounded-xl border border-border bg-surface-2 p-4 sm:p-5" data-testid="invoice-prices">
      <h2 className="text-lg font-bold text-ink">Prezzi della fattura</h2>
      <Unavailable label="prezzi degli ingredienti" retry={retry} />
    </div>
  );
}

export async function Attachment({ path, retry }: { path: string; retry: string }) {
  // La firma resta qui sul server. L'anteprima non blocca le righe e il confronto.
  const fileUrl = await getDocumentSignedUrl(path).catch(() => null);
  return (
    <section className="overflow-hidden rounded-xl border border-border bg-surface-2">
      <div className="flex min-h-14 flex-wrap items-center justify-between gap-x-2 px-4 sm:px-5">
        <h2 className="inline-flex items-center gap-2 font-semibold text-ink">
          <Paperclip aria-hidden size={16} /> File allegato
        </h2>
        {fileUrl && (
          <a href={fileUrl} target="_blank" rel="noopener noreferrer" className={link}>
            Apri in nuova scheda <ExternalLink size={16} aria-hidden />
          </a>
        )}
      </div>
      {!fileUrl ? <div className="px-4 sm:px-5"><Unavailable label="file allegato" retry={retry} /></div>
        : path.toLowerCase().endsWith('.pdf') ? (
          <iframe src={fileUrl} title="Documento" loading="lazy" className="h-96 w-full border-t border-divider bg-bg" />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={fileUrl} alt="Documento allegato" loading="lazy" decoding="async" className="h-72 w-full border-t border-divider bg-bg object-contain sm:h-96" />
        )}
    </section>
  );
}

export async function DdtPrices({ doc, retry, canWrite }: SourceProps & { canWrite: boolean }) {
  const proposal = await getDdtPriceProposal(doc.id).catch(() => null);
  return (
    <section className="space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5">
      <h2 className="text-lg font-bold text-ink">Prezzi provvisori del DDT</h2>
      {proposal ? <>
        <DdtPricesPanel documentId={doc.id} proposal={proposal} requestKey={randomUUID()} canWrite={canWrite} />
        <SourceStamp compact section="prezzi del DDT" source={{ state: 'ok', at: new Date().toISOString() }} />
      </> : <Unavailable label="prezzi del DDT" retry={retry} />}
    </section>
  );
}
