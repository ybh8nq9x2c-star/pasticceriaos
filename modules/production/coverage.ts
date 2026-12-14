// =============================================================================
// modules/production/coverage.ts
// Calcolo PURO: «con le giacenze registrate, questa ricetta si può fare?».
// Nessun DB: riceve la distinta delle ricette e i saldi di magazzino.
//
// Il fabbisogno è quello di `sumRequirements` (stessa somma delle righe dello
// stesso ingrediente, stessa conversione di unità del piano), a PRECISIONE PIENA
// come nel fabbisogno del piano: fabbisogno, saldo e mancanza non si arrotondano,
// perché su una scorta in kg 0,4 g sono 0,0004 kg e a 3 decimali diventerebbero
// 0. Si arrotonda solo il testo di chi risponde. Qui si aggiunge SOLO ciò che un
// confronto onesto con lo stock richiede, e che il fabbisogno di un piano non
// distingue:
//   * saldo mai registrato (nessun movimento) ≠ saldo zero: «non lo so», non «manca»;
//   * saldo NEGATIVO = non disponibile (0), e lo si dice;
//   * unità non convertibile: nessun totale parziale spacciato per totale;
//   * ricetta senza righe, con una riga illeggibile o con una dose non positiva:
//     è INCOMPLETA, non «coperta» per assenza di fabbisogno.
// Ogni ricetta è valutata DA SOLA contro l'intero saldo: due ricette coperte che
// usano lo stesso ingrediente non è detto che lo siano insieme (`sharedStock`).
// Il servizio esclude i lotti scaduti. Qui non si sottraggono gli impegni dei piani aperti.
// =============================================================================

import type { UnitOfMeasure } from '@/lib/database.types';
import { QUANTITY_EPS as EPS, sumRequirements, type RecipeBomForReq } from './requirements';

export interface CoverageRecipe {
  id: string;
  name: string;
  ingredients: RecipeBomForReq['ingredients'];
}

export type CoverageLineStatus =
  | 'covered'            // il saldo copre il fabbisogno
  | 'short'              // il saldo c'è (≥ 0) ma non basta
  | 'negative'           // saldo sotto zero: da verificare, vale come non disponibile
  | 'unknown_balance'    // nessun saldo registrato per l'ingrediente
  | 'unit_incompatible'; // unità della ricetta non convertibile in quella di magazzino

export interface CoverageLine {
  ingredientProductId: string;
  ingredientName: string;
  /** Unità di magazzino: `required`, `stock` e `missing` sono in questa unità, a precisione piena (chi li mostra arrotonda). */
  unit: UnitOfMeasure;
  status: CoverageLineStatus;
  /** Fabbisogno per le dosi richieste; null se l'unità non si converte. */
  required: number | null;
  /** Saldo al netto delle scadenze (anche negativo se già tale). null = mai registrato. */
  stock: number | null;
  /** Quantità già esclusa dalla disponibilità per scadenza. */
  expired?: number;
  /** Quanto manca, contando un saldo negativo come zero; null se non calcolabile. */
  missing: number | null;
  /** Solo per `unit_incompatible`: l'unità scritta nella ricetta. */
  recipeUnit: UnitOfMeasure | null;
}

export type RecipeCoverageStatus =
  | 'covered'       // tutte le righe coperte
  | 'short'         // almeno un ingrediente manca di sicuro
  | 'undetermined'  // nessuna mancanza certa, ma almeno una riga non si può valutare
  | 'incomplete';   // la ricetta non è valutabile: vedi `incompleteReason`

export type IncompleteReason = 'no_ingredients' | 'unreadable_line' | 'invalid_quantity';

export interface RecipeCoverage {
  recipeId: string;
  recipeName: string;
  /** Dosi (infornate) valutate. */
  batches: number;
  status: RecipeCoverageStatus;
  incompleteReason: IncompleteReason | null;
  /** Una riga per ingrediente (righe della stessa ricetta sullo stesso ingrediente sommate). */
  lines: CoverageLine[];
  /** Dosi INTERE che il saldo copre; null quando una riga non è valutabile. */
  maxBatches: number | null;
}

const RANK: Record<CoverageLineStatus, number> = { short: 0, negative: 0, unknown_balance: 1, unit_incompatible: 2, covered: 3 };

function incompleteReason(recipe: CoverageRecipe): IncompleteReason | null {
  if (recipe.ingredients.length === 0) return 'no_ingredients';
  if (recipe.ingredients.some((l) => !l.product)) return 'unreadable_line';
  if (recipe.ingredients.some((l) => !Number.isFinite(Number(l.quantity)) || !(Number(l.quantity) > 0))) return 'invalid_quantity';
  return null;
}

