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
import { redirect } from 'next/navigation';
import { requireSession } from '@/modules/identity/service';
import { getMyWorkDraft } from '@/modules/work-drafts/service';

export const metadata: Metadata = { title: 'Importa ricette' };
export const dynamic = 'force-dynamic';

export default async function RecipeImportPage() {
  const session = await requireSession();
  if (session.role === 'viewer') redirect('/recipes');
  const [ingredients, draftRes] = await Promise.all([
    listIngredients(true),
    // ADR 011: la revisione in corso è sul server. P3: una lettura fallita NON è «nessuna bozza»
    // (il wizard lo dice e non salva, per non sovrascrivere quella esistente).
    getMyWorkDraft('recipe-import').then(
      (d) => ({ ok: true as const, d }),
      () => ({ ok: false as const, d: null }),
    ),
  ]);
  const draft = draftRes.d;
  const catalog = ingredients.map((i) => ({ id: i.id, name: i.name, unit: i.unit }));
  return (
    <RecipeImportWizard
      orgId={session.organizationId}
      catalog={catalog}
      aiAvailable={isRecipeAiAvailable()}
      draftUnavailable={!draftRes.ok}
      initialDraft={draft ? { payload: draft.payload, openRow: draft.openRow, requestKey: draft.requestKey, updatedAt: draft.updatedAt } : null}
    />
  );
}
