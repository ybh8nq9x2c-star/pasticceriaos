// =============================================================================
// app/(main)/recipes/[id]/page.tsx
// Dettaglio ricetta con FOOD COST REALE — Server Component.
// Costi da v_recipe_cost_breakdown / v_recipe_costs: prezzo CORRENTE in
// anagrafica di ogni ingrediente (proiezione del registro prezzi, 069). V4 →
// ADR 007: ogni riga dichiara il prezzo usato, la sua unità e la sua origine
// (ultimo evento: fattura, a mano, ricezione ordine, «non registrata») e porta
// alla scheda ingrediente, dove c'è lo storico dagli eventi.
// V6: lo stato del costo viene da `modules/reporting/cost-status.ts`: «Costo
// incompleto: N ingredienti senza prezzo» (mai uno 0 implicito), «margine stimato
// sugli ingredienti» con le esclusioni, e «Completa il costo →».
// =============================================================================

import type { Metadata } from 'next';
import Link from 'next/link';
import { Factory, Pencil } from 'lucide-react';
import { notFound } from 'next/navigation';
import { getRecipe, getPriceOrigins } from '@/modules/catalog/service';
import { PriceOriginLine } from '@/components/catalog/PriceOriginLine';
import { getRecipeCostBreakdown } from '@/modules/reporting/service';
import {
  EXCLUDED_COSTS_NOTE,
  MARGIN_LABEL_TITLE,
  costStateLabel,
  recipeCostState,
} from '@/modules/reporting/cost-status';
import { formatCurrency, UNIT_SHORT } from '@/lib/utils';
import { StatusBadge } from '@/components/ui/StatusBadge';
import type { Recipe } from '@/modules/catalog/types';

export const metadata: Metadata = { title: 'Ricetta' };

