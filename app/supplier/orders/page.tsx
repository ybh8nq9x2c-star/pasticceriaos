// =============================================================================
// app/supplier/orders/page.tsx
// Ordini clienti del fornitore: coda attiva + storico, filtro per stato.
// Dati reali da marketplace_orders (RLS: solo ordini in cui sono il fornitore).
// =============================================================================

import type { Metadata } from 'next';
import Link from 'next/link';
import { getSupplierOrdersPage } from '@/modules/reporting/service';
import { StatusBadge } from '@/components/marketplace/StatusBadge';
import { SUPPLIER_QUEUES, type MarketplaceOrderStatus, type SupplierQueueKey } from '@/modules/marketplace/types';
import { formatCurrency } from '@/lib/utils';

export const metadata: Metadata = { title: 'Ordini clienti' };

type FilterKey = 'tutti' | 'in_attesa' | 'in_corso' | 'evasi' | 'annullati' | SupplierQueueKey;
type Filter = { key: FilterKey; label: string; statuses: MarketplaceOrderStatus[]; oldestFirst?: boolean; queue?: boolean };
const FILTERS: Filter[] = [
  { key: 'tutti',      label: 'Tutti',        statuses: [] },
  { key: 'in_attesa',  label: 'In attesa',    statuses: ['submitted'] },
  { key: 'in_corso',   label: 'In lavorazione', statuses: ['accepted', 'in_preparation', 'shipped'] },
  { key: 'evasi',      label: 'Evasi',        statuses: ['delivered'] },
  { key: 'annullati',  label: 'Annullati',    statuses: ['cancelled'] },
  // Le code della home: un indirizzo ciascuna, dal più vecchio da evadere. Non sono schede in più:
  // chi arriva da una coda vede di quale si tratta e torna a tutti gli ordini con un tocco.
  ...SUPPLIER_QUEUES.map((q) => ({ key: q.key, label: q.label, statuses: [q.status], oldestFirst: true, queue: true })),
];

function formatDateTime(iso: string | null) {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('it-IT', { day: '2-digit', month: 'short', year: 'numeric' });
}

