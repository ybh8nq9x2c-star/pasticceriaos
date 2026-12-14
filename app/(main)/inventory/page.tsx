import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { StockQueue } from '@/components/inventory/StockQueue';
import { Arrivals, LotTasks } from '@/components/inventory/StockTasks';
import { businessToday } from '@/lib/business-calendar';
import { requireSession } from '@/modules/identity/service';
import { InventorySectionToggle, TodayCounts, type InventorySection } from '@/components/inventory/InventorySections';
import { StockSearchForm } from '@/components/inventory/StockSearchForm';
import { PageHeader } from '@/components/ui/PageHeader';
import { QuantityFact } from '@/components/ui/QuantityFact';

import { SourceStamp } from '@/components/ui/SourceStamp';
import { FACT_LABELS } from '@/lib/fact-state';
import { type StockRowState } from '@/lib/inventory-row-state';
import { sectionSource, settleSources, type SectionSource } from '@/lib/source-status';
import { cn } from '@/lib/utils';
import { WarehouseTabs } from '@/components/warehouse/WarehouseTabs';
import { filtersQuery } from '@/lib/warehouse-views';
import { listTodayCounts } from '@/modules/inventory/service';
import { listReplenishmentLines } from '@/modules/ordering/service';
import { getInventoryStockOverview, getTodayFinishedGoodsTheoreticalSummary } from '@/modules/reporting/service';

export const metadata: Metadata = { title: 'Magazzino' };

const primaryAction = 'inline-flex min-h-[44px] items-center justify-center rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-fg hover:bg-primary-hover';
const stateTone: Record<StockRowState, string> = {
  to_verify: 'text-warning-strong',
  to_do: 'text-todo',
  recorded: 'text-success-strong',
};

function InventoryLayout({
  section, heading, summary, action, source, sourceLabel, retryHref, filters, children,
}: {
  section: InventorySection;
  /** Filtri correnti della vista Scorte, ricordati fra le viste di Magazzino. */
  filters: string;
  heading: string;
  summary: string | null;
  action: ReactNode;
  source: SectionSource;
  sourceLabel: string;
  retryHref: string;
  children: ReactNode;
}) {
  return (
    <div className="f0b-page mx-auto max-w-5xl space-y-2 p-3 sm:space-y-3 sm:p-5 lg:p-7"
      data-testid={summary === null ? 'inventory-unavailable' : undefined}>
      <PageHeader title="Magazzino" action={action} className="!mb-0 !pb-0 [&>div]:flex-row [&>div]:items-center [&>div]:justify-between" />
      <WarehouseTabs active="scorte" query={filters} />
      <InventorySectionToggle current={section} />
      <section aria-labelledby="inventory-quanto-ho" data-testid="inventory-block-quanto-ho" className="space-y-1">
        <h2 id="inventory-quanto-ho" className="sr-only">Quanto ho?</h2>
        <StockSearchForm showPickupsLink={false} />
        <p className="text-sm text-ink-muted">{summary ?? 'Riepilogo non disponibile'}</p>
      </section>
      <section aria-labelledby="inventory-scorte" data-testid="inventory-block-scorte">
        <div data-testid={section === 'banco' ? 'inventory-banco' : undefined} className="space-y-2">
          <header className="flex flex-wrap items-baseline justify-between gap-x-3">
            <h2 id="inventory-scorte" className="text-xl font-semibold text-ink">{heading}</h2>
            <p className="sr-only">{sourceLabel}</p>
            <SourceStamp source={source} retryHref={retryHref} section={section === 'banco' ? 'banco' : 'scorte'} />
          </header>
          {children}
        </div>
      </section>
    </div>
  );
}

function StockRow({
  name, supplier, inactive, quantity, unit, expected, state, label, reason, action,
}: {
  name: string;
  supplier?: string | null;
  inactive?: boolean;
  quantity: number;
  unit: string;
  expected?: ReactNode;
  state: StockRowState;
  label: string;
  reason?: string;
  action: { href: string; label: string };
}) {
  return (
    <li data-testid="inventory-row" data-state={state}
      className="grid min-w-0 gap-2 p-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,10rem)] md:items-start md:gap-4">
      <div className="min-w-0 break-words">
        <p className="font-semibold text-ink">{name}</p>
        {/* Sempre, se c'è: gli omonimi possono stare su pagine diverse (B4); mai inventato. */}
        {supplier && <p data-testid="inventory-row-supplier" className="text-xs text-ink-muted">{supplier}</p>}
        {inactive && <span className="inline-block rounded-md border border-border px-2 text-xs text-ink-muted">Disattivato</span>}
      </div>
      <div className="min-w-0">
        <QuantityFact quantity={quantity} unit={unit} danger={quantity < 0} size="display" align="start" />
        {expected}
      </div>
      <p className="min-w-0 break-words text-xs">
        <span data-testid="inventory-row-state" className={`font-semibold ${stateTone[state]}`}>{label}</span>
        {reason && <span className="text-ink-muted"> · {reason}</span>}
      </p>
      <Link href={action.href} data-testid="inventory-row-action"
        className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-border px-3 py-1.5 text-center text-sm font-semibold text-primary hover:bg-surface-offset">
        {action.label}
      </Link>
    </li>
  );
}

const rowList = 'divide-y divide-divider rounded-xl border border-border bg-surface-2';
const views = [
  ['', 'Da fare'], ['conta', 'Conta'], ['riordino', 'Riordino'], ['ricevi', 'Ricevi'], ['lotti', 'Lotti'],
] as const;