export default async function RecipeDetailPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  let recipe: Recipe;
  try {
    recipe = await getRecipe(params.id);
  } catch {
    notFound();
  }

  const breakdown = await getRecipeCostBreakdown(recipe.id);
  // V4: origine del prezzo per riga; se la lettura fallisce, la colonna lo dice.
  const origins = await getPriceOrigins(breakdown.map((l) => l.ingredientProductId)).catch(() => null);

  const pricedTotal = breakdown.reduce((sum, l) => sum + (l.lineCost ?? 0), 0);
  const unpricedLines = breakdown.filter((l) => l.lineCost === null);
  const costState = recipeCostState({
    basePortions: recipe.basePortions,
    sellPricePerPortion: recipe.sellPricePerPortion,
    lines: breakdown,
  });
  const costHref = `/recipes/${recipe.id}/costo`;

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-4xl mx-auto">
      {/* Breadcrumb */}
      <div className="mb-6">
        <Link href="/recipes" className="text-sm text-ink-muted hover:text-ink transition-colors">
          ← Ricette
        </Link>
        <div className="flex items-start gap-3 mt-3">
          <span className="text-4xl leading-none">{recipe.emoji ?? '📖'}</span>
          <div>
            <h1 className="text-3xl font-bold text-ink">{recipe.name}</h1>
            {recipe.category && (
              <p className="text-sm text-ink-muted mt-0.5">{recipe.category}</p>
            )}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Colonna principale: ingredienti + costi */}
        <div className="lg:col-span-2 space-y-6">
          <div className="bg-surface-2 rounded-2xl border border-border p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-bold text-ink">
                Ingredienti e costi
                <span className="ml-2 text-xs font-sans font-normal text-ink-muted">
                  per {recipe.basePortions} {recipe.basePortions === 1 ? 'porzione' : 'porzioni'}
                </span>
              </h2>
            </div>

            <p className="-mt-2 mb-4 text-xs text-ink-muted" data-testid="recipe-cost-basis">
              Costo = quantità × prezzo corrente in anagrafica, convertito nell&apos;unità del prezzo. Periodo: oggi (non è
              una media storica). Apri un ingrediente per vedere da dove viene il suo prezzo.
            </p>

            {breakdown.length === 0 ? (
              <p className="text-sm text-ink-muted">Nessun ingrediente aggiunto.</p>
            ) : (
              <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-xs text-ink-muted border-b border-divider">
                    <th className="text-left pb-2 font-semibold uppercase tracking-wide">Ingrediente</th>
                    <th className="text-right pb-2 font-semibold pr-2 uppercase tracking-wide">Quantità</th>
                    <th className="text-right pb-2 font-semibold pr-2 uppercase tracking-wide">Costo</th>
                    <th className="text-right pb-2 font-semibold uppercase tracking-wide">Incidenza</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-divider">
                  {breakdown.map((line) => (
                    <tr key={line.recipeIngredientId}>
                      <td className="py-3 text-ink">
                        <Link href={`/ingredients/${line.ingredientProductId}#prezzo`} className="font-medium hover:text-primary hover:underline">
                          {line.ingredientName}
                        </Link>
                        {line.unitPrice !== null && (
                          <span className="block text-xs text-ink-muted font-mono">
                            €{line.unitPrice.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}/{UNIT_SHORT[line.priceUnit]}
                          </span>
                        )}
                        {line.unitPrice !== null && (origins?.get(line.ingredientProductId)
                          ? <PriceOriginLine origin={origins.get(line.ingredientProductId)!} compact className="mt-0.5" />
                          : <span className="block text-xs text-warning-strong">origine del prezzo non disponibile</span>)}
                        {line.lineCost === null && (
                          <Link
                            href={line.unitPrice === null ? costHref : `/recipes/${recipe.id}/edit`}
                            className="block text-xs text-warning-strong hover:underline"
                            data-testid="recipe-line-missing-price"
                          >
                            {line.unitPrice === null
                              ? 'Prezzo da inserire — completa il costo →'
                              : `unità non convertibile (${UNIT_SHORT[line.unit]} → ${UNIT_SHORT[line.priceUnit]}) — correggi la ricetta →`}
                          </Link>
                        )}
                      </td>
                      <td className="py-3 text-right pr-2 font-mono text-ink whitespace-nowrap">
                        {line.quantity % 1 === 0 ? line.quantity : line.quantity.toFixed(2)}{' '}
                        <span className="text-xs text-ink-muted font-sans">{UNIT_SHORT[line.unit]}</span>
                      </td>
                      <td className="py-3 text-right pr-2 font-mono text-ink whitespace-nowrap">
                        {line.lineCost !== null ? `€${formatCurrency(line.lineCost)}` : '—'}
                      </td>
                      <td className="py-3 text-right">
                        {line.lineCost !== null && pricedTotal > 0 ? (
                          <div className="flex items-center justify-end gap-2">
                            <div className="w-14 h-1.5 bg-surface-offset rounded-full overflow-hidden">
                              <div
                                className="h-full bg-primary rounded-full"
                                style={{ width: `${Math.round((line.lineCost / pricedTotal) * 100)}%` }}
                              />
                            </div>
                            <span className="font-mono text-xs text-ink-muted w-9 text-right">
                              {Math.round((line.lineCost / pricedTotal) * 100)}%
                            </span>
                          </div>
                        ) : (
                          <span className="text-xs text-ink-muted">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
                {pricedTotal > 0 && (
                  <tfoot>
                    <tr className="border-t border-border">
                      <td className="pt-3 text-sm font-semibold text-ink-muted">
                        Totale batch{unpricedLines.length > 0 ? ' (parziale)' : ''}
                      </td>
                      <td />
                      <td className="pt-3 text-right pr-2 font-mono font-bold text-ink">
                        €{formatCurrency(pricedTotal)}
                      </td>
                      <td />
                    </tr>
                  </tfoot>
                )}
              </table>
              </div>
            )}
          </div>

          {recipe.notes && (
            <div className="bg-surface-2 rounded-2xl border border-border p-6">
              <h2 className="text-base font-bold text-ink mb-2">Note</h2>
              <p className="text-sm text-ink whitespace-pre-wrap">{recipe.notes}</p>
            </div>
          )}
        </div>

        {/* Colonna laterale: food cost + info */}
        <div className="space-y-4">
          {/* Food cost card (V6: stato dichiarato, margine stimato, esclusioni) */}
          <div className="bg-surface-2 rounded-2xl border border-border p-5 text-ink" data-testid="recipe-cost-card" data-cost-state={costState.kind}>
            <h2 className="text-xs font-semibold text-ink-muted uppercase tracking-wide mb-3">
              Costo ingredienti
            </h2>
            {costState.kind === 'complete' ? (
              <>
                <p className="text-3xl font-bold leading-none tnum" data-testid="recipe-cost-per-portion">
                  €{formatCurrency(costState.costPerPortion)}
                  <span className="text-sm font-sans font-normal text-ink-muted"> /porzione</span>
                </p>
                <dl className="mt-4 space-y-2 text-sm">
                  <div className="flex justify-between">
                    <dt className="text-ink-muted">Ricetta intera</dt>
                    <dd className="font-mono">€{formatCurrency(costState.batchCost)}</dd>
                  </div>
                  {costState.marginPct !== null && costState.sellPricePerPortion !== null ? (
                    <>
                      <div className="flex justify-between">
                        <dt className="text-ink-muted">Prezzo vendita</dt>
                        <dd className="font-mono">€{formatCurrency(costState.sellPricePerPortion)}/porz.</dd>
                      </div>
                      <div className="flex justify-between items-center gap-3 pt-2 border-t border-divider" data-testid="recipe-margin">
                        <dt className="text-ink-muted">{MARGIN_LABEL_TITLE}</dt>
                        <dd className={`font-bold shrink-0 ${
                          costState.marginPct >= 60 ? 'text-success-strong' :
                          costState.marginPct >= 30 ? 'text-warning-strong' : 'text-danger'
                        }`}>
                          {costState.marginPct.toLocaleString('it-IT')}%
                        </dd>
                      </div>
                      <div className="flex justify-between">
                        <dt className="text-ink-muted">Differenza/porzione</dt>
                        <dd className="font-mono">€{formatCurrency(costState.marginPerPortion ?? 0)}</dd>
                      </div>
                    </>
                  ) : (
                    <p className="text-xs text-ink-muted pt-2 border-t border-divider">
                      Manca il prezzo di vendita per stimare il margine.{' '}
                      <Link href={costHref} className="font-semibold text-primary hover:underline">Imposta il prezzo di vendita →</Link>
                    </p>
                  )}
                </dl>
                <p className="mt-3 text-xs text-ink-muted" data-testid="recipe-cost-exclusions">
                  Margine stimato sugli ingredienti: {EXCLUDED_COSTS_NOTE}.
                </p>
              </>
            ) : (
              <div>
                <p className="text-sm font-bold text-warning-strong" data-testid="recipe-cost-incomplete">
                  {costStateLabel(costState)}
                </p>
                <p className="text-xs text-ink-muted mt-2">
                  Il costo per porzione si calcola quando ogni ingrediente ha un prezzo e la resa è indicata: non mostriamo
                  una cifra parziale come se fosse il costo.
                </p>
                {costState.kind === 'incomplete' && pricedTotal > 0 && (
                  <p className="text-xs text-ink-muted mt-2">
                    Somma dei soli ingredienti con prezzo: <span className="font-mono">€{formatCurrency(pricedTotal)}</span>{' '}
                    ({breakdown.length - unpricedLines.length} di {breakdown.length} righe)
                  </p>
                )}
                {costState.kind !== 'empty' && (
                  <Link
                    href={costHref}
                    className="mt-3 flex items-center justify-center min-h-[44px] rounded-xl bg-primary text-primary-fg text-sm font-semibold hover:bg-primary-hover"
                    data-testid="recipe-complete-cost"
                  >
                    Completa il costo →
                  </Link>
                )}
              </div>
            )}
          </div>

          <div className="bg-surface-2 rounded-2xl border border-border p-5">
            <h2 className="text-xs font-semibold text-ink-muted uppercase tracking-wide mb-3">
              Info ricetta
            </h2>
            <dl className="space-y-3 text-sm">
              <div>
                <dt className="text-ink-muted text-xs">Porzioni base</dt>
                <dd className="font-mono font-medium text-ink">{recipe.basePortions}</dd>
              </div>
              <div>
                <dt className="text-ink-muted text-xs">Ingredienti</dt>
                <dd className="font-mono font-medium text-ink">{recipe.ingredients.length}</dd>
              </div>
              <div>
                <dt className="text-ink-muted text-xs">Stato</dt>
                <dd className="mt-1">
                  <StatusBadge
                    label={recipe.isActive ? 'Attiva' : 'Inattiva'}
                    variant={recipe.isActive ? 'green' : 'gray'}
                  />
                </dd>
              </div>
            </dl>
          </div>

          {recipe.ingredients.length > 0 && (
            <Link
              href={`/production/quick?recipe=${recipe.id}`}
              className="block w-full py-3 text-center bg-primary text-primary-fg rounded-xl text-sm font-semibold hover:bg-primary-hover transition-colors"
            >
              <Factory size={16} className="inline-block mr-1.5 -mt-0.5" aria-hidden="true" /> Segna prodotto (scarica magazzino)
            </Link>
          )}

          <Link
            href={`/recipes/${recipe.id}/edit`}
            className="block w-full py-3 text-center bg-surface-2 text-ink border border-border rounded-xl text-sm font-semibold hover:bg-surface-offset transition-colors"
          >
            <Pencil size={15} className="inline-block mr-1.5 -mt-0.5" aria-hidden="true" /> Modifica ricetta
          </Link>
        </div>
      </div>
    </div>
  );
}
