import Link from 'next/link';
import { Card, CardBody, CardTitle } from '@/components/ui/Card';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { sectionSource, settleSources } from '@/lib/source-status';
import { formatQuantityFull } from '@/lib/units';
import { UNIT_SHORT } from '@/lib/utils';
import { getPickupCoverage, getPlanForDate, getPlanPreflight } from '@/modules/production/service';
import { planOutcome } from '@/modules/customers/quote-schemas';
import { listRecipes } from '@/modules/catalog/service';
import { LinkRecipe, PlanOrder } from './OrderActions';
import { planLabel } from './presentation';

export async function OrderProduction({ id, date, editable, outcome }: {
  id: string; date: string; editable: boolean; outcome?: string;
}) {
  const plan = getPlanForDate(date);
  const checks: Promise<Awaited<ReturnType<typeof getPlanPreflight>> | null> = plan.then(async p =>
    p && (p.status === 'draft' || p.status === 'in_progress') ? getPlanPreflight(p.id) : null);
  const { values, reads } = await settleSources({
    plan,
    coverage: getPickupCoverage({ date, until: null }),
    checks,
  }, { plan: 'piano del giorno', coverage: 'copertura dei ritiri', checks: 'scorte per la produzione' });
  const result = planOutcome.safeParse(outcome);
  const products = values.coverage?.products.filter(p => p.slots.some(s => s.customers.some(c => c.orderId === id))) ?? [];
  const unlinked = values.coverage?.unlinked.filter(row => row.orderId === id);
  const catalog = editable && unlinked?.length
    ? await settleSources({ recipes: listRecipes() }, { recipes: 'ricettario' }) : null;
  const recipes = catalog?.values.recipes?.map(r => ({ id: r.id, name: r.name }));
  const shortages = values.checks?.exceptions.filter(e => e.kind === 'insufficient_stock') ?? [];
  return (
    <Card>
      <CardBody className="space-y-3">
        <CardTitle>Produzione del giorno</CardTitle>
        {result.success && <p role="status" className="font-bold">{planLabel[result.data]}</p>}
        {values.plan === null && <p>Non c’è un piano attivo per il giorno del ritiro.</p>}
        {products.length > 0 && <>
          <p className="text-sm text-ink-muted">Pezzi previsti per tutti i ritiri del giorno, comprese le dosi ancora da produrre.</p>
          <ul className="space-y-1">{products.map(p => <li key={p.recipeId}>
            <strong>{p.recipeName}</strong> · {p.missing === null ? 'Indica la resa in pezzi nella ricetta.'
              : p.missing > 0 ? `Pezzi mancanti nel piano · ${formatQuantityFull(p.missing)}` : 'Ritiri coperti dal piano'}
          </li>)}</ul>
        </>}
        {!!unlinked?.length && <p className="text-warning-strong">
          Articoli senza ricetta collegata · {unlinked.length}. Controlla i ritiri prima di produrre.
        </p>}
        {recipes && (recipes.length === 0
          ? <Link className="link inline-flex min-h-11 items-center" href="/recipes/new">Crea la prima ricetta</Link>
          : unlinked?.map(row => row.itemId && <LinkRecipe key={row.itemId} orderId={id} itemId={row.itemId}
              description={row.description} recipes={recipes} />))}
        {shortages.length > 0 && <>
          <p className="font-semibold text-warning-strong">Da reperire per il piano del giorno</p>
          <ul>{shortages.map(s => <li key={s.ingredientProductId} className="tnum">
            {s.ingredientName} · {formatQuantityFull(s.shortage)} {UNIT_SHORT[s.unit]}
          </li>)}</ul>
        </>}
        {values.checks?.exceptions.some(e => e.kind !== 'insufficient_stock') &&
          <p className="text-warning-strong">Alcune ricette richiedono una verifica. Apri il piano.</p>}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {values.plan && <Link href={`/production/${values.plan.id}`} className="link inline-flex min-h-11 items-center">Apri piano di produzione</Link>}
          <Link className="link inline-flex min-h-11 items-center" href={`/inventory/ritiri?data=${date}`}>Ritiri del giorno</Link>
          {editable && <PlanOrder key={reads.plan.at} id={id} />}
        </div>
        <SourceStamp source={sectionSource([reads.plan, reads.coverage, reads.checks, ...(catalog ? [catalog.reads.recipes] : [])])} retryHref={`/customers/${id}`} />
      </CardBody>
    </Card>
  );
}
