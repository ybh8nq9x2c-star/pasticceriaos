import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ArrowLeft, ArrowUpRight, CalendarClock, ChevronRight, ClipboardCheck, Truck, Store, ChefHat } from 'lucide-react';
import { ProductActivity } from '@/components/inventory/ProductActivity';
import { ProductActions } from '@/components/inventory/ProductActions';
import { ProductRecent } from '@/components/inventory/ProductRecent';
import { ProductSearch } from '@/components/inventory/ProductSearch';
import { prepareProductHistory } from '@/components/inventory/ProductMovements';
import { RefreshStock } from '@/components/inventory/RefreshStock';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { LinkPending } from '@/components/ui/LinkPending';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { movementPanel, movementParams, type StockCardQuery } from '@/lib/inventory-links';
import { sectionSource } from '@/lib/source-status';
import { formatQuantityFull } from '@/lib/units';
import { cn, UNIT_SHORT } from '@/lib/utils';
import { requireSession } from '@/modules/identity/service';
import { savedLabel } from '@/lib/resume-queue';
import { movementTypeLabel } from '@/modules/inventory/answer';
import { answerTargetSchema } from '@/modules/inventory/schemas';
import { getStockCard } from '@/modules/inventory/service';

export const metadata: Metadata = { title: 'Scheda prodotto · Magazzino' };
type StockCard = NonNullable<Awaited<ReturnType<typeof getStockCard>>>;
const navLink = 'relative inline-flex min-h-11 items-center gap-1.5 rounded-lg text-sm font-semibold text-ink-muted hover:text-ink';
const detailLink = 'relative flex min-h-12 min-w-0 items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold hover:bg-surface-offset';

function Balance({ card, unit }: { card: StockCard; unit: string }) {
  const { answer, minThreshold } = card;
  const { quantity } = answer;
  const last = card.lastMovement;
  const below = quantity !== null && quantity >= 0 && minThreshold !== null && quantity < minThreshold;
  const warning = quantity !== null && (quantity < 0 || below);
  return (
    <div data-answer-state={answer.state} className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold">{card.unit ? 'Giacenza' : 'Disponibili al banco'}</h2>
        {quantity !== null && <Badge variant={warning ? 'warning' : 'neutral'}>
          {below && quantity > 0 ? 'Sotto soglia' : answer.label}
        </Badge>}
      </div>
      {quantity === null ? (
        <p className={cn('text-xl font-bold', answer.state === 'unavailable' ? 'text-warning-strong' : 'text-ink')}>{answer.label}</p>
      ) : (
        <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-1">
          <p className={cn('min-w-0 tnum text-4xl font-bold tracking-tight [overflow-wrap:anywhere]', warning && 'text-warning-strong')}>
            {formatQuantityFull(quantity)} <span className="text-xl font-semibold text-ink-muted">{unit}</span>
          </p>
          {minThreshold !== null && minThreshold > 0 && (
            <p className="pb-1 text-sm text-ink-muted">Soglia <strong className="tnum text-ink">{formatQuantityFull(minThreshold)} {unit}</strong></p>
          )}
        </div>
      )}
      <p className="text-xs text-ink-muted first-letter:uppercase" data-testid="stock-answer-source">
        {answer.state === 'not_initialized'
          ? card.unit ? 'Registra la quantità già presente o ricevi la prima consegna.' : 'Registra la produzione per aggiornare il banco.'
          : quantity === null || !last ? answer.detail : <>
            <span className="sr-only">Ultimo movimento </span>
            {movementTypeLabel(last.movementType)} · <time dateTime={last.createdAt}>{savedLabel(last.createdAt, new Date(card.at))}</time>
          </>}
      </p>
    </div>
  );
}

function Details({ href, material }: { href: string; material: boolean }) {
  const First = material ? CalendarClock : Store;
  const Second = material ? Truck : ChefHat;
  return (
    <nav aria-label="Dettagli del prodotto" className="grid grid-cols-2 divide-x divide-divider border-t border-divider tabwrap:grid-cols-1 tabwrap:divide-x-0 tabwrap:divide-y xl:grid-cols-1 xl:divide-x-0 xl:divide-y">
      <Link prefetch={false} href={href + (material ? '#lotti' : '#banco')} className={detailLink}>
        <First className="shrink-0 text-ink-muted" size={18} aria-hidden />
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{material ? 'Lotti e scadenze' : 'Oggi al banco'}</span>
        <ChevronRight className="shrink-0 text-ink-muted" size={16} aria-hidden /><LinkPending />
      </Link>
      <Link prefetch={false} href={href + '#previsioni'} className={detailLink}>
        <Second className="shrink-0 text-ink-muted" size={18} aria-hidden />
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{material ? 'Arrivi e consumi' : 'Da produrre'}</span>
        <ChevronRight className="shrink-0 text-ink-muted" size={16} aria-hidden /><LinkPending />
      </Link>
    </nav>
  );
}

