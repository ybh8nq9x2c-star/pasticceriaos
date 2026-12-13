import Link from 'next/link';
import { z } from 'zod';
import { businessToday } from '@/lib/business-calendar';
import { formatQuantityFull } from '@/lib/units';
import { formatUnitPrice } from '@/lib/price-format';
import { requireSession } from '@/modules/identity/service';
import { canPostRecipe } from '@/modules/production/preflight';
import { getSubstitutes, getUsageRecipe } from '@/modules/production/service';
import { toCompletionReport } from '@/modules/production/completion-report';
import { listPreparations } from '@/modules/production/preparation-service';
import { settleSources, sectionSource } from '@/lib/source-status';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { ConfigureBase, MakeBase } from './PreparationForms';

const date = (d: string) => d.split('-').reverse().join('/');

export async function Preparations({ recipeId, doses, planId, configure = false }: {
  recipeId?: string; doses?: string; planId?: string; configure?: boolean;
}) {
  const { reads, values } = await settleSources({ bases: listPreparations() }, { bases: 'semilavorati' });
  const stamp = <SourceStamp source={sectionSource([reads.bases])} section="semilavorati" retryHref={configure ? `/recipes/${recipeId}` : '/production'} />;
  if (!values.bases) return stamp;
  const canWrite = (await requireSession()).role !== 'viewer';
  const base = recipeId ? values.bases.find(b => b.recipe_id === recipeId) : values.bases.find(b => b.is_active) ?? values.bases[0];
  if (configure) {
    if (!recipeId || (!canWrite && !base)) return null;
    return (
      <div className="space-y-2">
        {base && <Link className="link inline-flex min-h-11 items-center font-semibold" href={`/production?base=${recipeId}#semilavorati`}>
          {base.ingredient_name} · {formatQuantityFull(base.available ?? 0)} {base.unit} disponibili →</Link>}
        {canWrite && <ConfigureBase recipeId={recipeId} base={base} />}
        {base && stamp}
      </div>
    );
  }
  const inputs = toCompletionReport({ consumed: base?.inputs })?.consumed ?? [];
  const today = businessToday();
  const backToPlan = z.string().uuid().safeParse(planId).success ? `/production/${planId}` : null;
  const [snapshot,products] = canWrite && base?.is_active
    ? await Promise.all([getUsageRecipe(base.recipe_id),getSubstitutes()]).catch(() => [null,[]] as const)
    : [null,[]] as const;
  const fp = snapshot?.current.fingerprint;
  const initialDoses = doses && /^\d{1,6}(?:\.\d{1,4})?$/.test(doses) && Number(doses) > 0 && Number(doses) <= 100000 ? Number(doses) : 1;
  return (
    <section id="semilavorati" className="mb-5 scroll-mt-24 space-y-3 rounded-xl border border-border bg-surface-2 p-4">
      <h2 className="text-lg font-bold">Semilavorati</h2>
      {!values.bases.length ? <p>Apri una <Link className="link font-semibold" href="/recipes">ricetta</Link> e scegli «Usa la ricetta anche come semilavorato».</p> :
        <ul className="divide-y divide-divider">{values.bases.map(b => (
          <li key={b.recipe_id}>
            <Link aria-current={b === base ? 'true' : undefined} href={`/production?base=${b.recipe_id}${backToPlan ? '&piano=' + planId : ''}#semilavorati`}
              className="flex min-h-11 flex-wrap items-center justify-between gap-2 rounded-lg px-2 py-2 aria-current:bg-primary-light">
              <strong>{b.name}</strong>
              <span>{formatQuantityFull(b.available ?? 0)} {b.unit} disponibili{b.first_expiry && ` · prima scadenza ${date(b.first_expiry)}`}</span>
            </Link>
          </li>
        ))}</ul>}
      {base && <div className="space-y-3">
        <Link className="link inline-flex min-h-11 items-center font-semibold" href={`/recipes/${base.recipe_id}`}>{base.ingredient_name} · apri la ricetta</Link>
        {base.lot_number && base.expiry_date && <p className="text-sm">
          Ultimo lotto {base.lot_number} · {formatQuantityFull(base.quantity ?? 0)} {base.unit} · scadenza {date(base.expiry_date)} · {base.unit_cost == null
            ? 'Costo non disponibile. Il ricettario conserva l’ultimo costo noto.' : formatUnitPrice(base.unit_cost, base.unit)}
        </p>}
        {inputs.length > 0 && <details>
          <summary className="cursor-pointer py-3 text-sm font-semibold">Ingredienti e lotti usati per questa preparazione</summary>
          <ul className="space-y-2 break-words text-sm">{inputs.map((input, i) => <li key={i}>
            <strong>{input.ingredientName}</strong> · {formatQuantityFull(input.quantity)} {input.unit}
            {input.lots.map((lot, j) => <div key={j}>Lotto {lot.lotNumber ?? 'senza codice'} · {formatQuantityFull(lot.quantity)} {lot.unit} · scadenza {date(lot.expiryDate)}</div>)}
            {input.untrackedQuantity > 0 && <div>Senza lotto · {formatQuantityFull(input.untrackedQuantity)} {input.unit}</div>}
          </li>)}</ul>
        </details>}
        {base.on_hand !== base.available && <p className="text-warning-strong">Giacenza registrata {formatQuantityFull(base.on_hand ?? 0)} {base.unit}. Solo i lotti validi sono disponibili.</p>}
        {fp && snapshot && canPostRecipe(snapshot.current.lines) ? <MakeBase snapshot={snapshot} products={[...products]} key={`${base.recipe_id}-${initialDoses}-${fp}`} base={{
          unit: base.unit, yield_per_batch: base.yield_per_batch, expiry_days: base.expiry_days,
        }} recipeId={base.recipe_id} today={today} initialDoses={initialDoses}
          expected={`${fp}|${base.yield_per_batch}|${base.expiry_days}|${today}`} />
          : canWrite && <p role="alert">Non posso registrare questa base. Controlla gli ingredienti, le unità e lo stato della ricetta, poi ricarica la pagina.</p>}
      </div>}
      {backToPlan && <Link className="link inline-flex min-h-11 items-center font-semibold" href={backToPlan}>Torna al piano di produzione</Link>}
      {stamp}
    </section>
  );
}
