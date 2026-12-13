import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { BulkDraftOrdersButton } from '@/components/inventory/BulkDraftOrdersButton';
import { InventorySectionToggle, TodayCounts, type InventorySection } from '@/components/inventory/InventorySections';
import { StockSearchForm } from '@/components/inventory/StockSearchForm';
import { PageHeader } from '@/components/ui/PageHeader';
import { QuantityFact } from '@/components/ui/QuantityFact';
import { formatQuantityFull } from '@/lib/units';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { FACT_LABELS, expectedStock, expectedStockFact, unconfirmedExpectedFact, type ExpectedStock, type OpenOrderLine } from '@/lib/fact-state';
import { sortStockRows, type StockRowState } from '@/lib/inventory-row-state';
import { sectionSource, settleSources, type SectionSource } from '@/lib/source-status';
import { UNIT_SHORT } from '@/lib/utils';
import { WarehouseTabs } from '@/components/warehouse/WarehouseTabs';
import { filtersQuery } from '@/lib/warehouse-views';
import { listTodayCounts } from '@/modules/inventory/service';
import { listOpenOrderLines } from '@/modules/ordering/service';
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
    <div className="f0b-page mx-auto max-w-5xl space-y-6 p-4 sm:p-6 lg:p-8"
      data-testid={summary === null ? 'inventory-unavailable' : undefined}>
      <PageHeader title="Magazzino" action={action} className="mb-0" />
      <WarehouseTabs active="scorte" query={filters} />
      <InventorySectionToggle current={section} />
      <section aria-labelledby="inventory-quanto-ho" data-testid="inventory-block-quanto-ho" className="space-y-3">
        <h2 id="inventory-quanto-ho" className="text-xl font-semibold text-ink">Quanto ho?</h2>
        <StockSearchForm showPickupsLink={false} />
        {section === 'materie' && (
          <div className="flex flex-wrap gap-x-5 text-sm">
            <Link className="link inline-flex min-h-[44px] items-center" href="/inventory/lotti">Controlla i lotti</Link>
            <Link className="link inline-flex min-h-[44px] items-center" href="/inventory/consumi">Confronta i consumi</Link>
          </div>
        )}
        <p className="text-sm text-ink-muted">{summary ?? 'Riepilogo non disponibile'}</p>
      </section>
      <section aria-labelledby="inventory-scorte" data-testid="inventory-block-scorte">
        <div data-testid={section === 'banco' ? 'inventory-banco' : undefined} className="space-y-4">
          <header className="space-y-1">
            <h2 id="inventory-scorte" className="text-xl font-semibold text-ink">{heading}</h2>
            <p className="text-xs text-ink-muted">{sourceLabel}</p>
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

function ExpectedQuantity({ expected, unit }: { expected: ExpectedStock | null; unit: string }) {
  if (!expected) return <p className="text-xs text-ink-muted">Atteso non disponibile</p>;
  const incoming = expectedStockFact(expected);
  const check = unconfirmedExpectedFact(expected);
  return (
    <>
      {incoming && (
        <p className="text-xs text-ink-muted">
          {incoming.label} <span className="font-mono tnum">{formatQuantityFull(expected.quantity)} {unit}</span>
          {' · da '}{expected.orderCount} {expected.orderCount === 1 ? 'ordine' : 'ordini'}
        </p>
      )}
      {check && <p className="text-xs text-ink-muted">Atteso da controllare · {check.detail}</p>}
    </>
  );
}

const rowList = 'divide-y divide-divider rounded-xl border border-border bg-surface-2';
const pageLink = 'inline-flex min-h-[44px] items-center rounded-lg border border-border px-3 font-semibold text-ink hover:bg-surface-offset';
const disclosureSummary = 'inline-flex items-center justify-center gap-2 min-h-[44px] rounded-lg border border-border bg-surface-2 px-4 py-2.5 text-sm font-semibold text-primary hover:bg-surface-offset';

