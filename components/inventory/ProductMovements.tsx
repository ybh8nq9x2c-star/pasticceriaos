import { Suspense } from 'react';
import Form from 'next/form';
import Link from 'next/link';
import { ChevronDown, ChevronUp, ClipboardList, Download, ListFilter, RotateCcw, TriangleAlert } from 'lucide-react';
import { MovementSourceLink } from '@/components/inventory/MovementSourceLink';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { FormPending } from '@/components/ui/FormPending';
import { LinkPending } from '@/components/ui/LinkPending';
import { Skeleton, SkeletonRows } from '@/components/ui/Skeleton';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { cardPanelHref, type StockCardQuery } from '@/lib/inventory-links';
import { sectionSource, settleSources } from '@/lib/source-status';
import { formatQuantityFull } from '@/lib/units';
import { UNIT_LABELS, UNIT_SHORT } from '@/lib/utils';
import { movementTypeLabel } from '@/modules/inventory/answer';
import { lenientMovementsFilter, LEDGER_MOVEMENT_TYPES, MOVEMENTS_EXPORT_LIMIT, type MovementsFilter } from '@/modules/inventory/schemas';
import { movementSource, type ReferenceIndex } from '@/modules/inventory/provenance';
import { readMovementPage } from '@/modules/inventory/service';

type ProductFilter = MovementsFilter & { ingredient: string };
const INITIAL_LIMIT = 25;
const EXPANDED_LIMIT = 100;
const TYPE_OPTIONS = LEDGER_MOVEMENT_TYPES.map(value => ({ value, label: movementTypeLabel(value) }));
const recordedAt = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

function panelLinks(cardHref: string, filter: ProductFilter, expanded: boolean) {
  const [path, query] = cardHref.split('?');
  const q = new URLSearchParams(query).get('q');
  const fields: Record<string, string> = {};
  if (filter.tipo) fields.tipo = filter.tipo;
  if (filter.dal) fields.dal = filter.dal;
  if (filter.al) fields.al = filter.al;
  const href = (full: boolean, filters: Record<string, string>) =>
    cardPanelHref(cardHref, 'movimenti', { ...filters, righe: full ? String(EXPANDED_LIMIT) : undefined });
  return {
    action: path + '#movimenti',
    q, expanded,
    reset: href(expanded, {}),
    retry: href(expanded, fields),
    toggle: href(!expanded, fields),
    csv: '/api/inventory/movements/export?' + new URLSearchParams({ ingredient: filter.ingredient, ...fields }),
  };
}

type PanelLinks = ReturnType<typeof panelLinks>;

const field = 'block h-11 w-full min-w-0 rounded-lg border border-border bg-surface-2 px-2 text-sm font-normal text-ink focus:border-focus focus:ring-2 focus:ring-focus-ring';

