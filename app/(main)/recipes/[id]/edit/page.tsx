// =============================================================================
// app/(main)/recipes/[id]/edit/page.tsx
// Server Component: carica ricetta + ingredienti reali e delega al form client.
// (Questa rotta era linkata dal dettaglio ricetta ma non esisteva: 404.)
// =============================================================================

import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getRecipe, listIngredients } from '@/modules/catalog/service';
import { EditRecipeForm } from './EditRecipeForm';
import { getFiscalPolicy, requireSession } from '@/modules/identity/service';
import { fiscalPolicy, sellPriceHint } from '@/modules/identity/fiscal-regime';
import type { Recipe } from '@/modules/catalog/types';

export const metadata: Metadata = { title: 'Modifica ricetta' };

export default async function EditRecipePage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  if ((await requireSession()).role === 'viewer') redirect(`/recipes/${params.id}`);
  let recipe: Recipe;
  try {
    recipe = await getRecipe(params.id);
  } catch {
    notFound();
  }

  const [ingredients, policy] = await Promise.all([
    listIngredients(),
    getFiscalPolicy().catch(() => fiscalPolicy(null, null)),
  ]);

  return (
    <EditRecipeForm
      sellPriceHint={sellPriceHint(policy)}
      recipe={{
        id:                  recipe.id,
        name:                recipe.name,
        category:            recipe.category,
        emoji:               recipe.emoji,
        basePortions:        recipe.basePortions,
        sellPricePerPortion: recipe.sellPricePerPortion,
        vatRate:             recipe.vatRate,
        notes:               recipe.notes,
        isActive:            recipe.isActive,
        ingredients: recipe.ingredients.map((i) => ({
          ingredientProductId: i.ingredientProductId,
          quantity:            String(i.quantity),
          unit:                i.unit,
        })),
      }}
      ingredientOptions={ingredients.map((i) => ({ id: i.id, name: i.name, unit: i.unit }))}
    />
  );
}
