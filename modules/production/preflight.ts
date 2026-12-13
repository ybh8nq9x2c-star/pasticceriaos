// =============================================================================
// modules/production/preflight.ts — V5
// Calcolo PURO di cosa farà «Conferma produzione» PRIMA del tap, con le stesse
// regole di post_production_items (063 → 066):
//   * infornate da postare = batch_count − posted_batch_count (le rapide non si
//     riscaricano);
//   * consumo per ingrediente = Σ quantità × infornate × fattore(unità ricetta →
//     magazzino). Una ricetta vuota o con righe inutilizzabili blocca la conferma.
//   * lotti FEFO: scadenza più vicina, poi ricevuto prima, poi id; i lotti
//     SCADUTI (giorno Europe/Rome) non si usano e vengono dichiarati (066);
//   * finiti = infornate × (resa vendibile ?? porzioni base).
// Tutto a PRECISIONE PIENA, come la RPC (che somma e confronta in numeric e
// riporta quantità e quota senza lotto senza arrotondare): 0,4 g di un
// ingrediente in kg sono un consumo di 0,0004 kg, mai 0. Il rumore dei float si
// assorbe con QUANTITY_EPS; si arrotonda solo il testo (formatQuantityFull).
// Nessun DB: i dati arrivano da letture (service.getPlanPreflight).
// =============================================================================

import { doseSum } from './doses';
import { unitConversionFactor } from '@/lib/units';
import type { UnitOfMeasure } from '@/lib/database.types';
import { QUANTITY_EPS as EPS } from './requirements';

export interface PreflightItem {
  recipeId: string;
  recipeName: string;
  batchCount: number;
  postedBatchCount: number;
  /** coalesce(yield_quantity, base_portions) come la RPC. */
  outputPerBatch: number;
}

export interface PreflightBomLine {
  quantity: number;
  unit: UnitOfMeasure;
  /** null = prodotto non leggibile con la sessione (altra org / RLS). */
  product: { id: string; name: string; unit: UnitOfMeasure } | null;
}

export interface PreflightLot {
  id: string;
  lotNumber: string | null;
  expiryDate: string; // YYYY-MM-DD
  quantityRemaining: number;
  unit: UnitOfMeasure;
  receivedAt: string;
}

export interface PreflightInput {
  items: PreflightItem[];
  bomByRecipe: Map<string, PreflightBomLine[]>;
  /** Saldo registrato; assente = nessun movimento per quell'ingrediente. */
  stockById: Map<string, number>;
  lotsByProduct: Map<string, PreflightLot[]>;
  /** Oggi, giorno Europe/Rome (YYYY-MM-DD). */
  today: string;
}

export interface PreflightLotUse {
  lotNumber: string | null;
  expiryDate: string;
  quantity: number;
  unit: UnitOfMeasure;
}

export interface PreflightConsumption {
  ingredientProductId: string;
  ingredientName: string;
  unit: UnitOfMeasure;
  quantity: number;
  /** null = nessun saldo registrato. */
  stock: number | null;
  stockAfter: number;
  lots: PreflightLotUse[];
  /** Quota non coperta da lotti validi (stock senza lotto o lotti finiti). */
  untrackedQuantity: number;
  expiredLotsSkipped: { lotNumber: string | null; expiryDate: string; quantityRemaining: number; unit: UnitOfMeasure }[];
}

export type PreflightException =
  | {
      kind: 'unit_incompatible';
      recipeId: string;
      recipeName: string;
      ingredientName: string;
      quantity: number;
      recipeUnit: UnitOfMeasure;
      stockUnit: UnitOfMeasure;
    }
  | { kind: 'ingredient_unreadable'; recipeId: string; recipeName: string; quantity: number; recipeUnit: UnitOfMeasure }
  | {
      kind: 'insufficient_stock';
      ingredientProductId: string;
      ingredientName: string;
      required: number;
      stock: number | null;
      shortage: number;
      unit: UnitOfMeasure;
    }
  | { kind: 'no_ingredients'; recipeId: string; recipeName: string };

export interface PreflightResult {
  versions?: import('./actual-usage').RecipeVersions[];
  consumption: PreflightConsumption[];
  output: { recipeId: string; recipeName: string; quantity: number; ingredientsComplete: boolean }[];
  /** Infornate già registrate (produzione rapida): non si riscaricano. */
  alreadyPosted: { recipeName: string; batches: number }[];
  exceptions: PreflightException[];
  totals: { pieces: number; ingredients: number; lotsUsed: number; expiredLotsSkipped: number };
}

/** Ordine FEFO della RPC: scadenza, poi ricevuto prima, poi id. */
function fefoOrder(a: PreflightLot, b: PreflightLot): number {
  return a.expiryDate.localeCompare(b.expiryDate) || a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id);
}

