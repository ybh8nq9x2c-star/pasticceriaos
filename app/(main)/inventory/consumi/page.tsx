import type { Metadata } from 'next';
import Link from 'next/link';
import { ZodError } from 'zod';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { PageHeader } from '@/components/ui/PageHeader';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { sectionSource } from '@/lib/source-status';
import { formatQuantityFull } from '@/lib/units';
import { getProductionUsage } from '@/modules/production/usage-period-service';
import type { UsageFilter, UsageHistoryRow, UsageSummaryRow } from '@/modules/production/usage-period-schemas';

export const metadata: Metadata = { title: 'Consumi di produzione' };
const path = '/inventory/consumi';
const postedTime = new Intl.DateTimeFormat('it-IT', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Rome',
});

function usageHref(filter: UsageFilter, page: number) {
  const params = new URLSearchParams();
  if (filter.planId) params.set('plan_id', filter.planId);
  if (filter.period) {
    params.set('dal', filter.period.from);
    params.set('al', filter.period.to);
  }
  params.set('pagina', String(page));
  return path + '?' + params.toString();
}

function PeriodPicker({ period }: { period?: UsageFilter['period'] }) {
  return (
    <div className="space-y-3">
      <nav className="flex flex-wrap gap-2" aria-label="Ultimi giorni, oggi incluso">
        {[7, 30, 90].map(days => (
          <ButtonLink key={days} href={path + '?giorni=' + days}>{days} giorni</ButtonLink>
        ))}
      </nav>
      <form key={period && period.from + period.to} method="get" action={path}
        className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <Input type="date" name="dal" label="Dal" required defaultValue={period?.from} wrapClassName="min-w-0" />
        <Input type="date" name="al" label="Al" required defaultValue={period?.to} wrapClassName="min-w-0" />
        <Button type="submit">Confronta</Button>
      </form>
    </div>
  );
}

function quantity(value: number, unit: string) {
  return formatQuantityFull(value) + ' ' + unit;
}

function Ingredient({ row }: { row: UsageSummaryRow }) {
  const c = row.comparison;
  const show = (value: number) => quantity(value, row.unit);
  return (
    <li className="space-y-2 py-4">
      <h3 className="font-semibold">{row.name} · {row.unit}</h3>
      <p className="text-sm tabular-nums">
        Previsto totale {show(row.expected)} · Scaricato {show(row.posted)} · Di cui stimato {show(row.estimated)}
      </p>
      <p className="text-sm text-ink-muted">
        Righe confrontate {row.declared} su {row.entries} · Righe stimate {row.entries - row.declared}
      </p>
      {c ? (
        <dl className="grid grid-cols-2 gap-3 rounded-lg bg-surface-2 p-3 text-sm tabular-nums md:grid-cols-4">
          <div><dt>Previsto sulle righe confrontate</dt><dd className="font-semibold">{show(c.expected)}</dd></div>
          <div><dt>Dichiarato</dt><dd className="font-semibold">{show(c.actual)}</dd></div>
          <div><dt>Scarto netto</dt><dd className="font-semibold">{c.net > 0 ? '+' : ''}{show(c.net)}</dd></div>
          <div><dt>Somma degli scarti assoluti</dt><dd className="font-semibold">{show(c.absolute)}</dd></div>
        </dl>
      ) : <p className="text-sm">Nessun consumo dichiarato. Lo scarto non è calcolabile.</p>}
    </li>
  );
}

function HistoryItem({ item }: { item: UsageHistoryRow }) {
  const { version, batches } = item;
  return (
    <details className="py-2">
      <summary className="min-h-11 cursor-pointer py-2">
        <span className="font-semibold">{version.name}</span> · {batches} {batches === 1 ? 'dose' : 'dosi'}
        <span className="block text-sm text-ink-muted">
          <time dateTime={item.postedAt}>{postedTime.format(new Date(item.postedAt))}</time>
          {' · '}{item.planId ? 'Piano' : 'Preparazione di un semilavorato'}
        </span>
      </summary>
      <div className="space-y-3 rounded-lg bg-surface-2 p-3 text-sm tabular-nums">
        <h3 className="font-semibold">Ricetta usata per una dose</h3>
        <p className="text-xs text-ink-muted">Versione {version.fingerprint}</p>
        <ul className="space-y-1">
          {version.lines.map(l => <li key={l.id}>{l.name} · {quantity(l.quantity, l.unit)}</li>)}
        </ul>
        {version.output !== null && version.outputUnit && <p>Resa prevista {quantity(version.output, version.outputUnit)}</p>}
        <h3 className="font-semibold">Consumi per la produzione registrata</h3>
        <ul className="space-y-2">
          {item.lines.map(l => (
            <li key={l.originalId}>
              <p>Previsto · {l.originalName} · {quantity(l.expected, l.originalUnit)}</p>
              <p className="font-medium">
                {l.measured ? 'Dichiarato' : 'Stimato'} · {l.productName} · {quantity(l.used, l.unit)}
                {l.originalId !== l.productId && ' (sostituzione)'}
                {l.lotNumber && ' · Lotto indicato ' + l.lotNumber}
              </p>
            </li>
          ))}
        </ul>
        {item.planId && <Link href={'/production/' + item.planId} className="link inline-flex min-h-11 items-center">Apri il piano</Link>}
      </div>
    </details>
  );
}

