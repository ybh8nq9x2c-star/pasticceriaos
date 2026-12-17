import type { Metadata } from 'next';
import { Wheat } from 'lucide-react';
import { listIngredients, listSuppliers } from '@/modules/catalog/service';
import { requireSession } from '@/modules/identity/service';
import { sectionSource, settleSources } from '@/lib/source-status';
import { ButtonLink } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { EmptyState } from '@/components/ui/EmptyState';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { IngredientsManager } from '@/components/ingredients/IngredientsManager';

export const metadata: Metadata = { title: 'Ingredienti' };

export default async function IngredientsPage() {
  const [session, { values, reads }] = await Promise.all([
    requireSession(),
    settleSources(
      { ingredients: listIngredients(false, true), suppliers: listSuppliers(false) },
      { ingredients: 'ingredienti', suppliers: 'fornitori' },
    ),
  ]);
  const canEdit = session.role !== 'viewer';
  const source = sectionSource([reads.ingredients, reads.suppliers]);
  return (
    <div className="mx-auto max-w-5xl p-4 sm:p-6 lg:p-8">
      <PageHeader title="Ingredienti" action={canEdit &&
        <ButtonLink variant="primary" href="/ingredients/new">Nuovo ingrediente</ButtonLink>}
      />
      <SourceStamp source={source} retryHref="/ingredients" section="ingredienti" className="-mt-5 mb-4" />
      {values.ingredients && (values.ingredients.length === 0 ? (
        <EmptyState
          icon={Wheat}
          title="Nessun ingrediente"
          description={canEdit ? 'Aggiungi il primo ingrediente per usarlo nelle ricette.' : 'Il catalogo è ancora vuoto.'}
        />
      ) : (
        <IngredientsManager
          ingredients={values.ingredients}
          canEdit={canEdit}
          suppliers={values.suppliers?.map(({ id, name, email, isActive }) => ({ id, name, email, isActive }))}
        />
      ))}
    </div>
  );
}
