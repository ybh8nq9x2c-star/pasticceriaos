// =============================================================================
// app/(main)/banco/page.tsx — V7 Banco (PB-05: «al banco dare priorità a
// vendita, ritiri e scarti»). Vendita a tap dai prodotti a banco (T1), ritiri
// prenotati di oggi, rimanenze registrate e chiusura della sera (T6).
// Ogni sezione dice fonte e orario (nota vincolante 2).
// =============================================================================

import type { Metadata } from 'next';
import Link from 'next/link';
import { requireSession } from '@/modules/identity/service';
import { getTodayFinishedGoodsTheoreticalSummary } from '@/modules/reporting/service';
import { listCustomerOrders } from '@/modules/customers/service';
import { PageHeader } from '@/components/ui/PageHeader';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { QuickSale } from '@/components/banco/QuickSale';
import { sectionSource, settleSources } from '@/lib/source-status';
import { todayISODate } from '@/lib/utils';
import { dayMoment, romeHourOf } from '@/lib/work-context';

export const metadata: Metadata = { title: 'Banco' };
export const dynamic = 'force-dynamic';

export default async function BancoPage() {
  const session = await requireSession();
  const today = todayISODate();
  const now = new Date();
  const { values, reads } = await settleSources(
    { banco: getTodayFinishedGoodsTheoreticalSummary(), ritiri: listCustomerOrders() },
    { banco: 'banco di oggi', ritiri: 'ritiri prenotati' },
  );
  const goods = values.banco ?? [];
  const pickups = (values.ritiri ?? []).filter((o) => o.pickupDate === today).sort((a, b) => (a.pickupTime ?? '99').localeCompare(b.pickupTime ?? '99'));
  const canWrite = session.role !== 'viewer';
  const evening = dayMoment(romeHourOf(now)) === 'sera';
  const leftovers = goods.filter((g) => g.remainingTheoretical > 0);
  const products = goods
    .filter((g) => g.remainingTheoretical > 0)
    .map((g) => ({ recipeId: g.sellableProductId, name: g.productName, remaining: g.remainingTheoretical }));

  const closeCard = (
    <section aria-labelledby="chiusura" className="rounded-2xl border border-border bg-surface-2 p-4 space-y-2" data-testid="banco-close-card">
      <h2 id="chiusura" className="text-md font-semibold text-ink">Chiudi il banco</h2>
      <p className="text-sm text-ink-muted">
        {!reads.banco.ok
          ? 'Non so se a banco è rimasto qualcosa: il banco di oggi non si è letto. Apri la chiusura per riprovare.'
          : leftovers.length > 0
            ? `${leftovers.length} prodott${leftovers.length === 1 ? 'o' : 'i'} con rimanenza registrata: conta quello che resta e conferma una volta sola.`
            : 'Nessuna rimanenza registrata a banco.'}
      </p>
      <Link
        href="/banco/chiusura"
        className={`inline-flex min-h-[48px] items-center justify-center rounded-xl px-5 text-md font-semibold ${evening ? 'bg-primary text-primary-fg hover:bg-primary-hover' : 'border border-border text-ink hover:bg-surface-offset'}`}
      >
        Chiudi il banco
      </Link>
      <SourceStamp source={sectionSource([reads.banco])} retryHref="/banco" section="chiusura" />
    </section>
  );

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-5xl mx-auto space-y-6">
      <PageHeader title="Banco" subtitle="Vendite, ritiri prenotati e chiusura della sera." />

      {evening && closeCard}

      <section aria-labelledby="vendita" className="space-y-2">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="vendita" className="text-sm font-semibold uppercase tracking-wide text-ink-muted">Vendita rapida</h2>
          <Link href="/sales/new" className="text-xs font-semibold text-primary hover:underline">Vendita con prezzi e righe →</Link>
        </div>
        {reads.banco.ok ? (
          <QuickSale products={products} canWrite={canWrite} />
        ) : (
          <p className="rounded-2xl border border-warning-soft bg-warning-light/50 p-4 text-sm text-ink-muted">
            Non riesco a leggere i prodotti a banco: usa la{' '}
            <Link href="/sales/new" className="font-semibold text-primary hover:underline">vendita manuale</Link>.
          </p>
        )}
        <SourceStamp source={sectionSource([reads.banco])} retryHref="/banco" section="vendita-rapida" />
      </section>

      <section aria-labelledby="ritiri" className="rounded-2xl border border-border bg-surface-2 overflow-hidden">
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-divider">
          <h2 id="ritiri" className="text-md font-semibold text-ink">Ritiri di oggi</h2>
          <Link href="/inventory/ritiri" className="text-xs font-semibold text-primary hover:underline">Altri giorni →</Link>
        </div>
        {!reads.ritiri.ok ? (
          <p className="px-4 py-4 text-sm text-warning-strong">Non posso dire se ci sono ritiri: la fonte non ha risposto.</p>
        ) : pickups.length === 0 ? (
          <p className="px-4 py-4 text-sm text-ink-muted">Nessun ritiro prenotato per oggi.</p>
        ) : (
          <ul className="divide-y divide-divider">
            {pickups.map((o) => (
              <li key={o.id} className="flex items-center gap-3 px-4 py-3">
                <span className="w-12 shrink-0 font-mono text-sm text-ink tnum">{o.pickupTime ? o.pickupTime.slice(0, 5) : '—'}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-ink">{o.customerName}</p>
                  <p className="text-xs text-ink-muted">{o.piecesCount} pz · {o.itemsCount} righe</p>
                </div>
                <Link href="/customers" className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary hover:underline">
                  Consegna e vendi →
                </Link>
              </li>
            ))}
          </ul>
        )}
        <SourceStamp source={sectionSource([reads.ritiri])} retryHref="/banco" section="ritiri" className="px-4 py-2 border-t border-divider" />
      </section>

      <section aria-labelledby="rimanenze" className="rounded-2xl border border-border bg-surface-2 overflow-hidden">
        <div className="px-4 py-3 border-b border-divider">
          <h2 id="rimanenze" className="text-md font-semibold text-ink">Rimanenze registrate oggi</h2>
          <p className="text-xs text-ink-muted">Riporto di ieri + prodotto − venduto − scartato, dai movimenti.</p>
        </div>
        {reads.banco.ok && goods.length === 0 && (
          <p className="px-4 py-4 text-sm text-ink-muted">Nessun prodotto registrato a banco oggi.</p>
        )}
        {!reads.banco.ok && (
          <p className="px-4 py-4 text-sm text-warning-strong">Non posso mostrare le rimanenze: il banco di oggi non si è letto.</p>
        )}
        {goods.length > 0 && (
          <ul className="divide-y divide-divider">
            {goods.map((g) => (
              <li key={g.sellableProductId} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                <span className="min-w-0 flex-1 truncate text-ink">{g.productName}</span>
                <span className="font-mono text-xs text-ink-muted tnum whitespace-nowrap">
                  {g.openingQty !== 0 && <>{g.openingQty} riporto · </>}
                  {g.producedQty} prod · {g.soldQty} vend{g.wastedQty > 0 && <> · {g.wastedQty} scart.</>}
                </span>
                <span className={`w-12 text-right font-mono font-semibold tnum ${g.remainingTheoretical < 0 ? 'text-danger' : 'text-ink'}`}>
                  {g.remainingTheoretical}
                </span>
              </li>
            ))}
          </ul>
        )}
        <SourceStamp source={sectionSource([reads.banco])} retryHref="/banco" section="rimanenze" className="px-4 py-2 border-t border-divider" />
      </section>

      {!evening && closeCard}
    </div>
  );
}
