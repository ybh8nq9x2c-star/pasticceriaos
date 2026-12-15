import { businessDayOf } from '@/lib/business-calendar';
import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft, Check } from 'lucide-react';
import { notFound } from 'next/navigation';
import { SupplierChannelBadge } from '@/components/suppliers/SupplierChannelBadge';
import { DetailDisclosure } from '@/components/ui/DetailDisclosure';
import { formatQuantityFull } from '@/lib/units';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { StickyActionBar } from '@/components/ui/StickyActionBar';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { DatabaseError, NotFoundError } from '@/lib/errors';
import { FACT_LABELS } from '@/lib/fact-state';
import { formatUnitPrice } from '@/lib/price-format';
import { sectionSource, settleSources } from '@/lib/source-status';
import { orderChannel } from '@/lib/supplier-channel';
import { formatCurrency, IDLE_STATE, UNIT_SHORT } from '@/lib/utils';
import { getSupplierWithChannel } from '@/modules/catalog/service';
import { DocumentFactTag } from '@/components/documents/DocumentFactTag';
import { documentCause } from '@/modules/documents/cause';
import { listDocumentsForOrder } from '@/modules/documents/service';
import { DOCUMENT_TYPE_LABELS } from '@/modules/documents/types';
import { openReceiptForOrderAction } from '@/modules/goods-receipts/actions';
import { listReceipts } from '@/modules/goods-receipts/service';
import { RECEIPT_STATUS_LABELS } from '@/modules/goods-receipts/types';
import { getBatchesForOrder } from '@/modules/inventory/service';
import { cancelOrderAction, changeOrderStatusAction } from '@/modules/ordering/actions';
import { orderBatchRemainder, orderRemainder } from '@/modules/ordering/detail-quantities';
import { getOrder, getOrderHistory } from '@/modules/ordering/service';
import { DISPATCH_COPY, dispatchNotice, ORDER_PIPELINE, orderStatusBadge, pipelineIndex } from '@/modules/ordering/status-display';
import type { OrderStatus } from '@/modules/ordering/types';
import { RegisterBatchForm } from './RegisterBatchForm';
import { RetryDispatchButton } from './RetryDispatchButton';

export const metadata: Metadata = { title: 'Ordine' };

const STATUS_LABELS: Record<OrderStatus, string> = {
  draft: 'Bozza',
  sent: 'Inviato',
  confirmed: 'Confermato',
  partial: 'Parziale',
  received: 'Ricevuto',
  cancelled: 'Annullato',
};

const primaryAction = 'inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-primary px-4 py-2 text-center text-sm font-semibold text-primary-fg hover:bg-primary-hover';
const secondaryAction = 'inline-flex min-h-[44px] items-center justify-center rounded-lg border border-border px-4 py-2 text-center text-sm font-semibold text-ink hover:bg-surface-offset';
const dateLabel = (iso: string) => new Date(iso + 'T00:00:00').toLocaleDateString('it-IT', {
  day: '2-digit', month: 'long', year: 'numeric',
});
const money = (amount: number | null) => amount === null ? '—' : `€${formatCurrency(amount)}`;

function OrderPipeline({ status }: { status: OrderStatus }) {
  const current = pipelineIndex(status);
  return (
    <ol aria-label="Stato dell’ordine" className="grid grid-cols-3 gap-2 rounded-xl border border-border bg-surface-2 px-4 py-3">
      {ORDER_PIPELINE.map((step, index) => (
        <li key={step} aria-current={index === current ? 'step' : undefined} className="flex flex-col items-center gap-1.5 text-center">
          <span className={`flex size-9 items-center justify-center rounded-full text-xs font-semibold ${index === current
            ? 'bg-primary text-primary-fg' : index < current ? 'bg-success-light text-success-strong' : 'bg-surface-offset text-ink-muted'}`}>
            {index < current ? <Check size={18} aria-hidden="true" /> : index + 1}
          </span>
          <span className={`text-xs ${index === current ? 'font-semibold text-ink' : index < current ? 'text-success-strong' : 'text-ink-muted'}`}>
            {STATUS_LABELS[step]}
          </span>
        </li>
      ))}
    </ol>
  );
}

