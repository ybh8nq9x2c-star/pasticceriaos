import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { ArrowRight, CalendarClock, ChartNoAxesCombined, ClipboardList, ListChecks, ShoppingCart } from 'lucide-react';
import { StockQueue } from '@/components/inventory/StockQueue';
import { LotTasks } from '@/components/inventory/StockTasks';
import { RefreshStock } from '@/components/inventory/RefreshStock';
import { StockLoading } from '@/components/inventory/StockLoading';
import { businessToday } from '@/lib/business-calendar';
import { requireSession } from '@/modules/identity/service';
import { InventorySectionToggle, TodayCounts } from '@/components/inventory/InventorySections';
import { StockSearchForm } from '@/components/inventory/StockSearchForm';
import { ButtonLink } from '@/components/ui/Button';
import { LinkPending } from '@/components/ui/LinkPending';
import { QuantityFact } from '@/components/ui/QuantityFact';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { FACT_LABELS } from '@/lib/fact-state';
import { sectionSource, settleSources, type SectionSource, type SourceRead } from '@/lib/source-status';
import { cn } from '@/lib/utils';
import { WarehouseTabs } from '@/components/warehouse/WarehouseTabs';
import { filtersQuery } from '@/lib/warehouse-views';
import { listTodayCounts } from '@/modules/inventory/service';
import { listReplenishmentLines } from '@/modules/ordering/service';
import { indexSupply } from '@/modules/ordering/replenishment';
import type { SupplyPreview } from '@/modules/ordering/supply-read';
import { getInventoryStockOverview, getTodayFinishedGoodsTheoreticalSummary } from '@/modules/reporting/service';

export const metadata: Metadata = { title: 'Magazzino' };

const views = [
  ['', 'Da fare', ListChecks], ['conta', 'Conta', ClipboardList], ['riordino', 'Riordino', ShoppingCart],
  ['lotti', 'Lotti', CalendarClock],
] as const;
type View = typeof views[number][0] | 'tutti' | 'regolari';

function Operations({ view }: { view: View }) {
  return <nav aria-label="Operazioni sulle scorte"
    className="flex flex-wrap items-stretch justify-between rounded-xl border border-border bg-surface-2 p-1 sm:gap-1">
    {views.map(([key, label, Icon]) => {
      const current = (view === 'tutti' ? '' : view) === key;
      return <Link key={key} href={key ? '/inventory?vista=' + key : '/inventory'} scroll={false} prefetch={false}
        aria-current={current ? 'page' : undefined}
        className={cn('relative flex min-h-11 grow flex-col items-center justify-center gap-0.5 rounded-lg px-1 py-1 text-xs sm:flex-row sm:gap-2 sm:px-2 sm:text-sm',
          current ? 'bg-primary-light font-bold text-ink' : 'font-semibold text-ink-muted hover:bg-surface-offset hover:text-ink')}>
        <Icon size={18} aria-hidden="true" />{label}<LinkPending />
      </Link>;
    })}
  </nav>;
}

async function Stamp({ source, section, retryHref }: {
  source: SectionSource | Promise<SectionSource>; section: string; retryHref: string;
}) {
  const resolved = await source;
  return <div className="flex items-center gap-0.5">
    <SourceStamp source={resolved} retryHref={retryHref} section={section} compact />
    {resolved.state === 'ok' && <RefreshStock />}
  </div>;
}

function Heading({ title, summary, source, retryHref, section = 'scorte' }: {
  title: string; summary: string | null; source: SectionSource | Promise<SectionSource>; retryHref: string; section?: string;
}) {
  return <header className="flex flex-wrap items-center justify-between gap-x-2">
    <div className="flex flex-wrap items-baseline gap-x-3">
      <h2 id="inventory-scorte" className="text-xl font-bold tracking-tight text-ink">{title}</h2>
      <p className="text-xs text-ink-muted tnum">{summary ?? 'Riepilogo non disponibile'}</p>
    </div>
    <Suspense fallback={<p role="status" className="flex h-11 items-center text-xs text-ink-muted">Leggo gli arrivi…</p>}>
      <Stamp source={source} section={section} retryHref={retryHref} />
    </Suspense>
  </header>;
}

