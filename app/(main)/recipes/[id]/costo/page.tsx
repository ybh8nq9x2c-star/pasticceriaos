// =============================================================================
// app/(main)/recipes/[id]/costo/page.tsx — «Completa il costo» (V6).
// Server Component: legge ricetta, distinta con costi (v_recipe_cost_breakdown)
// e origine dei prezzi (V4), calcola lo stato con il modulo puro
// `modules/reporting/cost-status.ts` e monta il flusso guidato:
//   1. solo i prezzi mancanti (+ resa, se serve) in un unico schermo;
//   2. il prezzo di vendita;
//   3. costo per pezzo + margine stimato sugli ingredienti, con le esclusioni.
// Le scritture passano da catalog.completeRecipeCost → updateIngredient /
// updateRecipe (nessun write-path nuovo).
// =============================================================================

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getRecipe, getPriceOrigins } from '@/modules/catalog/service';
import { getRecipeCostBreakdown } from '@/modules/reporting/service';
import { recipeCostState } from '@/modules/reporting/cost-status';
import type { Recipe } from '@/modules/catalog/types';
import { CompleteCostFlow, type CostFlowLine } from './CompleteCostFlow';

export const metadata: Metadata = { title: 'Costo della ricetta' };
export const dynamic = 'force-dynamic';

export default async function RecipeCostPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  let recipe: Recipe;
  try {
    recipe = await getRecipe(params.id);
  } catch {
    notFound();
  }

  const breakdown = await getRecipeCostBreakdown(recipe.id);
  const origins = await getPriceOrigins(breakdown.map((l) => l.ingredientProductId)).catch(() => null);
  const state = recipeCostState({
    basePortions: recipe.basePortions,
    sellPricePerPortion: recipe.sellPricePerPortion,
    lines: breakdown,
  });

  const lines: CostFlowLine[] = breakdown.map((l) => ({
    key: l.recipeIngredientId,
    ingredientProductId: l.ingredientProductId,
    name: l.ingredientName,
    quantity: l.quantity,
    unit: l.unit,
    priceUnit: l.priceUnit,
    unitPrice: l.unitPrice,
    lineCost: l.lineCost,
    origin: origins?.get(l.ingredientProductId) ?? null,
  }));

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-2xl mx-auto">
      <div className="mb-5">
        <Link href={`/recipes/${recipe.id}`} className="text-sm text-ink-muted hover:text-ink transition-colors">
          ← {recipe.name}
        </Link>
        <h1 className="text-2xl sm:text-3xl font-bold text-ink mt-2">
          {recipe.emoji ? `${recipe.emoji} ` : ''}Quanto costa una porzione di {recipe.name}?
        </h1>
        <p className="text-sm text-ink-muted mt-1">
          Prezzi correnti in anagrafica, oggi. Ti chiediamo solo quello che manca.
        </p>
      </div>
      <CompleteCostFlow
        recipeId={recipe.id}
        basePortions={recipe.basePortions}
        sellPricePerPortion={recipe.sellPricePerPortion}
        state={state}
        lines={lines}
        originsAvailable={origins !== null}
      />
    </div>
  );
}
