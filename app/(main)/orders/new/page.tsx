import type { Metadata } from 'next';
import { ButtonLink } from '@/components/ui/Button';
import { formatDate } from '@/lib/utils';
import { orderQuantityFor } from '@/lib/units';
import { listSuppliersWithChannel, listOrderIngredients } from '@/modules/catalog/service';
import type { IngredientProduct } from '@/modules/catalog/types';
import { requireSession } from '@/modules/identity/service';
import { getOrder } from '@/modules/ordering/service';
import { repeatRows } from '@/modules/ordering/repeat';
import { getPreparationPlan } from '@/modules/production/preparation-service';
import { getIngredientRequirements } from '@/modules/reporting/service';
import { NewOrderForm, type PrefillRow } from './NewOrderForm';

export const metadata: Metadata = { title: 'Nuovo ordine' };

function suggestedRow(ingredient: Pick<IngredientProduct, 'id' | 'unit' | 'unitPrice'>, quantity: number): PrefillRow {
  return {
    ingredientProductId: ingredient.id,
    quantity: Number.isFinite(quantity) && quantity > 0 ? String(orderQuantityFor(quantity)) : '',
    unitSnapshot: ingredient.unit,
    unitPriceSnapshot: ingredient.unitPrice == null ? '' : String(ingredient.unitPrice),
  };
}

function mostFrequentSupplier(items: { supplierId?: string | null }[]) {
  const counts = new Map<string, number>();
  for (const { supplierId } of items) {
    if (supplierId) counts.set(supplierId, (counts.get(supplierId) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}

export default async function NewOrderPage(props: {
  searchParams: Promise<{ repeat?: string; plan?: string; ingredient?: string; qty?: string; ingredients?: string }>;
}) {
  const [query, { role }] = await Promise.all([props.searchParams, requireSession()]);
  if (role === 'viewer') return (
    <div className="mx-auto max-w-6xl space-y-3 px-3 py-5 sm:px-6 lg:px-8">
      <h1 className="text-2xl font-bold">Nuovo ordine d’acquisto</h1>
      <p>Hai accesso in sola lettura. Puoi consultare gli ordini già registrati.</p>
      <ButtonLink href="/orders">Torna agli ordini</ButtonLink>
    </div>
  );

  // Ripetizione e fabbisogno non dipendono dai cataloghi. Evitiamo una seconda attesa.
  const { repeat, plan } = query;
  const [suppliers, ingredients, previous, preparation] = await Promise.all([
    listSuppliersWithChannel(),
    listOrderIngredients(),
    typeof repeat === 'string' && repeat && !plan && !query.ingredients && !query.ingredient
      ? getOrder(repeat).catch(() => null) : null,
    !repeat && typeof plan === 'string' && plan
      ? getIngredientRequirements(plan).then(getPreparationPlan) : null,
  ]);

  let initialRows: PrefillRow[] | undefined;
  let initialSupplierId: string | undefined;
  let prefillNote: string | undefined;
  let initialNotes = '';

  if (repeat) {
    const supplier = suppliers.find(s => s.id === previous?.supplierId);
    const rows = previous && supplier && supplier.channel !== 'bakeryos' ? repeatRows(previous, ingredients) : null;
    if (!rows) return (
      <div className="mx-auto max-w-6xl space-y-3 px-3 py-5 sm:px-6 lg:px-8">
        <p role="alert">Non posso ripetere l’ordine. Verifica il fornitore, gli ingredienti e le unità di misura.</p>
        <ButtonLink href="/orders/new">Prepara un nuovo ordine</ButtonLink>
      </div>
    );
    initialRows = rows;
    initialSupplierId = supplier?.id;
    prefillNote = 'Controlla le quantità dell’ultimo ordine e i prezzi attuali prima di creare la bozza.';
  } else if (preparation) {
    const internal = new Set(preparation.productIds);
    const shortages = preparation.purchasing.filter(r => r.estimatedShortage > 0 && !internal.has(r.ingredientProductId));
    if (shortages.length) {
      initialRows = shortages.map(r => ({
        ingredientProductId: r.ingredientProductId,
        quantity: String(orderQuantityFor(r.estimatedShortage)),
        unitSnapshot: r.unit,
        unitPriceSnapshot: r.currentUnitPrice == null ? '' : String(r.currentUnitPrice),
      }));
      initialSupplierId = mostFrequentSupplier(shortages);
      prefillNote = `Le quantità proposte coprono ciò che manca per il piano del ${formatDate(shortages[0].planDate)}. Verifica il fornitore e le quantità.`;
      initialNotes = 'Riordino da fabbisogno piano produzione.';
    } else {
      prefillNote = preparation.steps.length
        ? 'Le materie prime bastano. Nel piano trovi i semilavorati ancora da preparare.'
        : 'Le scorte coprono il fabbisogno del piano.';
    }
  } else if (query.ingredient) {
    const item = ingredients.find(i => i.id === query.ingredient);
    if (item) {
      const row = suggestedRow(item, Number(query.qty));
      initialRows = [row];
      initialSupplierId = item.supplierId ?? undefined;
      prefillNote = `Riordino di ${item.name}. ${row.quantity ? 'Verifica la quantità suggerita.' : 'Inserisci la quantità da ordinare.'}`;
    }
  } else if (typeof query.ingredients === 'string' && query.ingredients) {
    const byId = new Map(ingredients.map(i => [i.id, i]));
    const items = query.ingredients.split(',', 20).flatMap(pair => {
      const [id, quantity] = pair.split(':');
      const ingredient = byId.get(id);
      return ingredient ? [{ supplierId: ingredient.supplierId, row: suggestedRow(ingredient, Number(quantity)) }] : [];
    });
    if (items.length) {
      initialRows = items.map(i => i.row);
      initialSupplierId = mostFrequentSupplier(items);
      prefillNote = 'Le quantità suggerite riportano le scorte al doppio della soglia. Verifica il fornitore e le quantità.';
    }
  }

  return <NewOrderForm
    key={[repeat, plan, query.ingredient, query.qty, query.ingredients].join('|')}
    initialReview={!!repeat}
    suppliers={suppliers.map(({ id, name, email, channel, connectionId }) => ({ id, name, email, channel, connectionId }))}
    catalogRows={ingredients.map(i => [i.id, i.name, i.sku, i.unit, i.unitPrice, i.supplierId])}
    initialSupplierId={initialSupplierId}
    initialRows={initialRows}
    initialNotes={initialNotes}
    prefillNote={prefillNote}
  />;
}
