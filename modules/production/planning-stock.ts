import type { UnitOfMeasure } from '@/lib/database.types';
import { BusinessRuleError } from '@/lib/errors';
import { unitConversionFactor } from '@/lib/units';
import type { Lot } from './preparation-repository';
import type { RecipeBomForReq } from './requirements';

export function ingredientUnits(recipes: readonly RecipeBomForReq[]) {
  const units = new Map<string, UnitOfMeasure>();
  for (const recipe of recipes) {
    for (const { product } of recipe.ingredients) if (product) units.set(product.id, product.unit);
  }
  return units;
}

/** Un lotto escluso non può creare un saldo negativo. Un saldo già negativo resta visibile. */
export function netOfExpiry(stock: number, expired: number): number {
  return stock < 0 ? stock : Math.max(0, stock - Math.max(0, expired));
}

export type PriorUse = { ingredientId: string; date: string; quantity: number };

/**
 * Solo lettura. Il giorno di scadenza è compreso. Se un piano precedente usa
 * un lotto ancora valido, alla scadenza si esclude solo il residuo. Gli impegni
 * si sottraggono poi una volta sola in simulate().
 */
export function planningStock(
  units: ReadonlyMap<string, UnitOfMeasure>, registered: ReadonlyMap<string, number>,
  bases: ReadonlySet<string>, lots: readonly Lot[], day: string, prior: readonly PriorUse[] = [],
) {
  const inventory = new Map<string, { expiry: string; quantity: number }[]>();
  for (const lot of lots) {
    const id = lot.ingredient_product_id;
    const unit = units.get(id);
    if (!unit || !(lot.quantity_remaining > 0)) continue;
    const factor = unitConversionFactor(lot.unit, unit);
    if (factor === null) throw new BusinessRuleError('Controlla l’unità di misura dei lotti in Magazzino.');
    const rows = inventory.get(id) ?? [];
    rows.push({ expiry: lot.expiry_date, quantity: lot.quantity_remaining * factor });
    inventory.set(id, rows);
  }
  const used = new Map<string, number>();
  const usedBeforeExpiry = new Map<string, number>();
  if (prior.length) {
    for (const rows of inventory.values()) rows.sort((a, b) => a.expiry.localeCompare(b.expiry));
    for (const use of [...prior].sort((a, b) => a.date.localeCompare(b.date))) {
      if (use.date >= day) continue;
      let needed = use.quantity;
      for (const lot of inventory.get(use.ingredientId) ?? []) {
        if (lot.expiry < use.date || lot.quantity <= 0) continue;
        const take = Math.min(needed, lot.quantity);
        if (lot.expiry < day) usedBeforeExpiry.set(use.ingredientId, (usedBeforeExpiry.get(use.ingredientId) ?? 0) + take);
        lot.quantity -= take;
        needed -= take;
        if (needed <= 0) break;
      }
      used.set(use.ingredientId, (used.get(use.ingredientId) ?? 0) + use.quantity - needed);
    }
  }
  const stock: Record<string, number> = {};
  const expired: Record<string, number> = {};
  const available = new Map<string, number>();
  for (const id of units.keys()) {
    const internal = bases.has(id);
    const balance = registered.get(id);
    if (balance == null && !internal) continue;
    let excluded = 0;
    let valid = 0;
    for (const lot of inventory.get(id) ?? []) {
      if (lot.expiry < day) excluded += lot.quantity;
      else valid += lot.quantity;
    }
    // Per le basi contano solo i lotti tracciati, fino al saldo del registro
    // (come v_ingredient_requirements). Non si sottraggono gli scaduti da una
    // quantità che li ha già esclusi.
    let gross = balance ?? 0;
    if (internal) {
      const tracked = valid + (used.get(id) ?? 0);
      gross = Math.min(Math.max(0, gross), tracked + excluded);
      excluded = Math.max(0, gross - tracked);
    }
    stock[id] = gross;
    if (excluded > 0) expired[id] = excluded;
    available.set(id, netOfExpiry(gross, excluded));
  }
  return { stock, expired, available, usedBeforeExpiry };
}