async function MaterieInventory({ view, page, canWrite }: { view: string; page?: string; canWrite: boolean }) {
  const { values, reads } = await settleSources(
    { stock: getInventoryStockOverview(page ?? 1), orders: listReplenishmentLines(), counts: listTodayCounts('materia') },
    { stock: 'scorte', orders: 'ordini e bozze', counts: 'rettifiche di oggi' },
  );
  const stock = values.stock;
  const verify = stock?.exceptions.filter(r => r.currentQuantity < 0).length ?? 0;
  const summary = stock ? `${stock.shownTotal} ingredienti · ${stock.exceptions.length - verify} da fare · ${verify} ${FACT_LABELS.to_verify.toLocaleLowerCase('it')}` : null;
  const filters = filtersQuery('scorte', { vista: view });
  const retryHref = '/inventory' + (filters ? '?' + filters : '') + (filters && page ? '&pagina=' + encodeURIComponent(page) : '');
  const heading = view === 'conta' ? 'Conteggio' : view === 'riordino' ? 'Sotto soglia' :
    view === 'ricevi' ? 'Consegne' : view === 'lotti' ? 'Scadenze entro 7 giorni' : 'Le scorte';
  return (
    <InventoryLayout section="materie" heading={heading} summary={summary} filters={filters}
      action={canWrite && <Link href="/inventory/movement" className="link inline-flex min-h-[44px] items-center text-sm font-semibold" aria-label="Registra movimento">+ Movimento</Link>}
      source={sectionSource([reads.stock, reads.orders])}
      sourceLabel="Saldi dal magazzino · atteso dagli ordini d’acquisto" retryHref={retryHref}>
      <nav aria-label="Operazioni sulle scorte" className="flex flex-wrap items-center rounded-xl border border-border bg-surface-2 p-0.5">
        {views.map(([key, label]) => {
          const active = (view === 'tutti' ? '' : view) === key;
          return <Link key={key} href={key ? '/inventory?vista=' + key : '/inventory'} scroll={false}
            aria-current={active ? 'page' : undefined}
            className={cn('inline-flex min-h-[44px] grow items-center justify-center rounded-lg px-1 text-xs sm:px-3 sm:text-sm',
              active ? 'bg-primary-light font-bold text-ink' : 'font-semibold text-ink-muted hover:bg-surface-offset')}>{label}</Link>;
        })}
      </nav>
      {view === 'ricevi' ? <Arrivals lines={values.orders ?? null} canWrite={canWrite} /> :
        view === 'lotti' ? <LotTasks /> :
          stock ? <StockQueue key={view + stock.recordedPage} overview={stock} lines={values.orders ?? null} today={businessToday()} view={view} canWrite={canWrite} /> :
          <p>Non posso dire quante scorte ci sono.</p>}
      <TodayCounts section="materie" rows={values.counts ?? null} source={sectionSource([reads.counts])} retryHref={retryHref} />
      <div className="flex flex-wrap gap-x-5 text-sm">
        <Link className="link inline-flex min-h-[44px] items-center" href="/inventory/lotti">Controlla i lotti</Link>
        <Link className="link inline-flex min-h-[44px] items-center" href="/inventory/consumi">Confronta i consumi</Link>
      </div>
    </InventoryLayout>
  );
}

async function BancoInventory({ canWrite }: { canWrite: boolean }) {
  const retryHref = '/inventory?sezione=banco';
  const { values, reads } = await settleSources(
    { banco: getTodayFinishedGoodsTheoreticalSummary(), counts: listTodayCounts('banco') },
    { banco: 'banco di oggi', counts: 'rettifiche di oggi' },
  );
  const goods = values.banco;
  const leftovers = goods?.filter((item) => item.remainingTheoretical > 0).length;
  const summary = goods ? `${goods.length} prodotti a banco · ${leftovers} con rimanenza` : null;

  return (
    <InventoryLayout section="banco" heading="A banco oggi" summary={summary} filters={filtersQuery('scorte', { sezione: 'banco' })}
      action={canWrite &&
        <Link href="/banco/chiusura" className={primaryAction + ' text-center'}>
          Chiudi il banco{leftovers ? ` (${leftovers})` : ''}
        </Link>
      }
      source={sectionSource([reads.banco])} sourceLabel="Rimanenze dai movimenti del banco" retryHref={retryHref}>
      {!goods && <p className="text-sm text-ink-muted">Non posso dire quante rimanenze ci sono.</p>}
      {goods?.length === 0 && <p className="text-sm text-ink-muted">Nessun prodotto registrato a banco oggi.</p>}
      {!!goods?.length && (
        <ul className={rowList} aria-label="Rimanenze prodotti a banco">
          {goods.map((item) => (
            <StockRow key={item.sellableProductId} name={item.productName}
              quantity={item.remainingTheoretical} unit="pz" state={item.remainingTheoretical < 0 ? 'to_verify' : 'recorded'}
              label={item.remainingTheoretical < 0 ? FACT_LABELS.to_verify : FACT_LABELS.recorded}
              reason={item.remainingTheoretical < 0 ? 'sotto zero' : undefined}
              action={{ label: 'Apri scheda', href: `/inventory/scheda/finito/${item.sellableProductId}` }} />
          ))}
        </ul>
      )}
      <TodayCounts section="banco" rows={values.counts ?? null} source={sectionSource([reads.counts])} retryHref={retryHref} />
    </InventoryLayout>
  );
}

export default async function InventoryPage({
  searchParams,
}: {
  searchParams: Promise<{ vista?: string; sezione?: string; pagina?: string }>;
}) {
  const { vista, sezione, pagina } = await searchParams;
  const canWrite = (await requireSession()).role !== 'viewer';
  const view = vista === 'tutti' ? vista : views.find(([key]) => key === vista)?.[0] ?? '';
  return sezione === 'banco' ? <BancoInventory canWrite={canWrite} /> :
    <MaterieInventory view={view} canWrite={canWrite} page={view === 'tutti' || view === 'conta' ? pagina : undefined} />;
}