export default async function StockCardPage(props: {
  params: Promise<{ kind: string; id: string }>;
  searchParams: Promise<StockCardQuery>;
}) {
  const [{ kind, id }, params] = await Promise.all([props.params, props.searchParams]);
  const { q, lotto } = params;
  const target = answerTargetSchema.safeParse({ kind, id });
  if (!target.success) notFound();
  const href = `/inventory/scheda/${target.data.kind}/${id}`;
  const query = new URLSearchParams();
  if (typeof q === 'string' && q) query.set('q', q);
  if (typeof lotto === 'string' && lotto) {
    query.set('lotto', lotto);
    redirect(`${href}/dettaglio?${query}`);
  }
  const panel = movementPanel(params.pannello);
  const history = kind === 'materia' && panel === 'movimenti' ? prepareProductHistory(id, params) : null;
  const [session, card] = await Promise.all([requireSession(), getStockCard(target.data, { showRecent: !history })]);
  if (!card) notFound();
  const unit = card.unit ? UNIT_SHORT[card.unit] : 'pz';
  const suffix = query.size ? '?' + query : '';
  const cardHref = href + suffix;
  const backQuery = new URLSearchParams(query);
  if (panel) movementParams(panel, params).forEach((value, key) => backQuery.set(key, value));
  const canWrite = session.role !== 'viewer';
  const ingredient = card.unit ? { id, name: card.name, unit: card.unit, isActive: card.isActive } : null;
  const recent = <ProductRecent recent={card.recent} unit={unit} href={cardHref} at={card.at} />;

  return (
    <div className="f0b-page mx-auto w-full max-w-6xl px-3 pb-6 pt-2 sm:px-6 sm:pt-4 lg:px-8">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <Link prefetch={false} className={navLink} href={query.has('q') ? `/inventory/cerca?${backQuery}&elenco=1` : ingredient ? '/inventory' : '/inventory?sezione=banco'}>
          <ArrowLeft size={18} aria-hidden />{query.has('q') ? 'Risultati' : 'Magazzino'}<LinkPending />
        </Link>
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <ProductSearch />
          <SourceStamp compact section="saldo-scheda" retryHref={cardHref}
            source={sectionSource([{ label: 'saldo di magazzino', ok: card.answer.state !== 'unavailable', at: card.at }])} />
          <RefreshStock />
        </div>
      </div>

      <div className="mt-1 grid items-start gap-4 sm:mt-3 sm:gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] xl:gap-x-6"
        data-testid="stock-answer">
        <header className="min-w-0 xl:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-x-3">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-muted">
              <span className={card.sku ? 'tabwrap:sr-only' : undefined}>{ingredient ? 'Materia prima' : 'Prodotto finito'}</span>
              {card.sku && <span className="min-w-0 tnum [overflow-wrap:anywhere]"><span aria-hidden className="tabwrap:hidden">· </span>{card.sku}</span>}
              {!card.isActive && <Badge>Disattivato</Badge>}
              {!canWrite && <Badge>Sola lettura</Badge>}
            </div>
            <Link prefetch={false} href={ingredient ? '/ingredients/' + id : '/recipes/' + id} className={navLink}>
              {ingredient ? 'Anagrafica' : 'Ricetta'}<ArrowUpRight size={17} aria-hidden /><LinkPending />
            </Link>
          </div>
          <h1 className="text-3xl font-bold tracking-tight [overflow-wrap:anywhere]">{card.name}</h1>
        </header>

        <Card as="section" aria-label="Scorte e operazioni" className="min-w-0">
          <div className="space-y-4 p-4 sm:p-5">
            <Balance card={card} unit={unit} />
            {canWrite && (ingredient
              ? ingredient.isActive && panel !== 'nuovo-movimento' &&
                <ProductActions key={id} ingredient={ingredient} quantity={card.answer.quantity}
                  initial={card.answer.state === 'not_initialized'} cardHref={cardHref} />
              : card.answer.state === 'not_initialized' ? (
                <ButtonLink href={`/production?registra=1&recipe=${id}#registra`} size="lg" fullWidth prefetch={false} variant="primary">
                  <ChefHat size={18} aria-hidden />Registra produzione
                </ButtonLink>
              ) : card.answer.state !== 'unavailable' && (
                <ButtonLink href="/banco/chiusura" size="lg" fullWidth prefetch={false}>
                  <ClipboardCheck size={18} aria-hidden />Apri il conteggio
                </ButtonLink>
              ))}
          </div>
          <Details material={!!ingredient} href={href + '/dettaglio' + suffix} />
        </Card>

        {ingredient ? (
          <ProductActivity ingredient={ingredient} quantity={card.answer.quantity} cardHref={cardHref}
            searchParams={params} canWrite={canWrite} history={history}>
            {recent}
          </ProductActivity>
        ) : (
          <section aria-labelledby="movimenti-scheda" className="min-w-0 space-y-2">
            <h2 id="movimenti-scheda" className="text-lg font-bold tracking-tight">Ultimi movimenti</h2>
            {recent}
          </section>
        )}
      </div>
    </div>
  );
}
