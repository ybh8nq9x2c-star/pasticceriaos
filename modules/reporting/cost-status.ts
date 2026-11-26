// =============================================================================
// modules/reporting/cost-status.ts — «Quanto costa una porzione?» (V6).
// Modulo PURO e testato (`__tests__/cost-status.test.ts`).
//
// Regola unica, la stessa di `v_recipe_costs` (021): il costo per porzione è
// CALCOLABILE solo se la ricetta ha almeno un ingrediente, ogni riga ha un
// prezzo con unità convertibile e la resa (porzioni base) è > 0. Altrimenti è
// INCOMPLETO e lo si dice con il numero di ingredienti che mancano: mai uno 0
// implicito, mai una somma parziale presentata come costo.
//
// Il margine è sempre «margine stimato sugli ingredienti»: manodopera, energia e
// altri costi non entrano nel calcolo (benchmark Pillar §3, PB-07, principio 9).
// =============================================================================

export const MARGIN_LABEL = 'margine stimato sugli ingredienti';
export const MARGIN_LABEL_TITLE = 'Margine stimato sugli ingredienti';
export const EXCLUDED_COSTS_NOTE = 'manodopera, energia e altri costi non sono inclusi';

/** Una riga della distinta, come la restituisce `v_recipe_cost_breakdown`. */
export interface CostLineInput {
  ingredientProductId: string;
  ingredientName: string;
  /** Prezzo in anagrafica (per unità del prodotto); null = non inserito. */
  unitPrice: number | null;
  /** null quando il prezzo manca o l'unità della riga non è convertibile. */
  lineCost: number | null;
}

export interface CostIngredientRef {
  ingredientProductId: string;
  ingredientName: string;
}

export type RecipeCostState =
  | { kind: 'empty' }
  | { kind: 'invalid_yield' }
  | {
      kind: 'incomplete';
      /** Ingredienti DISTINTI senza prezzo. */
      missingPrices: CostIngredientRef[];
      /** Ingredienti distinti con prezzo ma unità della riga non convertibile. */
      unconvertible: CostIngredientRef[];
      /** Somma delle sole righe prezzate: mai presentata come costo. */
      partialBatchCost: number;
    }
  | {
      kind: 'complete';
      batchCost: number;
      costPerPortion: number;
      sellPricePerPortion: number | null;
      /** null se il prezzo di vendita non c'è (o è 0). */
      marginPct: number | null;
      marginPerPortion: number | null;
    };

/** Margine % come la vista 021: round(…, 1); null senza prezzo di vendita > 0. */
export function estimatedMarginPct(sellPricePerPortion: number | null, costPerPortion: number): number | null {
  if (sellPricePerPortion === null || !(sellPricePerPortion > 0)) return null;
  return Math.round(((sellPricePerPortion - costPerPortion) / sellPricePerPortion) * 1000) / 10;
}

function distinct(lines: CostLineInput[]): CostIngredientRef[] {
  const seen = new Map<string, CostIngredientRef>();
  for (const l of lines) {
    if (!seen.has(l.ingredientProductId)) {
      seen.set(l.ingredientProductId, { ingredientProductId: l.ingredientProductId, ingredientName: l.ingredientName });
    }
  }
  return [...seen.values()];
}

export function recipeCostState(input: {
  basePortions: number | null;
  sellPricePerPortion: number | null;
  lines: CostLineInput[];
}): RecipeCostState {
  const { lines } = input;
  if (lines.length === 0) return { kind: 'empty' };
  const portions = input.basePortions;
  if (portions === null || !Number.isFinite(portions) || portions <= 0) return { kind: 'invalid_yield' };

  const missing = lines.filter((l) => l.unitPrice === null);
  const unconvertible = lines.filter((l) => l.unitPrice !== null && l.lineCost === null);
  const priced = lines.filter((l) => l.lineCost !== null);
  const sum = priced.reduce((s, l) => s + (l.lineCost as number), 0);

  if (missing.length > 0 || unconvertible.length > 0) {
    return {
      kind: 'incomplete',
      missingPrices: distinct(missing),
      unconvertible: distinct(unconvertible),
      partialBatchCost: sum,
    };
  }

  const costPerPortion = sum / portions;
  const marginPct = estimatedMarginPct(input.sellPricePerPortion, costPerPortion);
  return {
    kind: 'complete',
    batchCost: sum,
    costPerPortion,
    sellPricePerPortion: input.sellPricePerPortion,
    marginPct,
    marginPerPortion: marginPct === null ? null : (input.sellPricePerPortion as number) - costPerPortion,
  };
}

export function isCostCalculable(state: RecipeCostState): state is Extract<RecipeCostState, { kind: 'complete' }> {
  return state.kind === 'complete';
}

/** «Costo incompleto: 3 ingredienti senza prezzo» (+ unità da correggere). */
export function incompleteCostLabel(missingPrices: number, unconvertible = 0): string {
  const parts: string[] = [];
  if (missingPrices > 0) {
    parts.push(`${missingPrices} ${missingPrices === 1 ? 'ingrediente' : 'ingredienti'} senza prezzo`);
  }
  if (unconvertible > 0) {
    parts.push(`${unconvertible} con unità da correggere`);
  }
  return `Costo incompleto: ${parts.join(' · ') || 'dati mancanti'}`;
}

/** Frase di stato per qualunque vista (dettaglio, analisi, esito import). */
export function costStateLabel(state: RecipeCostState): string {
  switch (state.kind) {
    case 'empty':
      return 'Costo non calcolabile: la ricetta non ha ingredienti';
    case 'invalid_yield':
      return 'Costo non calcolabile: manca la resa (porzioni)';
    case 'incomplete':
      return incompleteCostLabel(state.missingPrices.length, state.unconvertible.length);
    case 'complete':
      return 'Costo calcolato';
  }
}

/**
 * Stesso giudizio a partire dall'aggregato di `v_recipe_costs` (liste, analisi,
 * esito import) quando la distinta riga per riga non è caricata. Le righe non
 * prezzate includono le unità non convertibili: la vista non le distingue.
 */
export function costSummaryLabel(r: {
  ingredientCount: number;
  pricedIngredientCount: number;
  costPerPortion: number | null;
}): string | null {
  if (r.costPerPortion !== null) return null;
  if (r.ingredientCount === 0) return 'Costo non calcolabile: la ricetta non ha ingredienti';
  const missing = r.ingredientCount - r.pricedIngredientCount;
  return missing > 0
    ? `Costo incompleto: ${missing} ${missing === 1 ? 'ingrediente' : 'ingredienti'} senza prezzo o con unità da correggere`
    : 'Costo non calcolabile: manca la resa (porzioni)';
}