function Filters({ filter, links }: { filter: ProductFilter; links: PanelLinks }) {
  const filtered = filter.tipo || filter.dal || filter.al;
  return (
    <Form action={links.action} prefetch={false} role="search" aria-label="Filtra movimenti"
      className="flex flex-wrap items-end gap-2 p-3 text-xs font-bold text-ink-muted sm:px-4"
      data-testid="movements-filter">
      {/* Il modulo GET sostituisce la query. L'ingrediente resta nel percorso della scheda. */}
      {links.q && <input type="hidden" name="q" value={links.q} />}
      <input type="hidden" name="pannello" value="movimenti" />
      {links.expanded && <input type="hidden" name="righe" value={EXPANDED_LIMIT} />}
      <label className="min-w-0 flex-1 tabwrap:basis-full md:basis-40">
        <span className="sr-only md:not-sr-only md:mb-1 md:block">Tipo</span>
        <select name="tipo" defaultValue={filter.tipo ?? ''} className={field}>
          <option value="">Tutti i tipi</option>
          {TYPE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </label>
      <div className="order-last grid min-w-0 grow basis-full grid-cols-2 gap-2 bigtext:grid-cols-1 md:order-none md:basis-72">
        <label className="min-w-0">
          Dal
          <input type="date" name="dal" defaultValue={filter.dal ?? ''} className={field + ' mt-1'} />
        </label>
        <label className="min-w-0">
          Al
          <input type="date" name="al" defaultValue={filter.al ?? ''} className={field + ' mt-1'} />
        </label>
      </div>
      <div className="flex items-center gap-2 bigtext:flex-wrap md:ml-auto">
        <Button type="submit" variant="secondary" size="sm" className="relative min-h-11">
          <ListFilter size={16} aria-hidden="true" className="hidden sm:block" />
          Filtra
          <FormPending />
        </Button>
        {filtered && (
          <Link href={links.reset} prefetch={false}
            className="link relative inline-flex min-h-11 items-center gap-1 text-xs">
            <RotateCcw size={15} aria-hidden="true" />
            Azzera
            <LinkPending />
          </Link>
        )}
      </div>
    </Form>
  );
}

function Warning({ children }: { children: React.ReactNode }) {
  return (
    <div role="status" className="flex items-start gap-2 border-t border-warning-soft bg-warning-light px-4 py-2 text-sm text-warning-strong">
      <TriangleAlert size={17} className="mt-0.5 shrink-0" aria-hidden="true" />
      <p>{children}</p>
    </div>
  );
}

type History = Awaited<ReturnType<typeof readMovementPage>>;
type Movement = History['rows'][number];
const emptyIndex: ReferenceIndex = new Map();

function SourceCell({ movement, index }: { movement: Movement; index: ReferenceIndex }) {
  return <MovementSourceLink source={movementSource(movement, index)}
    visibleLabel={movementTypeLabel(movement.movementType)} className="max-w-full [&_a]:coarse:min-h-11" />;
}

async function VerifiedSource({ movement, references }: { movement: Movement; references: History['references'] }) {
  return <SourceCell movement={movement} index={(await references).index} />;
}

async function SourceWarning({ references }: Pick<History, 'references'>) {
  return (await references).partial
    ? <Warning>Alcune fonti non sono disponibili. I movimenti restano visibili.</Warning>
    : null;
}

function Ledger({ rows, references }: Pick<History, 'rows' | 'references'>) {
  return (
    // Un'unica tabella. Sul telefono la quantità resta a destra, con l'orario e la fonte sotto il tipo.
    <div className="overflow-x-auto rounded-b-xl">
      <table className="block w-full border-t border-divider text-left text-sm md:table">
        <caption className="sr-only">Movimenti dal più recente, in ordine di registrazione. Orari di Roma.</caption>
        <thead className="sr-only bg-bg text-xs text-ink-muted md:not-sr-only md:table-header-group">
          <tr className="border-b border-divider [&>th]:px-2 [&>th]:py-1.5">
            <th scope="col" className="!pl-4">Tipo</th>
            <th scope="col" aria-sort="descending">Data e ora</th>
            <th scope="col">Fonte e note</th>
            <th scope="col" className="!pr-4 text-right">Δ Quantità</th>
          </tr>
        </thead>
        <tbody className="block divide-y divide-divider md:table-row-group
          [&>tr]:grid [&>tr]:grid-cols-[minmax(0,1fr)_auto] [&>tr]:items-baseline [&>tr]:gap-x-2 [&>tr]:px-3 [&>tr]:py-2
          [&>tr:hover]:bg-surface-offset [&>tr:focus-within]:bg-surface-offset bigtext:[&>tr]:grid-cols-1
          md:[&>tr]:table-row md:[&_td]:px-2 md:[&_td]:py-2 md:[&_td:first-child]:pl-4 md:[&_td:last-child]:pr-4">
          {rows.map(movement => {
            const delta = movement.quantityDelta;
            return (
              <tr key={movement.id}>
                <td className="font-bold text-ink [overflow-wrap:anywhere]">{movementTypeLabel(movement.movementType)}</td>
                <td className="tnum col-span-full text-xs text-ink-muted">
                  <time dateTime={movement.createdAt}>{recordedAt.format(new Date(movement.createdAt))}</time>
                </td>
                <td className="col-span-full min-w-0 [overflow-wrap:anywhere] md:max-w-xs">
                  {movement.referenceId ? (
                    <Suspense fallback={<Skeleton className="h-4 w-24" />}>
                      <VerifiedSource movement={movement} references={references} />
                    </Suspense>
                  ) : <SourceCell movement={movement} index={emptyIndex} />}
                </td>
                <td className="tnum col-start-2 row-start-1 whitespace-nowrap text-right text-base bigtext:col-start-1 bigtext:row-auto bigtext:text-left">
                  <strong className={delta >= 0 ? 'text-success-strong' : 'text-ink'}>
                    {delta >= 0 ? '+' : ''}{formatQuantityFull(delta)}
                  </strong>
                  <span className="text-xs text-ink-muted" title={UNIT_LABELS[movement.unit]}>
                    &nbsp;{UNIT_SHORT[movement.unit]}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function loadHistory(filter: ProductFilter, expanded: boolean) {
  return settleSources({ history: readMovementPage(filter, expanded ? EXPANDED_LIMIT : INITIAL_LIMIT) }, { history: 'movimenti' });
}

const exportLimit = MOVEMENTS_EXPORT_LIMIT.toLocaleString('it-IT');

async function Results({ read, links, filtered }: {
  read: ReturnType<typeof loadHistory>; links: PanelLinks; filtered: boolean;
}) {
  const { values, reads } = await read;
  const history = values.history;
  const source = sectionSource([reads.history]);
  if (!history) {
    return (
      <div className="border-t border-divider px-3 py-2 sm:px-4">
        <SourceStamp source={source} retryHref={links.retry} />
      </div>
    );
  }

  const { rows, total, references } = history;
  const partialExport = total !== null && total > MOVEMENTS_EXPORT_LIMIT;
  const ToggleIcon = links.expanded ? ChevronUp : ChevronDown;
  return (
    <>
      <div className="border-t border-divider px-3 pb-2 sm:px-4">
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <p className="tnum text-sm font-bold text-ink" role="status" data-testid="movements-count">
            {total !== null && total > rows.length
              ? `Ultimi ${rows.length} movimenti su ${total.toLocaleString('it-IT')}`
              : rows.length === 1
                ? (filtered ? '1 movimento nel filtro' : '1 movimento registrato')
                : `${rows.length} movimenti${filtered ? ' nel filtro' : ' registrati'}`}
          </p>
          <a href={links.csv} data-testid="movements-export" aria-describedby="movements-timezone"
            className="link inline-flex min-h-11 items-center gap-1.5 text-xs md:order-last">
            <Download size={16} aria-hidden="true" className="shrink-0" />
            {partialExport ? 'Scarica CSV parziale' : 'Scarica CSV'}
          </a>
          {total !== null && total > INITIAL_LIMIT && (
            <Link prefetch={false} href={links.toggle}
              className="link relative inline-flex min-h-11 items-center gap-1 text-xs">
              {links.expanded ? `Mostra solo gli ultimi ${INITIAL_LIMIT}` : `Mostra gli ultimi ${Math.min(total, EXPANDED_LIMIT)}`}
              <ToggleIcon size={16} aria-hidden="true" />
              <LinkPending />
            </Link>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-2 text-xs text-ink-muted">
          <p id="movements-timezone">Ora di Roma · CSV in UTC · max {exportLimit}<span className="sr-only"> movimenti</span></p>
          <SourceStamp compact source={source} />
        </div>
      </div>
      {partialExport && (
        <Warning>
          Il CSV include solo i {exportLimit} movimenti più recenti. Il nome del file riporta «PARZIALE».
          Per scaricarli tutti, dividi il periodo in intervalli più brevi.
        </Warning>
      )}
      <Suspense fallback={null}><SourceWarning references={references} /></Suspense>
      {rows.length ? <Ledger rows={rows} references={references} /> : (
        <EmptyState bare icon={ClipboardList} title="Nessun movimento" className="!py-6"
          description={filtered ? 'Prova a cambiare il tipo o il periodo.' : 'Qui troverai i movimenti registrati a mano, dai ricevimenti e dalla produzione.'} />
      )}
    </>
  );
}

// Parte insieme alle giacenze della scheda e solo se è stato richiesto lo storico.
// readMovementPage verifica sempre l'organizzazione della sessione.
export function prepareProductHistory(ingredientId: string, searchParams: StockCardQuery) {
  const first = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] : value;
  const { filter, ignored } = lenientMovementsFilter({
    ingredient: ingredientId, tipo: first(searchParams.tipo), dal: first(searchParams.dal), al: first(searchParams.al),
  });
  // Un id mancante o errato non deve mai allargare la lettura o il CSV all'intero magazzino.
  if (!filter.ingredient) return null;
  const scoped = { ...filter, ingredient: filter.ingredient };
  const expanded = first(searchParams.righe) === String(EXPANDED_LIMIT);
  return { scoped, expanded, ignored, read: loadHistory(scoped, expanded) };
}

export function ProductMovements({ cardHref, history }: {
  cardHref: string; history: ReturnType<typeof prepareProductHistory>;
}) {
  if (!history) return <Warning>Ingrediente non valido. Non è possibile leggere i movimenti.</Warning>;
  const { scoped, expanded, ignored, read } = history;
  const links = panelLinks(cardHref, scoped, expanded);
  return (
    <Card>
      <Filters key={`filters:${links.retry}:${ignored.join()}`} filter={scoped} links={links} />
      {ignored.length > 0 && (
        <Warning>Filtro non valido ignorato ({ignored.join(', ')}).</Warning>
      )}
      <Suspense key={links.retry} fallback={<SkeletonRows rows={5} cols={4} />}>
        <Results read={read} links={links} filtered={!!(scoped.tipo || scoped.dal || scoped.al)} />
      </Suspense>
    </Card>
  );
}