export default async function ConsumptionPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  let result: Awaited<ReturnType<typeof getProductionUsage>>;
  try {
    result = await getProductionUsage(await props.searchParams);
  } catch (error) {
    if (!(error instanceof ZodError)) throw error;
    return (
      <>
        <PageHeader title="Consumi di produzione" backHref="/inventory" backLabel="Magazzino" />
        <p role="alert" className="mb-3 text-warning-strong">
          Filtri non validi. Scegli un intervallo da 1 a 366 giorni o riapri il piano.
        </p>
        <PeriodPicker />
      </>
    );
  }
  const { filter, reads, summary, history } = result;
  const { page, planId, period } = filter;
  const retryHref = usageHref(filter, page);
  return (
    <div className="space-y-6 [overflow-wrap:anywhere]">
      <PageHeader title={planId ? 'Consumi del piano' : 'Consumi di produzione'}
        backHref={planId ? '/production/' + planId : '/inventory'} backLabel={planId ? 'Piano' : 'Magazzino'}
        subtitle={planId ? 'Tutte le registrazioni del piano, in ordine dalla più recente.'
          : 'Confronta le quantità previste dalla ricetta con quelle dichiarate. Contano le date di scarico, ora di Roma.'} />
      {planId ? <ButtonLink href={path}>Confronta tutti i consumi</ButtonLink> : <PeriodPicker period={period} />}
      <p className="text-sm text-ink-muted">
        Qui trovi solo le produzioni registrate da quando BakeryOS salva la versione della ricetta e i consumi.
        {' '}<Link href="/inventory/cerca?pannello=movimenti&tipo=production_usage" className="link inline-flex min-h-11 items-center">Vedi gli scarichi per ingrediente</Link>
      </p>
      {period && (
        <section>
          <h2 className="text-lg font-bold">Confronto per ingrediente</h2>
          <SourceStamp source={sectionSource([reads.summary])} retryHref={retryHref} />
          {summary && (summary.length === 0 ? <p className="mt-3">Nessuno scarico con dettaglio nel periodo.</p> : (
            <>
              <p className="mt-3 text-sm text-ink-muted">
                Lo scarto netto è il dichiarato meno il previsto sulle stesse righe. La somma degli scarti assoluti
                conta sia gli eccessi sia le mancanze. Le stime sono escluse dal confronto. Una sostituzione
                compare su entrambi gli ingredienti.
              </p>
              <a href="#storico" className="link inline-flex min-h-11 items-center text-sm">Vai alle singole produzioni</a>
              <ul className="divide-y divide-border">{summary.map(row => <Ingredient key={row.id + row.unit} row={row} />)}</ul>
            </>
          ))}
        </section>
      )}
      <section id="storico" className="scroll-mt-24">
        <h2 className="text-lg font-bold">Ricette e consumi registrati</h2>
        <SourceStamp source={sectionSource([reads.history])} retryHref={retryHref + '#storico'} />
        {history && (
          <>
            {history.rows.length === 0 && <p className="mt-3">{page > 1 ? 'Nessuna registrazione in questa pagina.' : 'Nessuna registrazione con dettaglio.'}</p>}
            <div className="divide-y divide-border">{history.rows.map(item => <HistoryItem key={item.id} item={item} />)}</div>
            {(page > 1 || history.hasNext) && (
              <nav aria-label="Pagine delle produzioni" className="flex flex-wrap items-center gap-2">
                {page > 1 && <ButtonLink href={usageHref(filter, page - 1) + '#storico'}>Precedente</ButtonLink>}
                <span>Pagina {page}</span>
                {history.hasNext && <ButtonLink href={usageHref(filter, page + 1) + '#storico'}>Successiva</ButtonLink>}
              </nav>
            )}
          </>
        )}
      </section>
    </div>
  );
}
