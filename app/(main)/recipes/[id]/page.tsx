import type { Metadata } from 'next';
import Link from 'next/link';
import { AgentEntry } from '@/components/agent/AgentEntry';
import { AllergenForm } from '@/components/production/AllergenForms';
import { RecipeAllergens } from '@/components/production/RecipeAllergens';
import { getRecipeReview } from '@/modules/production/allergen-service';
import { Preparations } from '@/components/production/Preparations';
import { producedHref } from '@/lib/production-links';
import { ArrowLeft } from 'lucide-react';
import { notFound } from 'next/navigation';
import { PriceOriginLine } from '@/components/catalog/PriceOriginLine';
import { DetailDisclosure } from '@/components/ui/DetailDisclosure';
import { formatQuantity } from '@/components/ui/QuantityFact';
import { formatQuantityFull } from '@/lib/units';
import { DatabaseError, NotFoundError } from '@/lib/errors';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { formatUnitPrice } from '@/lib/price-format';
import { sectionSource, settleSources } from '@/lib/source-status';
import { formatCurrency, UNIT_SHORT } from '@/lib/utils';
import { getPriceOrigins, getRecipe } from '@/modules/catalog/service';
import { EXCLUDED_COSTS_NOTE, MARGIN_LABEL_TITLE, costStateLabel, marginBasisNote, recipeCostState } from '@/modules/reporting/cost-status';
import { getRecipeCostBreakdown } from '@/modules/reporting/service';
import { getFiscalPolicy, requireSession } from '@/modules/identity/service';
import { fiscalPolicy } from '@/modules/identity/fiscal-regime';

export const metadata: Metadata = { title: 'Ricetta' };

const linkClass = 'inline-flex min-h-[44px] max-w-full items-center font-semibold [overflow-wrap:anywhere] hover:underline';
const primaryAction = `${linkClass} justify-center rounded-xl bg-primary px-4 py-2 text-center text-sm text-primary-fg hover:bg-primary-hover`;
const secondaryAction = `${linkClass} justify-center rounded-xl border border-border bg-surface-2 px-4 py-2 text-center text-sm text-ink hover:bg-surface-offset`;
const largeAmount = 'break-all font-mono text-3xl font-semibold text-ink tnum';

