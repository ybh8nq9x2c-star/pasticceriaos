import Link from 'next/link';
import { redirect } from 'next/navigation';
import { PageHeader } from '@/components/ui/PageHeader';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { DetailDisclosure } from '@/components/ui/DetailDisclosure';
import { BillCalculator, MonthlyCosts } from '@/components/settings/MonthlyCosts';
import { requireSession, getFiscalProfile } from '@/modules/identity/service';
import { monthKey, categories, labels } from '@/modules/expenses/model';
import { getExpenseHistory } from '@/modules/expenses/service';
import { sectionSource, settleSources } from '@/lib/source-status';
import { businessToday, addDays } from '@/lib/business-calendar';
import { formatCurrency } from '@/lib/utils';

export const metadata = { title: 'Costi mensili' };
export default async function CostsPage({ searchParams }: { searchParams: Promise<{ mese?: string }> }) {
  if ((await requireSession()).role !== 'owner') redirect('/settings');
  const month = monthKey.safeParse((await searchParams).mese).data ?? businessToday().slice(0, 7);
  const { values, reads } = await settleSources(
    {
      history: getExpenseHistory(month),
      fiscal: getFiscalProfile(),
    },
    { history: 'registro dei costi', fiscal: 'regime IVA' },
  );
  const first = month + '-01';
  const last = addDays(addDays(first, 32).slice(0, 7) + '-01', -1);
  const href = '/settings/costi?mese=' + month;
  return (
    <div className="f0b-page mx-auto max-w-3xl space-y-4 p-4 sm:p-6 lg:p-8">
      <Link
        href={'/analytics?vista=conti&dal=' + first + '&al=' + (last > businessToday() ? businessToday() : last)}
        className="inline-flex min-h-11 items-center font-semibold link"
      >
        ← Conti
      </Link>
      <PageHeader
        title="Costi mensili"
        subtitle="Importi di competenza della pasticceria, ripartiti per giorno di calendario."
      />
      <form className="flex flex-wrap items-end gap-3">
        <label className="min-w-0 text-sm font-semibold">
          Mese
          <input
            type="month"
            required
            name="mese"
            defaultValue={month}
            className="mt-1 block min-h-11 max-w-full rounded-lg border border-border bg-surface-2 px-3 text-base"
          />
        </label>
        <button className="min-h-11 rounded-lg border border-border bg-surface-2 px-4 font-semibold">
          Apri mese
        </button>
      </form>
      <BillCalculator />
      <SourceStamp source={sectionSource(Object.values(reads))} section="costi" retryHref={href} />
      {values.history && (
        <>
          <h2 className="text-xl font-semibold capitalize">
            {new Date(first + 'T12:00Z').toLocaleDateString('it-IT', { month: 'long', year: 'numeric' })}
          </h2>
          <MonthlyCosts
            key={month}
            month={month}
            initial={values.history[0]}
            regime={values.fiscal?.vatRegime ?? null}
          />
          {values.history.length > 0 && (
            <DetailDisclosure label="Ultime 12 versioni">
              {values.history.map((row) => (
                <details key={row.revision}>
                  <summary className="min-h-11 py-2 font-semibold">
                    Versione {row.revision} ·{' '}
                    {new Date(row.created_at).toLocaleString('it-IT', { timeZone: 'Europe/Rome' })} ·{' '}
                    {row.estimated ? 'Stima' : 'Consuntivo'} · {row.regime ?? 'Regime da verificare'}
                  </summary>
                  <dl>
                    {categories.map((k) => (
                      <div key={k} className="flex flex-wrap justify-between gap-2 py-1 text-sm">
                        <dt>{labels[k]}</dt>
                        <dd>{row.amounts[k] == null ? '—' : formatCurrency(row.amounts[k] / 100) + ' €'}</dd>
                      </div>
                    ))}
                  </dl>
                </details>
              ))}
            </DetailDisclosure>
          )}
        </>
      )}
    </div>
  );
}
