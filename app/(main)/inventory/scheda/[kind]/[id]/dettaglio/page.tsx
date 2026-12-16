import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft, CalendarClock, CalendarDays, ChevronRight, History, TrendingUp, TriangleAlert } from 'lucide-react';
import { MovementSourceLink } from '@/components/inventory/MovementSourceLink';
import { QuickCount } from '@/components/inventory/QuickCount';
import { StockAnswerValue } from '@/components/inventory/StockAnswerLine';
import { StockSearchForm } from '@/components/inventory/StockSearchForm';
import { ButtonLink } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { LinkPending } from '@/components/ui/LinkPending';
import { FactTag, QuantityFact, formatQuantity } from '@/components/ui/QuantityFact';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { FACT_LABELS, expectedStockFact, unconfirmedExpectedFact } from '@/lib/fact-state';
import { cardPanelHref } from '@/lib/inventory-links';
import { sectionSource } from '@/lib/source-status';
import { formatQuantityFull } from '@/lib/units';
import { cn, UNIT_SHORT } from '@/lib/utils';
import { requireSession } from '@/modules/identity/service';
import { lastMovementSource, movementTypeLabel, romeToday } from '@/modules/inventory/answer';
import { answerTargetSchema } from '@/modules/inventory/schemas';
import { getFinishedAnswer, getIngredientAnswer } from '@/modules/inventory/service';
import type { AnswerBatch, FinishedAnswer, IngredientAnswer } from '@/modules/inventory/types';

export const metadata: Metadata = { title: 'Dettaglio scorte' };

type Answer = IngredientAnswer | FinishedAnswer;
const dateTime = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
});
const heading = 'text-lg font-bold leading-tight text-ink';
const muted = 'text-sm text-ink-muted';
const link = 'link relative inline-flex min-h-11 items-center gap-1.5 text-xs font-semibold';
const panel = 'min-w-0 scroll-mt-24 p-4 sm:p-5';

function dateIt(iso: string) {
  return iso.slice(0, 10).split('-').reverse().join('/');
}

function MoreLink({ href, children }: { href: string; children: React.ReactNode }) {
  return <Link href={href} prefetch={false} className={link}>
    {children}<ChevronRight aria-hidden size={16} className="shrink-0" /><LinkPending />
  </Link>;
}

function Unavailable({ children }: { children: React.ReactNode }) {
  return <p className="flex items-start gap-2 text-sm text-warning-strong">
    <TriangleAlert size={18} aria-hidden className="mt-0.5 shrink-0" />{children}
  </p>;
}

function Summary({ item, now, retryHref, showLot }: {
  item: Answer; now: Date; retryHref: string; showLot: boolean;
}) {
  const { answer } = item;
  const last = item.kind === 'materia' ? item.lastMovement : item.recent[0];
  const source = answer.state === 'unavailable' ? null : lastMovementSource(last ?? null, now);
  const at = now.toISOString();
  const reads = item.kind === 'materia' ? [
    { label: 'lotti', ok: item.batches !== null, at },
    ...(showLot ? [{ label: 'lotto cercato', ok: !!item.selectedLot, at }] : []),
    { label: 'ordini aperti', ok: item.incoming !== null, at },
    { label: 'piani', ok: item.plannedUse !== null, at },
  ] : [
    { label: 'banco di oggi', ok: !item.todayReadFailed, at },
    { label: 'prenotazioni e piani', ok: item.future !== null, at },
  ];
  return (
    <header data-testid="stock-answer" className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <p className="text-xs font-semibold text-ink-muted">
          {item.kind === 'materia' ? (item.isActive ? 'Materia prima' : 'Materia prima disattivata') : 'Prodotto finito · Banco'}
        </p>
        <SourceStamp retryHref={retryHref} source={sectionSource([
          { label: 'saldo', ok: answer.state !== 'unavailable', at }, ...reads,
        ])} />
      </div>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <h1 className="min-w-0 grow basis-56 text-3xl font-bold leading-tight text-ink">{item.name}</h1>
        <div className="min-w-0 max-w-full">
          <StockAnswerValue answer={answer} unit={item.kind === 'materia' ? UNIT_SHORT[item.unit] : 'pz'} size="display" align="start" />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-1 text-xs text-ink-muted" data-testid="stock-answer-source">
        {source ? <>
          <span>{source.updated} · </span>
          {last?.source.href ? (
            <Link href={last.source.href} prefetch={false} className={link} data-testid="stock-answer-source-link">
              {source.source}<LinkPending />
            </Link>
          ) : source.source}
        </> : answer.state === 'not_initialized' && item.kind === 'finito' ? 'Nessun movimento al banco.' : answer.detail}
      </div>
    </header>
  );
}

