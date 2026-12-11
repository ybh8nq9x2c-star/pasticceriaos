// =============================================================================
// Scheda di una pasticceria cliente: che cosa devo ancora consegnarle, qual è
// stato l'ultimo ordine, quali documenti ci siamo scambiati. Filtri fornitore +
// cliente sul server (modules/marketplace/customers.ts), storico a pagine con
// conteggio esatto; il dettaglio ordine è quello di sempre, con il ritorno qui.
// =============================================================================

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { NotFoundError } from '@/lib/errors';
import { getSupplierCustomerCard, type CustomerCard } from '@/modules/marketplace/customers';
import { listSupplierDocumentsForCustomer } from '@/modules/documents/service';
import { SupplierOpenOrderItem, orderRef, shortDate } from '@/components/marketplace/SupplierOpenOrderItem';
import { StatusBadge } from '@/components/marketplace/StatusBadge';
import { formatCurrency } from '@/lib/utils';

export const metadata: Metadata = { title: 'Scheda cliente' };

const TYPE_LABEL: Record<string, string> = { delivery_note: 'DDT', invoice: 'Fattura', order_confirmation: 'Conferma d\'ordine', credit_note: 'Nota di credito' };

export default async function SupplierCustomerCardPage(props: {
  params: Promise<{ customerOrgId: string }>;
  searchParams: Promise<{ pagina?: string }>;
}) {
  const { customerOrgId } = await props.params;
  const { pagina } = await props.searchParams;
  let card: CustomerCard;
  try {
    card = await getSupplierCustomerCard(customerOrgId, Number(pagina ?? 1));
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  const docs = await listSupplierDocumentsForCustomer(customerOrgId);
  const { customer } = card;
  const back = `/supplier/customers/${customerOrgId}`;
  const orderHref = (id: string) => `/supplier/orders/${id}?da=${encodeURIComponent(back)}`;
  const pageHref = (n: number) => (n > 1 ? `${back}?pagina=${n}#storico` : `${back}#storico`);

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-3xl mx-auto space-y-6">
      <div>
        <Link href="/supplier/customers" className="inline-flex items-center min-h-[44px] text-sm text-ink-muted hover:text-ink">← Clienti bakery</Link>
        <h1 className="text-2xl sm:text-3xl font-bold leading-tight" data-testid="customer-name">{customer.customerName}</h1>
        <p className="text-sm mt-1" data-testid="customer-link-status">
          {customer.status === 'active' ? (
            <span className="text-success-strong font-semibold">Collegata dal {new Date(customer.connectedAt).toLocaleDateString('it-IT')}</span>
          ) : (
            <span className="text-ink-muted">
              Collegamento revocato{customer.revokedAt ? ` il ${new Date(customer.revokedAt).toLocaleDateString('it-IT')}` : ''}: lo storico resta consultabile, nuovi ordini non ne arrivano.
            </span>
          )}
        </p>
      </div>

      <section aria-labelledby="da-consegnare">
        <h2 id="da-consegnare" className="font-semibold mb-2">
          Da consegnarle <span className="text-ink-muted font-normal" data-testid="card-open-count">({card.openCount})</span>
        </h2>
        {card.openCount === 0 ? (
          <p className="bg-surface-2 rounded-xl border border-border p-4 text-sm text-ink-muted">Niente da consegnare: nessun ordine aperto.</p>
        ) : (
          <ul className="space-y-2" data-testid="card-open-orders">
            {card.open.map((o) => <SupplierOpenOrderItem key={o.orderId} order={o} href={orderHref(o.orderId)} showCustomer={false} />)}
          </ul>
        )}
        {card.openCount > card.open.length && (
          <p className="mt-2 text-xs text-ink-muted">Qui i {card.open.length} più vecchi: gli altri sono in <Link href="/supplier/orders?stato=in_corso" className="text-primary underline">Ordini</Link>.</p>
        )}
      </section>

      <section aria-labelledby="ultimo-ordine">
        <h2 id="ultimo-ordine" className="font-semibold mb-2">Ultimo ordine</h2>
        {card.lastOrder ? (
          <Link href={orderHref(card.lastOrder.orderId)} data-testid="card-last-order" className="flex items-center justify-between gap-3 bg-surface-2 rounded-xl border border-border p-4 hover:border-[color:var(--color-primary-soft)]">
            <span className="min-w-0">
              <span className="block font-mono text-sm">Ordine {orderRef(card.lastOrder.orderId)}</span>
              <span className="block text-xs text-ink-muted">{shortDate(card.lastOrder.submittedAt ?? card.lastOrder.createdAt)} · €{formatCurrency(card.lastOrder.totalValue)}</span>
            </span>
            <StatusBadge status={card.lastOrder.status} />
          </Link>
        ) : (
          <p className="bg-surface-2 rounded-xl border border-border p-4 text-sm text-ink-muted" data-testid="card-no-orders">Questa pasticceria non ha ancora ordinato.</p>
        )}
      </section>

      <section aria-labelledby="storico" id="storico">
        <h2 id="storico-title" className="font-semibold mb-2">
          Storico ordini <span className="text-ink-muted font-normal" data-testid="card-history-count">({card.historyCount})</span>
        </h2>
        {card.history.length > 0 && (
          <ul className="bg-surface-2 rounded-xl border border-border divide-y divide-divider" data-testid="card-history">
            {card.history.map((o) => (
              <li key={o.orderId} data-testid="history-order" data-order-id={o.orderId}>
                <Link href={orderHref(o.orderId)} className="flex items-center justify-between gap-3 px-4 py-3 min-h-[52px] hover:bg-surface-offset">
                  <span className="min-w-0">
                    <span className="block font-mono text-sm">Ordine {orderRef(o.orderId)}</span>
                    <span className="block text-xs text-ink-muted">{shortDate(o.submittedAt ?? o.createdAt)} · €{formatCurrency(o.totalValue)}</span>
                  </span>
                  <StatusBadge status={o.status} />
                </Link>
              </li>
            ))}
          </ul>
        )}
        {card.pages > 1 && (
          <nav aria-label="Pagine dello storico" data-testid="card-history-pager" className="mt-3 flex items-center justify-between gap-3 text-sm">
            {card.page > 1 ? <Link href={pageHref(card.page - 1)} rel="prev" className="inline-flex min-h-[44px] items-center font-semibold text-primary">← Più recenti</Link> : <span />}
            <span className="text-ink-muted" aria-current="page">Pagina {card.page} di {card.pages}</span>
            {card.page < card.pages ? <Link href={pageHref(card.page + 1)} rel="next" className="inline-flex min-h-[44px] items-center font-semibold text-primary">Meno recenti →</Link> : <span />}
          </nav>
        )}
      </section>

      <section aria-labelledby="documenti">
        <h2 id="documenti" className="font-semibold mb-2">
          Documenti inviati <span className="text-ink-muted font-normal" data-testid="card-docs-count">({docs.total})</span>
        </h2>
        {docs.documents.length === 0 ? (
          <p className="bg-surface-2 rounded-xl border border-border p-4 text-sm text-ink-muted">Nessun DDT o fattura inviati a questa pasticceria.</p>
        ) : (
          <ul className="bg-surface-2 rounded-xl border border-border divide-y divide-divider" data-testid="card-docs">
            {docs.documents.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2 text-sm">
                <span className="min-w-0">
                  <span className="font-medium">{TYPE_LABEL[d.documentType] ?? 'Documento'}{d.documentNumber ? ` n. ${d.documentNumber}` : ''}</span>
                  <span className="text-ink-muted"> del {d.documentDate.split('-').reverse().join('/')}</span>
                  {d.marketplaceOrderId && <span className="block text-xs text-ink-muted font-mono">Ordine {orderRef(d.marketplaceOrderId)}</span>}
                  {!d.hasFile && <span className="block text-xs text-ink-muted">Solo riferimenti, senza file</span>}
                </span>
                {d.fileUrl && (
                  <a href={d.fileUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center min-h-[44px] text-xs font-semibold text-primary hover:underline">Apri il file</a>
                )}
              </li>
            ))}
          </ul>
        )}
        {docs.total > docs.documents.length && <p className="mt-2 text-xs text-ink-muted">Qui gli ultimi {docs.documents.length} di {docs.total}.</p>}
      </section>
    </div>
  );
}
