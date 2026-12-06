// =============================================================================
// modules/production/requirements.ts
// Calcolo PURO del fabbisogno ingredienti per un piano (anche NON salvato) —
// cuore del "fabbisogno live" (Task 1). Nessun DB: data la BOM delle ricette, i
// batch per ricetta e le giacenze, produce il fabbisogno aggregato:
// quantity × batch × factor.
// V5: un'unità NON convertibile non usa più un fattore 1 silenzioso (prima:
// «200 g» contati come «200 pz»). La riga resta fuori dal totale, come farà il
// completamento (post_production_items), ed è un'eccezione esplicita
// (status 'unit_incompatible' + excluded) con la ricetta da correggere.
// =============================================================================

import { unitConversionFactor } from '@/lib/units';
import type { UnitOfMeasure } from '@/lib/database.types';

export interface LiveRequirement {
  ingredientProductId: string;
  ingredientName: string;
  unit: UnitOfMeasure;
  totalRequired: number;
  currentStock: number;
  shortage: number; // max(required - stock, 0)
  /** 'unit_incompatible' prevale: almeno una riga ricetta non è convertibile. */
  status: 'ok' | 'warn' | 'danger' | 'unit_incompatible';
  /** Righe ricetta escluse dal totale perché l'unità non si converte. */
  excluded: { recipeId: string; quantity: number; recipeUnit: UnitOfMeasure }[];
}

/** Riga BOM normalizzata (indipendente dalla query Supabase). */
export interface RecipeBomForReq {
  id: string;
  ingredients: {
    quantity: number;
    unit: UnitOfMeasure;
    product: { id: string; name: string; unit: UnitOfMeasure } | null;
  }[];
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Fabbisogno di un ingrediente a precisione piena: la somma prima di qualunque arrotondamento. */
export interface RequirementSum {
  ingredientProductId: string;
  ingredientName: string;
  /** Unità di magazzino dell'ingrediente: `required` è in questa unità. */
  unit: UnitOfMeasure;
  /** Σ quantity × batchCount × factor sulle righe convertibili, NON arrotondata (0,4 g → 0,0004 kg). */
  required: number;
  /** Righe ricetta escluse dal totale perché l'unità non si converte (quantità non arrotondata). */
  excluded: LiveRequirement['excluded'];
}

/**
 * Somma per ingrediente, a precisione piena: quantity × batchCount × factor(unità
 * ricetta → magazzino), solo sulle righe convertibili; righe dello stesso
 * ingrediente sommate. Chi confronta con lo stock (la copertura delle ricette)
 * usa questa: arrotondare prima del confronto fa sparire le dosi piccole su una
 * scorta in kg. `aggregateLiveRequirements` la arrotonda per il piano.
 */
export function sumRequirements(recipes: RecipeBomForReq[], batchByRecipe: Map<string, number>): RequirementSum[] {
  const agg = new Map<string, RequirementSum>();
  for (const rec of recipes) {
    const batches = batchByRecipe.get(rec.id) ?? 0;
    if (batches <= 0) continue;
    for (const ri of rec.ingredients) {
      if (!ri.product) continue;
      const cur: RequirementSum =
        agg.get(ri.product.id) ??
        { ingredientProductId: ri.product.id, ingredientName: ri.product.name, unit: ri.product.unit, required: 0, excluded: [] };
      agg.set(ri.product.id, cur);
      const factor = unitConversionFactor(ri.unit, ri.product.unit);
      if (factor === null) {
        cur.excluded.push({ recipeId: rec.id, quantity: Number(ri.quantity) * batches, recipeUnit: ri.unit });
        continue;
      }
      cur.required += Number(ri.quantity) * batches * factor;
    }
  }
  return [...agg.values()];
}

/**
 * Fabbisogno aggregato per ingrediente del piano: `sumRequirements` arrotondata
 * a 3 decimali. status: ok (coperto) / warn (manca, stock > 0) / danger (manca,
 * stock ≤ 0) / unit_incompatible (righe escluse, da correggere in ricetta).
 * Ordinato con le eccezioni di unità in testa, poi per shortage decrescente.
 */
export function aggregateLiveRequirements(
  recipes: RecipeBomForReq[],
  batchByRecipe: Map<string, number>,
  stockById: Map<string, number>,
): LiveRequirement[] {
  return sumRequirements(recipes, batchByRecipe)
    .map((v) => {
      const totalRequired = round3(v.required);
      const currentStock = stockById.get(v.ingredientProductId) ?? 0;
      const shortage = round3(Math.max(totalRequired - currentStock, 0));
      const status: LiveRequirement['status'] =
        v.excluded.length > 0 ? 'unit_incompatible' : shortage <= 0 ? 'ok' : currentStock <= 0 ? 'danger' : 'warn';
      const excluded = v.excluded.map((e) => ({ ...e, quantity: round3(e.quantity) }));
      return { ingredientProductId: v.ingredientProductId, ingredientName: v.ingredientName, unit: v.unit, totalRequired, currentStock, shortage, status, excluded };
    })
    .sort(
      (a, b) =>
        Number(b.status === 'unit_incompatible') - Number(a.status === 'unit_incompatible') ||
        b.shortage - a.shortage ||
        a.ingredientName.localeCompare(b.ingredientName),
    );
}