function SelectedLot({ lot, today }: { lot: AnswerBatch | null | undefined; today: string }) {
  const expired = lot && lot.quantityRemaining > 0 && lot.expiryDate < today;
  return (
    <Card as="section" data-testid="stock-answer-selected-lot" aria-labelledby="lotto-cercato"
      className={cn('flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-4', expired && 'border-danger-soft bg-danger-light')}>
      <div className="min-w-0">
        <h2 id="lotto-cercato" className={heading}>{lot ? lotTitle(lot) : 'Lotto cercato'}</h2>
        {!lot ? <Unavailable>Il lotto richiesto non è disponibile per questo ingrediente.</Unavailable> : (
          <p className={cn('mt-1 text-sm', expired ? 'font-semibold text-danger-hover' : 'text-ink-muted')}>
            {lot.quantityRemaining === 0 ? `Esaurito · scadenza ${dateIt(lot.expiryDate)}` :
              expired ? `Scaduto il ${dateIt(lot.expiryDate)}. Non usare la merce.` :
              lot.expiryDate === today ? 'Scade oggi' : `Scade il ${dateIt(lot.expiryDate)}`}
          </p>
        )}
      </div>
      {lot && <QuantityFact quantity={lot.quantityRemaining} unit={UNIT_SHORT[lot.unit]} caption="Residuo del lotto" size="lg" />}
    </Card>
  );
}

function lotTitle(lot: AnswerBatch) {
  return lot.lotNumber ? `Lotto ${lot.lotNumber}` : 'Lotto senza numero';
}

