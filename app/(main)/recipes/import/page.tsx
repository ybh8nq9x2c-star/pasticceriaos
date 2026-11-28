// =============================================================================
// app/(main)/recipes/import/page.tsx
// Import massivo ricette — shell server. Carica il catalogo ingredienti per i
// dropdown di associazione e monta il wizard client. force-dynamic perché il
// flusso accetta upload file e usa server actions.
// =============================================================================

import type { Metadata } from 'next';
import { listIngredients } from '@/modules/catalog/service';
import { isRecipeAiAvailable } from '@/modules/recipe-import/service';
import { RecipeImportWizard } from '@/components/recipes/RecipeImportWizard';
import { requireOrgId } from '@/modules/identity/service';
import { getMyWorkDraft } from '@/modules/work-drafts/service';

export const metadata: Metadata = { title: 'Importa ricette' };
export const dynamic = 'force-dynamic';

export default async function RecipeImportPage() {
  const [ingredients, orgId, draft] = await Promise.all([
    listIngredients(true),
    requireOrgId(),
    // ADR 011: la revisione in corso è sul server (best-effort: se non si legge, il wizard parte vuoto)
    getMyWorkDraft('recipe-import').catch(() => null),
  ]);
  const catalog = ingredients.map((i) => ({ id: i.id, name: i.name, unit: i.unit }));
  return (
    <RecipeImportWizard
      orgId={orgId}
      catalog={catalog}
      aiAvailable={isRecipeAiAvailable()}
      initialDraft={draft ? { payload: draft.payload, openRow: draft.openRow, requestKey: draft.requestKey, updatedAt: draft.updatedAt } : null}
    />
  );
}
