import type { Metadata } from 'next';
import Link from 'next/link';
import { requireSession } from '@/modules/identity/service';
import { getTodayFinishedGoodsTheoreticalSummary } from '@/modules/reporting/service';
import { listCustomerOrders } from '@/modules/customers/service';
import { QuantityFact } from '@/components/ui/QuantityFact';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { QuickSale } from '@/components/banco/QuickSale';
import { sectionSource, settleSources } from '@/lib/source-status';
import { recordedStockFact } from '@/lib/fact-state';
import { todayISODate } from '@/lib/utils';

export const metadata: Metadata = { title: 'Banco' };
export const dynamic = 'force-dynamic';

export default async function BancoPage() {
  const session = await requireSession();
  const today = todayISODate();
  const { values, reads } = await settleSources(
    { banco: getTodayFinishedGoodsTheoreticalSummary(), ritiri: listCustomerOrders() },
    { banco: 'registro del banco di oggi', ritiri: 'ritiri prenotati' },
  );
  const goods = values.banco ?? [];
  const pickups = (values.ritiri ?? []).filter((o) => o.pickupDate === today)
    .sort((a, b) => (a.pickupTime ?? '99').localeCompare(b.pickupTime ?? '99'));
  const canWrite = session.role !== 'viewer';
  const products = goods.filter((g) => g.remainingTheoretical > 0)
    .map((g) => ({ recipeId: g.sellableProductId, name: g.productName, remaining: g.remainingTheoretical }));
  const remaining = goods.reduce((sum, g) => sum + g.remainingTheoretical, 0);
  const stockFact = recordedStockFact(goods.some((g) => g.remainingTheoretical < 0) ? -1 : remaining);
  const counterSource = sectionSource([reads.banco]);

  return (
    <div className="f0b-page mx-auto max-w-4xl space-y-4 p-4 sm:p-6">
      <header className="cream-heading rounded-xl p-5">
        <h1 className="text-3xl font-bold">Banco</h1>
      </header>

      <section aria-labelledby="vendita" className="space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5">
        <h2 id="vendita" className="text-2xl font-bold">Vendita rapida</h2>
        <SourceStamp source={counterSource} section="vendita-rapida" retryHref={canWrite ? undefined : '/banco'} />
        {reads.banco.ok && <QuickSale products={products} canWrite={canWrite} compact />}
        {canWrite && (
          <Link href="/sales/new" className="inline-flex min-h-[44px] items-center font-semibold text-primary hover:underline">
            Vendita manuale
          </Link>
        )}
      </section>

      <section aria-labelledby="ritiri" className="space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5">
        <h2 id="ritiri" className="text-2xl font-bold">Ritiri di oggi</h2>
        {!reads.ritiri.ok ? null : pickups.length === 0 ? (
          <p className="text-ink-muted">Nessun ritiro prenotato per oggi.</p>
        ) : (
          <ul className="divide-y divide-divider">
            {pickups.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
                <span className="shrink-0 font-mono tnum">{o.pickupTime ? o.pickupTime.slice(0, 5) : 'Orario da definire'}</span>
                <span className="min-w-0 flex-1 break-words">{o.customerName}</span>
                <QuantityFact quantity={o.piecesCount} unit="pz" size="display" />
              </li>
            ))}
          </ul>
        )}
        <SourceStamp source={sectionSource([reads.ritiri])} retryHref="/banco" section="ritiri" />
        {reads.ritiri.ok && (
          <Link href={pickups.length ? '/customers' : '/inventory/ritiri'} className="inline-flex min-h-[44px] items-center font-semibold text-primary hover:underline">
            {pickups.length ? 'Apri i ritiri' : 'Vedi altri giorni'}
          </Link>
        )}
      </section>

      <section aria-labelledby="chiusura" data-testid="banco-close-card" className="space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5">
        <h2 id="chiusura" className="text-2xl font-bold">Chiusura</h2>
        {reads.banco.ok && (
          <>
            <QuantityFact quantity={remaining} unit="pz" fact={stockFact} showDetail={false} caption="Rimasti dal registro del banco" align="start" size="display" />
            <p className="text-ink-muted">Conta i pezzi rimasti per registrare l’invenduto.</p>
          </>
        )}
        <SourceStamp source={counterSource} section="chiusura" retryHref={!canWrite ? '/banco' : undefined} />
        <Link href="/banco/chiusura" className="inline-flex min-h-[44px] items-center rounded-lg bg-primary px-4 py-2 font-semibold text-primary-fg hover:bg-primary-hover">
          {canWrite ? 'Chiudi il banco' : 'Apri il conteggio'}
        </Link>
      </section>
    </div>
  );
}
