import type { Metadata } from 'next';
import { Suspense } from 'react';
import Link from 'next/link';
import { z } from 'zod';
import { Accounts } from '@/components/analytics/Accounts';
import { BusinessDetails } from '@/components/analytics/BusinessDetails';
import { Demand } from '@/components/analytics/Demand';
import { Panel, card, heading } from '@/components/analytics/Panel';
import { LegacySales, PeriodPicker } from '@/components/analytics/PeriodPicker';
import { SalesDetails } from '@/components/analytics/SalesDetails';
import { StockPanel } from '@/components/analytics/StockPanel';
import { LinkPending } from '@/components/ui/LinkPending';
import { PageHeader } from '@/components/ui/PageHeader';
import { addDays, businessToday } from '@/lib/business-calendar';
import { settleSources } from '@/lib/source-status';
import { requireSession } from '@/modules/identity/service';
import { getStockAnalytics } from '@/modules/inventory/analytics';
import { periodQuery, resolveDay, resolvePeriod } from '@/modules/sales/period';

export const metadata: Metadata = { title: 'Analisi' };
const tabs = { sintesi: 'Sintesi', conti: 'Conti', magazzino: 'Magazzino', produzione: 'Produzione' };
type View = keyof typeof tabs;
const page = (v: string | undefined) => Math.min(1000, Math.max(1, Number.parseInt(v ?? '', 10) || 1));
const wait = (title: string) => (
  <div role="status" className={card}>
    {title} · Lettura in corso…
  </div>
);

async function Stock({ href, detail }: { href: string; detail: boolean }) {
  const { values, reads } = await settleSources(
    { stock: getStockAnalytics(detail ? 'detail' : 'summary') },
    { stock: 'Giacenze, lotti e piani' },
  );
  const data = values.stock;
  return (
    <Panel section="scadenze" read={reads.stock} href={href}>
      {data ? (
        <StockPanel detail={detail} href={href} stock={data} />
      ) : (
        <h2 className={heading}>Scadenze</h2>
      )}
    </Panel>
  );
}

export default async function AnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [params, session] = await Promise.all([searchParams, requireSession()]);
  const one = (key: string) => (typeof params[key] === 'string' ? params[key] : undefined);
  const today = businessToday();
  const period = resolvePeriod({ periodo: one('periodo'), dal: one('dal'), al: one('al') }, today);
  const openDay = resolveDay(one('giorno'), period);
  const selected = z.enum(['sintesi', 'conti', 'magazzino', 'produzione']).safeParse(one('vista')).data;
  const view: View = openDay ? 'conti' : (selected ?? (one('periodo') || one('dal') ? 'conti' : 'sintesi'));
  const targetDay = z.string().date().safeParse(one('produci')).data;
  const target =
    targetDay && targetDay >= today && targetDay <= addDays(today, 31) ? targetDay : addDays(today, 1);
  function url(next: View) {
    const query = new URLSearchParams(periodQuery(period));
    query.set('vista', next);
    if (target !== addDays(today, 1)) query.set('produci', target);
    return '/analytics?' + query.toString();
  }
  const owner = session.role === 'owner';
  const canWrite = session.role !== 'viewer';
  const summary = view === 'sintesi';
  const id = url(view);
  return (
    <div className="f0b-page mx-auto max-w-6xl space-y-3 px-4 pb-6 pt-2 sm:p-6 lg:p-8">
      <PageHeader title="Analisi" className="max-sm:sr-only !mb-0 !pb-0" />
      {view !== 'conti' && <LegacySales href={url('conti')} />}
      <nav
        aria-label="Sezioni analisi"
        className="flex flex-wrap justify-between gap-x-2 border-b border-divider sm:justify-start sm:gap-x-6"
      >
        {(Object.keys(tabs) as View[]).map((k) => (
          <Link
            key={k}
            href={url(k)}
            aria-current={k === view ? 'page' : undefined}
            className={
              'relative inline-flex min-h-11 items-center border-b-[3px] text-[0.875rem] font-semibold sm:text-[1rem] [overflow-wrap:anywhere] ' +
              (k === view
                ? 'border-[color:var(--color-brand-mark)] text-ink'
                : 'border-transparent text-ink-muted hover:text-ink')
            }
          >
            {tabs[k]}
            <LinkPending />
          </Link>
        ))}
      </nav>
      {view !== 'magazzino' && <PeriodPicker key={id} period={period} today={today} target={target} view={view} />}
      <div
        className={
          summary ? 'grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-[1.08fr_1fr]' : 'min-w-0 space-y-5'
        }
      >
        {(summary || (view === 'conti' && owner)) && (
          <Suspense key={'accounts' + id} fallback={wait('Conti')}>
            <Accounts period={period} href={url('conti')} detail={!summary} owner={owner} />
          </Suspense>
        )}
        {view !== 'conti' && (
          <div className="min-w-0 space-y-4">
            {(summary || view === 'magazzino') && (
              <Suspense key={view} fallback={wait('Scadenze')}>
                <Stock href={url('magazzino')} detail={!summary} />
              </Suspense>
            )}
            {(summary || view === 'produzione') && (
              <Suspense key={'demand' + id} fallback={wait('Produzione')}>
                <Demand
                  href={url('produzione')}
                  target={target}
                  today={today}
                  period={period}
                  detail={!summary}
                  canWrite={canWrite}
                  search={one('cerca')?.trim().slice(0, 100) ?? ''}
                  page={page(one('riga'))}
                  order={one('ordine')}
                />
              </Suspense>
            )}
          </div>
        )}
        {view === 'conti' && (
          <>
            <Suspense key={'sales' + id} fallback={wait('Vendite')}>
              <SalesDetails
                target={target}
                period={period}
                openDay={openDay}
                receiptsPage={page(one('pagina'))}
                canWrite={canWrite}
                href={url('conti')}
              />
            </Suspense>
            <Suspense fallback={wait('Acquisti e ordini')}>
              <BusinessDetails />
            </Suspense>
          </>
        )}
      </div>
    </div>
  );
}
