// =============================================================================
// modules/reporting/requirement-state.ts
// Lettura PURA di una riga di v_ingredient_requirements (087, D7): una riga
// ricetta con unità non convertibile è esclusa dal totale ed è un'eccezione
// esplicita, mai un fabbisogno a fattore 1. Stessa regola del fabbisogno live
// (modules/production/requirements.ts) e del completamento.
// =============================================================================

import type { IngredientRequirement } from './types';

type Row = Pick<IngredientRequirement, 'unitIncompatible' | 'totalRequired' | 'estimatedShortage' | 'ingredientName'>;

/**
 * - `unit_excluded`: nessuna riga convertibile, l'ingrediente è fuori dal calcolo;
 * - `unit_partial`: alcune righe contate, altre escluse (il totale è parziale);
 * - `missing` / `covered`: tutte le righe contate.
 */
export type RequirementRowState = 'unit_excluded' | 'unit_partial' | 'missing' | 'covered';

export function requirementRowState(row: Row): RequirementRowState {
  if (row.unitIncompatible) return row.totalRequired > 0 ? 'unit_partial' : 'unit_excluded';
  return row.estimatedShortage > 0 ? 'missing' : 'covered';
}

/** Eccezioni di unità in testa, poi i mancanti (dal più grande), poi i coperti. */
export function sortRequirements<T extends Row>(rows: T[]): T[] {
  const rank = (r: Row) => (r.unitIncompatible ? 0 : r.estimatedShortage > 0 ? 1 : 2);
  return [...rows].sort(
    (a, b) => rank(a) - rank(b) || b.estimatedShortage - a.estimatedShortage || a.ingredientName.localeCompare(b.ingredientName),
  );
}

/** «Coperto» si può dire solo se non manca nulla E nessuna riga è stata esclusa. */
export function coverageSummary(rows: Row[]): { missing: number; unitToFix: number; covered: boolean } {
  const missing = rows.filter((r) => r.estimatedShortage > 0).length;
  const unitToFix = rows.filter((r) => r.unitIncompatible).length;
  return { missing, unitToFix, covered: missing === 0 && unitToFix === 0 };
}

/** «esclusa dal calcolo» / «2 righe escluse dal calcolo» (totale parziale). */
export function excludedLabel(state: RequirementRowState, excludedLines: number): string {
  if (state === 'unit_excluded') return 'esclusa dal calcolo';
  return excludedLines === 1 ? 'una riga esclusa dal calcolo' : `${excludedLines} righe escluse dal calcolo`;
}
