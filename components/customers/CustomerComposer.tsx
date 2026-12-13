import { getCustomerOrder } from '@/modules/customers/service';
import { redirect } from 'next/navigation';
import { PageHeader } from '@/components/ui/PageHeader';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { sectionSource, settleSources } from '@/lib/source-status';
import { businessToday } from '@/lib/business-calendar';
import { listRecipes } from '@/modules/catalog/service';
import { getRecipeCosts } from '@/modules/reporting/service';
import { getFiscalPolicy, requireSession } from '@/modules/identity/service';
import type { CustomerQuote } from '@/modules/customers/quote-types';
import { NewCustomerOrderForm } from '@/app/(main)/customers/new/NewCustomerOrderForm';

export async function CustomerComposer({ quote, repeatId }: {
  repeatId?: string;
  /** undefined per prenotare, null per un nuovo preventivo. */
  quote?: CustomerQuote | null;
}) {
  const quoting = quote !== undefined;
  const back = quote ? `/customers/quotes/${quote.id}` : quoting ? '/customers/quotes' : '/customers';
  const session = await requireSession();
  if (session.role === 'viewer' || (quote && quote.status !== 'draft')) redirect(back);
  const repeat = !quoting && repeatId ? await getCustomerOrder(repeatId).catch(() => null) : null;
  if (repeatId && !repeat) redirect('/customers');
  const { values, reads } = await settleSources({
    recipes: listRecipes(), costs: getRecipeCosts(), policy: getFiscalPolicy(),
  }, { recipes: 'ricettario', costs: 'prezzi e costi delle ricette', policy: 'regime IVA' });
  const costs = new Map((values.costs ?? []).map(row => [row.recipeId, row]));
  const regime = values.policy?.regime ?? null;
  const recipes = (values.recipes ?? []).map(r => {
    const row = costs.get(r.id);
    // La torta da dieci porzioni con resa di un pezzo ha il costo di tutta la dose.
    // Una distinta incompleta, una resa sconosciuta o un prezzo IVA mancante non danno una stima automatica.
    const perPortion = regime === 'forfettario' ? row?.marginCostPerPortion : row?.costPerPortion;
    const complete = row && row.ingredientCount > 0 && row.ingredientCount === row.pricedIngredientCount;
    const pieceCost = complete && values.policy && perPortion != null && r.piecesPerBatch && r.piecesPerBatch > 0
      ? perPortion * row.basePortions / r.piecesPerBatch : null;
    return {
      id: r.id, name: r.name, rate: row?.sellVatRate ?? null,
      price: row?.sellPricePerPortion ?? null, cost: pieceCost,
      portionsPerPiece: r.piecesPerBatch && r.piecesPerBatch > 0 ? r.basePortions / r.piecesPerBatch : null,
    };
  });
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4 p-4 sm:p-6 lg:p-8">
      <PageHeader
        title={quote ? `Modifica preventivo n. ${quote.number}` : quoting ? 'Nuovo preventivo' : 'Nuovo ordine cliente'}
        backHref={back}
        backLabel={quote ? 'Preventivo' : quoting ? 'Preventivi' : 'Ordini cliente'}
        subtitle={quoting ? 'La prenotazione entra nei ritiri solo quando confermi che il cliente ha accettato.' : undefined}
      />
      {repeat && <p role="status" className="rounded-xl bg-surface-2 p-4">
        Nuova prenotazione per {repeat.customerName}. Scegli il giorno, controlla quantità e prezzi e indica le personalizzazioni. Acconti e note restano sulla prenotazione precedente.
      </p>}
      <SourceStamp source={sectionSource([reads.recipes, reads.costs, reads.policy])}
        retryHref={quote ? `${back}?edit=1` : repeat ? `/customers/new?ripeti=${repeat.id}` : `${back}/new`} />
      {values.recipes && (
        <NewCustomerOrderForm key={quote ? `${quote.id}:${quote.revision}` : repeat?.id ?? back}
          repeat={repeat} recipes={recipes} regime={regime} quote={quote} back={back} today={businessToday()} />
      )}
    </div>
  );
}