export function computePlanPreflight(input: PreflightInput): PreflightResult {
  const exceptions: PreflightException[] = [];
  const alreadyPosted: PreflightResult['alreadyPosted'] = [];
  const incompleteRecipes = new Set<string>();
  const agg = new Map<string, { name: string; unit: UnitOfMeasure; qty: number }>();
  const toPost: { item: PreflightItem; batches: number }[] = [];

  for (const item of input.items) {
    const batches = Math.max(0, doseSum(item.batchCount - item.postedBatchCount));
    if (item.postedBatchCount > 0) alreadyPosted.push({ recipeName: item.recipeName, batches: Math.min(item.postedBatchCount, item.batchCount) });
    if (batches <= 0) continue;
    toPost.push({ item, batches });
    const bom = input.bomByRecipe.get(item.recipeId) ?? [];
    if (bom.length === 0) {
      incompleteRecipes.add(item.recipeId);
      exceptions.push({ kind: 'no_ingredients', recipeId: item.recipeId, recipeName: item.recipeName });
    }
    for (const line of bom) {
      const qty = line.quantity * batches;
      if (!line.product || !Number.isFinite(qty) || qty <= 0) {
        incompleteRecipes.add(item.recipeId);
        exceptions.push({ kind: 'ingredient_unreadable', recipeId: item.recipeId, recipeName: item.recipeName, quantity: qty, recipeUnit: line.unit });
        continue;
      }
      const factor = unitConversionFactor(line.unit, line.product.unit);
      if (factor === null) {
        incompleteRecipes.add(item.recipeId);
        exceptions.push({
          kind: 'unit_incompatible',
          recipeId: item.recipeId,
          recipeName: item.recipeName,
          ingredientName: line.product.name,
          quantity: qty,
          recipeUnit: line.unit,
          stockUnit: line.product.unit,
        });
        continue;
      }
      const cur = agg.get(line.product.id);
      if (cur) cur.qty += qty * factor;
      else agg.set(line.product.id, { name: line.product.name, unit: line.product.unit, qty: qty * factor });
    }
  }

  const consumption: PreflightConsumption[] = [];
  for (const [id, v] of [...agg.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name))) {
    // Come `having sum(...) > 0` della RPC: nessun arrotondamento prima (0,0004 kg resta un consumo).
    const quantity = v.qty;
    if (quantity <= 0) continue;
    const lots = [...(input.lotsByProduct.get(id) ?? [])].filter((l) => l.quantityRemaining > 0).sort(fefoOrder);
    const expiredLotsSkipped = lots
      .filter((l) => l.expiryDate < input.today)
      .map((l) => ({ lotNumber: l.lotNumber, expiryDate: l.expiryDate, quantityRemaining: l.quantityRemaining, unit: l.unit }));
    let need = quantity;
    const used: PreflightLotUse[] = [];
    for (const lot of lots) {
      if (need <= EPS) break;
      if (lot.expiryDate < input.today) continue;
      const f = unitConversionFactor(v.unit, lot.unit);
      if (f === null) continue;
      const take = Math.min(lot.quantityRemaining, need * f);
      if (take <= 0) continue;
      used.push({ lotNumber: lot.lotNumber, expiryDate: lot.expiryDate, quantity: take, unit: lot.unit });
      need -= take / f;
    }
    const stock = input.stockById.has(id) ? input.stockById.get(id)! : null;
    // Saldo dopo lo scarico, esatto; un residuo da rumore dei float (0,3 − 0,30000000000000004) è zero.
    const after = (stock ?? 0) - quantity;
    const stockAfter = Math.abs(after) <= EPS ? 0 : after;
    consumption.push({
      ingredientProductId: id,
      ingredientName: v.name,
      unit: v.unit,
      quantity,
      stock,
      stockAfter,
      lots: used,
      untrackedQuantity: need > EPS ? need : 0,
      expiredLotsSkipped,
    });
    if (stockAfter < 0) {
      exceptions.push({
        kind: 'insufficient_stock',
        ingredientProductId: id,
        ingredientName: v.name,
        required: quantity,
        stock,
        shortage: -stockAfter,
        unit: v.unit,
      });
    }
  }

  const output = toPost
    .map(({ item, batches }) => ({
      recipeId: item.recipeId,
      recipeName: item.recipeName,
      quantity: batches * item.outputPerBatch,
      ingredientsComplete: !incompleteRecipes.has(item.recipeId),
    }))
    .filter((o) => o.quantity > 0);

  return {
    consumption,
    output,
    alreadyPosted,
    exceptions,
    totals: {
      pieces: output.reduce((s, o) => s + o.quantity, 0),
      ingredients: consumption.length,
      lotsUsed: consumption.reduce((s, c) => s + c.lots.length, 0),
      expiredLotsSkipped: consumption.reduce((s, c) => s + c.expiredLotsSkipped.length, 0),
    },
  };
}

/** Righe che richiedono una scelta prima del sì (le altre sono solo informazione). */
export function preflightNeedsChoice(result: PreflightResult): boolean {
  return result.exceptions.length > 0 || result.totals.expiredLotsSkipped > 0;
}

/** I saldi insufficienti restano visibili, ma una ricetta incompleta impedisce il carico dei finiti. */
export function hasIncompleteRecipe(result: PreflightResult): boolean {
  return result.exceptions.some((e) => e.kind !== 'insufficient_stock');
}

export function canPostRecipe(lines: ReadonlyArray<{ quantity: number; unit: UnitOfMeasure; stockUnit: UnitOfMeasure | null }>): boolean {
  return lines.length > 0 && lines.every(({ quantity, unit, stockUnit }) =>
    Number.isFinite(quantity) && quantity > 0 && stockUnit !== null && unitConversionFactor(unit, stockUnit) !== null);
}

/** Giorno di oggi a Roma (YYYY-MM-DD), come `(now() at time zone 'Europe/Rome')::date`. */
export { businessToday as romeToday } from '@/lib/business-calendar';
