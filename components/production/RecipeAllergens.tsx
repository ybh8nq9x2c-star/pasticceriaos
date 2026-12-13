import Link from 'next/link';
import { FACT_LABELS } from '@/lib/fact-state';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { sectionSource, settleSources } from '@/lib/source-status';
import { getRecipeAllergens } from '@/modules/production/allergen-service';

export async function RecipeAllergens({ recipeId }: { recipeId: string }) {
  const { values, reads } = await settleSources(
    { recipe: getRecipeAllergens(recipeId) }, { recipe: 'composizione e allergeni' },
  );
  const summary = values.recipe;
  return (
    <section className="space-y-3 rounded-xl border border-border bg-surface-2 p-4 [overflow-wrap:anywhere]"
      aria-labelledby="titolo-allergeni" data-testid="recipe-allergens">
      <h2 className="text-xl font-bold" id="titolo-allergeni">Allergeni della ricetta</h2>
      {summary && <>
        {summary.issues.length ? (
          <div className="space-y-2 rounded-lg bg-warning-light p-3 text-warning-strong">
            <p className="font-semibold">{FACT_LABELS.to_verify} · l’elenco è incompleto</p>
            <ul>{summary.problems.map(({ kind, id, message }, i) => <li key={i}>
              {kind === 'issue' ? message : <Link className="link inline-flex min-h-11 items-center"
                href={kind === 'ingredient' ? `/ingredients/${id}#allergeni` : `/recipes/${id}#verifica-laboratorio`}>
                {message}
              </Link>}
            </li>)}</ul>
            {summary.problems.length === 0 && <p>{summary.issues.join(' ')}</p>}
            <p>La produzione resta disponibile. Le etichette dei lotti preparati con dati incompleti non si potranno stampare.</p>
          </div>
        ) : <p className="font-semibold text-success-strong">Schede verificate</p>}
        {summary.contains.length > 0 && <p>Contiene <strong>{summary.contains.join(', ')}</strong></p>}
        {summary.traces.length > 0 && <p>Può contenere tracce di <strong>{summary.traces.join(', ')}</strong></p>}
        {!summary.issues.length && !summary.contains.length && !summary.traces.length &&
          <p>Le schede verificate non riportano allergeni o tracce. Questo dato non certifica l’assenza di allergeni.</p>}
        <p className="text-sm text-ink-muted">Anteprima dalle schede attuali, inclusi i semilavorati. Al banco controlla sempre il lotto prodotto.</p>
      </>}
      <SourceStamp source={sectionSource([reads.recipe])} section="allergeni-ricetta" retryHref={`/recipes/${recipeId}`} />
    </section>
  );
}
