// =============================================================================
// app/(main)/customers/page.tsx
// Ordini clienti: prenotazioni con data ritiro, integrate nel piano produzione.
// =============================================================================

import { businessToday } from '@/lib/business-calendar';
import type { Metadata } from 'next';
import Link from 'next/link';
import { listCustomerOrders, getBookingPassage } from '@/modules/customers/service';
import { requireSession } from '@/modules/identity/service';
import { PassageReceipt } from '@/components/shared/PassageReceipt';
import { CUSTOMER_ORDER_STATUS_LABELS, CUSTOMER_ORDER_TRANSITIONS } from '@/modules/customers/types';
import { changeCustomerOrderStatusAction, deliverAndProposeSaleAction } from '@/modules/customers/actions';
import { formatCurrency, IDLE_STATE } from '@/lib/utils';
import { PageHeader } from '@/components/ui/PageHeader';
import { Badge } from '@/components/ui/Badge';
import { SalesTabs } from '@/components/sales/SalesTabs';
import { getSalesRegime } from '@/modules/sales/analytics';
import { CUSTOMER_ORDER_BADGE } from '@/lib/status';
import type { CustomerOrderStatus } from '@/lib/database.types';

export const metadata: Metadata = { title: 'Ordini cliente' };

function fmtDate(iso: string) {
  return new Date(iso + 'T00:00:00').toLocaleDateString('it-IT', {
    weekday: 'short', day: '2-digit', month: 'short',
  });
}

function AdvanceButton({ orderId, status, posRegime }: { orderId: string; status: CustomerOrderStatus; posRegime: boolean }) {
  const next = CUSTOMER_ORDER_TRANSITIONS[status].find((s) => s !== 'cancelled');
  if (!next) return null;

  // P0-C: il ritiro NON finisce con "Consegnato" — la torta va anche scalata
  // dal banco. Il bottone dice entrambe le cose e porta alla vendita
  // precompilata (annullabile: il "consegnato" resta, la vendita no).
  if (next === 'delivered') {
    async function handleDeliver(): Promise<void> {
      'use server';
      await deliverAndProposeSaleAction(orderId);
    }
    return (
      <form action={handleDeliver}>
        <button
          type="submit"
          className="inline-flex min-h-[36px] coarse:min-h-[44px] items-center px-3 border border-border bg-surface-2 text-ink rounded-lg text-sm font-semibold hover:border-[color:var(--color-primary-soft)] hover:bg-surface-offset whitespace-nowrap"
        >
          {posRegime ? '→ Consegnato' : '→ Consegnato · registra vendita'}
        </button>
      </form>
    );
  }

  async function handleAdvance(formData: FormData): Promise<void> {
    'use server';
    await changeCustomerOrderStatusAction(orderId, IDLE_STATE, formData);
  }

  return (
    <form action={handleAdvance}>
      <input type="hidden" name="status" value={next} />
      <button
        type="submit"
        className="inline-flex min-h-[36px] coarse:min-h-[44px] items-center px-3 border border-border bg-surface-2 text-ink rounded-lg text-sm font-semibold hover:border-[color:var(--color-primary-soft)] hover:bg-surface-offset whitespace-nowrap"
      >
        → {CUSTOMER_ORDER_STATUS_LABELS[next]}
      </button>
    </form>
  );
}

