import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight } from 'lucide-react';
import { AgentEntry } from '@/components/agent/AgentEntry';
import { DocumentAmount, DocumentAmounts } from '@/components/documents/DocumentAmounts';
import { DocumentFactTag } from '@/components/documents/DocumentFactTag';
import { LinkPending } from '@/components/ui/LinkPending';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { documentDetailHref, documentsReturnHref } from '@/lib/documents-links';
import { DatabaseError, NotFoundError } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { documentReturnHref } from '@/modules/activity/decision-queue';
import { displayAmount, invoiceEstimate } from '@/modules/documents/amounts';
import { isPriceProposalEligible } from '@/modules/documents/invoice-prices';
import { matchedCount, matchProgress } from '@/modules/documents/matching';
import { getDocumentForView } from '@/modules/documents/service';
import { ANOMALY_TYPE_LABELS, documentTitle, type CommercialDocument, type DocumentAnomaly } from '@/modules/documents/types';
import { requireSession } from '@/modules/identity/service';
import { DocumentAction } from './DocumentAction';
import { Comparison, DocumentLines, DocumentReading } from './DocumentLines';
import { Attachment, DdtPrices, Matching, Pending, Prices, ReceiptLinks } from './DocumentSources';
import { DocumentVat } from './DocumentVat';

export const metadata: Metadata = { title: 'Documento' };

const link = 'link relative inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-primary';
const date = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: 'long', year: 'numeric' });
const fmtDate = (iso: string) => date.format(new Date(iso + 'T00:00:00Z'));

function Connections({ doc, back, retry }: { doc: CommercialDocument; back: string; retry: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-5 text-sm">
      {doc.purchaseOrderId && (
        <Link prefetch={false} href={`/orders/${doc.purchaseOrderId}`} className={link}>
          Apri ordine <ArrowUpRight size={16} aria-hidden /><LinkPending />
        </Link>
      )}
      {doc.marketplaceOrderId && (
        <Link prefetch={false} href={`/marketplace/orders/${doc.marketplaceOrderId}`} className={link}>
          Ordine condiviso <ArrowUpRight size={16} aria-hidden /><LinkPending />
        </Link>
      )}
      <Suspense fallback={<Pending label="Carico i ricevimenti" />}>
        <ReceiptLinks doc={doc} retry={retry} />
      </Suspense>
      {doc.twinDocumentId && (
        <div className="flex flex-wrap items-center gap-x-2 text-ink-muted" data-testid="doc-link-twin">
          <span>{doc.twinRelation === 'correction' ? 'Corregge' : 'Stesso numero di'}</span>
          <Link prefetch={false} href={documentDetailHref(doc.twinDocumentId, back)} className={link}>
            Apri l’altro documento <ArrowUpRight size={16} aria-hidden /><LinkPending />
          </Link>
        </div>
      )}
    </div>
  );
}

function AnomalyList({ rows, canWrite }: { rows: DocumentAnomaly[]; canWrite: boolean }) {
  return (
    <ul className="divide-y divide-divider border-t border-divider">
      {rows.map(a => (
        <li key={a.id} className="flex flex-col gap-3 px-4 py-3 text-sm sm:flex-row sm:items-center sm:px-5">
          <div className="min-w-0 flex-1 space-y-1">
            <h3 className="font-semibold text-ink">{ANOMALY_TYPE_LABELS[a.anomalyType]}</h3>
            <p>{a.description}</p>
            {(a.expectedValue || a.actualValue) && (
              <dl className="flex flex-wrap gap-x-5 gap-y-1">
                <div><dt className="text-xs text-ink-muted">Valore previsto</dt><dd className="tnum font-medium">{a.expectedValue ?? '—'}</dd></div>
                <div><dt className="text-xs text-ink-muted">Sul documento</dt><dd className="tnum font-medium">{a.actualValue ?? '—'}</dd></div>
              </dl>
            )}
          </div>
          {canWrite && !a.resolved && <DocumentAction mode="resolve" id={a.id} />}
        </li>
      ))}
    </ul>
  );
}

