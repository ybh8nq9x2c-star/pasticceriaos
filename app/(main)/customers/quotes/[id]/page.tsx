import type { Metadata } from 'next';
import { Suspense } from 'react';
import { CustomerComposer } from '@/components/customers/CustomerComposer';
import { Contact, Items, QuoteDocument } from '@/components/customers/CustomerDetails';
import { QuoteActions } from '@/components/customers/OrderActions';
import { customerRecord, CustomerAgent, QuotePhoto } from '@/components/customers/OrdersHeader';
import { button, euro, pickup, quoteLabel, wrap } from '@/components/customers/presentation';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { businessToday } from '@/lib/business-calendar';
import { sectionSource, settleSources } from '@/lib/source-status';
import { getQuote, getQuoteContact } from '@/modules/customers/quote-service';
import { requireSession } from '@/modules/identity/service';

export const metadata: Metadata = { title: 'Preventivo' };

export default async function QuotePage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ edit?: string; salvato?: string; rifiutato?: string }>;
}) {
  const { id } = await params;
  const [session, quote, flags, contact] = await Promise.all([
    requireSession(), customerRecord(id, getQuote), searchParams,
    settleSources({ email: getQuoteContact() }, { email: 'email della pasticceria' }),
  ]);
  const canWrite = session.role !== 'viewer';
  const open = quote.status === 'draft';
  if (flags.edit === '1' && canWrite && open) return <CustomerComposer quote={quote} />;
  return (
    <div className={wrap}>
      <PageHeader title={`Preventivo n. ${quote.number}`} backHref="/customers/quotes" backLabel="Preventivi"
        action={<CustomerAgent canWrite={canWrite} quoteId={id} day={quote.pickupDate} />} />
      {flags.salvato === '1' && open &&
        <p role="status" className="rounded-lg bg-success-light p-3 text-success-strong">Preventivo salvato. Puoi condividerlo con il cliente.</p>}
      {flags.rifiutato === '1' && quote.status === 'declined' && <p role="status">Preventivo rifiutato. Nessun ritiro prenotato.</p>}
      <Card>
        <CardBody className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xl font-bold">{quote.customerName}</h2>
            <Badge variant={open ? 'warning' : quote.orderId ? 'success' : 'neutral'}>{quoteLabel[quote.status]}</Badge>
          </div>
          <p>Ritiro {pickup(quote.pickupDate, quote.pickupTime)}</p>
          <Contact phone={quote.customerPhone} email={quote.customerEmail} />
          <Items data={quote} />
          <div className="space-y-1 border-t border-divider pt-3 tnum">
            <p className="flex flex-wrap justify-between gap-2 text-lg font-bold">
              Totale <span data-testid="quote-total">{euro(quote.totalAmount)}</span>
            </p>
            <p className="flex flex-wrap justify-between gap-2">
              Acconto richiesto <span>{euro(quote.depositRequested)}</span>
            </p>
          </div>
          {open && canWrite && <QuoteActions key={quote.revision} quote={quote} past={quote.pickupDate < businessToday()} />}
          {quote.orderId && <ButtonLink className={button} variant="primary" href={`/customers/${quote.orderId}`}>
            Prenotazione e pagamenti
          </ButtonLink>}
        </CardBody>
      </Card>
      <div className="flex flex-wrap items-center gap-2">
        <QuoteDocument quote={quote} bakery={session.organizationName} contact={contact.values.email ?? null} />
        {quote.hasPhoto && canWrite && <Suspense fallback={<p>Caricamento foto…</p>}>
          <QuotePhoto id={id} retryHref={`/customers/quotes/${id}`} />
        </Suspense>}
      </div>
      <SourceStamp source={sectionSource([contact.reads.email, { ok: true, label: 'preventivo', at: new Date().toISOString() }])}
        retryHref={`/customers/quotes/${id}`} />
    </div>
  );
}
