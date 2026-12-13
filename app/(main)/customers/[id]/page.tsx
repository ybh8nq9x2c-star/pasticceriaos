import type { Metadata } from 'next';
import { Suspense } from 'react';
import Link from 'next/link';
import { Contact, Items, WorkSheet } from '@/components/customers/CustomerDetails';
import { AdvanceButton, CancelOrder, CompletePrices, PaymentForm } from '@/components/customers/OrderActions';
import { OrderProduction } from '@/components/customers/OrderProduction';
import { customerRecord, CustomerAgent, QuotePhoto } from '@/components/customers/OrdersHeader';
import { button, euro, paymentLabel, pickup, wrap } from '@/components/customers/presentation';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardTitle } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { FACT_LABELS } from '@/lib/fact-state';
import { businessToday } from '@/lib/business-calendar';
import { romeTime, sectionSource, settleSources } from '@/lib/source-status';
import { CUSTOMER_ORDER_BADGE } from '@/lib/status';
import { formatDate } from '@/lib/utils';
import { getOrderAccount } from '@/modules/customers/quote-service';
import type { OrderAccount } from '@/modules/customers/quote-types';
import { CUSTOMER_ORDER_STATUS_LABELS, CUSTOMER_ORDER_TRANSITIONS } from '@/modules/customers/types';
import { requireSession } from '@/modules/identity/service';
import { getSalesRegime } from '@/modules/sales/analytics';

export const metadata: Metadata = { title: 'Prenotazione e pagamenti' };

function Account({ data, canWrite, movement }: { data: OrderAccount; canWrite: boolean; movement?: string }) {
  const { order, payments, paid, due, refundable, quote } = data;
  const cancelled = order.status === 'cancelled';
  const requested = quote?.depositRequested ?? 0;
  const last = payments.at(-1);
  return (
    <Card>
      <CardBody className="space-y-4">
        <CardTitle>Pagamenti</CardTitle>
        {last && movement === last.kind &&
          <p role="status" className="rounded-lg bg-success-light p-3 text-success-strong">{paymentLabel[last.kind]} {FACT_LABELS.recorded.toLowerCase()} · {euro(last.amount)}</p>}
        <dl className="grid grid-cols-1 gap-3 tnum sm:grid-cols-3">
          <div><dt className="text-sm text-ink-muted">Totale concordato</dt>
            <dd className="text-lg font-bold">{order.totalAmount === null ? 'Da definire' : euro(order.totalAmount)}</dd></div>
          <div><dt className="text-sm text-ink-muted">Incassato al netto dei rimborsi</dt>
            <dd className="text-lg font-bold" data-testid="customer-paid">{euro(paid)}</dd></div>
          <div>
            <dt className="text-sm text-ink-muted">{refundable > 0 ? 'Da restituire' : 'Da incassare'}</dt>
            <dd data-testid="customer-due" className="text-xl font-bold">
              {refundable > 0 ? euro(refundable) : due === null ? 'Da definire' : euro(due)}
            </dd>
          </div>
        </dl>
        {requested > 0 && !cancelled && <p>Acconto richiesto nel preventivo · {euro(requested)}</p>}
        {due === null && (canWrite && !cancelled
          ? <CompletePrices order={{ id: order.id, customerName: order.customerName, items: order.items }} />
          : <p className="text-warning-strong">Manca il prezzo di almeno un articolo. Non posso calcolare il saldo.</p>)}
        {canWrite && <PaymentForm key={`${order.id}-${order.status}-${paid}-${payments.length}`} orderId={order.id}
          customerName={order.customerName} paid={paid} due={due} requested={requested} refundable={refundable} />}
        {(payments.length > 0 || !!order.depositPaid) &&
          <div>
            <h3 className="font-bold">Movimenti registrati</h3>
            <ul className="divide-y divide-divider text-sm tnum">
              {!!order.depositPaid && <li className="flex flex-wrap justify-between gap-2 py-2">
                Acconto alla prenotazione · {formatDate(order.createdAt)} <strong>{euro(order.depositPaid)}</strong>
              </li>}
              {payments.map(p => <li key={p.id} className="flex flex-wrap justify-between gap-2 py-2">
                {paymentLabel[p.kind]} · {formatDate(p.createdAt)} alle {romeTime(p.createdAt)}
                <strong>{p.kind === 'refund' ? '−' : ''}{euro(p.amount)}</strong>
              </li>)}
            </ul>
          </div>}
      </CardBody>
    </Card>
  );
}

