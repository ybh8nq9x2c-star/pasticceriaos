import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { ArrowLeft, CalendarDays, Check, ChevronRight, FilePlus2, PackageOpen, Paperclip, Truck } from 'lucide-react';
import { DocumentFactTag } from '@/components/documents/DocumentFactTag';
import { SupplierChannelBadge } from '@/components/suppliers/SupplierChannelBadge';
import { Card } from '@/components/ui/Card';
import { DetailDisclosure } from '@/components/ui/DetailDisclosure';
import { LinkPending } from '@/components/ui/LinkPending';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { StickyActionBar } from '@/components/ui/StickyActionBar';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { businessDayOf } from '@/lib/business-calendar';
import { DatabaseError, NotFoundError } from '@/lib/errors';
import { FACT_LABELS } from '@/lib/fact-state';
import { orderDetailHref, ordersReturnHref } from '@/lib/orders-links';
import { formatUnitPrice } from '@/lib/price-format';
import { sectionSource, settleSources } from '@/lib/source-status';
import { orderChannel } from '@/lib/supplier-channel';
import { formatQuantityFull } from '@/lib/units';
import { cn, formatCurrency, UNIT_SHORT } from '@/lib/utils';
import { getSupplierWithChannel } from '@/modules/catalog/service';
import { documentCause } from '@/modules/documents/cause';
import { listDocumentsForOrder } from '@/modules/documents/service';
import { DOCUMENT_TYPE_LABELS } from '@/modules/documents/types';
import { openReceiptForOrderAction } from '@/modules/goods-receipts/actions';
import { listReceipts } from '@/modules/goods-receipts/service';
import { RECEIPT_STATUS_LABELS } from '@/modules/goods-receipts/types';
import { requireSession } from '@/modules/identity/service';
import { getBatchesForOrder } from '@/modules/inventory/service';
import { cancelOrderAction, changeOrderStatusAction } from '@/modules/ordering/actions';
import { orderBatchRemainder, orderRemainder } from '@/modules/ordering/detail-quantities';
import { getOrder, getOrderHistory } from '@/modules/ordering/service';
import { DISPATCH_COPY, dispatchNotice, ORDER_PIPELINE, orderStatusBadge, pipelineIndex } from '@/modules/ordering/status-display';
import type { OrderStatus, PurchaseOrder } from '@/modules/ordering/types';
import { OrderMutation } from './OrderMutation';
import { RegisterBatchForm } from './RegisterBatchForm';
import { RetryDispatchButton } from './RetryDispatchButton';

export const metadata: Metadata = { title: 'Ordine di acquisto' };

const STATUS_LABELS: Record<OrderStatus, string> = {
  draft: 'Bozza', sent: 'Inviato', confirmed: 'Confermato', partial: 'Parziale', received: 'Ricevuto', cancelled: 'Annullato',
};
const primary = 'relative inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-center text-sm font-semibold text-primary-fg hover:bg-primary-hover';
const secondary = 'relative inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-border px-3 py-2 text-center text-sm font-semibold text-ink hover:bg-surface-offset';
const link = 'link relative inline-flex min-h-11 items-center gap-1.5 text-xs font-semibold';
const heading = 'text-xl font-bold tracking-tight text-ink';
const muted = 'text-xs text-ink-muted';
const date = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: 'short', year: 'numeric' });
const dateLabel = (iso: string) => date.format(new Date(iso + 'T00:00:00Z'));
const eventDate = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', dateStyle: 'medium', timeStyle: 'short' });
const money = (amount: number | null) => amount === null ? '—' : `€${formatCurrency(amount)}`;

type Remaining = ReturnType<typeof orderRemainder>;
type OrderProps = { order: PurchaseOrder; retryHref: string; canWrite: boolean };

async function submitCancel(orderId: string) {
  'use server';
  return cancelOrderAction(orderId);
}