export default async function CustomerOrdersPage(
  props: {
    searchParams: Promise<{ storico?: string; creata?: string; gia?: string; consegnata?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const showClosed = searchParams.storico === '1';
  // V5 — ricevuta della prenotazione appena registrata (o del ritentativo, ADR 008).
  const created = searchParams.creata
    ? await getBookingPassage(searchParams.creata, searchParams.gia === '1').catch(() => null)
    : null;
  const [orders, regime, session] = await Promise.all([listCustomerOrders(showClosed), getSalesRegime().catch(() => null), requireSession()]);
  // Chi è in sola lettura consulta: il comando che fa avanzare lo stato non gli viene mostrato (il servizio e il
  // database lo rifiuterebbero comunque: 103).
  const canWrite = session.role !== 'viewer';
  const posRegime = regime?.regime === 'pos';
  const visible = showClosed
    ? orders.filter((o) => o.status === 'delivered' || o.status === 'cancelled')
    : orders;

  // Raggruppa per data ritiro
  const byDate = new Map<string, typeof visible>();
  for (const o of visible) {
    const arr = byDate.get(o.pickupDate) ?? [];
    arr.push(o);
    byDate.set(o.pickupDate, arr);
  }
  const today = businessToday();

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-4xl mx-auto space-y-6">
      <div className="-mb-1"><SalesTabs active="customers" /></div>
      <PageHeader
        title="Ordini cliente"
        subtitle="Prenotazioni e ritiri — alimentano il fabbisogno del piano produzione"
        action={
          <Link
            href="/customers/new"
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2.5 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover transition-colors"
          >
            + Nuovo ordine cliente
          </Link>
        }
      />

      {created && <PassageReceipt model={created} />}
      {searchParams.consegnata === '1' && (
        <p role="status" data-testid="booking-delivered-pos" className="rounded-xl bg-success-light px-4 py-3 text-sm text-success-strong">
          Ritiro consegnato. La vendita è lo scontrino battuto in cassa: non va reinserita qui, e il banco non viene scalato una seconda volta.
        </p>
      )}

      <div className="flex gap-2">
        <Link
          href="/customers"
          className={`inline-flex min-h-[36px] coarse:min-h-[44px] items-center px-3 rounded-full text-sm font-semibold border ${!showClosed ? 'bg-primary-light text-ink font-bold border-[color:var(--color-primary-soft)]' : 'bg-surface-2 text-ink-muted border-border'}`}
        >
          In corso
        </Link>
        <Link
          href="/customers?storico=1"
          className={`inline-flex min-h-[36px] coarse:min-h-[44px] items-center px-3 rounded-full text-sm font-semibold border ${showClosed ? 'bg-primary-light text-ink font-bold border-[color:var(--color-primary-soft)]' : 'bg-surface-2 text-ink-muted border-border'}`}
        >
          Storico
        </Link>
      </div>

      {visible.length === 0 ? (
        <div className="bg-surface-2 rounded-xl border border-border p-10 text-center">
          <p className="text-4xl mb-3">🎂</p>
          <p className="text-lg font-bold text-ink">
            {showClosed ? 'Nessun ordine nello storico' : 'Nessun ordine cliente in corso'}
          </p>
          <p className="text-sm text-ink-muted mt-1 max-w-md mx-auto">
            Registra le prenotazioni (torte, ritiri): compariranno nel piano di
            produzione del giorno giusto.
          </p>
          {!showClosed && (
            <Link href="/customers/new" className="inline-block mt-4 text-sm font-semibold text-primary link">
              Registra il primo ordine →
            </Link>
          )}
        </div>
      ) : (
        [...byDate.entries()].map(([date, dateOrders]) => (
          <div key={date}>
            <h2 className={`font-bold text-sm mb-3 first-letter:uppercase ${date === today ? 'text-ink' : 'text-ink-muted'}`}>
              {date === today ? '★ Oggi — ' : ''}{fmtDate(date)}
              <span className="ml-2 font-normal normal-case">
                ({dateOrders.reduce((s, o) => s + o.piecesCount, 0)} pezzi)
              </span>
            </h2>
            <div className="bg-surface-2 rounded-xl border border-border divide-y divide-divider overflow-hidden">
              {dateOrders.map((o) => (
                <div key={o.id} className="flex items-center gap-4 px-6 py-3.5">
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold text-ink [overflow-wrap:anywhere]">{o.customerName}</p>
                    <p className="text-xs text-ink-muted mt-0.5">
                      {o.piecesCount} {o.piecesCount === 1 ? 'pezzo' : 'pezzi'} · {o.itemsCount} {o.itemsCount === 1 ? 'articolo' : 'articoli'}
                      {o.pickupTime && ` · ritiro ${o.pickupTime.slice(0, 5)}`}
                    </p>
                  </div>
                  {o.totalAmount !== null && (
                    <span className="text-sm font-mono font-medium text-ink">€{formatCurrency(o.totalAmount)}</span>
                  )}
                  <Badge variant={CUSTOMER_ORDER_BADGE[o.status]} size="sm">
                    {CUSTOMER_ORDER_STATUS_LABELS[o.status]}
                  </Badge>
                  {!showClosed && canWrite && <AdvanceButton orderId={o.id} status={o.status} posRegime={posRegime} />}
                </div>
              ))}
            </div>
          </div>
        ))
      )}
    </div>
  );
}
