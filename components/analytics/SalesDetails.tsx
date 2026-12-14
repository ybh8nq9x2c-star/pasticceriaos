import { Suspense } from 'react';
import { PosStatusCard } from '@/components/sales/PosStatusCard';
import { RECEIPTS_PER_PAGE, SalesRanking, SalesSection } from '@/components/analytics/SalesSection';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { sectionSource, settleSources } from '@/lib/source-status';
import { getDemandAnalytics } from '@/modules/sales/demand';
import { getPosHealth } from '@/modules/pos/service';
import {
  getSalesDaily,
  getSalesRegime,
  getTopProducts,
  getSalesProductReport,
  listSalesForDay,
} from '@/modules/sales/analytics';
import { comparePeriods, previousPeriod, summarizePeriod } from '@/modules/sales/coverage';
import type { AnalyticsPeriod } from '@/modules/sales/period';

export async function SalesDetails({
  period,
  openDay,
  target,
  receiptsPage,
  canWrite,
  href,
}: {
  period: AnalyticsPeriod;
  openDay: string | null;
  target: string;
  receiptsPage: number;
  canWrite: boolean;
  href: string;
}) {
  const before = previousPeriod(period.from, period.to);
  const products = getSalesProductReport(period.from, period.to);
  // Se una pagina delle quantità manca, riprova solo la classifica limitata.
  const salesTop = products.then((p) => p.top, () => getTopProducts(period.from, period.to, 10));
  // Entrambe le letture partono subito. Lo stato POS e le medie storiche
  // arrivano in autonomia, senza ritardare il grafico e il dettaglio del giorno.
  const units = products.then((p) => p.units);
  const ranking = readRanking(salesTop, period, target);
  const pos = readPos();
  const { values, reads } = await settleSources(
    {
      salesDays: getSalesDaily(period.from, period.to),
      salesBefore: getSalesDaily(before.from, before.to),
      units,
      salesRegime: getSalesRegime(),
      daySales: openDay
        ? listSalesForDay(openDay, RECEIPTS_PER_PAGE, (receiptsPage - 1) * RECEIPTS_PER_PAGE)
        : Promise.resolve(null),
    },
    {
      salesDays: 'vendite per giorno',
      salesBefore: 'vendite del periodo precedente',
      units: 'unità di vendita',
      salesRegime: 'regime delle vendite',
      daySales: 'scontrini del giorno',
    },
  );
  const { salesDays } = values;
  const salesSummary = salesDays ? summarizePeriod(salesDays) : null;
  const salesComparison =
    salesSummary && values.salesBefore ? comparePeriods(salesSummary, summarizePeriod(values.salesBefore)) : null;
  const openDayRow = openDay ? (salesDays?.find((d) => d.day === openDay) ?? null) : null;
  return (
    <>
      {salesDays && salesSummary ? (
        <>
          <SalesSection
            period={period}
            ranking={
              <Suspense fallback={<p role="status">Lettura dei prodotti venduti…</p>}>
                <Ranking data={ranking} period={period} target={target} href={href} />
              </Suspense>
            }
            pos={
              <Suspense fallback={<p role="status">Verifica della cassa…</p>}>
                <Pos data={pos} href={href} />
              </Suspense>
            }
            days={salesDays}
            summary={salesSummary}
            comparison={salesComparison}
            units={values.units ?? null}
            regime={values.salesRegime ?? null}
            canWrite={canWrite}
            detail={openDayRow ? { day: openDayRow, sales: values.daySales ?? null, page: receiptsPage } : null}
          />
          <SourceStamp section="vendite" source={sectionSource(Object.values(reads))} retryHref={href} />
        </>
      ) : (
        <section
          id="vendite"
          data-testid="analytics-block-vendite"
          aria-labelledby="analytics-sales"
          className="space-y-3"
        >
          <h2 id="analytics-sales" className="text-xl font-semibold text-ink">
            Vendite
          </h2>
          <p className="text-sm text-warning-strong">
            Non posso dire quanto si è venduto: la lettura delle vendite non ha risposto. Non è uno zero.
          </p>
          <SourceStamp section="vendite" source={sectionSource([reads.salesDays])} retryHref={href} />
        </section>
      )}
    </>
  );
}

function readRanking(salesTop: ReturnType<typeof getTopProducts>, period: AnalyticsPeriod, target: string) {
  const history = salesTop.then(
    (top) => top.some((p) => p.recipeId && p.unit === 'pz')
      ? getDemandAnalytics(period.from, period.to, target)
      : null,
    () => null,
  );
  return settleSources({ salesTop, history }, { salesTop: 'prodotti venduti', history: 'medie storiche' });
}

async function Ranking({ data, period, target, href }: {
  data: ReturnType<typeof readRanking>;
  period: AnalyticsPeriod;
  target: string;
  href: string;
}) {
  const { values, reads } = await data;
  return (
    <div className="space-y-2">
      <SalesRanking period={period} target={target} top={values.salesTop ?? null} history={values.history ?? null} />
      <SourceStamp section="classifica" source={sectionSource(Object.values(reads))} retryHref={href} />
    </div>
  );
}

function readPos() {
  return settleSources({ health: getPosHealth('mipos') }, { health: 'stato della cassa' });
}

async function Pos({ data, href }: { data: ReturnType<typeof readPos>; href: string }) {
  const { values, reads } = await data;
  return (
    <div className="space-y-2">
      {values.health && <PosStatusCard health={values.health} />}
      <SourceStamp section="cassa" source={sectionSource([reads.health])} retryHref={href} />
    </div>
  );
}
