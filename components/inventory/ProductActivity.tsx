import type { ReactNode } from 'react';
import { ArrowRight, ChevronUp } from 'lucide-react';
import { MovementForm } from '@/app/(main)/inventory/movement/MovementForm';
import { ProductActions } from '@/components/inventory/ProductActions';
import { ProductMovements, type prepareProductHistory } from '@/components/inventory/ProductMovements';
import { ButtonLink } from '@/components/ui/Button';
import { LinkPending } from '@/components/ui/LinkPending';
import { cardPanelHref, movementPanel, type StockCardQuery } from '@/lib/inventory-links';
import type { UnitOfMeasure } from '@/lib/database.types';

export function ProductActivity({ ingredient, cardHref, searchParams, canWrite, quantity, inCatalog, history, children }: {
  ingredient: { id: string; name: string; unit: UnitOfMeasure; isActive: boolean };
  cardHref: string;
  searchParams: StockCardQuery;
  canWrite: boolean;
  quantity: number | null;
  inCatalog?: boolean;
  history: ReturnType<typeof prepareProductHistory>;
  children: ReactNode;
}) {
  const panel = movementPanel(searchParams.pannello);
  const expanded = panel === 'movimenti';
  const adding = panel === 'nuovo-movimento';
  const enabled = canWrite && ingredient.isActive;
  const { tipo } = searchParams;
  const initialType = tipo === 'waste' || tipo === 'return_to_supplier' ? tipo : '';
  return (
    <section id="movimenti" aria-labelledby="movimenti-scheda" className="min-w-0 scroll-mt-20 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <h2 id="movimenti-scheda" className="min-w-0 text-lg font-bold tracking-tight [overflow-wrap:anywhere]">
          {expanded || adding ? 'Movimenti' : 'Ultimi movimenti'}
          {expanded && <span className="block text-sm font-normal text-ink-muted xl:hidden">{ingredient.name}</span>}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <ButtonLink href={expanded ? cardHref + '#movimenti' : cardPanelHref(cardHref, 'movimenti')}
            prefetch={false} variant="ghost" size="sm" className="relative !h-auto min-h-11 !whitespace-normal !px-2 py-1 text-center">
            {expanded ? 'Mostra meno' : <>Vedi tutti<span className="sr-only"> i movimenti</span></>}
            {expanded ? <ChevronUp size={17} aria-hidden /> : <ArrowRight size={17} aria-hidden />}
            <LinkPending />
          </ButtonLink>
          {inCatalog && !adding && enabled && (
            <ProductActions key={ingredient.id} ingredient={ingredient} quantity={quantity} cardHref={cardHref} compact />
          )}
        </div>
      </div>
      {adding && (enabled ? (
        <MovementForm key={ingredient.id + ':' + initialType} ingredient={ingredient} initialType={initialType}
          currentQuantity={quantity} backHref={cardHref + '#movimenti'} />
      ) : (
        <p role="status" className="text-sm text-ink-muted">
          {canWrite ? 'Riattiva l’ingrediente prima di registrare un movimento.' : 'Hai accesso in sola lettura.'}
        </p>
      ))}
      {expanded ? <ProductMovements cardHref={cardHref} history={history} /> : children}
    </section>
  );
}
