// =============================================================================
// modules/reporting/plan-cost.ts — «Costo ingredienti previsto» del piano di oggi.
// Modulo PURO e testato (`__tests__/plan-cost.test.ts`).
//
// Per ogni ricetta in piano: costo per porzione e costo previsto per le infornate
// pianificate (costo dell'infornata × infornate). Il giudizio «calcolabile» è
// quello di `cost-status.ts` (stessa regola di `v_recipe_costs`), riga per riga:
//   • `batchCost` della vista può essere una SOMMA PARZIALE (solo gli ingredienti
//     con prezzo): non entra mai in un totale se il costo non è completo;
//   • una ricetta incompleta dice QUALE prezzo manca, non mostra un importo;
//   • il subtotale dichiara quante ricette copre; il totale del piano esiste
//     solo quando ogni riga è valorizzata.
// Gli importi restano numeri pieni fino alla visualizzazione: si arrotonda solo
// formattando (lib/utils formatCurrency), mai sommando valori già arrotondati.
// =============================================================================

import { listIt, ofIngredient } from '@/lib/italian';
import { recipeCostState, type CostIngredientRef, type CostLineInput } from './cost-status';

export const PLANNED_COST_LABEL = 'Costo ingredienti previsto';
export const PLANNED_COST_SCOPE = 'Solo ingredienti, ai prezzi correnti in anagrafica: manodopera, energia e altri costi non sono inclusi.';

export interface PlanCostItem {
  recipeId: string;
  recipeName: string;
  batchCount: number;
  basePortions: number;
}

export type PlanCostRow = PlanCostItem & {
  /** Porzioni previste: infornate × porzioni base. */
  portions: number;
} & (
  | { state: 'complete'; costPerPortion: number; batchCost: number; plannedCost: number }
  | { state: 'incomplete'; missingPrices: CostIngredientRef[]; unconvertible: CostIngredientRef[] }
  | { state: 'empty' | 'invalid_yield' }
);

export interface PlanCostSummary {
  rows: PlanCostRow[];
  /** Ricette con costo completo. */
  valued: number;
  /** Somma dei soli costi completi; null se nessuna riga è valorizzata. */
  subtotal: number | null;
  /** Totale dell'intero piano: solo se TUTTE le righe sono valorizzate. */
  total: number | null;
}

/**
 * `linesByRecipe` è la distinta con i costi di riga (`v_recipe_cost_breakdown`);
 * una ricetta assente dalla mappa è una ricetta senza ingredienti.
 */
export function planCost(items: PlanCostItem[], linesByRecipe: ReadonlyMap<string, CostLineInput[]>): PlanCostSummary {
  // La stessa ricetta su due righe del piano: le infornate si sommano.
  const merged = new Map<string, PlanCostItem>();
  for (const item of items) {
    const prev = merged.get(item.recipeId);
    merged.set(item.recipeId, prev ? { ...prev, batchCount: prev.batchCount + item.batchCount } : { ...item });
  }

  const rows: PlanCostRow[] = [...merged.values()].map((item) => {
    const base = { ...item, portions: item.batchCount * item.basePortions };
    const state = recipeCostState({ basePortions: item.basePortions, sellPricePerPortion: null, lines: linesByRecipe.get(item.recipeId) ?? [] });
    switch (state.kind) {
      case 'complete':
        return { ...base, state: 'complete', costPerPortion: state.costPerPortion, batchCost: state.batchCost, plannedCost: state.batchCost * item.batchCount };
      case 'incomplete':
        return { ...base, state: 'incomplete', missingPrices: state.missingPrices, unconvertible: state.unconvertible };
      default:
        return { ...base, state: state.kind };
    }
  });

  const complete = rows.filter((r): r is Extract<PlanCostRow, { state: 'complete' }> => r.state === 'complete');
  const subtotal = complete.length > 0 ? complete.reduce((sum, r) => sum + r.plannedCost, 0) : null;
  return { rows, valued: complete.length, subtotal, total: rows.length > 0 && complete.length === rows.length ? subtotal : null };
}

/** «Manca il prezzo del burro» · «Mancano i prezzi del burro e delle uova» · unità da correggere. */
export function incompleteReason(row: Extract<PlanCostRow, { state: 'incomplete' }>): string {
  const parts: string[] = [];
  const missing = row.missingPrices.map((i) => ofIngredient(i.ingredientName));
  if (missing.length === 1) parts.push(`Manca il prezzo ${missing[0]}`);
  else if (missing.length > 1 && missing.length <= 3) parts.push(`Mancano i prezzi ${listIt(missing)}`);
  else if (missing.length > 3) parts.push(`Mancano ${missing.length} prezzi`);
  const units = row.unconvertible.map((i) => ofIngredient(i.ingredientName));
  if (units.length === 1) parts.push(`${parts.length ? 'unità' : 'Unità'} ${units[0]} da correggere`);
  else if (units.length > 1) parts.push(`${units.length} unità da correggere`);
  return parts.join(' · ');
}

/** Motivo di una riga non valorizzata, qualunque sia il suo stato. */
export function rowReason(row: PlanCostRow): string | null {
  if (row.state === 'complete') return null;
  if (row.state === 'incomplete') return incompleteReason(row);
  return row.state === 'empty' ? 'La ricetta non ha ingredienti' : 'Manca la resa (porzioni)';
}

/** «Subtotale di 1 ricetta su 2» — mai un totale quando il piano non è tutto valorizzato. */
export function subtotalLabel(summary: PlanCostSummary): string | null {
  if (summary.total !== null || summary.subtotal === null) return null;
  return `Subtotale di ${summary.valued} ${summary.valued === 1 ? 'ricetta' : 'ricette'} su ${summary.rows.length}`;
}
