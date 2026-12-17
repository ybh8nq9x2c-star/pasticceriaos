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
import { getFiscalPolicy } from '@/modules/identity/service';
import { fiscalPolicy, sellPriceHint } from '@/modules/identity/fiscal-regime';

export const metadata: Metadata = { title: 'Costo della ricetta' };
export const dynamic = 'force-dynamic';

// Da dove si arriva: la home («Oggi») o il dettaglio dei costi. Dopo il salvataggio si torna lì,
// non a un menu generico. Solo valori noti: il parametro non diventa mai un indirizzo.
const RETURN_TO = {
  oggi: { href: '/dashboard', label: 'Oggi' },
  costi: { href: '/dashboard/costi', label: 'Costo ingredienti previsto' },
} as const;

export default async function RecipeCostPage(props: { params: Promise<{ id: string }>; searchParams: Promise<{ da?: string }> }) {
  const [params, query] = await Promise.all([props.params, props.searchParams]);
  const returnTo = query.da === 'oggi' || query.da === 'costi' ? RETURN_TO[query.da] : null;
  // Ricetta e distinta dipendono solo dall'id: si leggono insieme, non una dopo l'altra.
  const [recipeRes, breakdownRes, policyRes] = await Promise.allSettled([getRecipe(params.id), getRecipeCostBreakdown(params.id), getFiscalPolicy()]);
  // Regime IVA (104): come va scritto il prezzo. Se non si legge, vale il netto di oggi.
  const policy = policyRes.status === 'fulfilled' ? policyRes.value : fiscalPolicy(null, null);
  if (recipeRes.status === 'rejected') notFound();
  const recipe: Recipe = recipeRes.value;
  if (breakdownRes.status === 'rejected') throw breakdownRes.reason;
  const breakdown = breakdownRes.value;
  const origins = await getPriceOrigins(breakdown.map((l) => l.ingredientProductId)).catch(() => null);
  const state = recipeCostState({
    basePortions: recipe.basePortions,
    sellPricePerPortion: recipe.sellPricePerPortion,
    lines: breakdown,
    vat: { regime: policy.regime, sellVatRate: recipe.vatRate },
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
        <Link href={returnTo?.href ?? `/recipes/${recipe.id}`} className="inline-flex min-h-[44px] items-center text-sm text-ink-muted hover:text-ink transition-colors">
          ← {returnTo?.label ?? recipe.name}
        </Link>
        <h1 className="text-2xl sm:text-3xl font-bold text-ink mt-2">
          {recipe.emoji ? `${recipe.emoji} ` : ''}Quanto costa una porzione di {recipe.name}?
        </h1>
        <p className="text-sm text-ink-muted mt-1">
          Prezzi correnti in anagrafica, oggi. Ti chiediamo solo quello che manca.
        </p>
      </div>
      {lines.some(line => line.lineCost !== null && line.origin?.kind === 'ddt_provisional') && (
        <p className="mb-3 text-sm font-semibold text-warning-strong">Il costo include prezzi provvisori da DDT, in attesa della fattura.</p>
      )}
      <CompleteCostFlow
        recipeId={recipe.id}
        basePortions={recipe.basePortions}
        sellPricePerPortion={recipe.sellPricePerPortion}
        sellPriceHint={sellPriceHint(policy)}
        state={state}
        lines={lines}
        originsAvailable={origins !== null}
        returnTo={returnTo}
      />
    </div>
  );
}