function OrderPipeline({ status }: { status: OrderStatus }) {
  const current = pipelineIndex(status);
  if (current < 0) return null;
  return (
    <ol aria-label="Stato dell’ordine" className="grid grid-cols-3 gap-2">
      {ORDER_PIPELINE.map((step, index) => (
        <li key={step} aria-current={index === current ? 'step' : undefined}
          className={cn('flex min-w-0 items-center gap-1 border-t-4 pt-1.5 text-xs',
            index < current ? 'border-success text-success-strong' :
              index === current ? 'border-primary font-semibold text-ink' : 'border-divider text-ink-muted')}>
          {index < current && <Check size={16} aria-hidden className="shrink-0" />}
          {STATUS_LABELS[step]}
        </li>
      ))}
    </ol>
  );
}

function Receive({ order, alternate = false }: { order: PurchaseOrder; alternate?: boolean }) {
  if (order.marketplaceOrderId) return (
    <Link href={`/marketplace/orders/${order.marketplaceOrderId}#ricevimento`} prefetch={false} className={primary}>
      <PackageOpen size={19} aria-hidden />Controlla ricevimento<LinkPending />
    </Link>
  );
  return (
    <form action={openReceiptForOrderAction.bind(null, order.id)}>
      <SubmitButton pendingLabel="Apro il ricevimento…" className={alternate ? secondary : primary}>
        <PackageOpen size={19} aria-hidden />{order.status === 'partial' ? 'Ricevi il resto' : 'Ricevi merce'}
      </SubmitButton>
    </form>
  );
}

function readChannel(supplierId: string) {
  return settleSources({ supplier: getSupplierWithChannel(supplierId, { reportReadFailure: true }) },
    { supplier: 'canale del fornitore' });
}

async function OrderActions({ order, retryHref, canWrite, remaining, channel }: OrderProps & {
  remaining: Remaining; channel: ReturnType<typeof readChannel> | null;
}) {
  const read = channel ? await channel : null;
  const supplier = read?.values.supplier;
  const { status, marketplaceOrderId } = order;
  const unavailable = read && (!read.reads.supplier.ok || !supplier || (supplier.channel === 'bakeryos' && !supplier.connectionId));
  const convertHref = supplier?.channel === 'bakeryos' && supplier.connectionId
    ? `/marketplace/orders/new?connection=${supplier.connectionId}&fromDraft=${order.id}` : null;
  const notice = marketplaceOrderId ? null : dispatchNotice(status, order.dispatchOutcome);
  const canReceive = status === 'sent' || status === 'confirmed' || status === 'partial';
  const hasPrimary = canWrite && (canReceive || (status === 'draft' && !unavailable && !marketplaceOrderId));
  const residual = [...remaining.amounts].map(([unit, qty]) => `${formatQuantityFull(qty)} ${UNIT_SHORT[unit]}`).join(' e ');
  const openCount = remaining.openLines.length;

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {!unavailable && <SupplierChannelBadge channel={supplier?.channel ?? orderChannel(marketplaceOrderId)} />}
        {marketplaceOrderId && (
          <Link className={link} href={`/marketplace/orders/${marketplaceOrderId}`} prefetch={false}>
            Vedi ordine condiviso<ChevronRight size={16} aria-hidden /><LinkPending />
          </Link>
        )}
        {!canWrite && <span className={muted}>Sola lettura</span>}
      </div>
      {unavailable && (
        <div>
          <p className="text-sm text-warning-strong">Canale di invio non disponibile.</p>
          <SourceStamp section="canale-ordine" source={sectionSource([{ ...read.reads.supplier, ok: false }])} retryHref={retryHref} />
        </div>
      )}
      {status === 'draft' && !unavailable && canWrite && !marketplaceOrderId && (
        <p className="text-sm">{convertHref ? 'Le righe sono già compilate. Puoi controllarle prima di inviare l’ordine condiviso.' :
          order.supplierEmail ? <>Prima di inviare, controlla le righe e il destinatario <strong>{order.supplierEmail}</strong>.</> :
            'Controlla le righe prima di inviare l’ordine.'}</p>
      )}
      {notice && (
        <div className="space-y-1 rounded-lg border border-warning-soft bg-warning-light p-3" data-testid={`dispatch-${notice}`}>
          <p className="text-sm font-semibold text-warning-strong">{DISPATCH_COPY[notice].detail}</p>
          <p className="text-xs text-ink">
            {notice === 'pending' ? 'Ricarica tra qualche minuto. Se manca ancora l’esito, verifica con il fornitore' :
              notice === 'manual' ? 'Invia l’ordine al fornitore' : 'Puoi inviare l’ordine anche a mano'}
            {order.supplierEmail && ` · ${order.supplierEmail}`}.
          </p>
        </div>
      )}
      {status === 'partial' && (
        <p data-testid="order-residual-summary" className="text-sm">
          {openCount > 0 ? <>Mancano <strong className="tnum text-xl text-warning-strong">{residual}</strong>
            {' su '}{openCount} {openCount === 1 ? 'riga' : 'righe'}</> :
            'Le righe di quest’ordine parziale non riportano un residuo.'}
        </p>
      )}
      {status === 'received' && <p className="text-sm">L’ordine è stato ricevuto.</p>}
      {status === 'cancelled' && <p className="text-sm">Questo ordine è stato annullato.</p>}
      {hasPrimary && (
        <StickyActionBar fixedOnMobile>
          <div data-testid="order-primary">
            {notice === 'failed' ? <RetryDispatchButton orderId={order.id} /> : canReceive ? <Receive order={order} /> :
              convertHref ? <Link href={convertHref} prefetch={false} className={primary}>Crea ordine condiviso<LinkPending /></Link> :
                <OrderMutation mode="send" action={changeOrderStatusAction.bind(null, order.id)} />}
          </div>
        </StickyActionBar>
      )}
    </div>
  );
}