export default async function OrderPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ accettato?: string; movimento?: string; piano?: string; ricetta?: string; prezzi?: string }>;
}) {
  const { id } = await params;
  const [session, data, flags, regime] = await Promise.all([
    requireSession(), customerRecord(id, getOrderAccount), searchParams,
    settleSources({ sales: getSalesRegime() }, { sales: 'modalità di vendita' }),
  ]);
  const { order, quote, saleId } = data;
  const active = order.status !== 'cancelled' && order.status !== 'delivered';
  const canWrite = session.role !== 'viewer';
  const pos = regime.values.sales ? regime.values.sales.regime === 'pos' : null;
  const accepted = flags.accettato === '1' && quote?.status === 'accepted' && !flags.piano;
  return (
    <div className={wrap}>
      <PageHeader title={order.customerName} subtitle={`Ritiro ${pickup(order.pickupDate, order.pickupTime)}`}
        backHref={active ? '/customers' : '/customers?storico=1'} backLabel="Ordini cliente"
        action={<CustomerAgent orderId={id} day={order.pickupDate} canWrite={canWrite} />} />
      {accepted && <p role="status" className="rounded-lg bg-success-light p-3 text-success-strong">
        Preventivo accettato. Prenotazione confermata.
      </p>}
      <div className="flex flex-wrap items-center gap-3">
        <Badge variant={CUSTOMER_ORDER_BADGE[order.status]}>{CUSTOMER_ORDER_STATUS_LABELS[order.status]}</Badge>
        {canWrite && <Link className="link inline-flex min-h-11 items-center" href={`/customers/new?ripeti=${id}`}>Prenota ancora per {order.customerName}</Link>}
        {canWrite && active && <AdvanceButton key={order.status} orderId={id} status={order.status} pos={pos} />}
        {quote && <Link className="link inline-flex min-h-11 items-center" href={`/customers/quotes/${quote.id}`}>Preventivo n. {quote.number}</Link>}
        {saleId ? <Link className="link inline-flex min-h-11 items-center" href={`/sales/${saleId}`}>Vendita registrata</Link>
          : order.status === 'delivered' && (pos ? <p>Registra la vendita sulla cassa collegata.</p>
            : canWrite && pos === false && <ButtonLink className={button} href={`/sales/new?ordine=${id}`}>Registra vendita</ButtonLink>)}
      </div>
      {data.reversedSaleIds.length > 0 && <div className="space-y-1 rounded-lg bg-surface-2 p-3 text-sm">
        <p>Lo storno riguarda la vendita. Controlla se hai anche restituito denaro al cliente.</p>
        {data.reversedSaleIds.map((id, i) => <Link key={id} href={'/sales/' + id} className="link block">Vendita stornata {i + 1}</Link>)}
      </div>}
      {flags.prezzi === '1' && order.totalAmount !== null && <p role="status" className="rounded-lg bg-success-light p-3 text-success-strong">
        Prezzi salvati. Totale concordato {euro(order.totalAmount)}.
      </p>}
      <Account data={data} canWrite={canWrite} movement={flags.movimento} />
      <Card>
        <CardBody className="space-y-2">
          <CardTitle>Articoli e personalizzazioni</CardTitle>
          <Contact phone={order.customerPhone} email={order.customerEmail} />
          <Items data={order} />
          <div className="flex flex-wrap items-center gap-3">
            {active && <WorkSheet order={order} bakery={session.organizationName} />}
            {canWrite && quote?.hasPhoto && <Suspense fallback={<p>Caricamento foto…</p>}>
              <QuotePhoto id={quote.id} retryHref={`/customers/${id}`} />
            </Suspense>}
          </div>
        </CardBody>
      </Card>
      <SourceStamp source={sectionSource([regime.reads.sales, { label: 'prenotazione', ok: true, at: new Date().toISOString() }])}
        retryHref={`/customers/${id}`} />
      {active && flags.ricetta === '1' && <p role="status" className="rounded-lg bg-success-light p-3 text-success-strong">
        Ricetta collegata. Usa «Aggiorna piano» per calcolare le dosi.
      </p>}
      {active && <Suspense fallback={<p role="status">Verifica del piano e delle scorte…</p>}>
        <OrderProduction id={id} date={order.pickupDate} editable={canWrite && order.pickupDate >= businessToday()}
          outcome={accepted ? quote?.planStatus ?? undefined : flags.piano} />
      </Suspense>}
      {canWrite && CUSTOMER_ORDER_TRANSITIONS[order.status].includes('cancelled') &&
        <CancelOrder id={id} name={order.customerName} paid={data.paid} />}
    </div>
  );
}
