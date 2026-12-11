import type { Metadata } from 'next';
import Link from 'next/link';
import { listSupplierCustomers } from '@/modules/marketplace/customers';

export const metadata: Metadata = { title: 'Clienti bakery' };

export default async function SupplierCustomersPage() {
  const customers = await listSupplierCustomers();
  const active = customers.filter((c) => c.status === 'active').length;
  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-3xl mx-auto">
      <h1 className="text-2xl sm:text-3xl font-bold mb-1">Clienti bakery</h1>
      <p className="text-sm text-ink-muted mb-5 sm:mb-6" data-testid="customers-summary">
        {active === 1 ? '1 pasticceria collegata' : `${active} pasticcerie collegate`}
        {customers.length > active ? `, ${customers.length - active} con collegamento revocato` : ''}
      </p>
      <ul className="bg-surface-2 rounded-xl border border-border divide-y divide-divider" aria-label="Pasticcerie clienti">
        {customers.length === 0 && <li className="p-6 text-center text-ink-muted">Nessun cliente collegato.</li>}
        {customers.map((c) => (
          <li key={c.customerOrgId} data-testid="customer-row" data-customer-id={c.customerOrgId}>
            <Link href={`/supplier/customers/${c.customerOrgId}`} className="flex items-center justify-between gap-3 px-4 sm:px-5 py-4 min-h-[56px] hover:bg-surface-offset">
              <span className="min-w-0">
                <span className="block font-medium truncate">{c.customerName}</span>
                <span className="block text-xs text-ink-muted">
                  {c.status === 'active'
                    ? `Collegata dal ${new Date(c.connectedAt).toLocaleDateString('it-IT')}`
                    : `Collegamento revocato${c.revokedAt ? ` il ${new Date(c.revokedAt).toLocaleDateString('it-IT')}` : ''}`}
                </span>
              </span>
              <span className="shrink-0 text-right">
                <span className={`block text-xs font-semibold ${c.status === 'active' ? 'text-success-strong' : 'text-ink-muted'}`}>
                  {c.status === 'active' ? 'Attiva' : 'Revocata'}
                </span>
                <span className="block text-xs text-ink-muted" data-testid="customer-open-count">
                  {c.openOrders === 0 ? 'Nessun ordine aperto' : c.openOrders === 1 ? '1 ordine aperto' : `${c.openOrders} ordini aperti`}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