export default async function RecipeDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // Regime IVA (104): dice su che base leggere il margine. Se non si legge, vale il netto di oggi.
  const canEdit = (await requireSession()).role !== 'viewer';
  const policy = await getFiscalPolicy().catch(() => fiscalPolicy(null, null));
  // D5: «non trovata» solo se la ricetta non esiste (o l'id non è un uuid). Un errore
  // di lettura NON è una ricetta inesistente: risale all'error boundary, come nell'ordine.
  const recipe = await getRecipe(id).catch((error: unknown) => {
    if (error instanceof NotFoundError || (error instanceof DatabaseError && error.pgCode === '22P02')) notFound();
    throw error;
  });
  const recipeRead = { label: 'ricetta', ok: true, at: new Date().toISOString() };
  const recipeHref = `/recipes/${recipe.id}`;
  const costHref = `${recipeHref}/costo`;
  const editHref = `${recipeHref}/edit`;

  const { values: { breakdown, review }, reads: { breakdown: breakdownRead, review: reviewRead } } = await settleSources(
    { breakdown: getRecipeCostBreakdown(recipe.id), review: getRecipeReview(recipe.id) },
    { breakdown: 'prezzi e costi degli ingredienti', review: 'verifica di laboratorio' },
  );
  const pricedIds = [...new Set(breakdown?.filter((line) => line.unitPrice !== null).map((line) => line.ingredientProductId))];
  const originResult = pricedIds.length > 0 ? await settleSources(
    { origins: getPriceOrigins(pricedIds) },
    { origins: 'registro prezzi' },
  ) : null;
  const origins = originResult?.values.origins;
  const compositionReads = [breakdownRead];
  if (originResult) {
    const read = originResult.reads.origins;
    // Il servizio può restituire "unavailable" sulle singole righe senza lanciare.
    compositionReads.push({
      ...read,
      ok: read.ok && pricedIds.every((productId) => {
        const origin = origins?.get(productId);
        return origin !== undefined && origin.kind !== 'unavailable' && origin.kind !== 'missing';
      }),
    });
  }

  const costState = breakdown && recipeCostState({
    basePortions: recipe.basePortions,
    sellPricePerPortion: recipe.sellPricePerPortion,
    lines: breakdown,
    vat: { regime: policy.regime, sellVatRate: recipe.vatRate },
  });
  const vatNote = costState?.kind === 'complete' ? marginBasisNote({
    marginBasis: costState.marginBasis, sellPricePerPortion: costState.sellPricePerPortion, sellVatRate: costState.sellVatRate,
    revenuePerPortion: costState.revenuePerPortion, marginCostPerPortion: costState.marginCostPerPortion,
    costPerPortion: costState.costPerPortion, vatMissingCount: costState.vatMissing.length,
  }) : null;
  const vatBlocksMargin = costState?.kind === 'complete'
    && (costState.marginBasis === 'sell_vat_rate_missing' || costState.marginBasis === 'purchase_vat_missing');
  const pricedLines = breakdown?.filter((line) => line.lineCost !== null) ?? [];
  const pricedTotal = pricedLines.length > 0 ? pricedLines.reduce((sum, line) => sum + (line.lineCost ?? 0), 0) : null;
  const partialTotal = breakdown && pricedLines.length < breakdown.length;
  const incompatible = breakdown?.some((line) => line.unitPrice !== null && line.lineCost === null);

  return (
    <div className="f0b-page mx-auto max-w-4xl space-y-6 p-4 sm:p-6 lg:p-8">
      <header className="space-y-2">
        <Link href="/recipes" className={`${linkClass} gap-2 text-sm`}>
          <ArrowLeft size={16} aria-hidden="true" /> Ricette
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h1 className="min-w-0 break-words text-3xl font-bold">{recipe.name}</h1>
          <StatusBadge label={recipe.isActive ? 'Attiva' : 'Inattiva'} variant={recipe.isActive ? 'green' : 'gray'} />
        </div>
        {recipe.category && <p className="break-words text-sm">{recipe.category}</p>}
      </header>

      <section data-testid="recipe-block-costo" aria-labelledby="recipe-cost" className="space-y-3">
        <h2 id="recipe-cost" className="text-xl font-semibold text-ink">Il costo</h2>
        <div data-testid="recipe-cost-card" data-cost-state={costState?.kind ?? 'unavailable'}
          className="space-y-4 rounded-xl border border-border bg-surface-2 p-4 sm:p-5">
          {pricedLines.some(line => origins?.get(line.ingredientProductId)?.kind === 'ddt_provisional') && (
            <p className="text-sm font-semibold text-warning-strong">Il costo include prezzi provvisori da DDT, in attesa della fattura.</p>
          )}
          {!costState ? <p className="text-sm font-semibold text-warning-strong">Non posso dire quanto costa.</p>
            : costState.kind === 'complete' ? (
              <>
                <p data-testid="recipe-cost-per-portion" className={largeAmount}>
                  €{formatCurrency(costState.costPerPortion)}
                  <span className="ml-1 font-sans text-sm font-normal text-ink-muted">per porzione</span>
                </p>
                {costState.marginPct !== null && costState.sellPricePerPortion !== null && costState.marginPerPortion !== null ? (
                  <dl className="grid gap-3 border-t border-divider pt-3 sm:grid-cols-3">
                    <div className="min-w-0">
                      <dt className="text-xs text-ink-muted">Prezzo di vendita</dt>
                      <dd className="break-all font-mono text-sm font-semibold text-ink tnum">€{formatCurrency(costState.sellPricePerPortion)}/porz.</dd>
                    </div>
                    <div data-testid="recipe-margin" className="min-w-0">
                      <dt className="text-xs text-ink-muted">{MARGIN_LABEL_TITLE}</dt>
                      <dd className={`break-all font-mono text-sm font-semibold tnum ${costState.marginPct >= 60 ? 'text-success-strong'
                        : costState.marginPct >= 30 ? 'text-warning-strong' : 'text-danger-hover'}`}>
                        {formatQuantity(costState.marginPct)}%
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-xs text-ink-muted">Differenza per porzione</dt>
                      <dd className="break-all font-mono text-sm font-semibold text-ink tnum">€{formatCurrency(costState.marginPerPortion)}</dd>
                    </div>
                  </dl>
                ) : vatBlocksMargin ? (
                  <p className="text-sm font-semibold text-warning-strong" data-testid="recipe-margin-blocked">{vatNote}</p>
                ) : (
                  <p className="text-xs text-ink-muted">Serve il prezzo di vendita per stimare il margine.</p>
                )}
                <p className="text-xs text-ink-muted" data-testid="recipe-cost-exclusions">
                  {MARGIN_LABEL_TITLE} · {EXCLUDED_COSTS_NOTE}.
                </p>
                {vatNote && !vatBlocksMargin && (
                  <p className="text-xs text-ink-muted" data-testid="recipe-margin-vat">{vatNote}</p>
                )}
              </>
            ) : (
              <p className="text-sm font-semibold text-warning-strong" data-testid="recipe-cost-incomplete">{costStateLabel(costState)}</p>
            )}

          {pricedTotal !== null && (
            <div className="space-y-1 border-t border-divider pt-3">
              <p className="text-xs font-semibold text-ink-muted">Totale batch{partialTotal ? ' (parziale)' : ''}</p>
              <p data-testid="recipe-batch-total" className={largeAmount}>€{formatCurrency(pricedTotal)}</p>
              {partialTotal ? (
                <p className="text-xs text-ink-muted">
                  {incompatible ? 'Somma dei soli ingredienti con costo calcolabile' : 'Somma dei soli ingredienti con prezzo'}
                  {' '}({pricedLines.length} di {breakdown.length} righe)
                </p>
              ) : <p className="text-xs text-ink-muted">Ricetta intera</p>}
            </div>
          )}
          <p className="text-xs text-ink-muted">Fonti · ricetta e prezzi correnti in anagrafica</p>
          <SourceStamp section="costo-ricetta" source={sectionSource([recipeRead, breakdownRead])} retryHref={recipeHref} />
        </div>

        {canEdit && <div className="flex flex-wrap gap-2">
          {costState && costState.kind !== 'empty' && (
            costState.kind !== 'complete' ? (
              <Link href={costHref} className={primaryAction} data-testid="recipe-complete-cost">Completa il costo →</Link>
            ) : costState.marginBasis === 'sell_vat_rate_missing' ? (
              <Link href={editHref} className={primaryAction} data-testid="recipe-set-vat-rate">Indica l’aliquota IVA →</Link>
            ) : costState.marginBasis === 'purchase_vat_missing' ? (
              <Link href="/ingredients" className={primaryAction}>Indica l’IVA degli ingredienti →</Link>
            ) : costState.marginPct === null && (
              <Link href={costHref} className={primaryAction}>Imposta il prezzo di vendita →</Link>
            )
          )}
          <Link href={editHref} className={secondaryAction}>Modifica ricetta</Link>
          {recipe.ingredients.length > 0 && (
            <Link href={producedHref(recipe.id)} className={secondaryAction}>Segna prodotto (scarica magazzino)</Link>
          )}
        </div>}
      </section>

      {recipe.isActive && !!recipe.ingredients.length && <Preparations recipeId={recipe.id} configure />}

      <AllergenForm kind="recipe" id={recipe.id} value={review ?? null} read={reviewRead} canEdit={canEdit} />
      <RecipeAllergens recipeId={recipe.id} />
      {recipe.isActive && <AgentEntry day="Oggi" subject={recipe.name} autoAsk
        questions={[{ label: 'Allergeni della ricetta', ask: { question: 'allergeni.ricetta', recipeId: recipe.id } }]} />}

      <section data-testid="recipe-block-composizione" aria-labelledby="recipe-composition" className="space-y-3">
        <h2 id="recipe-composition" className="text-xl font-semibold text-ink">Composizione</h2>
        <p className="text-xs text-ink-muted" data-testid="recipe-cost-basis">
          Costo = quantità × prezzo corrente in anagrafica, convertito nell&apos;unità del prezzo. Periodo: oggi (non è
          una media storica). Apri un ingrediente per vedere da dove viene il suo prezzo.
        </p>
        <p className="text-xs text-ink-muted">Fonti · quantità in ricetta, prezzi in anagrafica e registro prezzi</p>
        <SourceStamp section="composizione-ricetta" source={sectionSource(compositionReads)} retryHref={recipeHref} />

        {!breakdown ? <p className="text-sm text-warning-strong">La composizione dei costi non è disponibile.</p>
          : breakdown.length === 0 ? <p className="text-sm text-ink-muted">Nessun ingrediente aggiunto.</p>
          : (
            <ul className="divide-y divide-divider rounded-xl border border-border bg-surface-2">
              {breakdown.map((line) => {
                const origin = origins?.get(line.ingredientProductId);
                return (
                  <li key={line.recipeIngredientId} data-testid="recipe-composition-row"
                    className="grid min-w-0 gap-2 p-4 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] md:gap-x-4">
                    <div className="min-w-0">
                      <Link href={`/ingredients/${line.ingredientProductId}#prezzo`} className={`${linkClass} text-sm text-primary`}>
                        {line.ingredientName}
                      </Link>
                      {line.unitPrice !== null && (
                        <>
                          <p className="break-words font-mono text-xs text-ink-muted tnum">{formatUnitPrice(line.unitPrice, line.priceUnit)}</p>
                          {origin && origin.kind !== 'missing' ? (
                            <PriceOriginLine origin={origin} compact
                              className="mt-1 [overflow-wrap:anywhere] [&_a]:inline-flex [&_a]:min-h-[44px] [&_a]:items-center" />
                          ) : <p className="text-xs text-warning-strong">Origine del prezzo non disponibile</p>}
                        </>
                      )}
                      {canEdit && line.lineCost === null && (
                        <Link href={line.unitPrice === null ? costHref : editHref}
                          className={`${linkClass} text-xs text-warning-strong`} data-testid="recipe-line-missing-price">
                          {line.unitPrice === null ? 'Prezzo da inserire — completa il costo →'
                            : `Unità non convertibile (${UNIT_SHORT[line.unit]} → ${UNIT_SHORT[line.priceUnit]}) — correggi la ricetta →`}
                        </Link>
                      )}
                    </div>
                    <p className="break-words text-xs text-ink-muted">
                      Quantità <strong className="font-mono font-semibold text-ink tnum">{formatQuantityFull(line.quantity)}&nbsp;{UNIT_SHORT[line.unit]}</strong>
                    </p>
                    <p className="break-words text-xs text-ink-muted">
                      Costo <strong className="font-mono font-semibold text-ink tnum">{line.lineCost !== null ? `€${formatCurrency(line.lineCost)}` : '—'}</strong>
                    </p>
                    {line.lineCost !== null && pricedTotal !== null && pricedTotal > 0 && (
                      <p className="text-xs text-ink-muted">
                        Incidenza <strong className="font-mono font-semibold text-ink tnum">{Math.round(100 * line.lineCost / pricedTotal)}%</strong>
                        {partialTotal ? ' sul subtotale' : ''}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
      </section>

      <DetailDisclosure label="Dettaglio" testId="recipe-block-dettaglio">
        <DetailDisclosure label="Info ricetta">
          <dl className="grid gap-3 sm:grid-cols-3">
            <div>
              <dt className="text-xs text-ink-muted">Porzioni base</dt>
              <dd className="font-mono text-sm font-semibold text-ink tnum">{formatQuantity(recipe.basePortions)}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-muted">Ingredienti</dt>
              <dd className="font-mono text-sm font-semibold text-ink tnum">{formatQuantity(recipe.ingredients.length)}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-muted">Stato</dt>
              <dd className="text-sm font-semibold text-ink">{recipe.isActive ? 'Attiva' : 'Inattiva'}</dd>
            </div>
          </dl>
          <p className="text-xs text-ink-muted">Fonte · ricetta</p>
          <SourceStamp section="dettaglio-ricetta" source={sectionSource([recipeRead])} />
        </DetailDisclosure>
        {recipe.notes && <p className="break-words whitespace-pre-wrap text-sm text-ink"><strong>Note</strong> · {recipe.notes}</p>}
      </DetailDisclosure>
    </div>
  );
}
