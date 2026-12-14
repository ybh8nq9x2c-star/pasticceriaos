import { RECEIPTS_PER_PAGE, SalesSection } from '@/components/analytics/SalesSection';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { sectionSource, settleSources } from '@/lib/source-status';
import { getDemandAnalytics } from '@/modules/sales/demand';
import { getPosHealth } from '@/modules/pos/service';
import {
  getSalesDaily,
  getSalesRegime,
  getTopProducts,
  getUnitsSold,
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
  const { values, reads } = await settleSources(
    {
      salesDays: getSalesDaily(period.from, period.to),
      salesBefore: getSalesDaily(before.from, before.to),
      units: getUnitsSold(period.from, period.to),
      history: getDemandAnalytics(period.from, period.to, target),
      salesTop: getTopProducts(period.from, period.to, 10),
      salesRegime: getSalesRegime(),
      posHealth: getPosHealth('mipos'),
      daySales: openDay
        ? listSalesForDay(openDay, RECEIPTS_PER_PAGE, (receiptsPage - 1) * RECEIPTS_PER_PAGE)
        : Promise.resolve(null),
    },
    {
      salesDays: 'vendite per giorno',
      salesBefore: 'vendite del periodo precedente',
      units: 'unità di vendita',
      history: 'medie storiche',
      salesTop: 'prodotti venduti',
      salesRegime: 'regime delle vendite',
      posHealth: 'stato della cassa',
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
            history={values.history ?? null}
            target={target}
            days={salesDays}
            summary={salesSummary}
            comparison={salesComparison}
            units={values.units ?? null}
            top={values.salesTop ?? null}
            regime={values.salesRegime ?? null}
            health={values.posHealth ?? null}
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
