import type { Metadata } from 'next';
import Link from 'next/link';
import { AgentEntry } from '@/components/agent/AgentEntry';
import { LinkPending } from '@/components/ui/LinkPending';
import { formatDate } from '@/modules/whatsapp/language';
import { requireSession } from '@/modules/identity/service';
import { getTodayFinishedGoodsTheoreticalSummary } from '@/modules/reporting/service';
import { listCustomerOrders } from '@/modules/customers/service';
import { getSalesDaily, getSalesRegime } from '@/modules/sales/analytics';
import { COVERAGE_LABEL, coverageDetail, isUnknown } from '@/modules/sales/coverage';
import { romeToday } from '@/modules/sales/period';
import { formatCurrency } from '@/lib/utils';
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
    { banco: getTodayFinishedGoodsTheoreticalSummary(), ritiri: listCustomerOrders(), regime: getSalesRegime(), cassa: getSalesDaily(romeToday(), romeToday()) },
    { banco: 'registro del banco di oggi', ritiri: 'ritiri prenotati', regime: 'regime delle vendite', cassa: 'scontrini di oggi' },
  );
  // Regime POS (ADR 015): al Banco non c'è una seconda cassa. Se il regime non si legge, il
  // comando di vendita non viene offerto: meglio un gesto in meno che una vendita doppia.
  const manualSales = values.regime?.regime === 'manual';
  const cassa = values.cassa?.[0] ?? null;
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
      <h1 className="text-3xl font-bold">Banco</h1>

      {manualSales ? (
      <section aria-labelledby="vendita" className="space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5">
        <h2 id="vendita" className="text-2xl font-bold">Vendita rapida</h2>
        <SourceStamp source={counterSource} section="vendita-rapida" retryHref={canWrite ? undefined : '/banco'} />
        {reads.banco.ok && <QuickSale products={products} canWrite={canWrite} compact />}
        {canWrite && (
          <Link href="/sales/new" className="inline-flex min-h-[44px] items-center font-semibold text-primary link">
            Vendita manuale
          </Link>
        )}
      </section>
      ) : (
      <section aria-labelledby="vendita" data-testid="banco-pos-sales" className="space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5">
        <h2 id="vendita" className="text-2xl font-bold">Vendite dalla cassa</h2>
        {!reads.regime.ok ? (
          <p className="text-warning-strong">Non riesco a leggere il regime delle vendite: per non rischiare una vendita doppia, qui non si registra nulla.</p>
        ) : !cassa ? (
          <p className="text-warning-strong">Non riesco a leggere gli scontrini di oggi. Non è uno zero.</p>
        ) : isUnknown(cassa) ? (
          <p>{COVERAGE_LABEL[cassa.coverage]}: {coverageDetail(cassa)}</p>
        ) : (
          <p>
            <span className="font-mono text-3xl font-semibold tnum">{cassa.receipts}</span>{' '}
            {cassa.receipts === 1 ? 'scontrino' : 'scontrini'} oggi · <span className="font-mono font-semibold tnum">€{formatCurrency(cassa.netAmount)}</span> al netto degli annulli
            <span className="block text-sm text-ink-muted">{COVERAGE_LABEL[cassa.coverage]}: {coverageDetail(cassa)}</span>
          </p>
        )}
        <p className="text-sm text-ink-muted">Ogni vendita nasce dallo scontrino battuto in cassa: qui non se ne inserisce una seconda.</p>
        <SourceStamp source={sectionSource([reads.regime, reads.cassa])} section="vendite-cassa" retryHref="/banco" />
        <Link href={`/analytics?periodo=7g&giorno=${romeToday()}#giorno`} className="inline-flex min-h-[44px] items-center font-semibold text-primary link">
          Apri gli scontrini di oggi
        </Link>
      </section>
      )}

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
        {/* «Prossimi ritiri»: la stessa risposta della chat (coperti, mancanti, pronti) subito all'apertura. Il Banco
            ha un tetto di sei gesti (F0b): l'ingresso prende il posto del collegamento, che resta nel pannello. */}
        {reads.ritiri.ok && (
          <AgentEntry label="Prossimi ritiri" autoAsk day={formatDate(romeToday(), romeToday())} subject="Banco · ritiri dei clienti"
            questions={[{ label: 'Prossimi ritiri', ask: { question: 'ritiri.oggi' } }]}
            links={[pickups.length ? { label: 'Apri i ritiri', href: '/customers' } : { label: 'Vedi altri giorni', href: '/inventory/ritiri' }]} />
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
        <Link href="/banco/chiusura" className="relative inline-flex min-h-[44px] items-center rounded-lg bg-primary px-4 py-2 font-semibold text-primary-fg hover:bg-primary-hover">
          {canWrite ? 'Chiudi il banco' : 'Apri il conteggio'}
          <LinkPending />
        </Link>
      </section>
    </div>
  );
}