function LotList({ lots, today, expired = false }: { lots: AnswerBatch[]; today: string; expired?: boolean }) {
  const rows = lots.map(lot => (
    <li key={lot.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2.5">
      <div className="min-w-0 grow basis-36">
        <p className="font-semibold">{lotTitle(lot)}</p>
        <time dateTime={lot.expiryDate} className={cn('text-xs', expired ? 'text-danger-hover' :
          lot.expiryDate === today ? 'font-semibold text-warning-strong' : 'text-ink-muted')}>
          {expired ? `Scaduto il ${dateIt(lot.expiryDate)}` : lot.expiryDate === today ? 'Scade oggi' : `Scade il ${dateIt(lot.expiryDate)}`}
        </time>
      </div>
      <QuantityFact quantity={lot.quantityRemaining} unit={UNIT_SHORT[lot.unit]} />
    </li>
  ));
  const limit = 4;
  return <>
    <ul className="divide-y divide-divider">{rows.slice(0, limit)}</ul>
    {rows.length > limit && <details className="border-t border-divider">
      <summary className="min-h-11 py-3 text-xs font-semibold">
        Altri lotti{expired ? ' scaduti' : ''} ({rows.length - limit})
      </summary>
      <ul className="divide-y divide-divider">{rows.slice(limit)}</ul>
    </details>}
  </>;
}

function Lots({ item, today }: { item: IngredientAnswer; today: string }) {
  // Il lotto cercato ha il suo residuo in evidenza anche quando è già esaurito.
  const selected = item.selectedLot?.id;
  const valid = item.batches?.valid.filter(b => b.id !== selected) ?? [];
  const expired = item.batches?.expired.filter(b => b.id !== selected) ?? [];
  const other = item.selectedLot && item.selectedLot.quantityRemaining > 0;
  return (
    <Card as="section" id="lotti" aria-labelledby="titolo-lotti" className={panel} data-testid="stock-answer-lots">
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <h2 id="titolo-lotti" className={heading}>{other ? 'Altri lotti' : 'Lotti e scadenze'}</h2>
        <MoreLink href={`/inventory/lotti?ingrediente=${item.id}`}>Confronta con la giacenza</MoreLink>
      </div>
      {!item.batches ? <Unavailable>Elenco dei lotti non disponibile.</Unavailable> :
        valid.length === 0 && expired.length === 0 ?
          <p className={muted}>{other ? 'Nessun altro lotto con residuo.' : 'Nessun lotto con residuo registrato.'}</p> : <>
          {expired.length > 0 && (
            <div className="mt-2 rounded-lg border border-danger-soft bg-danger-light px-3 pt-3">
              <h3 className="flex items-center gap-2 font-semibold text-danger-hover">
                <TriangleAlert size={18} aria-hidden className="shrink-0" />
                {expired.length === 1 ? 'Un lotto scaduto' : `${expired.length} lotti scaduti`}
              </h3>
              <p className="mt-1 text-xs">Non usare la merce. Verifica il residuo prima di registrare lo scarto o la rettifica.</p>
              <LotList lots={expired} today={today} expired />
            </div>
          )}
          {valid.length > 0 && <LotList lots={valid} today={today} />}
          <p className="mt-1 border-t border-divider pt-3 text-xs text-ink-muted">
            I residui dei lotti possono differire dalla giacenza registrata.
          </p>
        </>}
    </Card>
  );
}

function Forecast({ item }: { item: Answer }) {
  return (
    <Card as="section" id="previsioni" aria-labelledby="titolo-previsioni" className={panel} data-testid="stock-answer-future">
      <h2 id="titolo-previsioni" className={heading}>
        {item.kind === 'materia' ? 'Arrivi e consumi' : 'Ritiri e produzione'}
      </h2>
      <p className="mt-1 text-xs text-ink-muted">Le quantità previste da oggi in poi non sono nel saldo.</p>
      <div className="mt-3 divide-y divide-divider [&>div]:space-y-1 [&>div]:pt-3 [&>div:first-child]:pt-0 [&_h3]:font-semibold">
        {item.kind === 'materia' ? <IngredientForecast item={item} /> : <FinishedForecast item={item} />}
      </div>
    </Card>
  );
}

function IngredientForecast({ item }: { item: IngredientAnswer }) {
  const { incoming, plannedUse } = item;
  const unit = UNIT_SHORT[item.unit];
  const incomingFact = incoming && expectedStockFact(incoming);
  const check = incoming && unconfirmedExpectedFact(incoming);
  return <>
    <div>
      <h3>In arrivo</h3>
      {!incoming ? <Unavailable>Ordini aperti non disponibili.</Unavailable> : <>
        {incomingFact && <QuantityFact quantity={incoming.quantity} unit={unit} align="start" size="lg" fact={incomingFact} />}
        {check && <div><FactTag fact={check} /></div>}
        {!incomingFact && !check && <p className={muted}>Nessun ordine in attesa di consegna.</p>}
      </>}
      <div className="flex flex-wrap gap-x-4">
        {incoming?.unconfirmedOrderIds.length === 1 && <MoreLink href={`/orders/${incoming.unconfirmedOrderIds[0]}`}>Verifica invio</MoreLink>}
        <MoreLink href="/orders?stato=da-ricevere">Ordini da ricevere</MoreLink>
      </div>
    </div>
    <div>
      <h3>Previsto in uso</h3>
      {!plannedUse ? <Unavailable>Fabbisogno dei piani non disponibile.</Unavailable> : <>
        {plannedUse.quantity > 0 && (
          <QuantityFact quantity={plannedUse.quantity} unit={unit} align="start" size="lg" fact={{
            state: 'expected', label: FACT_LABELS.expected,
            detail: `${plannedUse.planCount} ${plannedUse.planCount === 1 ? 'piano' : 'piani'}${plannedUse.firstDate ? ` dal ${dateIt(plannedUse.firstDate)}` : ''}`,
          }} />
        )}
        {plannedUse.otherUnitLines > 0 && <div>
          <FactTag fact={{
            state: 'to_verify', label: FACT_LABELS.to_verify,
            detail: `${plannedUse.otherUnitLines} ${plannedUse.otherUnitLines === 1 ? 'riga' : 'righe'} di ricetta in un’unità non convertibile`,
          }} />
        </div>}
        {!plannedUse.quantity && !plannedUse.otherUnitLines && <p className={muted}>Nessuna quantità ancora da usare nei piani.</p>}
      </>}
      <div><MoreLink href="/production">Piani di produzione</MoreLink></div>
    </div>
  </>;
}

function FinishedForecast({ item: { future } }: { item: FinishedAnswer }) {
  if (!future) return <Unavailable>Prenotazioni e piani non disponibili.</Unavailable>;
  return <>
    <div>
      <h3>Prenotato per il ritiro</h3>
      {future.reserved > 0 ?
        <QuantityFact quantity={future.reserved} unit="pz" align="start" size="lg" fact={{
          state: 'expected', label: FACT_LABELS.expected,
          detail: `${future.reservedOrders} ${future.reservedOrders === 1 ? 'prenotazione' : 'prenotazioni'} da ritirare`,
        }} /> : <p className={muted}>Nessuna prenotazione da ritirare.</p>}
      <div><MoreLink href="/inventory/ritiri">Ritiri per giorno</MoreLink></div>
    </div>
    <div>
      <h3>In arrivo · da produrre</h3>
      {future.plannedOutput > 0 ?
        <QuantityFact quantity={future.plannedOutput} unit="pz" align="start" size="lg" fact={{
          state: 'expected', label: FACT_LABELS.expected,
          detail: `da ${future.plannedPlans} ${future.plannedPlans === 1 ? 'piano' : 'piani'}`,
        }} /> : <p className={muted}>Nessun pezzo ancora da produrre.</p>}
      <div><MoreLink href="/production">Piani di produzione</MoreLink></div>
    </div>
  </>;
}

function CounterToday({ item: { today, todayReadFailed } }: { item: FinishedAnswer }) {
  return (
    <Card as="section" id="banco" aria-labelledby="titolo-banco" className={panel} data-testid="stock-answer-today">
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <h2 id="titolo-banco" className={heading}>Oggi al banco</h2>
        <MoreLink href="/banco">Apri il banco</MoreLink>
      </div>
      {todayReadFailed ? <Unavailable>Riepilogo di oggi non disponibile.</Unavailable> : !today ?
        <p className={muted}>Nessun movimento oggi e nessun riporto da ieri.</p> :
        <>
          <dl className="divide-y divide-divider">
            {([
              ['Riporto da ieri', today.openingQty],
              ['Prodotti oggi', today.producedQty],
              ['Venduti oggi', today.soldQty],
              ['Scartati oggi', today.wastedQty],
              ['Rimanenza teorica', today.remaining],
            ] as const).map(([label, amount]) => (
              <div key={label} className="flex flex-wrap items-baseline justify-between gap-x-3 py-2 last:pb-0 last:font-bold">
                <dt>{label}</dt>
                <dd className={cn('tnum font-semibold', amount < 0 && 'text-warning-strong')}>{formatQuantity(amount)} pz</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-xs text-ink-muted">La rimanenza tiene conto delle rettifiche registrate oggi.</p>
        </>}
    </Card>
  );
}

function Movements({ item, cardHref }: { item: Answer; cardHref: string }) {
  const rows = item.kind === 'finito' ? item.recent : item.lastMovement ? [item.lastMovement] : [];
  return (
    <Card as="section" id="movimenti" aria-labelledby="titolo-movimenti" className={panel}>
      <h2 id="titolo-movimenti" className={heading}>{item.kind === 'materia' ? 'Ultimo movimento' : 'Ultimi movimenti'}</h2>
      {rows.length ? (
        <ul className="mt-1 divide-y divide-divider">
          {rows.map(m => {
            const type = movementTypeLabel(m.movementType);
            const unit = item.kind === 'finito' ? 'pz' : m.unit ? UNIT_SHORT[m.unit as keyof typeof UNIT_SHORT] ?? m.unit : UNIT_SHORT[item.unit];
            return (
              <li key={m.id} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 py-3 last:pb-0">
                <div className="min-w-0 grow basis-44">
                  <p className="font-semibold">{type}</p>
                  <time className="block text-xs text-ink-muted" dateTime={m.createdAt}>{dateTime.format(new Date(m.createdAt))}</time>
                  <MovementSourceLink source={m.source} visibleLabel={type} className="max-w-full [&_a]:inline-flex [&_a]:min-h-11 [&_a]:items-center" />
                </div>
                <span className={cn('tnum font-semibold', m.quantityDelta < 0 ? 'text-ink' : 'text-success-strong')}>
                  {m.quantityDelta > 0 ? '+' : ''}{formatQuantityFull(m.quantityDelta)}&nbsp;{unit}
                </span>
              </li>
            );
          })}
        </ul>
      ) : item.answer.state === 'unavailable' ? <Unavailable>Registro non disponibile.</Unavailable> :
        <p className={muted}>Nessun movimento registrato.</p>}
      {item.kind === 'materia' && (
        <div className="mt-3 flex flex-wrap gap-x-4 border-t border-divider">
          <MoreLink href={cardPanelHref(cardHref, 'movimenti', { tipo: 'purchase_receipt' })}>Carichi da consegne</MoreLink>
          <MoreLink href={cardPanelHref(cardHref, 'movimenti', { tipo: 'production_usage' })}>Consumi di produzione</MoreLink>
        </div>
      )}
    </Card>
  );
}

export default async function AnswerPage(props: {
  params: Promise<{ kind: string; id: string }>;
  searchParams: Promise<{ q?: string; lotto?: string }>;
}) {
  const [params, search] = await Promise.all([props.params, props.searchParams]);
  const target = answerTargetSchema.safeParse(params);
  if (!target.success) notFound();
  const { kind, id } = target.data;
  const q = typeof search.q === 'string' ? search.q : '';
  const lotto = kind === 'materia' && typeof search.lotto === 'string' ? search.lotto : undefined;
  const now = new Date();
  const [item, session] = await Promise.all([
    kind === 'materia' ? getIngredientAnswer(id, now, lotto) : getFinishedAnswer(id, now),
    requireSession(),
  ]);
  if (!item) notFound();

  // La scheda con ?lotto= rimanda qui. Al ritorno conserviamo solo la ricerca.
  const base = `/inventory/scheda/${kind}/${id}`;
  const filters = new URLSearchParams();
  if (q) filters.set('q', q);
  const cardHref = base + (q ? '?' + filters : '');
  if (lotto) filters.set('lotto', lotto);
  const retryHref = base + '/dettaglio' + (filters.size ? '?' + filters : '');
  const today = romeToday(now);
  const ingredient = item.kind === 'materia';
  const canCount = session.role !== 'viewer' && item.kind === 'materia' && item.isActive && item.answer.quantity !== null;

  return (
    <div className="f0b-page mx-auto max-w-5xl space-y-4 p-3 text-ink [overflow-wrap:anywhere] sm:p-6 lg:p-8">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-6">
        <nav aria-label="Ritorna al prodotto" className="flex flex-wrap items-center justify-between gap-x-4">
          <Link className={link} prefetch={false} href={cardHref}>
            <ArrowLeft size={18} aria-hidden />Torna alla scheda<LinkPending />
          </Link>
          <Link className={cn(link, 'text-ink-muted')} prefetch={false}
            href={q ? `/inventory/cerca?q=${encodeURIComponent(q)}&elenco=1` : ingredient ? '/inventory' : '/inventory?sezione=banco'}>
            {q ? 'Risultati' : 'Magazzino'}<LinkPending />
          </Link>
        </nav>
        <StockSearchForm key={q} defaultValue={q} showPickupsLink={false} className="min-w-0 flex-1 sm:ml-auto sm:max-w-md" />
      </div>

      <Summary item={item} now={now} retryHref={retryHref} showLot={!!lotto} />
      {ingredient && lotto && <SelectedLot lot={item.selectedLot} today={today} />}

      <nav aria-label="Dettagli del prodotto" className={cn(
        'flex-wrap items-center gap-x-4 gap-y-1 border-y border-divider py-2',
        ingredient && canCount
          ? 'grid grid-cols-2 gap-x-2 max-sm:[&>a]:justify-center max-sm:[&>button]:!h-auto max-sm:[&>button]:min-h-12 max-sm:[&>button]:!whitespace-normal max-sm:[&>button]:px-2 [&>p]:col-span-full sm:flex'
          : 'flex justify-between sm:justify-start',
      )}>
        <a className={link} href={ingredient ? '#lotti' : '#banco'}>
          {ingredient ? <CalendarClock size={18} aria-hidden /> : <CalendarDays size={18} aria-hidden />}
          {ingredient ? 'Lotti' : 'Banco'}
        </a>
        <a className={link} href="#previsioni"><TrendingUp size={18} aria-hidden />Previsioni</a>
        {ingredient ?
          <ButtonLink className="relative !h-auto min-h-12 !whitespace-normal px-2 sm:ml-auto sm:px-4" prefetch={false} href={cardPanelHref(cardHref, 'movimenti')}
            aria-label={`Movimenti di ${item.name}`}>
            <History size={18} aria-hidden />Movimenti<LinkPending />
          </ButtonLink> :
          <a className={link} href="#movimenti"><History size={18} aria-hidden />Movimenti</a>}
        {ingredient && canCount &&
          <QuickCount item={{ ingredientProductId: item.id, ingredientName: item.name, unit: item.unit, currentQuantity: item.answer.quantity ?? 0 }} />}
      </nav>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        {ingredient ? <Lots item={item} today={today} /> : <CounterToday item={item} />}
        <Forecast item={item} />
      </div>
      <Movements item={item} cardHref={cardHref} />
    </div>
  );
}