function Anomalies({ anomalies, canWrite }: { anomalies: DocumentAnomaly[]; canWrite: boolean }) {
  const open = anomalies.filter(a => !a.resolved);
  const closed = anomalies.filter(a => a.resolved);
  return (
    <section id="anomalie" aria-labelledby="titolo-anomalie" className="scroll-mt-24 rounded-xl border border-border bg-surface-2">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-5">
        <h2 className="text-lg font-bold text-ink" id="titolo-anomalie">Anomalie</h2>
        {!!open.length && <span className="text-sm font-semibold text-danger">{open.length === 1 ? '1 aperta' : `${open.length} aperte`}</span>}
      </div>
      {!!open.length && <AnomalyList rows={open} canWrite={canWrite} />}
      {!!closed.length && (
        <details className="border-t border-divider">
          <summary className="min-h-11 cursor-pointer px-4 py-3 text-sm font-semibold text-primary sm:px-5">
            {closed.length === 1 ? '1 anomalia risolta' : `${closed.length} anomalie risolte`}
          </summary>
          <AnomalyList rows={closed} canWrite={false} />
        </details>
      )}
    </section>
  );
}

export default async function DocumentDetailPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ da?: string; causa?: string; indice?: string; ritorno?: string | string[] }>;
}) {
  const [{ id }, query] = await Promise.all([props.params, props.searchParams]);
  const [doc, session] = await Promise.all([
    getDocumentForView(id).catch((error: unknown) => {
      if (error instanceof NotFoundError || (error instanceof DatabaseError && error.pgCode === '22P02')) notFound();
      throw error;
    }),
    requireSession(),
  ]);
  const queueHref = documentReturnHref(query, doc.id);
  const back = queueHref ?? documentsReturnHref(query.ritorno);
  const retry = queueHref
    ? `/documents/${doc.id}?` + new URLSearchParams({ da: 'conferme', causa: query.causa ?? '', indice: query.indice ?? '' })
    : documentDetailHref(doc.id, back);

  const canWrite = session.role !== 'viewer';
  const canCompare = canWrite && (doc.documentStatus !== 'archived' || doc.documentType === 'invoice');
  const canArchive = canWrite && doc.documentStatus !== 'archived';
  const openCount = doc.anomalies.filter(a => !a.resolved).length;
  const unmatched = matchedCount(doc.lines) < doc.lines.length;
  const cmp = doc.comparison;
  const hasComparison = cmp && (cmp.limit || !!cmp.figures.length || !!cmp.notes.length);
  const hasVat = doc.documentType === 'invoice' || doc.documentType === 'credit_note';
  const prices = isPriceProposalEligible(doc.documentType, doc.documentStatus);
  const estimate = invoiceEstimate(doc);
  const amount = estimate && doc.totalAmount === null ? { value: estimate.total, source: 'estimated' as const } : displayAmount(doc);
  const invoiceReading = doc.documentType === 'invoice' && !doc.fromEInvoice && doc.readingDetail;
  const jump = 'inline-flex min-h-11 items-center border-b-2 border-transparent px-1 text-sm font-semibold text-primary hover:border-primary';

  return (
    <div className="f0b-page mx-auto max-w-6xl space-y-4 px-3 pb-8 pt-3 text-ink [overflow-wrap:anywhere] sm:px-6 lg:px-8">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <Link prefetch={false} href={back} className={link}>
          <ArrowLeft size={17} aria-hidden /> {queueHref ? 'Torna a Da confermare' : 'Documenti'}<LinkPending />
        </Link>
        <SourceStamp compact section="documento" source={{ state: 'ok', at: new Date().toISOString() }} />
      </div>
      <header className="rounded-xl border border-border bg-surface-2">
        <div className="space-y-3 px-4 pt-4 sm:px-5 sm:pt-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 basis-64">
              <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">
                {documentTitle(doc.documentType, doc.documentNumber)}
              </h1>
              <p className="mt-1 font-semibold">{doc.supplierName ?? 'Fornitore non collegato'}</p>
              <p className="text-sm text-ink-muted">
                <time dateTime={doc.documentDate}>{fmtDate(doc.documentDate)}</time>
                {doc.uploadedByOrgId && doc.uploadedByOrgId !== doc.organizationId && ' · caricato dal fornitore'}
              </p>
            </div>
            <div className="flex w-full flex-wrap items-start justify-between gap-3 sm:w-auto sm:gap-6">
              <DocumentFactTag status={doc.documentStatus} openAnomalies={openCount} />
              {amount && <div className="text-xl sm:text-2xl"><DocumentAmount amount={amount} /></div>}
            </div>
          </div>
          {doc.dueDate && <p className="text-sm">Pagamento entro il <time className="font-semibold" dateTime={doc.dueDate}>{fmtDate(doc.dueDate)}</time></p>}
          {!canWrite && <p className="text-sm text-ink-muted">Sola lettura. Per intervenire chiedi al titolare.</p>}
          {doc.readingCoverage === 'partial' && <p className="text-sm font-semibold text-warning-strong">Lettura parziale. Controlla le righe sull’originale.</p>}
          {doc.purchaseOrderId && (
            <p data-testid="doc-order-coverage" className={cn('text-sm', unmatched ? 'font-semibold text-warning-strong' : 'text-ink-muted')}>
              {matchProgress(doc.lines)}
              {unmatched && !openCount && !!doc.anomalies.length && ' · Segnalazioni chiuse. Controlla l’ordine e i prodotti.'}
            </p>
          )}
          {doc.notes && <p className="whitespace-pre-line text-sm text-ink-muted"><strong>Note</strong> {doc.notes}</p>}
          <Connections doc={doc} back={back} retry={retry} />
        </div>
        <nav aria-label="Sezioni del documento" className="flex flex-wrap items-center gap-x-4 border-t border-divider px-3 sm:px-4">
          {hasComparison && <a className={jump} href="#confronto">Confronto</a>}
          {!!doc.anomalies.length && <a className={jump} href="#anomalie">Anomalie{openCount ? ` (${openCount})` : ''}</a>}
          <a className={jump} href="#righe">Righe ({doc.lines.length})</a>
          {hasVat && <a className={jump} href="#iva">IVA</a>}
          {doc.documentType === 'delivery_note' && <a className={jump} href="#prezzi-ddt">Prezzi provvisori</a>}
          {prices && <a className={jump} href="#prezzi">Prezzi</a>}
          {doc.storagePath && <a className={jump} href="#allegato">Allegato</a>}
        </nav>
      </header>

      <div className={cn('flex flex-col gap-4', (canCompare || doc.storagePath) && 'lg:grid lg:grid-cols-[minmax(0,1.9fr)_minmax(19rem,1fr)] lg:items-start')}>
        <div className="contents empty:hidden lg:col-start-2 lg:row-start-1 lg:flex lg:min-w-0 lg:flex-col lg:gap-4">
          {invoiceReading && canWrite && doc.supplierId && doc.storagePath && (
            <AgentEntry day={fmtDate(doc.documentDate)} subject={`Fattura ${doc.documentNumber ?? ''} · ${doc.supplierName ?? ''}`}
              label="IVA, ingredienti e ricevimento" refreshToken={doc.id}
              questions={[{ label: 'Apri le operazioni sulla fattura', say: `Apri fattura #${doc.id}` }]} />
          )}
          {canCompare && (
            <Suspense fallback={<Pending label="Carico gli ordini" />}>
              <Matching doc={doc} retry={retry} />
            </Suspense>
          )}
          {doc.storagePath && (
            <div id="allegato" className="order-last min-w-0 scroll-mt-24">
              <Suspense fallback={<Pending label="Carico l’allegato" />}>
                <Attachment path={doc.storagePath} retry={retry} />
              </Suspense>
            </div>
          )}
        </div>
        <div className="min-w-0 space-y-4 lg:col-start-1 lg:row-start-1">
          <Comparison doc={doc} canWrite={canWrite} />
          {!!doc.anomalies.length && <Anomalies anomalies={doc.anomalies} canWrite={canWrite} />}
          <DocumentLines doc={doc} />
          {hasVat && <DocumentVat doc={doc} estimate={estimate} canWrite={canWrite} />}
          {doc.documentType === 'delivery_note' && (
            <div id="prezzi-ddt" className="scroll-mt-24">
              <Suspense fallback={<Pending label="Carico i prezzi del DDT" />}>
                <DdtPrices doc={doc} retry={retry} canWrite={canWrite} />
              </Suspense>
            </div>
          )}
          {prices && (
            <div id="prezzi" className="scroll-mt-24">
              <Suspense fallback={<Pending label="Carico i prezzi degli ingredienti" />}>
                <Prices doc={doc} retry={retry} canWrite={canWrite} />
              </Suspense>
            </div>
          )}
          {doc.readingDetail && <>
            <DocumentAmounts detail={doc.readingDetail} amount={null} />
            <DocumentReading detail={doc.readingDetail} />
          </>}
        </div>
      </div>

      {(canArchive || queueHref) && (
        <div className="flex flex-col justify-between gap-3 border-t border-divider pt-4 sm:flex-row sm:items-start">
          {canArchive && <DocumentAction mode="archive" id={doc.id} />}
          {queueHref && (
            <Link href={queueHref} prefetch={false} className={link}>
              Riprendi le verifiche <ArrowRight size={16} aria-hidden /><LinkPending />
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
