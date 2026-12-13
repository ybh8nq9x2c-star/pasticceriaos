import Link from 'next/link';
import type { OrderAccount } from '@/modules/customers/quote-types';
import { PHYSICAL_CHECK } from '@/modules/reporting/shift';
import type { readShift } from '@/modules/reporting/shift-service';
import { formatCurrency, formatDate } from '@/lib/utils';

const action = 'inline-flex min-h-[44px] items-center font-semibold text-primary link';

export function ShiftAlerts({ alerts, compact = false }: { alerts: string[]; compact?: boolean }) {
  return (
    <div role="status" aria-live="polite" aria-atomic="true" data-testid="shift-alerts" className="empty:hidden">
      {alerts.length > 0 && (
        <div className="rounded-xl border border-warning bg-warning-light p-3 text-warning-strong">
          <h2 className="font-bold">Ritiri da verificare</h2>
          <ul>{(compact ? alerts.slice(0, 1) : alerts).map((line, i) => <li key={i} className="break-words">{line}</li>)}</ul>
          {compact ? alerts.length > 1 && <p>Altri avvisi · {alerts.length - 1}. Apri «Prossimi ritiri» per i dettagli.</p>
            : <Link className={action} href="/customers">Controlla i ritiri</Link>}
        </div>
      )}
    </div>
  );
}

export function PendingSales({ accounts, canWrite }: { accounts: OrderAccount[]; canWrite: boolean }) {
  if (!accounts.length) return null;
  return (
    <section className="rounded-xl border border-border bg-surface-2 p-4" data-testid="pending-pickup-sales">
      <h2 className="text-xl font-bold">Consegnati · vendita da verificare</h2>
      <p className="text-sm text-ink-muted">Controlla prima se la vendita è già stata registrata a parte. Il saldo del cliente è separato.</p>
      <ul className="divide-y divide-divider">
        {accounts.map(({ order, due, reversedSaleIds }) => (
          <li key={order.id} className="flex flex-wrap items-center justify-between gap-x-3 py-1">
            <Link href={`/customers/${order.id}`} className={action}>{order.customerName} · {formatDate(order.pickupDate)}</Link>
            <span>{order.items.reduce((n, i) => n + i.quantity, 0)} pz · {due == null ? 'Prezzo da verificare' : due > 0 ? `Restano €${formatCurrency(due)}` : 'Saldato'}</span>
            {reversedSaleIds.length > 0 && <span className="text-warning-strong">Vendita precedente stornata</span>}
            {canWrite && <Link href={`/sales/new?ordine=${order.id}`} className={action}>Completa vendita · {order.customerName}</Link>}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Shift({ shift }: { shift: Awaited<ReturnType<typeof readShift>> }) {
  return (
    <section id="turno" className="scroll-mt-20 space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5 lg:col-span-2">
      <h2 className="text-xl font-bold">Stato del turno</h2>
      <p className="font-semibold">{shift.status}</p>
      <ShiftAlerts alerts={shift.alerts} />
      <ul className="divide-y divide-divider">{shift.products.map((line, i) => <li className="py-2 tnum" key={i}>{line}</li>)}</ul>
      {shift.tasks.length > 0 && <ul>{shift.tasks.map(t => <li key={t} className="break-words">{t}</li>)}</ul>}
      <p className="text-sm text-ink-muted">{PHYSICAL_CHECK}</p>
      <div className="flex flex-wrap gap-x-5">
        <Link className={action} href="/activity?coda=oggi">Riprendi operazioni e ricevute</Link>
        <Link className={action} href="/customers">Ritiri</Link>
        {shift.canWrite && <Link className={action} href="/customers/new">Nuova prenotazione</Link>}
      </div>
    </section>
  );
}
