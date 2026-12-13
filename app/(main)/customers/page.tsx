import type { Metadata } from 'next';
import Link from 'next/link';
import { AdvanceButton } from '@/components/customers/OrderActions';
import { OrdersHeader } from '@/components/customers/OrdersHeader';
import { euro, wrap } from '@/components/customers/presentation';
import { PassageReceipt } from '@/components/shared/PassageReceipt';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { businessToday } from '@/lib/business-calendar';
import { sectionSource, settleSources } from '@/lib/source-status';
import { CUSTOMER_ORDER_BADGE } from '@/lib/status';
import { formatDate } from '@/lib/utils';
import { listOrderAccounts } from '@/modules/customers/quote-service';
import type { OrderAccount } from '@/modules/customers/quote-types';
import { getBookingPassage } from '@/modules/customers/service';
import { CUSTOMER_ORDER_STATUS_LABELS } from '@/modules/customers/types';
import { requireSession } from '@/modules/identity/service';
import { getSalesRegime } from '@/modules/sales/analytics';

export const metadata: Metadata = { title: 'Ordini cliente' };

function AccountLine({ account, canWrite, pos }: { account: OrderAccount; canWrite: boolean; pos: boolean | null }) {
  const { order, due, refundable, paid } = account;
  const pieces = order.items.reduce((sum, item) => sum + item.quantity, 0);
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 p-4">
      <div className="min-w-[min(100%,12rem)] flex-1">
        <Link href={`/customers/${order.id}`} className="link inline-flex min-h-11 max-w-full items-center gap-2 font-bold">
          {order.pickupTime && <span className="tnum">{order.pickupTime.slice(0, 5)}</span>}
          <span className="min-w-0">{order.customerName}</span>
        </Link>
        <p className="text-sm text-ink-muted">{pieces} {pieces === 1 ? 'pezzo' : 'pezzi'} · {order.items[0]?.description}
          {order.items.length > 1 && ` + ${order.items.length - 1}`}</p>
      </div>
      <div className="tnum text-sm">
        {order.totalAmount !== null && <p className="text-ink-muted">Totale {euro(order.totalAmount)} · Incassati {euro(paid)}</p>}
        {refundable > 0 ? <p className="font-bold text-warning-strong">Da restituire {euro(refundable)}</p>
          : order.status !== 'cancelled' && <p className="font-bold">
            {due === null ? 'Prezzo da definire' : due === 0 ? 'Saldato' : `Da incassare ${euro(due)}`}
          </p>}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Badge variant={CUSTOMER_ORDER_BADGE[order.status]} size="sm">{CUSTOMER_ORDER_STATUS_LABELS[order.status]}</Badge>
        {canWrite && <AdvanceButton key={order.status} orderId={order.id} status={order.status} pos={pos} />}
      </div>
    </li>
  );
}

export default async function CustomerOrdersPage({ searchParams }: {
  searchParams: Promise<{ storico?: string; saldi?: string; creata?: string; gia?: string; consegnata?: string }>;
}) {
  const flags = await searchParams;
  const history = flags.storico === '1';
  const due = !history && flags.saldi === '1';
  const [session, created, { values, reads }] = await Promise.all([
    requireSession(),
    flags.creata ? getBookingPassage(flags.creata, flags.gia === '1').catch(() => null) : null,
    settleSources({ accounts: listOrderAccounts(undefined, history ? 'closed' : due ? 'due' : 'open'), regime: getSalesRegime() },
      { accounts: 'prenotazioni e pagamenti', regime: 'modalità di vendita' }),
  ]);
  const canWrite = session.role !== 'viewer';
  const pos = values.regime ? values.regime.regime === 'pos' : null;
  const grouped = new Map<string, OrderAccount[]>();
  for (const account of values.accounts ?? []) {
    const { order } = account;
    const closed = order.status === 'delivered' || order.status === 'cancelled';
    if (due ? !(account.due && account.due > 0) : closed !== history) continue;
    const group = grouped.get(order.pickupDate) ?? [];
    group.push(account);
    grouped.set(order.pickupDate, group);
  }
  const today = businessToday();
  return (
    <div className={wrap}>
      <OrdersHeader active={history ? 'history' : due ? 'due' : 'open'} canWrite={canWrite} />
      {created && <PassageReceipt model={created} />}
      {flags.consegnata === '1' && (
        <p role="status" data-testid="booking-delivered-pos" className="rounded-xl bg-success-light px-4 py-3 text-sm text-success-strong">
          Ritiro consegnato. La vendita è lo scontrino battuto in cassa, non va reinserita qui. Il banco si aggiorna una sola volta.
        </p>
      )}
      <SourceStamp source={sectionSource([reads.accounts, reads.regime])} retryHref={history ? '/customers?storico=1' : due ? '/customers?saldi=1' : '/customers'} />
      {due && <p className="text-sm text-ink-muted">Ordini con un prezzo concordato e un importo ancora da incassare, anche dopo la consegna.</p>}
      {values.accounts && grouped.size === 0 && (
        <Card className="p-6 text-center">
          <h2 className="text-lg font-bold">
            {history ? 'Nessun ordine nello storico' : due ? 'Nessun saldo in sospeso' : 'Nessun ordine cliente in corso'}
          </h2>
          {!history && !due && canWrite && (
            <Link href="/customers/new" className="link mt-3 inline-flex min-h-11 items-center text-sm font-semibold">Registra il primo ordine →</Link>
          )}
        </Card>
      )}
      {Array.from(grouped).map(([date, accounts]) => (
        <section key={date} className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-x-3">
            <h2 className="text-lg font-bold">{date === today && 'Oggi · '}{formatDate(date)}</h2>
            <Link className="link inline-flex min-h-11 items-center text-sm" href={`/inventory/ritiri?data=${date}`}>Ritiri del giorno</Link>
          </div>
          <Card as="ul" className="divide-y divide-divider">
            {accounts.map(account => <AccountLine key={account.order.id} account={account} canWrite={canWrite} pos={pos} />)}
          </Card>
        </section>
      ))}
    </div>
  );
}
