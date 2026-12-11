// Ciò che manca per uno o più piani di produzione, ingrediente per ingrediente. Puro: nessun database.
// Su più giorni il fabbisogno si SOMMA e il magazzino si conta una volta sola (lo stesso burro non copre due giorni):
// mancanza = Σ fabbisogno − giacenza − già in arrivo. Su un piano solo la base è la mancanza della vista
// (v_ingredient_requirements). «Già in arrivo» = residuo degli ordini inviati e non ancora ricevuti: senza, un
// secondo ordine dei mancanti rifarebbe quello appena inviato.
import { convertQty } from '@/modules/goods-receipts/units';
import type { IngredientRequirement } from '@/modules/reporting/types';
import type { UnitOfMeasure } from '@/lib/database.types';

export interface PlanShortage {
  ingredientProductId: string;
  ingredientName: string;
  unit: IngredientRequirement['unit'];
  /** Da ordinare, arrotondata a 3 decimali (precisione del database), sempre > 0. */
  shortage: number;
  supplierId: string | null;
  supplierName: string | null;
  currentUnitPrice: number | null;
}

export interface Incoming { name: string; amount: number; unit: IngredientRequirement['unit'] }

export interface OpenLine { ingredientProductId: string; quantityOrdered: number; quantityReceived: number | null; unit: UnitOfMeasure }

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Residuo degli ordini aperti per ingrediente, nell'unità del magazzino; le righe in un'unità non convertibile non contano. */
export function incomingByIngredient(lines: readonly OpenLine[], units: ReadonlyMap<string, UnitOfMeasure>): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of lines) {
    const unit = units.get(l.ingredientProductId);
    const left = l.quantityOrdered - (l.quantityReceived ?? 0);
    if (!unit || left <= 0) continue;
    const inStock = convertQty(left, l.unit, unit);
    if (inStock === null) continue;
    out.set(l.ingredientProductId, (out.get(l.ingredientProductId) ?? 0) + inStock);
  }
  return out;
}

export function aggregateShortage(
  rows: readonly IngredientRequirement[],
  incoming: ReadonlyMap<string, number> = new Map(),
): { short: PlanShortage[]; coming: Incoming[] } {
  const byIngredient = new Map<string, IngredientRequirement[]>();
  for (const r of rows) byIngredient.set(r.ingredientProductId, [...(byIngredient.get(r.ingredientProductId) ?? []), r]);
  const short: PlanShortage[] = [];
  const coming: Incoming[] = [];
  for (const list of byIngredient.values()) {
    const first = list[0];
    const gross = list.length === 1
      ? first.estimatedShortage
      : Math.max(0, list.reduce((sum, r) => sum + r.totalRequired, 0) - Math.max(0, first.currentStock));
    if (round3(gross) <= 0) continue;
    const arriving = incoming.get(first.ingredientProductId) ?? 0;
    if (arriving > 0) coming.push({ name: first.ingredientName, amount: round3(Math.min(arriving, gross)), unit: first.unit });
    const shortage = round3(gross - arriving);
    if (shortage <= 0) continue;
    short.push({
      ingredientProductId: first.ingredientProductId, ingredientName: first.ingredientName, unit: first.unit, shortage,
      supplierId: first.supplierId, supplierName: first.supplierName, currentUnitPrice: first.currentUnitPrice,
    });
  }
  const byName = <T extends { ingredientName?: string; name?: string }>(a: T, b: T) => (a.ingredientName ?? a.name ?? '').localeCompare(b.ingredientName ?? b.name ?? '', 'it');
  return { short: short.sort(byName), coming: coming.sort(byName) };
}