export default async function OrderDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const order = await getOrder(id).catch((error: unknown) => {
    if (error instanceof NotFoundError || (error instanceof DatabaseError && error.pgCode === '22P02')) notFound();
    throw error;
  });
  const orderReadAt = new Date().toISOString();
  const { status } = order;
  const isDraft = status === 'draft';
  const isPartial = status === 'partial';
  const hasGoods = isPartial || status === 'received';
  const canReceive = status === 'sent' || status === 'confirmed' || isPartial;
  const canCancel = !order.marketplaceOrderId && (isDraft || status === 'sent' || status === 'confirmed');
  const canAttachDocument = hasGoods || status === 'confirmed';
  const checksChannel = isDraft && !order.marketplaceOrderId;
  const retryHref = `/orders/${order.id}`;
  const { values, reads } = await settleSources({
    history: getOrderHistory(order.id),
    batches: hasGoods ? getBatchesForOrder(order.id) : Promise.resolve(null),
    supplier: checksChannel ? getSupplierWithChannel(order.supplierId, { reportReadFailure: true }) : Promise.resolve(null),
    // R3: l'ordine mostra i SUOI ricevimenti e documenti (una bozza non ne ha).
    receipts: isDraft ? Promise.resolve([]) : listReceipts({ purchaseOrderId: order.id }),
    documents: isDraft ? Promise.resolve([]) : listDocumentsForOrder(order.id),
  }, { history: 'storico dell’ordine', batches: 'lotti e scadenze', supplier: 'canale del fornitore', receipts: 'ricevimenti dell’ordine', documents: 'documenti dell’ordine' });

  const { history, batches, supplier } = values;
  const orderReceipts = (values.receipts ?? []).filter((r) => r.status !== 'cancelled');
  const orderDocuments = values.documents ?? [];
  const lotRemainder = hasGoods && batches ? orderBatchRemainder(order.lineItems, batches, status) : null;
  const { openLines, amounts } = orderRemainder(isPartial ? order.lineItems : []);
  const residual = [...amounts].map(([unit, quantity]) => `${formatQuantityFull(quantity)} ${UNIT_SHORT[unit]}`).join(' e ');
  const channelUnavailable = checksChannel && !reads.supplier.ok;
  const convertHref = supplier?.channel === 'bakeryos' && supplier.connectionId
    ? `/marketplace/orders/new?connection=${supplier.connectionId}&fromDraft=${order.id}`
    : null;
  const badge = orderStatusBadge(status, order.dispatchOutcome);
  const notice = order.marketplaceOrderId ? null : dispatchNotice(status, order.dispatchOutcome);

  async function handleAdvance(formData: FormData): Promise<void> {
    'use server';
    await changeOrderStatusAction(id, IDLE_STATE, formData);
  }

  async function handleCancel(_formData: FormData): Promise<void> {
    'use server';
    await cancelOrderAction(id);
  }

  async function handleOpenReceipt(_formData: FormData): Promise<void> {
    'use server';
    await openReceiptForOrderAction(id);
  }

  const receiveLabel = isPartial ? 'Ricevi il resto' : 'Ricevi merce';
  const receiptForm = order.marketplaceOrderId ? (
    <Link href={`/marketplace/orders/${order.marketplaceOrderId}#ricevimento`} className={primaryAction}>
      Controlla ricevimento
    </Link>
  ) : (
    <form action={handleOpenReceipt}>
      <SubmitButton pendingLabel="Apro il ricevimento…"
        className={notice === 'failed' ? secondaryAction : primaryAction}>
        {receiveLabel}
      </SubmitButton>
    </form>
  );
  const hasPrimary = canReceive || (isDraft && !channelUnavailable);

  return (
    <div className={`f0b-page mx-auto max-w-4xl space-y-6 p-4 sm:p-6 lg:p-8 ${hasPrimary ? 'max-lg:pb-24' : ''}`}>
      <header className="space-y-3">
        <div className="space-y-2">
          <Link href="/orders" className="inline-flex min-h-[44px] items-center gap-2 text-sm font-semibold hover:underline">
            <ArrowLeft size={16} aria-hidden="true" /> Ordini
          </Link>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <h1 className="min-w-0 break-words text-3xl font-bold">{order.supplierName}</h1>
            <StatusBadge label={badge.label} variant={badge.variant} />
          </div>
          <p className="text-sm">
            {dateLabel(order.orderDate)}{order.expectedDate && ` · consegna ${dateLabel(order.expectedDate)}`}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {!channelUnavailable && <SupplierChannelBadge channel={supplier?.channel ?? orderChannel(order.marketplaceOrderId)} />}
            {order.marketplaceOrderId && (
              <Link href={`/marketplace/orders/${order.marketplaceOrderId}`}
                className="inline-flex min-h-[44px] items-center text-sm font-semibold underline-offset-2 hover:underline">
                Vedi ordine condiviso
              </Link>
            )}
          </div>
        </div>
        <OrderPipeline status={status} />
      </header>

      <section aria-labelledby="order-atto" data-testid="order-block-atto" className="space-y-3">
        <h2 id="order-atto" className="text-xl font-semibold text-ink">Il gesto</h2>
        {isDraft && (channelUnavailable ? (
          <div>
            <p className="text-sm text-warning-strong">Non posso scegliere come inviare questo ordine.</p>
            <SourceStamp section="canale-ordine" source={sectionSource([reads.supplier])} retryHref={retryHref} />
          </div>
        ) : (
          <p className="break-words text-sm text-ink">
            {convertHref ? 'Il fornitore è collegato a BakeryOS. Crea l’ordine condiviso con le righe precompilate.' :
              'Ordine non ancora inviato. Controlla le righe prima di inviarlo.'}
          </p>
        ))}
        {notice && (
          <div className="space-y-1 rounded-xl border border-warning-soft bg-warning-light p-3" data-testid={`dispatch-${notice}`}>
            <p className="font-semibold text-warning-strong">{DISPATCH_COPY[notice].detail}</p>
            <p className="break-words text-sm text-ink-muted">
              {notice === 'pending' ? 'Ricarica tra qualche minuto. Se l’esito manca ancora, verifica con il fornitore' :
                notice === 'manual' ? 'Manda l’ordine al fornitore' : 'Puoi anche mandare l’ordine al fornitore'}
              {order.supplierEmail && ` · ${order.supplierEmail}`}.
            </p>
          </div>
        )}
        {isPartial && (
          <p data-testid="order-residual-summary" className="break-words text-sm text-ink">
            {openLines.length > 0 ? (
              <>Mancano <strong className="break-all font-mono text-3xl text-warning-strong tnum">{residual}</strong>
                {' su '}{openLines.length} {openLines.length === 1 ? 'riga' : 'righe'}</>
            ) : 'Le righe di quest’ordine parziale non riportano un residuo.'}
          </p>
        )}
        {status === 'received' && <p className="text-sm text-ink">L’ordine è stato ricevuto.</p>}
        {status === 'cancelled' && <p className="text-sm text-ink">Questo ordine è stato annullato.</p>}

        {hasPrimary && (
          <StickyActionBar fixedOnMobile className="lg:w-fit">
            <div data-testid="order-primary">
              {notice === 'failed' ? (
                <RetryDispatchButton orderId={order.id} />
              ) : canReceive ? receiptForm : convertHref ? (
                <Link href={convertHref} className={primaryAction}>Crea ordine condiviso</Link>
              ) : (
                <form action={handleAdvance}>
                  <input type="hidden" name="status" value="sent" />
                  <SubmitButton pendingLabel="Attendere…" className={primaryAction}>Invia ordine</SubmitButton>
                </form>
              )}
            </div>
          </StickyActionBar>
        )}

        {(canCancel || canAttachDocument) && (
          <div className="flex flex-wrap gap-2">
            {canCancel && (
              <form action={handleCancel}>
                <SubmitButton pendingLabel="Annullamento…"
                  className="min-h-[44px] rounded-xl border border-danger-soft px-4 py-2 text-sm font-semibold text-danger-hover hover:bg-danger-light">
                  Annulla ordine
                </SubmitButton>
              </form>
            )}
            {canAttachDocument && <Link href={`/documents/new?order=${order.id}`} className={secondaryAction}>Registra DDT / fattura</Link>}
          </div>
        )}
      </section>

      <section aria-labelledby="order-righe" data-testid="order-block-righe" className="space-y-3">
        <h2 id="order-righe" className="text-xl font-semibold text-ink">Cosa ordino</h2>
        <p className="text-xs text-ink-muted">Quantità e prezzi dall’ordine</p>
        <SourceStamp section="righe-ordine" source={sectionSource([{ label: 'righe dell’ordine', ok: true, at: orderReadAt }])} />
        <div className="rounded-xl border border-border bg-surface-2">
          {order.lineItems.length === 0 && <p className="p-4 text-sm text-ink-muted">Nessuna riga in quest’ordine.</p>}
          {order.lineItems.length > 0 && (
            <ul className="divide-y divide-divider">
              {order.lineItems.map((line) => (
                <li key={line.id} className="grid min-w-0 gap-1.5 break-words p-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] md:items-baseline md:gap-4">
                  <p className="font-semibold text-ink">{line.ingredientName}</p>
                  <p className="text-sm text-ink-muted">
                    {formatQuantityFull(line.quantity)} {UNIT_SHORT[line.unitSnapshot]}
                    {line.unitPriceSnapshot !== null && ` × ${formatUnitPrice(line.unitPriceSnapshot, line.unitSnapshot, { derived: false })}`}
                  </p>
                  <p className="font-mono text-sm font-semibold text-ink tnum">{money(line.lineTotal)}</p>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-t border-divider p-4">
            <span className="text-sm font-semibold text-ink">Totale ordine</span>
            <span data-testid="order-total" className="break-all font-mono text-3xl font-semibold text-ink tnum">{money(order.totalAmount)}</span>
          </div>
        </div>
      </section>

      {!isDraft && (
        <section aria-labelledby="order-collegati" data-testid="order-block-collegati" className="space-y-3">
          <h2 id="order-collegati" className="text-xl font-semibold text-ink">Ricevimenti e documenti</h2>
          <p className="text-xs text-ink-muted">Ciò che è arrivato e ciò che il fornitore ha dichiarato per quest’ordine</p>
          <SourceStamp section="collegati-ordine" retryHref={retryHref} source={sectionSource([reads.receipts, reads.documents])} />
          <div className="grid gap-3 md:grid-cols-2">
            <div className="rounded-xl border border-border bg-surface-2 p-4" data-testid="order-receipts">
              <h3 className="text-sm font-semibold text-ink-muted">Ricevimenti</h3>
              {!reads.receipts.ok ? (
                <p className="mt-2 text-sm text-warning-strong">Dato non disponibile</p>
              ) : orderReceipts.length === 0 ? (
                <p className="mt-2 text-sm text-ink-muted">{hasGoods
                  ? 'Consulta le quantità ricevute nelle righe dell’ordine.'
                  : 'Non risultano ricevimenti per questo ordine.'}</p>
              ) : (
                <ul className="mt-1 divide-y divide-divider">
                  {orderReceipts.map((r) => (
                    <li key={r.id}>
                      <Link href={`/receipts/${r.id}`} data-testid="order-receipt-link"
                        className="flex min-h-[44px] items-center justify-between gap-3 py-2 text-sm hover:underline">
                        <span className="min-w-0">
                          <span className="font-semibold text-ink">{RECEIPT_STATUS_LABELS[r.status]}</span>
                          <span className="ml-2 text-xs text-ink-muted">
                            {dateLabel(businessDayOf(r.completedAt ?? r.createdAt))}{r.ddtNumber ? ` · DDT ${r.ddtNumber}` : ''}
                          </span>
                        </span>
                        <span className="shrink-0 text-xs text-ink-muted tnum">{r.receivedCount}/{r.linesCount} righe</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="rounded-xl border border-border bg-surface-2 p-4" data-testid="order-documents">
              <h3 className="text-sm font-semibold text-ink-muted">Documenti</h3>
              {!reads.documents.ok ? (
                <p className="mt-2 text-sm text-warning-strong">Dato non disponibile</p>
              ) : orderDocuments.length === 0 ? (
                <p className="mt-2 text-sm text-ink-muted">Nessun DDT o fattura collegati a quest’ordine.</p>
              ) : (
                <ul className="mt-1 divide-y divide-divider">
                  {orderDocuments.map((d) => {
                    const cause = documentCause(d);
                    return (
                      <li key={d.id}>
                        <Link href={`/documents/${d.id}`} data-testid="order-document-link"
                          className="flex min-h-[44px] items-start justify-between gap-3 py-2 text-sm hover:underline">
                          <span className="min-w-0">
                            <span className="font-semibold text-ink">{DOCUMENT_TYPE_LABELS[d.documentType]}{d.documentNumber ? ` ${d.documentNumber}` : ''}</span>
                            <span className="ml-2 text-xs text-ink-muted">{dateLabel(d.documentDate)}</span>
                            {cause && <span className="block text-xs text-warning-strong">{cause}</span>}
                          </span>
                          <DocumentFactTag status={d.documentStatus} openAnomalies={d.openAnomalies} size="sm" align="end" className="shrink-0" />
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </section>
      )}

      <DetailDisclosure label="Dettaglio" testId="order-block-dettaglio">
        {isPartial && (
          <DetailDisclosure label="Ricezione parziale">
            {openLines.length > 0 ? (
              <ul className="divide-y divide-divider">
                {openLines.map(({ line, missing }) => (
                  <li key={line.id} className="grid gap-2 break-words py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                    <div>
                      <p className="font-semibold text-ink">{line.ingredientName}</p>
                      <p className="text-xs text-ink-muted">
                        Ordinato {formatQuantityFull(line.quantity)} · Ricevuto {formatQuantityFull(line.quantityReceived)} {UNIT_SHORT[line.unitSnapshot]}
                      </p>
                    </div>
                    <p className="text-xs text-ink-muted">
                      <strong className="text-todo">Da fare</strong> · Manca {formatQuantityFull(missing)} {UNIT_SHORT[line.unitSnapshot]}
                    </p>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-ink-muted">Le righe dell’ordine non riportano un residuo.</p>}
          </DetailDisclosure>
        )}
        {hasGoods && (
          <DetailDisclosure label={!lotRemainder ? 'Lotti e scadenze · lettura non disponibile'
            : lotRemainder.pending.length === 1 ? 'Lotti e scadenze · manca 1 riga'
            : lotRemainder.pending.length > 1 ? `Lotti e scadenze · mancano ${lotRemainder.pending.length} righe`
            : lotRemainder.receivedLineCount > 0 ? 'Lotti e scadenze · tutti registrati' : 'Lotti e scadenze'}>
            <p className="text-xs text-ink-muted">Lotti e scadenze dal registro di magazzino</p>
            <SourceStamp section="lotti" source={sectionSource([reads.batches])} retryHref={retryHref} />
            {batches && lotRemainder && (
              <>
                <Link href="/inventory/batches" className="inline-flex min-h-[44px] items-center font-semibold text-primary link">
                  Tutte le scadenze
                </Link>
                {batches.length > 0 && (
                  <ul className="divide-y divide-divider">
                    {batches.map((batch) => (
                      <li key={batch.id} className="grid gap-1 break-words py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                        <p className="font-semibold text-ink">{batch.ingredientName}</p>
                        <p className="text-xs text-ink-muted">
                          <strong className="text-success-strong">{FACT_LABELS.recorded}</strong>
                          {' · '}{batch.lotNumber ?? 'senza numero di lotto'} · {formatQuantityFull(batch.quantityRemaining)}/{formatQuantityFull(batch.quantityReceived)}
                          {' '}{UNIT_SHORT[batch.unit]} · Scade il {dateLabel(batch.expiryDate)}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
                {lotRemainder.pending.map(({ line, missing }) => (
                  <div key={line.id} className="space-y-2 border-t border-divider pt-3">
                    <p className="break-words font-semibold text-ink">{line.ingredientName}</p>
                    <p className="text-xs text-ink-muted">
                      <strong className="text-todo">Da fare</strong> · Registra {formatQuantityFull(missing)} {UNIT_SHORT[line.unitSnapshot]} ricevuti
                    </p>
                    <RegisterBatchForm orderId={order.id} ingredientProductId={line.ingredientProductId}
                      defaultQuantity={missing} unit={line.unitSnapshot} />
                  </div>
                ))}
                {lotRemainder.receivedLineCount === 0 && <p className="text-sm text-ink-muted">Nessuna quantità ricevuta da tracciare.</p>}
              </>
            )}
          </DetailDisclosure>
        )}
        <DetailDisclosure label="Storico stato">
          <p className="text-xs text-ink-muted">Passaggi dal registro dell’ordine</p>
          <SourceStamp section="storico" source={sectionSource([reads.history])} retryHref={retryHref} />
          {history && (history.length > 0 ? (
            <ol className="space-y-3">
              {history.map((event) => (
                <li key={event.id} className="break-words border-l border-border pl-3 text-sm text-ink">
                  <p>{event.fromStatus ? `${STATUS_LABELS[event.fromStatus]} → ` : 'Ordine creato · '}<strong>{STATUS_LABELS[event.toStatus]}</strong></p>
                  {event.notes && <p className="text-xs text-ink-muted">{event.notes}</p>}
                  <p className="text-xs text-ink-muted">{new Date(event.createdAt).toLocaleString('it-IT', {
                    timeZone: 'Europe/Rome', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
                  })}</p>
                </li>
              ))}
            </ol>
          ) : <p className="text-sm text-ink-muted">Nessun passaggio registrato.</p>)}
        </DetailDisclosure>
        <div className="space-y-2 break-words text-sm text-ink">
          <p><strong>Fornitore</strong> · {order.supplierName}{order.supplierEmail && ` · ${order.supplierEmail}`}</p>
          {order.notes && <p className="whitespace-pre-wrap"><strong>Note</strong> · {order.notes}</p>}
        </div>
        {notice === 'failed' && (
          <div className="space-y-2">
            <p className="text-sm text-ink-muted">Se hai inviato l’ordine a mano e la merce è arrivata, puoi aprire il ricevimento.</p>
            {receiptForm}
          </div>
        )}
      </DetailDisclosure>
    </div>
  );
}
