// =============================================================================
// app/(main)/orders/new/page.tsx
// Server Component: carica fornitori/ingredienti reali e, se ?plan=<id>,
// genera la bozza d'ordine dal fabbisogno REALE del piano (solo shortage > 0).
// Il form vero e proprio è il Client Component NewOrderForm.
// =============================================================================

import type { Metadata } from 'next';
import { listSuppliersWithChannel, listIngredients } from '@/modules/catalog/service';
import { getPreparationPlan, internalProductIds } from '@/modules/production/preparation-service';
import { getIngredientRequirements } from '@/modules/reporting/service';
import Link from 'next/link';
import { getOrder } from '@/modules/ordering/service';
import { repeatRows } from '@/modules/ordering/repeat';
import { NewOrderForm, type PrefillRow } from './NewOrderForm';

export const metadata: Metadata = { title: 'Nuovo ordine' };

function formatQty(n: number): string {
  // Mantiene i decimali reali senza rumore binario (max 3 come da DB).
  return String(Math.round(n * 1000) / 1000);
}

export default async function NewOrderPage(
  props: {
    searchParams: Promise<{ repeat?: string; plan?: string; ingredient?: string; qty?: string; ingredients?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const [suppliers, catalog, internal] = await Promise.all([
    listSuppliersWithChannel(),
    listIngredients(), internalProductIds(),
  ]);
  const ingredients = catalog.filter(i => !internal.has(i.id));

  let initialRows: PrefillRow[] | undefined;
  let initialSupplierId: string | undefined;
  let prefillNote: string | undefined;

  const repeat = searchParams.repeat;
  if (repeat) {
    const order = typeof repeat === 'string' && !searchParams.plan && !searchParams.ingredients && !searchParams.ingredient
      ? await getOrder(repeat).catch(() => null) : null;
    const supplier = suppliers.find(s => s.id === order?.supplierId);
    const rows = order && supplier && supplier.channel !== 'bakeryos' ? repeatRows(order, ingredients) : null;
    if (!rows) return (
      <div className="space-y-3 p-6">
        <p role="alert">Non posso ripetere l’ordine. Verifica il fornitore, gli ingredienti e le unità di misura.</p>
        <Link className="font-semibold text-primary" href="/orders/new">Prepara un nuovo ordine</Link>
      </div>
    );
    initialRows = rows;
    initialSupplierId = supplier?.id;
    prefillNote = 'Controlla le quantità ordinate la volta scorsa e i prezzi attuali. Puoi modificarli prima di creare la bozza.';
  }

  // Riordino MULTIPLO ("Ordina tutti i mancanti" / task dashboard):
  // ?ingredients=id:qty,id:qty — quantità già suggerite a monte (2×soglia − scorta).
  if (searchParams.ingredients && !searchParams.plan && !searchParams.ingredient) {
    const entries = searchParams.ingredients
      .split(',')
      .slice(0, 20)
      .map((pair) => {
        const [id, rawQty] = pair.split(':');
        const ing = ingredients.find((i) => i.id === id);
        if (!ing) return null;
        const qty = Number(rawQty);
        return {
          ingredientProductId: ing.id,
          quantity:            Number.isFinite(qty) && qty > 0 ? formatQty(qty) : '',
          unitSnapshot:        ing.unit,
          unitPriceSnapshot:   ing.unitPrice !== null ? String(ing.unitPrice) : '',
          supplierId:          ing.supplierId ?? null,
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);

    if (entries.length > 0) {
      initialRows = entries.map(({ supplierId: _s, ...row }) => row);
      // Preseleziona il fornitore più ricorrente tra i mancanti (come per i piani).
      const counts = new Map<string, number>();
      for (const e of entries) {
        if (e.supplierId) counts.set(e.supplierId, (counts.get(e.supplierId) ?? 0) + 1);
      }
      initialSupplierId = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      prefillNote =
        `${entries.length} ingredienti sotto soglia precompilati con la quantità suggerita ` +
        '(riporta la scorta a 2× la soglia): verifica e correggi prima di creare.';
    }
  }

  // Riordino rapido di UN ingrediente (da "Ordina subito" sugli alert scorte).
  if (searchParams.ingredient && !searchParams.plan) {
    const ing = ingredients.find((i) => i.id === searchParams.ingredient);
    if (ing) {
      const qty = searchParams.qty && Number(searchParams.qty) > 0 ? formatQty(Number(searchParams.qty)) : '';
      initialRows = [{
        ingredientProductId: ing.id,
        quantity:            qty,
        unitSnapshot:        ing.unit,
        unitPriceSnapshot:   ing.unitPrice !== null ? String(ing.unitPrice) : '',
      }];
      initialSupplierId = ing.supplierId ?? undefined; // preseleziona il fornitore dell'ingrediente
      prefillNote = `Riordino rapido: ${ing.name}.${qty ? ' Quantità suggerita per coprire la soglia — verifica e correggi.' : ' Inserisci la quantità da ordinare.'}`;
    }
  }

  if (searchParams.plan) {
    const { purchasing: requirements, steps } = await getPreparationPlan(await getIngredientRequirements(searchParams.plan));
    const shortages = requirements.filter((r) => r.estimatedShortage > 0 && !internal.has(r.ingredientProductId));

    if (shortages.length > 0) {
      initialRows = shortages.map((r) => ({
        ingredientProductId: r.ingredientProductId,
        quantity:            formatQty(r.estimatedShortage),
        unitSnapshot:        r.unit,
        unitPriceSnapshot:   r.currentUnitPrice !== null ? String(r.currentUnitPrice) : '',
      }));

      // Preseleziona il fornitore più ricorrente tra gli ingredienti in shortage.
      const counts = new Map<string, number>();
      for (const s of shortages) {
        if (s.supplierId) counts.set(s.supplierId, (counts.get(s.supplierId) ?? 0) + 1);
      }
      initialSupplierId = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];

      const estCost = shortages.reduce((sum, s) => sum + (s.estimatedShortageCost ?? 0), 0);
      prefillNote =
        `${shortages.length} ingredienti sotto fabbisogno per il piano del ${shortages[0].planDate}. ` +
        (estCost > 0
          ? `Costo stimato del riordino: ${new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(estCost)}. `
          : '') +
        'Quantità precompilate con lo shortage reale: verifica e correggi prima di creare.';
    } else {
      prefillNote = steps.length
        ? 'Le materie prime bastano. Nel piano trovi i semilavorati ancora da preparare.'
        : 'Le scorte coprono il fabbisogno del piano.';
    }
  }

  return (
    <NewOrderForm
      key={repeat}
      initialReview={!!repeat}
      suppliers={suppliers.map((s) => ({
        id: s.id, name: s.name, email: s.email, channel: s.channel, connectionId: s.connectionId,
      }))}
      ingredients={ingredients.map((i) => ({
        id: i.id, name: i.name, unit: i.unit, unitPrice: i.unitPrice,
      }))}
      initialSupplierId={initialSupplierId}
      initialRows={initialRows}
      prefillNote={prefillNote}
    />
  );
}