function Lines({ order, remaining, readAt }: { order: PurchaseOrder; remaining: Remaining; readAt: string }) {
  const count = order.lineItems.length;
  const hasGoods = order.status === 'partial' || order.status === 'received';
  const missing = new Map(remaining.openLines.map(({ line, missing }) => [line.id, missing]));
  const columns = 'grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1 px-4 sm:px-5 md:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]';
  return (
    <Card as="section" id="righe" aria-labelledby="order-righe" data-testid="order-block-righe" className="min-w-0 scroll-mt-24">
      <div className="flex flex-wrap items-start justify-between gap-3 p-4 sm:p-5">
        <div>
          <h2 id="order-righe" className={heading}>Righe dell’ordine ({count})</h2>
          <SourceStamp section="righe-ordine" source={sectionSource([{ label: 'righe dell’ordine', ok: true, at: readAt }])} />
        </div>
        <div className="min-w-0 sm:text-right">
          <p className={muted}>Totale ordine</p>
          <p data-testid="order-total" className="tnum text-3xl font-bold leading-tight">{money(order.totalAmount)}</p>
          {order.totalAmount === null && <p className="text-xs text-warning-strong">Mancano uno o più prezzi.</p>}
        </div>
      </div>
      {count === 0 ? <p className="px-4 pb-4 text-sm text-ink-muted">Nessuna riga in quest’ordine.</p> : (
        <>
          <div className={cn(columns, 'hidden border-y border-divider bg-surface-offset py-2 text-right text-xs font-semibold text-ink-muted md:grid')}
            aria-hidden="true">
            <span className="text-left">Ingrediente</span><span>Ordinato</span><span>Prezzo unitario</span><span>Importo</span>
          </div>
          <ul className="divide-y divide-divider max-md:border-t max-md:border-divider">
            {order.lineItems.map(line => {
              const unit = UNIT_SHORT[line.unitSnapshot];
              const left = missing.get(line.id);
              // Per gli ordini storici già chiusi può mancare il ricevuto per riga.
              const hasReceipt = order.status === 'partial' || line.quantityReceived > 0;
              return (
                <li key={line.id} className={cn(columns, 'py-3')}>
                  <Link prefetch={false} href={`/inventory/scheda/materia/${line.ingredientProductId}`}
                    className="link relative inline-flex min-h-11 min-w-0 items-center gap-1 font-semibold">
                    <span>{line.ingredientName || 'Ingrediente'}</span><ChevronRight size={16} aria-hidden className="shrink-0" />
                    <LinkPending />
                  </Link>
                  <span className="tnum col-span-full flex flex-wrap items-baseline gap-x-2 gap-y-1 md:contents">
                    <span className="text-sm md:text-right">
                      <span className="sr-only">Ordinato </span>
                      {formatQuantityFull(line.quantity)} {unit}
                    </span>
                    <span className="text-xs text-ink-muted md:text-right">
                      <span className="sr-only">Prezzo unitario </span>
                      {line.unitPriceSnapshot === null ? 'Prezzo non indicato' :
                        <><span aria-hidden className="md:hidden">× </span>{formatUnitPrice(line.unitPriceSnapshot, line.unitSnapshot, { derived: false })}</>}
                    </span>
                  </span>
                  <span className="tnum text-right font-semibold max-md:col-start-2 max-md:row-start-1">
                    <span className="sr-only">Importo </span>{money(line.lineTotal)}
                  </span>
                  {hasGoods && (
                    <div className="col-span-full flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs tnum">
                      {hasReceipt && <span className="text-ink-muted">Ricevuto {formatQuantityFull(line.quantityReceived)} {unit}</span>}
                      {left !== undefined ? (
                        <span className="font-semibold text-warning-strong">Manca {formatQuantityFull(left)} {unit}</span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-success-strong">
                          <Check size={16} aria-hidden />{hasReceipt ? 'Completa' : 'Ordine ricevuto'}
                        </span>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Card>
  );
}

function readRelated(id: string) {
  return settleSources({
    receipts: listReceipts({ purchaseOrderId: id }),
    documents: listDocumentsForOrder(id),
  }, { receipts: 'consegne dell’ordine', documents: 'documenti dell’ordine' });
}

async function Related({ result, retryHref, hasGoods }: {
  result: ReturnType<typeof readRelated>; retryHref: string; hasGoods: boolean;
}) {
  const { values, reads } = await result;
  const receipts = values.receipts?.filter(r => r.status !== 'cancelled');
  const documents = values.documents;
  const row = 'relative flex min-h-11 min-w-0 items-center justify-between gap-2 py-3 hover:bg-surface-offset';
  return (
    <>
      <SourceStamp section="collegati-ordine" retryHref={retryHref} source={sectionSource([reads.receipts, reads.documents])} />
      <div className="grid gap-4 pt-3 sm:grid-cols-2 lg:grid-cols-1">
        <div data-testid="order-receipts" className="min-w-0 border-t border-divider pt-3">
          <h3 className="font-semibold">Consegne</h3>
          {!receipts ? <p className="text-sm text-warning-strong">Dato non disponibile</p> :
            !receipts.length ? <p className={muted}>{hasGoods
              ? 'Consulta le quantità ricevute nelle righe dell’ordine.'
              : 'Nessuna consegna registrata.'}</p> :
            <ul className="divide-y divide-divider">
              {receipts.map(r => (
                <li key={r.id}>
                  <Link href={`/receipts/${r.id}`} prefetch={false} data-testid="order-receipt-link" className={row}>
                    <span className="min-w-0">
                      <span className="font-semibold text-ink">{RECEIPT_STATUS_LABELS[r.status]}</span>
                      <span className="block text-xs text-ink-muted">
                        {dateLabel(businessDayOf(r.completedAt ?? r.createdAt))}
                        {r.invoiceNumber ? ` · Fattura ${r.invoiceNumber}` : r.ddtNumber && ` · DDT ${r.ddtNumber}`}
                      </span>
                      <span className="tnum block text-xs text-ink-muted">{r.receivedCount}/{r.linesCount} righe compilate</span>
                    </span>
                    <ChevronRight className="shrink-0" size={18} aria-hidden /><LinkPending />
                  </Link>
                </li>
              ))}
            </ul>}
        </div>
        <div data-testid="order-documents" className="min-w-0 border-t border-divider pt-3">
          <h3 className="font-semibold">Documenti</h3>
          {!documents ? <p className="text-sm text-warning-strong">Dato non disponibile</p> :
            !documents.length ? <p className={muted}>Nessun DDT o fattura per questo ordine.</p> :
            <ul className="divide-y divide-divider">
              {documents.map(d => {
                const cause = documentCause(d);
                return (
                  <li key={d.id}>
                    <Link href={`/documents/${d.id}`} prefetch={false} data-testid="order-document-link" className={row}>
                      <span className="flex min-w-0 flex-col items-start gap-1">
                        <span className="font-semibold">{DOCUMENT_TYPE_LABELS[d.documentType]}{d.documentNumber && ` ${d.documentNumber}`}</span>
                        <span className={muted}>{dateLabel(d.documentDate)}</span>
                        {cause && <span className="text-xs text-warning-strong">{cause}</span>}
                        <DocumentFactTag status={d.documentStatus} openAnomalies={d.openAnomalies} size="sm" />
                      </span>
                      <ChevronRight className="shrink-0" size={18} aria-hidden /><LinkPending />
                    </Link>
                  </li>
                );
              })}
            </ul>}
        </div>
      </div>
    </>
  );
}

function readDetails(order: PurchaseOrder) {
  return settleSources({
    history: getOrderHistory(order.id),
    batches: order.status === 'received' || order.status === 'partial' ? getBatchesForOrder(order.id) : Promise.resolve(null),
  }, { history: 'storico dell’ordine', batches: 'lotti e scadenze' });
}

async function Details({ order, retryHref, canWrite, result, remaining }: OrderProps & {
  result: ReturnType<typeof readDetails>; remaining: Remaining;
}) {
  const { values: { history, batches }, reads } = await result;
  const { status } = order;
  const hasGoods = status === 'received' || status === 'partial';
  const lots = hasGoods && batches ? orderBatchRemainder(order.lineItems, batches, status) : null;
  const failed = !order.marketplaceOrderId && dispatchNotice(status, order.dispatchOutcome) === 'failed';
  return (
    <DetailDisclosure label="Dettaglio" testId="order-block-dettaglio">
      {failed && canWrite && (
        <div className="space-y-2">
          <p className={muted}>Se hai inviato l’ordine a mano e la merce è arrivata, apri la consegna.</p>
          <Receive order={order} alternate />
        </div>
      )}
      {status === 'partial' && (
        <DetailDisclosure label="Ricezione parziale">
          {remaining.openLines.length > 0 ? (
            <ul className="divide-y divide-divider">
              {remaining.openLines.map(({ line, missing }) => (
                <li key={line.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                  <div className="min-w-0">
                    <p className="font-semibold">{line.ingredientName}</p>
                    <p className={muted}>
                      Ordinato {formatQuantityFull(line.quantity)} · Ricevuto {formatQuantityFull(line.quantityReceived)} {UNIT_SHORT[line.unitSnapshot]}
                    </p>
                  </div>
                  <span className="tnum text-sm font-semibold text-warning-strong">Manca {formatQuantityFull(missing)} {UNIT_SHORT[line.unitSnapshot]}</span>
                </li>
              ))}
            </ul>
          ) : <p className={muted}>Le righe dell’ordine non riportano un residuo.</p>}
        </DetailDisclosure>
      )}
      {hasGoods && (
        <DetailDisclosure label={!lots ? 'Lotti e scadenze · lettura non disponibile'
          : lots.pending.length === 1 ? 'Lotti e scadenze · manca 1 riga'
          : lots.pending.length > 1 ? `Lotti e scadenze · mancano ${lots.pending.length} righe`
          : lots.receivedLineCount > 0 ? 'Lotti e scadenze · tutti registrati' : 'Lotti e scadenze'}>
          <SourceStamp section="lotti" source={sectionSource([reads.batches])} retryHref={retryHref} />
          {batches && lots && (
            <>
              {lots.pending.map(({ line, missing }) => (
                <div key={line.id} className="space-y-2 border-t border-divider pt-3">
                  <p className="font-semibold">{line.ingredientName}</p>
                  <p className="text-sm text-warning-strong">
                    Da registrare nei lotti · {formatQuantityFull(missing)} {UNIT_SHORT[line.unitSnapshot]}
                  </p>
                  {canWrite && <RegisterBatchForm orderId={order.id} ingredientProductId={line.ingredientProductId}
                    defaultQuantity={missing} unit={line.unitSnapshot} />}
                </div>
              ))}
              {batches.length > 0 && (
                <ul className="divide-y divide-divider">
                  {batches.map(batch => (
                    <li key={batch.id} className="py-2">
                      <Link className={link} prefetch={false}
                        href={`/inventory/scheda/materia/${batch.ingredientProductId}/dettaglio?lotto=${batch.id}`}>
                        {batch.ingredientName} · {batch.lotNumber ?? 'senza numero di lotto'}
                        <ChevronRight className="shrink-0" size={16} aria-hidden /><LinkPending />
                      </Link>
                      <p className={muted}>
                        <strong className="text-success-strong">{FACT_LABELS.recorded}</strong>
                        {' · Residuo '}{formatQuantityFull(batch.quantityRemaining)} di {formatQuantityFull(batch.quantityReceived)}
                        {' '}{UNIT_SHORT[batch.unit]} · Scadenza {dateLabel(batch.expiryDate)}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
              {lots.receivedLineCount === 0 && <p className={muted}>Nessuna quantità ricevuta da tracciare.</p>}
              <Link href="/inventory/batches" className={link} prefetch={false}>Tutte le scadenze<ChevronRight size={16} aria-hidden /><LinkPending /></Link>
            </>
          )}
        </DetailDisclosure>
      )}
      <DetailDisclosure label="Storico stato">
        <SourceStamp section="storico" source={sectionSource([reads.history])} retryHref={retryHref} />
        {history && (history.length > 0 ? (
          <ol className="divide-y divide-divider">
            {history.map(event => (
              <li key={event.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3">
                <div className="min-w-0">
                  <p>{event.fromStatus ? `${STATUS_LABELS[event.fromStatus]} → ` : 'Ordine creato · '}<strong>{STATUS_LABELS[event.toStatus]}</strong></p>
                  {event.notes && <p className={muted}>{event.notes}</p>}
                </div>
                <time dateTime={event.createdAt} className={muted}>{eventDate.format(new Date(event.createdAt))}</time>
              </li>
            ))}
          </ol>
        ) : <p className={muted}>Nessun passaggio registrato.</p>)}
      </DetailDisclosure>
      <p className="text-sm"><strong>Fornitore</strong> · {order.supplierName}{order.supplierEmail && ` · ${order.supplierEmail}`}</p>
      {order.notes && <p className="whitespace-pre-wrap text-sm"><strong>Note</strong> · {order.notes}</p>}
    </DetailDisclosure>
  );
}

export default async function OrderDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ritorno?: string | string[] }>;
}) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const [order, session] = await Promise.all([
    getOrder(id).catch((error: unknown) => {
      if (error instanceof NotFoundError || (error instanceof DatabaseError && error.pgCode === '22P02')) notFound();
      throw error;
    }),
    requireSession(),
  ]);
  const readAt = new Date().toISOString();
  const back = ordersReturnHref(query.ritorno);
  const retryHref = orderDetailHref(order.id, back);
  const { status } = order;
  const canWrite = session.role !== 'viewer';
  const draft = status === 'draft';
  const hasGoods = status === 'partial' || status === 'received';
  const canAttach = canWrite && (hasGoods || status === 'confirmed');
  const canCancel = canWrite && !order.marketplaceOrderId && (draft || status === 'sent' || status === 'confirmed');
  const badge = order.marketplaceOrderId && status === 'sent' ?
    { label: 'Condiviso', variant: 'blue' as const } : orderStatusBadge(status, order.dispatchOutcome);
  const remaining = orderRemainder(status === 'partial' ? order.lineItems : []);

  // Dopo il controllo dell’organizzazione le fonti partono insieme. Solo l’invio di una
  // bozza dipende dal canale. Lotti, storico e consegne non ritardano il primo comando.
  const channel = draft && !order.marketplaceOrderId ? readChannel(order.supplierId) : null;
  const related = draft ? null : readRelated(order.id);
  const details = readDetails(order);
  const context = { order, canWrite, retryHref, remaining };
  const failed = !order.marketplaceOrderId && dispatchNotice(status, order.dispatchOutcome) === 'failed';

  return (
    <div className={cn('f0b-page mx-auto max-w-6xl space-y-4 px-3 py-3 text-ink [overflow-wrap:anywhere] sm:px-6 lg:px-8 lg:py-6',
      canWrite && status !== 'cancelled' && status !== 'received' && (failed ? 'max-lg:pb-48' : 'max-lg:pb-24'))}>
      <nav aria-label="Ordini di acquisto" className="flex flex-wrap items-center justify-between gap-x-3">
        <Link prefetch={false} href={back} className={link}>
          <ArrowLeft size={17} aria-hidden />Ordini<LinkPending />
        </Link>
        <span className="tnum mr-auto text-xs text-ink-muted">#{order.id.slice(0, 8)}</span>
        {related && <a className={link} href="#collegati"><Paperclip size={16} aria-hidden />Consegne e documenti</a>}
      </nav>

      <Card as="header" data-testid="order-block-atto" className="grid min-w-0 gap-4 p-4 sm:p-5 lg:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)] lg:items-center lg:gap-8">
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 id="order-atto" className="min-w-0 text-3xl font-bold leading-tight tracking-tight">{order.supplierName || 'Fornitore non disponibile'}</h1>
            <StatusBadge label={badge.label} variant={badge.variant} className="!whitespace-normal" />
          </div>
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-ink-muted">
            <span className="inline-flex items-center gap-2">
              <CalendarDays size={17} aria-hidden className="shrink-0" />Ordine del {dateLabel(order.orderDate)}
            </span>
            {order.expectedDate && <span className="inline-flex items-center gap-2">
              <Truck size={17} aria-hidden className="shrink-0" />Consegna prevista il {dateLabel(order.expectedDate)}
            </span>}
          </div>
          <OrderPipeline status={status} />
        </div>
        <Suspense fallback={<p role="status" className={muted}>Verifico il canale di invio…</p>}>
          <OrderActions {...context} channel={channel} />
        </Suspense>
      </Card>

      <div className={cn('grid min-w-0 items-start gap-4', related && 'lg:grid-cols-[minmax(0,1.85fr)_minmax(0,1fr)]')}>
        <Lines order={order} remaining={remaining} readAt={readAt} />
        {related && (
          <Card as="section" id="collegati" aria-labelledby="order-collegati" data-testid="order-block-collegati" className="min-w-0 scroll-mt-24 p-4 sm:p-5">
            <h2 id="order-collegati" className={heading}>Consegne e documenti</h2>
            <Suspense fallback={<p role="status" className={muted}>Leggo le consegne e i documenti…</p>}>
              <Related result={related} retryHref={retryHref} hasGoods={hasGoods} />
            </Suspense>
            {canAttach && <Link prefetch={false} href={`/documents/new?order=${order.id}`} className={cn(secondary, 'mt-4 w-full')}>
              <FilePlus2 size={17} aria-hidden className="shrink-0" />Registra DDT / fattura<LinkPending />
            </Link>}
          </Card>
        )}
      </div>

      <Suspense fallback={<p role="status" className={muted}>Leggo i dettagli dell’ordine…</p>}>
        <Details {...context} result={details} />
      </Suspense>
      {canCancel && <div className="flex justify-end"><OrderMutation action={submitCancel.bind(null, order.id)} mode="cancel" /></div>}
    </div>
  );
}
