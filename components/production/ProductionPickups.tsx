import Link from 'next/link';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { formatQuantity } from '@/components/ui/QuantityFact';
import { businessToday } from '@/lib/business-calendar';
import { sectionSource, settleSources } from '@/lib/source-status';
import { getPickupCoverage } from '@/modules/production/service';
import { ProductionReservation } from './ReservationFacts';

export async function ProductionPickups({ date, retryHref }: { date: string; retryHref: string }) {
  const today = date === businessToday();
  const { values, reads } = await settleSources({
    coverage: getPickupCoverage({ date, until: null }),
  }, { coverage: 'copertura dei ritiri' });
  const products = values.coverage?.products.filter(p => p.destined > 0) ?? [];
  const unlinked = values.coverage?.unlinked ?? [];
  if (reads.coverage.ok && !products.length && !unlinked.length) return null;
  const source = sectionSource([reads.coverage, ...(products.some(p => p.counterUnavailable)
    ? [{ label: 'registro del banco', ok: false, at: reads.coverage.at }] : [])]);
  return (
    <section aria-labelledby="production-pickups" className="mb-4 space-y-2 rounded-xl border border-border bg-surface-2 p-4">
      <h2 id="production-pickups" className="scroll-mt-24 text-xl font-semibold">{today ? 'Pezzi per i ritiri di oggi' : 'Pezzi per i ritiri del giorno'}</h2>
      {!!products.length && <ul className="divide-y divide-divider">{products.map(p =>
        <ProductionReservation key={p.recipeId} product={p} />)}</ul>}
      {!!unlinked.length && (
        <div className="text-sm">
          <p className="font-semibold text-warning-strong">Articoli senza ricetta, esclusi dal calcolo</p>
          <ul>{unlinked.map((row, i) => <li key={row.itemId ?? i} className="break-words">
            <Link href={`/customers/${row.orderId}`} className="link inline-flex min-h-11 items-center">
              {row.customerName} · {row.description} · {formatQuantity(row.quantity)} pz
            </Link>
          </li>)}</ul>
        </div>
      )}
      <div className="flex flex-wrap gap-x-4 text-sm">
        <Link className="link inline-flex min-h-11 items-center" href={`/inventory/ritiri?data=${date}`}>Vedi gli orari dei ritiri</Link>
        {today && <Link className="link inline-flex min-h-11 items-center" href="/banco#ritiri">Apri i ritiri al banco</Link>}
      </div>
      <SourceStamp source={source} section="ritiri-produzione" retryHref={retryHref} />
    </section>
  );
}
