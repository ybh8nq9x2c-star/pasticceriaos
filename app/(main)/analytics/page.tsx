import type { Metadata } from 'next';
import Link from 'next/link';
import { RECEIPTS_PER_PAGE, SalesSection } from '@/components/analytics/SalesSection';
import { VatMonthlyChart } from '@/components/analytics/VatMonthlyChart';
import { DetailDisclosure } from '@/components/ui/DetailDisclosure';
import { PageHeader } from '@/components/ui/PageHeader';
import { formatQuantity } from '@/components/ui/QuantityFact';
import { formatQuantityFull } from '@/lib/units';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { formatUnitPrice } from '@/lib/price-format';
import { sectionSource, settleSources, type SourceRead } from '@/lib/source-status';
import { formatCurrency, UNIT_SHORT } from '@/lib/utils';
import { getVatMonthly } from '@/modules/fiscal/service';
import { requireSession } from '@/modules/identity/service';
import { DISPATCH_COPY } from '@/modules/ordering/status-display';
import { getPosHealth } from '@/modules/pos/service';
import { EXCLUDED_COSTS_NOTE, MARGIN_LABEL, costSummaryLabel } from '@/modules/reporting/cost-status';
import {
  getIngredientPurchaseStats,
  getMonthlySpend,
  getRecentOpenOrders,
  getOrdersOverview,
  getStockOverview,
  getRecipeCosts,
} from '@/modules/reporting/service';
import type { OpenOrder } from '@/modules/reporting/types';
import { getSalesDaily, getSalesRegime, getTopProducts, listSalesForDay } from '@/modules/sales/analytics';
import { comparePeriods, previousPeriod, summarizePeriod } from '@/modules/sales/coverage';
import { resolveDay, resolvePeriod, romeToday } from '@/modules/sales/period';

export const metadata: Metadata = { title: 'Analisi' };

const linkClass = 'inline-flex min-h-[44px] max-w-full items-center break-words text-sm font-semibold text-primary link';
// grid-cols-[minmax(0,1fr)]: sotto md una colonna larga quanto la riga (la traccia implicita `auto` si allarga sulla
// parola più lunga e col testo grande esce dal riquadro); le parole senza spazi vanno a capo invece di uscire.
const rowClass = 'grid min-h-[44px] min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5 break-words [overflow-wrap:anywhere] rounded-md py-3 hover:bg-surface-offset md:gap-x-4';
const stockLabels = { out_of_stock: 'Esauriti', critical: 'Critici', low: 'Bassi', ok: 'In norma' };
const orderLabels: Record<string, string> = { draft: 'Bozza', sent: 'Inviato', confirmed: 'Confermato', partial: 'Parziale' };

function monthLabel(iso: string) {
  return new Date(`${iso}T00:00:00`).toLocaleDateString('it-IT', { month: 'long', year: 'numeric' });
}

function orderLabel(order: OpenOrder) {
  if (order.status !== 'sent') return orderLabels[order.status] ?? 'Stato da controllare';
  const outcome = order.dispatchOutcome;
  return DISPATCH_COPY[outcome === 'delivered' || outcome === 'pending' || outcome === 'failed' ? outcome : 'manual'].label;
}

function AnalyticsSource({ section, reads }: { section: string; reads: SourceRead[] }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-3">
      <p className="text-xs text-ink-muted">{reads.length === 1 ? 'Fonte' : 'Fonti'} · {reads.map(({ label }) => label).join(' · ')}</p>
      <SourceStamp source={sectionSource(reads)} section={section} retryHref="/analytics" />
    </div>
  );
}

function OverviewNumber({ label, value, unit, note }: { label: string; value: string | null; unit?: string; note?: string }) {
  return (
    <div data-testid="analytics-metric" className="min-w-0 space-y-1">
      <dt className="break-words text-xs font-semibold text-ink-muted">{label}</dt>
      <dd className="text-ink">
        <span data-testid="analytics-metric-value" className="break-all font-mono text-3xl font-semibold tnum">{value ?? '—'}</span>
        {unit && value !== null && <span className="ml-1 text-xs">{unit}</span>}
      </dd>
      {note && <dd className="break-words text-xs text-ink-muted">{note}</dd>}
    </div>
  );
}