export default async function SupplierOrdersPage(
  props: {
    searchParams: Promise<{ stato?: string; pagina?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const activeFilter = FILTERS.find((f) => f.key === searchParams.stato) ?? FILTERS[0];
  // Filtro, pagina e conteggi li calcola il database (i draft del cliente non sono «ordini ricevuti»).
  const { orders: filtered, counts, page, pages } = await getSupplierOrdersPage(FILTERS, activeFilter.key, Number(searchParams.pagina ?? 1));
  const total = counts.tutti;
  const pageHref = (n: number) => {
    const q = new URLSearchParams();
    if (activeFilter.key !== 'tutti') q.set('stato', activeFilter.key);
    if (n > 1) q.set('pagina', String(n));
    const query = q.toString();
    return query ? `/supplier/orders?${query}` : '/supplier/orders';
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-5xl mx-auto">
      <h1 className="text-2xl sm:text-3xl font-bold mb-1">Ordini clienti</h1>
      <p className="text-sm text-ink-muted mb-5">
        {total} ordini ricevuti dai clienti collegati
      </p>

      {/* Filtri stato */}
      <div className="flex flex-wrap gap-2 mb-5">
        {FILTERS.filter((f) => !f.queue).map((f) => (
          <Link
            key={f.key}
            href={f.key === 'tutti' ? '/supplier/orders' : `/supplier/orders?stato=${f.key}`}
            aria-current={activeFilter.key === f.key ? 'true' : undefined}
            className={`inline-flex min-h-[36px] coarse:min-h-[44px] items-center px-3 rounded-full text-sm font-semibold border transition-colors ${
              activeFilter.key === f.key
                ? 'bg-primary-light text-ink font-bold border-[color:var(--color-primary-soft)]'
                : 'bg-surface-2 text-ink-muted border-border hover:text-ink'
            }`}
          >
            {f.label} ({counts[f.key]})
          </Link>
        ))}
      </div>

      {activeFilter.queue && (
        <p data-testid="supplier-orders-queue" className="mb-5 text-sm text-ink-muted">
          Coda «{activeFilter.label}»: {counts[activeFilter.key]} {counts[activeFilter.key] === 1 ? 'ordine' : 'ordini'}, dal più vecchio.{' '}
          <Link href="/supplier/orders" className="link font-semibold text-primary">Tutti gli ordini</Link>
        </p>
      )}

      {total === 0 ? (
        <div className="bg-surface-2 rounded-xl border border-border p-8 sm:p-10 text-center text-ink-muted">
          Nessun ordine ricevuto. Genera una chiave in{' '}
          <Link href="/supplier/keys" className="text-primary underline">Chiavi di accesso</Link>{' '}
          e condividila con i tuoi clienti.
        </div>
      ) : filtered.length === 0 ? (
        <div className="bg-surface-2 rounded-xl border border-border p-8 text-center text-ink-muted">
          Nessun ordine con questo stato.
        </div>
      ) : (
        <>
          {/* Mobile: card stack */}
          <ul className="md:hidden space-y-3">
            {filtered.map((o) => (
              <li key={o.orderId}>
                <Link
                  href={`/supplier/orders/${o.orderId}`}
                  className="block bg-surface-2 rounded-xl border border-border p-4 active:bg-surface-offset"
                >
                  <div className="flex items-start justify-between gap-3">
                    <span className="font-semibold leading-tight">{o.customerName ?? '—'}</span>
                    <StatusBadge status={o.status} />
                  </div>
                  <div className="mt-3 flex items-center justify-between text-sm text-ink-muted">
                    <span>{formatDateTime(o.submittedAt ?? o.createdAt)} · {o.lineCount} {o.lineCount === 1 ? 'riga' : 'righe'}</span>
                    <span className="font-mono font-semibold text-ink">€{formatCurrency(o.totalValue)}</span>
                  </div>
                </Link>
              </li>
            ))}
          </ul>

          {/* Tablet/desktop: table */}
          <div className="hidden md:block bg-surface-2 rounded-xl border border-border overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-bg text-ink-muted text-xs">
                <tr>
                  <th className="text-left px-4 py-3">Cliente</th>
                  <th className="text-left px-4 py-3">Ricevuto</th>
                  <th className="text-left px-4 py-3">Stato</th>
                  <th className="text-right px-4 py-3">Righe</th>
                  <th className="text-right px-4 py-3">Totale</th>
                  <th className="px-4 py-3"></th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((o) => (
                  <tr key={o.orderId} className="border-t border-divider">
                    <td className="px-4 py-3 font-medium">{o.customerName ?? '—'}</td>
                    <td className="px-4 py-3 text-xs font-mono text-ink-muted">
                      {formatDateTime(o.submittedAt ?? o.createdAt)}
                    </td>
                    <td className="px-4 py-3"><StatusBadge status={o.status} /></td>
                    <td className="px-4 py-3 text-right">{o.lineCount}</td>
                    <td className="px-4 py-3 text-right font-mono">€{formatCurrency(o.totalValue)}</td>
                    <td className="px-4 py-3 text-right">
                      <Link href={`/supplier/orders/${o.orderId}`} className="link inline-flex items-center font-semibold text-primary coarse:min-h-[44px]">Apri →</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {pages > 1 && (
            <nav aria-label="Pagine degli ordini" data-testid="supplier-orders-pager" className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm">
              {page > 1 ? (
                <Link href={pageHref(page - 1)} rel="prev" className="inline-flex min-h-[44px] items-center font-semibold text-primary link">← Più recenti</Link>
              ) : <span />}
              <span className="text-ink-muted" aria-current="page">Pagina {page} di {pages}</span>
              {page < pages ? (
                <Link href={pageHref(page + 1)} rel="next" className="inline-flex min-h-[44px] items-center font-semibold text-primary link">Meno recenti →</Link>
              ) : <span />}
            </nav>
          )}
        </>
      )}
    </div>
  );
}