// La lettura dello storico può terminare dopo quella delle giacenze.
async function DailyLog({ kind, retryHref }: { kind: 'materia' | 'banco'; retryHref: string }) {
  const { values, reads } = await settleSources({ counts: listTodayCounts(kind) },
    { counts: kind === 'banco' ? 'conteggi del banco di oggi' : 'rettifiche di oggi' });
  return <TodayCounts section={kind === 'banco' ? 'banco' : 'materie'} rows={values.counts ?? null}
    source={sectionSource([reads.counts])} retryHref={retryHref} />;
}

async function supplyFor(ids: string[], stock: SourceRead, preview?: SupplyPreview) {
  if (preview && !preview.missingIds.length) {
    return { source: sectionSource([stock]), supply: indexSupply(preview.lines) };
  }
  const { values, reads } = await settleSources({ lines: listReplenishmentLines(ids) }, { lines: 'ordini e bozze' });
  return {
    source: sectionSource([stock, reads.lines]),
    supply: values.lines ? indexSupply(preview ? preview.lines.concat(values.lines) : values.lines) : null,
  };
}

async function Stock({ view, page, canWrite, retryHref }: {
  view: View; page?: string; canWrite: boolean; retryHref: string;
}) {
  const mode = view === 'conta' ? 'count' : view === 'tutti' || view === 'regolari' ? 'regular'
    : view === 'riordino' ? 'reorder' : 'tasks';
  const { values, reads } = await settleSources({ stock: getInventoryStockOverview(page ?? 1, mode) }, { stock: 'scorte' });
  if (!values.stock) return <div data-testid="inventory-unavailable">
    <Heading title="Le scorte" summary={null} source={sectionSource([reads.stock])} retryHref={retryHref} />
    <p>Non posso dire quante scorte ci sono.</p>
  </div>;
  // Il riordino per fornitore deve comunque conoscere tutte le eccezioni.
  const { supply: preview, ...stock } = values.stock;
  const ids = preview?.missingIds ?? [...stock.exceptions, ...stock.recorded, ...stock.inactive].map(s => s.ingredientProductId);
  // Saldo e conta sono già disponibili. Solo l’atteso e il riordino attendono le righe degli ordini.
  const orders = supplyFor(ids, reads.stock, preview);
  // Nella vista di riordino tutte le azioni dipendono dagli arrivi. Mostrale insieme
  // alla prima riga, senza spostare i comandi quando si apre l’anteprima.
  const supply = view === 'riordino' ? (await orders).supply : orders.then(result => result.supply);
  const title = view === 'conta' ? 'Conteggio' : view === 'riordino' ? 'Sotto soglia' : 'Le scorte';
  const total = view === 'riordino' ? stock.exceptions.filter(s => s.currentQuantity >= 0).length : stock.shownTotal;
  return <>
    <Heading title={title} summary={total + (total === 1 ? ' ingrediente' : ' ingredienti')}
      source={orders.then(result => result.source)} retryHref={retryHref} />
    <StockQueue key={view + stock.recordedPage} overview={stock} supply={supply}
      today={businessToday()} view={view} canWrite={canWrite} />
  </>;
}

async function Banco({ retryHref }: { retryHref: string }) {
  const { values, reads } = await settleSources({ banco: getTodayFinishedGoodsTheoreticalSummary() }, { banco: 'banco di oggi' });
  const goods = values.banco;
  const leftovers = goods?.filter(item => item.remainingTheoretical > 0).length;
  return <div data-testid="inventory-banco" className="space-y-2">
    <Heading title="A banco oggi" summary={goods ? `${goods.length} prodotti a banco · ${leftovers} con rimanenza` : null}
      section="banco" source={sectionSource([reads.banco])} retryHref={retryHref} />
    {!goods && <p>Non posso dire quante rimanenze ci sono.</p>}
    {goods?.length === 0 && <p className="rounded-xl border border-border bg-surface-2 p-5 text-ink-muted">Nessun prodotto registrato a banco oggi.</p>}
    {!!goods?.length && <ul aria-label="Rimanenze prodotti a banco" className="divide-y divide-divider rounded-xl border border-border bg-surface-2">
      {goods.map(item => {
        const negative = item.remainingTheoretical < 0;
        return <li key={item.sellableProductId} data-testid="inventory-row" data-state={negative ? 'to_verify' : 'recorded'}
          className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 px-4 py-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
          <div className="break-words">
            <p className="font-bold">{item.productName}</p>
            <p data-testid="inventory-row-state" className={cn('text-xs font-semibold', negative ? 'text-warning-strong' : 'text-success-strong')}>
              {negative ? FACT_LABELS.to_verify + ' · sotto zero' : FACT_LABELS.recorded}
            </p>
          </div>
          <QuantityFact quantity={item.remainingTheoretical} unit="pz" danger={negative} size="display" />
          <Link prefetch={false} href={`/inventory/scheda/finito/${item.sellableProductId}`} data-testid="inventory-row-action"
            className="link relative col-span-2 inline-flex min-h-11 items-center justify-end gap-2 text-sm sm:col-span-1">
            Apri scheda <ArrowRight size={16} aria-hidden="true" /><LinkPending />
          </Link>
        </li>;
      })}
    </ul>}
  </div>;
}