/**
 * Copertura di UNA ricetta per `batches` dosi. `stockById` contiene SOLO gli
 * ingredienti che hanno un saldo registrato: un id assente è «saldo sconosciuto».
 */
export function recipeCoverage(recipe: CoverageRecipe, batches: number, stockById: ReadonlyMap<string, number>, expiredById: Record<string, number> = {}): RecipeCoverage {
  const base = { recipeId: recipe.id, recipeName: recipe.name, batches };
  const reason = incompleteReason(recipe);
  if (reason || !Number.isFinite(batches) || !(batches > 0)) {
    return { ...base, status: 'incomplete', incompleteReason: reason ?? 'invalid_quantity', lines: [], maxBatches: null };
  }
  // Il fabbisogno di UNA dose, a precisione piena; quello di N dosi è N volte questo.
  const perBatch = sumRequirements([{ id: recipe.id, ingredients: recipe.ingredients }], new Map([[recipe.id, 1]]));

  let maxBatches: number | null = Number.POSITIVE_INFINITY;
  const lines: CoverageLine[] = perBatch.map((r): CoverageLine => {
    const expired = expiredById[r.ingredientProductId];
    const head = { ingredientProductId: r.ingredientProductId, ingredientName: r.ingredientName, unit: r.unit, ...(expired > EPS ? { expired } : {}) };
    const stock = stockById.has(r.ingredientProductId) ? stockById.get(r.ingredientProductId)! : null;
    if (r.excluded.length > 0) {
      maxBatches = null;
      return { ...head, status: 'unit_incompatible', required: null, stock, missing: null, recipeUnit: r.excluded[0].recipeUnit };
    }
    const required = r.required * batches;
    if (stock === null) {
      maxBatches = null;
      return { ...head, status: 'unknown_balance', required, stock: null, missing: null, recipeUnit: null };
    }
    const available = Math.max(stock, 0);
    // Il massimo indica le dosi intere. La verifica riguarda la quantità esatta richiesta.
    const fits = Math.floor((available + EPS) / r.required);
    if (maxBatches !== null) maxBatches = Math.min(maxBatches, fits);
    if (stock < 0) return { ...head, status: 'negative', required, stock, missing: required, recipeUnit: null };
    if (available + EPS < required) return { ...head, status: 'short', required, stock, missing: required - available, recipeUnit: null };
    return { ...head, status: 'covered', required, stock, missing: 0, recipeUnit: null };
  }).sort((a, b) => RANK[a.status] - RANK[b.status] || (b.missing ?? 0) - (a.missing ?? 0) || a.ingredientName.localeCompare(b.ingredientName));

  const status: RecipeCoverageStatus =
    lines.some((l) => l.status === 'short' || l.status === 'negative') ? 'short'
      : lines.some((l) => l.status === 'unknown_balance' || l.status === 'unit_incompatible') ? 'undetermined'
        : 'covered';
  return {
    ...base, status, incompleteReason: null, lines,
    maxBatches: maxBatches === null || !Number.isFinite(maxBatches) ? null : maxBatches,
  };
}

export interface SharedStock {
  ingredientProductId: string;
  ingredientName: string;
  /** Le ricette COPERTE che usano questo ingrediente (almeno due). */
  recipeNames: string[];
  /** true = la somma dei loro fabbisogni supera il saldo: insieme non ci stanno. */
  exceeds: boolean;
}

/**
 * Ingredienti contesi fra ricette coperte singolarmente. Serve a dire il vero:
 * «le valuto una per volta» ha senso solo se almeno una scorta è in comune.
 */
export function sharedStock(coverages: readonly RecipeCoverage[]): SharedStock[] {
  const byIngredient = new Map<string, { name: string; recipes: string[]; required: number; stock: number }>();
  for (const c of coverages) {
    if (c.status !== 'covered') continue;
    for (const l of c.lines) {
      const cur = byIngredient.get(l.ingredientProductId) ?? { name: l.ingredientName, recipes: [], required: 0, stock: Math.max(l.stock ?? 0, 0) };
      cur.recipes.push(c.recipeName);
      cur.required += l.required ?? 0;
      byIngredient.set(l.ingredientProductId, cur);
    }
  }
  return [...byIngredient.entries()]
    .filter(([, v]) => v.recipes.length > 1)
    .map(([id, v]) => ({ ingredientProductId: id, ingredientName: v.name, recipeNames: v.recipes, exceeds: v.required > v.stock + EPS }))
    .sort((a, b) => Number(b.exceeds) - Number(a.exceeds) || b.recipeNames.length - a.recipeNames.length || a.ingredientName.localeCompare(b.ingredientName));
}
