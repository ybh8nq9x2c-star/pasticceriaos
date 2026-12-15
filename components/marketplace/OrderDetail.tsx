import { StatusBadge } from './StatusBadge';
import { StatusActions } from './StatusActions';
import { ORDER_STATUS_LABELS, type MarketplaceOrderDetail, type AccountType } from '@/modules/marketplace/types';
import { formatCurrency } from '@/lib/utils';
import { formatUnitPrice } from '@/lib/price-format';
import { formatQuantityFull } from '@/lib/units';

export function OrderDetail({
  order,
  side,
  footer,
  showActions = true,
}: {
  order: MarketplaceOrderDetail;
  side: AccountType;
  footer?: React.ReactNode;
  showActions?: boolean;
}) {
  const counterpartyLabel = side === 'supplier' ? 'Cliente' : 'Fornitore';
  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-3xl mx-auto space-y-5 sm:space-y-6">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs text-ink-muted">{counterpartyLabel}</p>
          <h1 className="text-xl sm:text-2xl font-bold truncate">{order.counterpartyName}</h1>
          <p className="text-sm text-ink-muted">Ordine #{order.id.slice(0, 8)}</p>
        </div>
        <div className="shrink-0"><StatusBadge status={order.status} /></div>
      </div>

      {side === 'customer' && order.status !== 'draft' && order.status !== 'cancelled' && (
        <a href="#ricevimento" className="link inline-flex min-h-11 items-center text-sm font-semibold">Vai al ricevimento</a>
      )}

      {/* Mobile: line items as cards */}
      <div className="md:hidden space-y-2">
        {order.lines.map((l) => (
          <div key={l.id} className="bg-surface-2 rounded-xl border border-border p-3">
            <div className="flex items-start justify-between gap-3">
              <span className="font-medium leading-tight">{l.name}{l.sku ? <span className="text-ink-muted"> · {l.sku}</span> : null}</span>
              <span className="shrink-0 font-mono font-semibold">{l.unitPrice != null ? `${formatCurrency(l.quantity * l.unitPrice)} €` : '—'}</span>
            </div>
            <div className="mt-1 text-xs text-ink-muted">{formatQuantityFull(l.quantity)} {l.unit}{l.unitPrice != null ? ` × ${formatUnitPrice(Number(l.unitPrice), l.unit, { derived: false })}` : ' · prezzo non indicato'}</div>
          </div>
        ))}
        <div className="flex justify-between px-1 pt-1 font-semibold">
          <span>Totale ordine</span><span className="font-mono" data-testid="order-total-m">{formatCurrency(order.total)} €</span>
        </div>
      </div>

      {/* Tablet/desktop: table */}
      <div className="hidden md:block bg-surface-2 rounded-xl border border-border overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-bg text-ink-muted text-xs">
            <tr>
              <th className="text-left px-4 py-3">Prodotto</th>
              <th className="text-right px-4 py-3">Qtà</th>
              <th className="text-right px-4 py-3">Prezzo</th>
              <th className="text-right px-4 py-3">Totale</th>
            </tr>
          </thead>
          <tbody>
            {order.lines.map((l) => (
              <tr key={l.id} className="border-t border-divider">
                <td className="px-4 py-3">{l.name}{l.sku ? <span className="text-ink-muted"> · {l.sku}</span> : null}</td>
                <td className="px-4 py-3 text-right">{formatQuantityFull(l.quantity)} {l.unit}</td>
                <td className="px-4 py-3 text-right">{l.unitPrice != null ? formatUnitPrice(Number(l.unitPrice), l.unit, { derived: false }) : 'non indicato'}</td>
                <td className="px-4 py-3 text-right">{l.unitPrice != null ? `${formatCurrency(l.quantity * l.unitPrice)} €` : '—'}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-border font-semibold">
              <td className="px-4 py-3" colSpan={3}>Totale ordine</td>
              <td className="px-4 py-3 text-right" data-testid="order-total">{formatCurrency(order.total)} €</td>
            </tr>
          </tfoot>
        </table>
      </div>

      {order.notes && (
        <div className="bg-surface-2 rounded-xl border border-border p-4 text-sm">
          <p className="text-xs text-ink-muted mb-1">Note</p>{order.notes}
        </div>
      )}

      {footer}

      {showActions && <div className="bg-surface-2 rounded-xl border border-border p-4 sm:p-5">
        <h2 className="font-semibold mb-3">Azioni</h2>
        <StatusActions orderId={order.id} status={order.status} side={side} />
      </div>}

      <div className="bg-surface-2 rounded-xl border border-border p-4 sm:p-5">
        <h2 className="font-semibold mb-3">Storico stato</h2>
        <ol className="space-y-2 text-sm">
          {order.history.map((h) => (
            <li key={h.id} className="flex justify-between gap-3">
              <span>{h.fromStatus ? `${ORDER_STATUS_LABELS[h.fromStatus]} → ` : ''}{ORDER_STATUS_LABELS[h.toStatus]}</span>
              <span className="text-ink-muted text-right shrink-0">{new Date(h.createdAt).toLocaleString('it-IT')}</span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