export default async function InventoryPage({ searchParams }: {
  searchParams: Promise<{ vista?: string; sezione?: string; pagina?: string }>;
}) {
  const [{ vista, sezione, pagina }, session] = await Promise.all([searchParams, requireSession()]);
  const canWrite = session.role !== 'viewer';
  const banco = sezione === 'banco';
  if (!banco && vista === 'ricevi') {
    const suffix = typeof pagina === 'string' && /^\d+$/.test(pagina) ? '&pagina=' + pagina : '';
    redirect('/orders?stato=da-ricevere' + suffix);
  }
  const view: View = vista === 'tutti' || vista === 'regolari' ? vista : views.find(([key]) => key === vista)?.[0] ?? '';
  const filters = filtersQuery('scorte', banco ? { sezione: 'banco' } : { vista: view });
  const page = !banco && view !== '' && view !== 'riordino' && typeof pagina === 'string' ? pagina : undefined;
  const retryHref = '/inventory' + (filters ? '?' + filters : '') + (page ? '&pagina=' + encodeURIComponent(page) : '');
  const task = !banco && view === 'lotti';
  return <div className="f0b-page mx-auto w-full max-w-5xl space-y-3 p-3 sm:space-y-4 sm:p-5 lg:px-7 lg:py-5">
    <header className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 md:grid-cols-[auto_minmax(0,1fr)_auto] md:gap-x-5 lg:gap-y-4">
      <h1 className="max-lg:sr-only text-3xl font-bold tracking-tight text-ink">Magazzino</h1>
      <section aria-labelledby="inventory-quanto-ho" data-testid="inventory-block-quanto-ho"
        className={cn('col-span-2 row-start-2 min-w-0 md:col-start-2 md:row-start-1', banco && canWrite && 'md:col-span-1')}>
        <h2 id="inventory-quanto-ho" className="sr-only">Quanto ho?</h2>
        <StockSearchForm showPickupsLink={false} placeholder="Prodotto, ricetta o lotto" />
      </section>
      {banco && canWrite && <ButtonLink variant="primary" className="col-start-2 row-start-1 min-h-11 !px-2 !text-xs sm:!px-4 sm:!text-sm md:col-start-3"
        href="/banco/chiusura">
        Chiudi il banco
      </ButtonLink>}
      <div className="col-span-full row-start-3 min-w-0 md:row-start-2 [&>nav]:mb-0"><WarehouseTabs active="scorte" query={filters} /></div>
      <div className={cn('col-start-1 row-start-1 lg:row-start-3', !(banco && canWrite) && 'max-md:col-span-full')}><InventorySectionToggle current={banco ? 'banco' : 'materie'} /></div>
      {!banco && <div className="col-span-full min-w-0 lg:col-start-2 lg:col-end-4"><Operations view={view} /></div>}
    </header>
    <section aria-labelledby="inventory-scorte" data-testid="inventory-block-scorte" className="flex min-w-0 flex-col gap-3">
      <Suspense key={retryHref} fallback={<StockLoading />}>
        {banco ? <Banco retryHref={retryHref} /> :
          view === 'lotti' ? <LotTasks page={page} /> :
          <Stock view={view} page={page} canWrite={canWrite} retryHref={retryHref} />}
      </Suspense>
      {!task && <Suspense fallback={null}><DailyLog kind={banco ? 'banco' : 'materia'} retryHref={retryHref} /></Suspense>}
    </section>
    {!banco && <footer className="flex flex-wrap items-center gap-x-5 text-xs">
      {view !== 'lotti' && <Link className="link inline-flex min-h-11 items-center gap-2" href="/inventory/lotti"><CalendarClock size={17} aria-hidden="true" />Controlla i lotti</Link>}
      <Link className="link inline-flex min-h-11 items-center gap-2" href="/inventory/consumi"><ChartNoAxesCombined size={17} aria-hidden="true" />Confronta i consumi</Link>
    </footer>}
  </div>;
}