async function MaterieInventory({ showAll, page: requestedPage }: { showAll: boolean; page: string | undefined }) {
  const { values, reads } = await settleSources(
    { stock: getInventoryStockOverview(requestedPage ?? 1), orders: listOpenOrderLines(), counts: listTodayCounts('materia') },
    { stock: 'scorte', orders: 'ordini d’acquisto', counts: 'rettifiche di oggi' },
  );
  // Conteggi, eccezioni e pagina delle registrate nel DB (prima: tutte le scorte lette qui, con il
  // troncamento silenzioso a 1000 righe del max_rows di PostgREST).
  const overview = values.stock;
  const stock = overview ? [...overview.exceptions, ...overview.recorded, ...overview.inactive] : undefined;
  const exceptions = sortStockRows(overview?.exceptions ?? []);
  const toDo = exceptions.filter(({ status }) => status.state === 'to_do').length;
  const recorded = sortStockRows(overview?.recorded ?? []);
  const inactive = sortStockRows(overview?.inactive ?? []);
  const summary = overview
    ? `${overview.shownTotal} ingredienti · ${toDo} da fare · ${exceptions.length - toDo} ${FACT_LABELS.to_verify.toLocaleLowerCase('it')}`
    : null;
  const recordedPage = overview?.recordedPage ?? 1;
  const recordedPages = overview ? Math.max(1, Math.ceil(overview.recordedTotal / overview.pageSize)) : 1;
  const allHref = (n: number) => `/inventory?vista=tutti${n > 1 ? `&pagina=${n}` : ''}`;
  const retryHref = showAll ? allHref(recordedPage) : '/inventory';

  const linesByIngredient = new Map<string, OpenOrderLine[]>();
  for (const line of values.orders ?? []) {
    const lines = linesByIngredient.get(line.ingredientProductId) ?? [];
    lines.push(line);
    linesByIngredient.set(line.ingredientProductId, lines);
  }

  const renderRow = ({ stock, status }: ReturnType<typeof sortStockRows>[number]) => {
    const id = stock.ingredientProductId;
    const unit = UNIT_SHORT[stock.unit];
    const expected = values.orders === undefined ? null : expectedStock(linesByIngredient.get(id) ?? [], stock.unit);
    let action = { label: 'Aggiorna giacenza', href: `/inventory/scheda/materia/${id}` };
    if (status.action === 'verify') {
      action = { label: 'Conta e rettifica', href: `/ingredients/${id}#rettifica` };
    }
    if (status.action === 'order') {
      const quantity = Math.max(0, Math.round((stock.minThreshold * 2 - stock.currentQuantity) * 1000) / 1000);
      action = { label: 'Ordina', href: `/orders/new?ingredient=${id}${quantity > 0 ? `&qty=${quantity}` : ''}` };
    }
    return (
      <StockRow key={id} name={stock.ingredientName}
        supplier={stock.supplierName}
        inactive={!stock.isActive} quantity={stock.currentQuantity} unit={unit}
        expected={<ExpectedQuantity expected={expected} unit={unit} />}
        state={status.state} label={status.label} reason={status.reason} action={action} />
    );
  };

  return (
    <InventoryLayout section="materie" heading="Le scorte" summary={summary} filters={filtersQuery('scorte', { vista: showAll ? 'tutti' : undefined })}
      action={<Link href="/inventory/movement" className={primaryAction}>+ Registra movimento</Link>}
      source={sectionSource(stock ? [reads.stock, reads.orders] : [reads.stock])}
      sourceLabel="Saldi dal magazzino · atteso dagli ordini d’acquisto" retryHref={retryHref}>
      {!stock ? (
        <p className="text-sm text-ink-muted">Non posso dire quante scorte ci sono.</p>
      ) : (
        <>
          {exceptions.length > 0 ? (
            <ul aria-label="Scorte da fare o da verificare" className={rowList}>{exceptions.map(renderRow)}</ul>
          ) : (
            <p className="text-sm text-ink-muted">Nessuna scorta da fare o da verificare</p>
          )}
          {overview && overview.recordedTotal > 0 && (
            <details open={showAll} data-testid="inventory-all-stock" className="space-y-2">
              <summary className={disclosureSummary}>Mostra tutte le {overview.recordedTotal} scorte</summary>
              <ul className={rowList}>{recorded.map(renderRow)}</ul>
              {recordedPages > 1 && (
                <nav aria-label="Pagine delle scorte" className="flex flex-wrap items-center justify-between gap-2 text-sm" data-testid="inventory-stock-pages">
                  <p className="text-ink-muted">
                    Scorte {(recordedPage - 1) * overview.pageSize + 1}–{(recordedPage - 1) * overview.pageSize + recorded.length} di {overview.recordedTotal}
                  </p>
                  <div className="flex items-center gap-2">
                    {recordedPage > 1 && <Link href={allHref(recordedPage - 1)} rel="prev" className={pageLink}>← Precedenti</Link>}
                    <span className="text-ink-muted">Pagina {recordedPage} di {recordedPages}</span>
                    {recordedPage < recordedPages && <Link href={allHref(recordedPage + 1)} rel="next" className={pageLink}>Successive →</Link>}
                  </div>
                </nav>
              )}
            </details>
          )}
        </>
      )}
      <TodayCounts section="materie" rows={values.counts ?? null} source={sectionSource([reads.counts])} retryHref={retryHref} />
      {toDo > 0 && <BulkDraftOrdersButton />}
      {inactive.length > 0 && (
        <details className="space-y-2">
          <summary className={disclosureSummary}>Disattivati con giacenza ({inactive.length})</summary>
          <ul className={rowList}>{inactive.map(renderRow)}</ul>
        </details>
      )}
    </InventoryLayout>
  );
}

async function BancoInventory() {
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
      action={
        <Link href="/banco/chiusura" className={primaryAction}>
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
              quantity={item.remainingTheoretical} unit="pz" state="recorded" label={FACT_LABELS.recorded}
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
  return sezione === 'banco' ? <BancoInventory /> : <MaterieInventory showAll={vista === 'tutti'} page={vista === 'tutti' ? pagina : undefined} />;
}