function Distribution({ items }: { items: { label: string; count: number }[] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
      {items.map(({ label, count }) => (
        <div key={label} className="flex flex-wrap items-baseline gap-x-2">
          <dt className="text-xs text-ink-muted">{label}</dt>
          <dd className="font-mono text-sm font-semibold text-ink tnum">{formatQuantity(count)}</dd>
        </div>
      ))}
    </dl>
  );
}

export default async function AnalyticsPage(props: {
  searchParams: Promise<{ periodo?: string; dal?: string; al?: string; giorno?: string; pagina?: string }>;
}) {
  const params = await props.searchParams;
  const session = await requireSession();
  // Vendite: periodo, giorno e pagina vivono nell'indirizzo. I totali vengono dagli aggregati
  // dell'intero periodo (sales_daily); la lista degli scontrini è una lettura a parte, paginata.
  const today = romeToday();
  const period = resolvePeriod(params, today);
  const openDay = resolveDay(params.giorno, period);
  const receiptsPage = Math.min(Math.max(Number.parseInt(params.pagina ?? '1', 10) || 1, 1), 1000);
  const before = previousPeriod(period.from, period.to);

  const stockOverview = getStockOverview().then((o) => ({ ...o.stock, topValue: o.topValue }));
  const ordersOverview = Promise.all([getOrdersOverview(), getRecentOpenOrders(5)]).then(([o, recent]) => ({ ...o.orders, recent }));
  const { values, reads } = await settleSources({
    salesDays: getSalesDaily(period.from, period.to),
    salesBefore: getSalesDaily(before.from, before.to),
    salesTop: getTopProducts(period.from, period.to, 10),
    salesRegime: getSalesRegime(),
    posHealth: getPosHealth('mipos'),
    daySales: openDay ? listSalesForDay(openDay, RECEIPTS_PER_PAGE, (receiptsPage - 1) * RECEIPTS_PER_PAGE) : Promise.resolve(null),
    // Scorte e ordini: aggregati sull'intero insieme nel DB (097: due funzioni, fonti indipendenti)
    // e, per gli ordini, i 5 più recenti. Prima: righe scaricate e contate qui, troncate a 1000 da PostgREST.
    stock: stockOverview,
    orders: ordersOverview,
    monthlySpend: getMonthlySpend(6),
    ingredientStats: getIngredientPurchaseStats(10),
    recipes: getRecipeCosts(),
    vat: getVatMonthly({ count: 6 }),
  }, {
    salesDays: 'vendite per giorno',
    salesBefore: 'vendite del periodo precedente',
    salesTop: 'prodotti venduti',
    salesRegime: 'regime delle vendite',
    posHealth: 'stato della cassa',
    daySales: 'scontrini del giorno',
    stock: 'scorte e prezzi in anagrafica',
    orders: 'ordini aperti',
    monthlySpend: 'spesa da ordini ricevuti',
    ingredientStats: 'spesa per ingrediente da ordini ricevuti',
    recipes: 'costi delle ricette',
    vat: 'IVA di vendite e fatture d’acquisto',
  });

  const { stock, orders, monthlySpend, ingredientStats, salesDays } = values;
  const salesSummary = salesDays ? summarizePeriod(salesDays) : null;
  const salesComparison = salesSummary && values.salesBefore ? comparePeriods(salesSummary, summarizePeriod(values.salesBefore)) : null;
  const openDayRow = openDay ? salesDays?.find((d) => d.day === openDay) ?? null : null;
  const recipes = values.recipes?.filter((recipe) => recipe.isActive);
  // Stesse regole di prima, sugli aggregati: valore nullo se nessuna riga ha prezzo; importi noti
  // distinti da quelli mancanti; «da riordinare» = stato «da fare» di stockRowState.
  const unpricedStock = stock?.unpriced ?? 0;
  const stockValue = stock && (stock.total === 0 || unpricedStock < stock.total) ? stock.valueKnown : null;
  const toOrder = stock?.toOrder ?? 0;
  const totalOrders = orders?.totalKnown;
  const ordersWithoutTotal = orders?.withoutTotal ?? 0;
  const latestMonth = monthlySpend?.at(-1);
  const maxSpend = Math.max(0, ...(monthlySpend ?? []).map((month) => month.totalSpend));
  const hasReceived = monthlySpend?.some((month) => month.ordersReceived > 0);
  const positiveStockValue = stock?.valuePositive ?? 0;
  const topValue = stock?.topValue.map((item) => ({ item, value: item.stockValue }));
  const allEmpty = stock?.total === 0 && orders?.count === 0 && hasReceived === false
    && ingredientStats?.length === 0 && recipes?.length === 0;

  return (
    <div className="f0b-page mx-auto max-w-5xl space-y-6 p-4 sm:p-6 lg:p-8">
      <PageHeader title="Analisi" className="mb-0" />

      {salesDays && salesSummary ? (
        <>
          <SalesSection period={period} today={today} days={salesDays} summary={salesSummary} comparison={salesComparison}
            top={values.salesTop ?? null} regime={values.salesRegime ?? null} health={values.posHealth ?? null}
            canWrite={session.role !== 'viewer'}
            detail={openDayRow ? { day: openDayRow, sales: values.daySales ?? null, page: receiptsPage } : null} />
          <AnalyticsSource section="vendite" reads={[reads.salesDays, reads.salesTop, reads.salesRegime]} />
        </>
      ) : (
        <section id="vendite" data-testid="analytics-block-vendite" aria-labelledby="analytics-sales" className="space-y-3">
          <h2 id="analytics-sales" className="text-xl font-semibold text-ink">Vendite</h2>
          <p className="text-sm text-warning-strong">Non posso dire quanto si è venduto: la lettura delle vendite non ha risposto. Non è uno zero.</p>
          <AnalyticsSource section="vendite" reads={[reads.salesDays]} />
        </section>
      )}

      <section data-testid="analytics-block-come-va" aria-labelledby="analytics-summary" className="space-y-3">
        <h2 id="analytics-summary" className="text-xl font-semibold text-ink">Come va</h2>
        <dl className="grid grid-cols-1 gap-4 rounded-xl border border-border bg-surface-2 p-4 sm:grid-cols-3">
          <OverviewNumber label="Valore magazzino" value={stockValue === null ? null : formatCurrency(stockValue)} unit="€"
            note={!stock ? 'Dato non disponibile' : stockValue === null ? 'Nessun prezzo per valorizzare le scorte'
              : unpricedStock > 0 ? `Valore parziale · ${unpricedStock} senza prezzo` : 'Ai prezzi correnti'} />
          <OverviewNumber label="Ordini in corso" value={orders ? formatQuantity(orders.count) : null}
            note={totalOrders === undefined ? 'Dato non disponibile'
              : orders?.count && ordersWithoutTotal === orders.count ? 'Importi non disponibili'
              : `€${formatCurrency(totalOrders)} ${ordersWithoutTotal > 0 ? 'di importi noti' : 'totali'}`} />
          <OverviewNumber label="Spesa dell’ultimo mese" value={latestMonth && latestMonth.ordersReceived > 0 ? formatCurrency(latestMonth.totalSpend) : null}
            unit="€" note={!monthlySpend ? 'Dato non disponibile' : latestMonth && latestMonth.ordersReceived > 0
              ? monthLabel(latestMonth.month) : 'Nessun ordine ricevuto'} />
        </dl>
        {stock && (
          <p className="text-sm text-ink-muted">
            {formatQuantity(stock.total)} ingredienti
            {toOrder > 0 && (<> · {formatQuantity(toOrder)} scorte da riordinare{' · '}<Link href="/inventory" className={linkClass}>Vai al magazzino</Link></>)}
          </p>
        )}
        {allEmpty && <p className="text-sm text-ink-muted">Non ci sono ancora scorte, ordini o ricette da analizzare.</p>}
        <AnalyticsSource section="come-va" reads={[reads.stock, reads.orders, reads.monthlySpend]} />
      </section>

      <section data-testid="analytics-block-tendenze" aria-labelledby="analytics-trends" className="space-y-4">
        <h2 id="analytics-trends" className="text-xl font-semibold text-ink">Tendenze</h2>
        <AnalyticsSource section="tendenze" reads={[reads.monthlySpend, reads.vat, reads.stock, reads.orders]} />
        <div className="space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5">
          <h3 className="text-base font-semibold text-ink">Spesa mensile</h3>
          <p className="text-xs text-ink-muted">Valore degli ordini ricevuti ai prezzi d’ordine, ultimi sei mesi.</p>
          {!monthlySpend ? <p className="text-sm text-warning-strong">Non posso dire quanto spendi.</p> : !hasReceived ? (
            <p className="text-sm text-ink-muted">Nessun ordine ricevuto finora.</p>
          ) : (
            <ul data-testid="analytics-monthly-spend" className="space-y-3">
              {monthlySpend.map((month) => (
                <li key={month.month} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1 sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)_minmax(0,8rem)_minmax(0,7rem)]">
                  <span className="min-w-0 break-words text-xs text-ink-muted">{monthLabel(month.month)}</span>
                  <span className="text-right font-mono text-sm font-semibold text-ink tnum sm:col-start-3">
                    €{formatCurrency(month.totalSpend)}
                  </span>
                  <span className="text-xs text-ink-muted sm:col-start-4">
                    {month.ordersReceived} {month.ordersReceived === 1 ? 'ordine' : 'ordini'}
                  </span>
                  <div aria-hidden="true" className="col-span-2 h-2 self-center rounded-full bg-surface-offset sm:col-span-1 sm:col-start-2 sm:row-start-1">
                    <div className="h-full rounded-full bg-primary" style={{ width: `${maxSpend > 0 ? 100 * month.totalSpend / maxSpend : 0}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          )}
          {monthlySpend && <Link href="/orders" className={linkClass}>Vai agli ordini</Link>}
        </div>

        <div className="space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5" data-testid="analytics-vat-card">
          <h3 className="text-base font-semibold text-ink">IVA mese per mese</h3>
          {!values.vat ? <p className="text-sm text-warning-strong">Non posso dire l’IVA dei mesi.</p>
            : <VatMonthlyChart months={values.vat.months} regime={values.vat.regime} />}
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <div data-testid="analytics-stock-distribution" className="space-y-2 rounded-xl border border-border bg-surface-2 p-4">
            <h3 className="text-base font-semibold text-ink">Distribuzione scorte</h3>
            {!stock ? <p className="text-sm text-warning-strong">Non posso dire come sono distribuite le scorte.</p>
              : stock.total === 0 ? <p className="text-sm text-ink-muted">Nessun ingrediente tracciato.</p>
              : <>
                <Distribution items={Object.entries(stockLabels).map(([status, label]) => ({
                  label, count: stock.byStatus[status as keyof typeof stock.byStatus],
                }))} />
                <Link href="/inventory" className={linkClass}>Vai al magazzino</Link>
              </>}
          </div>
          <div data-testid="analytics-order-distribution" className="space-y-2 rounded-xl border border-border bg-surface-2 p-4">
            <h3 className="text-base font-semibold text-ink">Distribuzione ordini aperti</h3>
            {!orders ? <p className="text-sm text-warning-strong">Non posso dire come sono distribuiti gli ordini.</p>
              : orders.count === 0 ? <p className="text-sm text-ink-muted">Nessun ordine aperto.</p>
              : <>
                <Distribution items={Object.entries(orderLabels).map(([status, label]) => ({
                  label, count: orders.byStatus[status as keyof typeof orders.byStatus] ?? 0,
                })).filter(({ label, count }) => label !== orderLabels.partial || count > 0)} />
                <Link href="/orders" className={linkClass}>Vedi gli ordini aperti</Link>
              </>}
          </div>
        </div>
      </section>

      <DetailDisclosure label="Dettaglio" testId="analytics-block-dettaglio">
        <DetailDisclosure label="Food cost per ricetta" testId="analytics-recipe-detail">
          <AnalyticsSource section="costi-ricette" reads={[reads.recipes]} />
          <p className="text-xs text-ink-muted">
            € per porzione ai prezzi correnti in anagrafica. Il {MARGIN_LABEL} usa il prezzo di vendita
            ({EXCLUDED_COSTS_NOTE}).
          </p>
          {!recipes ? <p className="text-sm text-warning-strong">Non posso dire quanto costano le ricette.</p>
            : recipes.length === 0 ? (
              <>
                <p className="text-sm text-ink-muted">Nessuna ricetta attiva.</p>
                <Link href="/recipes/new" className={linkClass}>Crea la prima ricetta</Link>
              </>
            ) : (
              <>
                <ul className="divide-y divide-divider">
                  {recipes.slice(0, 6).map((recipe) => (
                    <li key={recipe.recipeId}>
                      <Link href={`/recipes/${recipe.recipeId}`}
                        className={`${rowClass} text-ink md:grid-cols-[minmax(0,1fr)_minmax(0,13rem)]`}>
                        <span className="font-semibold text-primary">{recipe.name}</span>
                        <span>
                          {recipe.costPerPortion !== null ? (
                            <span className="font-mono text-sm font-semibold tnum">€{formatCurrency(recipe.costPerPortion)}/porz.</span>
                          ) : <span className="text-xs text-warning-strong">{costSummaryLabel(recipe)}</span>}
                          {recipe.marginPct !== null && (
                            <span className={`block text-xs ${recipe.marginPct >= 60 ? 'text-success-strong'
                              : recipe.marginPct >= 30 ? 'text-primary' : 'text-danger-hover'}`}>
                              margine stimato {formatQuantity(recipe.marginPct)}%
                            </span>
                          )}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
                <Link href="/recipes" className={linkClass}>
                  {recipes.length > 6 ? `+${recipes.length - 6} altre · tutte le ricette` : 'Tutte le ricette'}
                </Link>
              </>
            )}
        </DetailDisclosure>

        <DetailDisclosure label="Ingredienti che pesano" testId="analytics-ingredient-detail">
          <section className="space-y-2" aria-labelledby="analytics-spend">
            <h3 id="analytics-spend" className="text-base font-semibold text-ink">Top ingredienti per spesa</h3>
            <AnalyticsSource section="spesa-ingredienti" reads={[reads.ingredientStats]} />
            <p className="text-xs text-ink-muted" data-testid="analytics-spend-basis">
              Tutti gli ordini ricevuti, senza limite di data. Spesa e prezzi provengono dalle righe d’ordine,
              non dalle fatture. Nella scheda ingrediente trovi il prezzo usato nei costi e la sua origine.
            </p>
            {!ingredientStats ? <p className="text-sm text-warning-strong">Non posso dire quanto spendi per ingrediente.</p>
              : ingredientStats.length === 0 ? <p className="text-sm text-ink-muted">Nessuna spesa per ingrediente registrata.</p>
              : (
                <ul className="divide-y divide-divider">
                  {ingredientStats.map((item) => (
                    <li key={item.ingredientProductId}>
                      <Link href={`/ingredients/${item.ingredientProductId}#prezzo`}
                        className={`${rowClass} md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.2fr)]`}>
                        <span className="font-semibold text-primary">{item.ingredientName}</span>
                        <span className="text-xs text-ink-muted">
                          <strong className="block font-mono text-sm text-ink tnum">€{formatCurrency(item.totalSpend)}</strong>
                          {item.totalQuantity === null ? 'Quantità non confrontabile'
                            : `Acquistati ${formatQuantityFull(item.totalQuantity)} ${UNIT_SHORT[item.unit]}`}
                        </span>
                        <span className="text-xs text-ink-muted">
                          {item.lastPrice === null ? 'Ultimo prezzo non disponibile' : `Ultimo prezzo ${formatUnitPrice(item.lastPrice, item.unit)}`}
                          <span className="block">
                            {item.priceChangePct === null ? 'Variazione non disponibile' : item.priceChangePct === 0 ? 'Prezzo stabile' : (
                              <>Variazione <strong className={item.priceChangePct > 0 ? 'text-danger-hover' : 'text-success-strong'}>
                                {item.priceChangePct > 0 ? '+' : '−'}{formatQuantity(Math.abs(item.priceChangePct))}%
                              </strong></>
                            )}
                          </span>
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
          </section>
          <section className="space-y-2 border-t border-divider pt-4" aria-labelledby="analytics-value">
            <h3 id="analytics-value" className="text-base font-semibold text-ink">Top ingredienti per valore in scorta</h3>
            <AnalyticsSource section="valore-ingredienti" reads={[reads.stock]} />
            <p className="text-xs text-ink-muted">Saldo registrato × prezzo corrente in anagrafica.</p>
            {!topValue ? <p className="text-sm text-warning-strong">Non posso dire quanto valgono gli ingredienti.</p>
              : topValue.length === 0 ? <p className="text-sm text-ink-muted">Nessun ingrediente con valore di scorta positivo.</p>
              : (
                <ul className="divide-y divide-divider">
                  {topValue.map(({ item, value }) => (
                    <li key={item.ingredientProductId}>
                      <Link href={`/ingredients/${item.ingredientProductId}#prezzo`}
                        className={`${rowClass} md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.2fr)]`}>
                        <span>
                          <strong className="block text-primary">{item.ingredientName}</strong>
                          {item.supplierName && <span className="text-xs text-ink-muted">{item.supplierName}</span>}
                        </span>
                        <span className="text-xs text-ink-muted">Scorta {formatQuantityFull(item.currentQuantity)} {UNIT_SHORT[item.unit]}</span>
                        <span className="text-xs text-ink-muted">
                          <strong className="block font-mono text-sm text-ink tnum">€{formatCurrency(value)}</strong>
                          {Math.round(100 * value / positiveStockValue)}% del valore delle scorte positive
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
          </section>
        </DetailDisclosure>

        <DetailDisclosure label="Ordini aperti recenti" testId="analytics-orders-detail">
          <AnalyticsSource section="ordini-recenti" reads={[reads.orders]} />
          {!orders ? <p className="text-sm text-warning-strong">Non posso elencare gli ordini aperti.</p>
            : orders.count === 0 ? <p className="text-sm text-ink-muted">Nessun ordine aperto.</p>
            : (
              <>
                <ul className="divide-y divide-divider">
                  {orders.recent.map((order) => (
                    <li key={order.orderId}>
                      <Link href={`/orders/${order.orderId}`}
                        className={`${rowClass} md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.2fr)]`}>
                        <span className="font-semibold text-primary">{order.supplierName}</span>
                        <span className="text-xs text-ink-muted">
                          {new Date(`${order.orderDate}T00:00:00`).toLocaleDateString('it-IT')}
                          <span className="block font-semibold text-ink">{orderLabel(order)}</span>
                        </span>
                        <span className="text-xs text-ink-muted">
                          {order.lineItemsCount} {order.lineItemsCount === 1 ? 'riga' : 'righe'}
                          <span className="block font-mono text-sm text-ink tnum">
                            {order.totalAmount !== null ? `€${formatCurrency(order.totalAmount)}` : 'Importo non disponibile'}
                          </span>
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
                <Link href="/orders" className={linkClass}>Vedi tutti gli ordini</Link>
              </>
            )}
        </DetailDisclosure>
      </DetailDisclosure>
    </div>
  );
}
