import { addDays } from '@/lib/business-calendar';
import { unitConversionFactor } from '@/lib/units';
import type { IngredientRequirement as Requirement } from '@/modules/reporting/types';
import type { Base, Input, Lot } from './preparation-repository';
import { QUANTITY_EPS } from './requirements';
import { netOfExpiry } from './planning-stock';

type Formula = Pick<Base, 'product_id' | 'recipe_id' | 'name' | 'yield_per_batch' | 'unit' | 'expiry_days' | 'on_hand' | 'is_active'>;
type Component = Omit<Input, 'organization_id' | 'line_id'>;
type Step = { recipeId: string; name: string; doses: number; unit: string; missing: number; available: number; day: string; firstProductionDay: string };

// Prima sommiamo tutte le richieste di ciascuna base, poi arrotondiamo le dosi.
// L'ordine inverso è quello in cui il laboratorio deve eseguire le lavorazioni.
function dependencyOrder(roots: string[], formulas: Map<string, Formula>, inputs: Map<string, Component[]>) {
  const visited = new Set<string>();
  const path = new Set<string>();
  const order: Formula[] = [];
  function visit(id: string) {
    const formula = formulas.get(id);
    if (!formula || visited.has(id)) return;
    if (path.has(id)) throw new Error('Dipendenza circolare tra semilavorati.');
    path.add(id);
    for (const row of inputs.get(id) ?? []) visit(row.input_id);
    path.delete(id);
    visited.add(id);
    order.push(formula);
  }
  for (const root of roots) visit(root);
  return order.reverse();
}

export function planPreparations(
  rows: Requirement[], bases: Formula[], lines: Component[], lots: Lot[], today: string,
) {
  const formulas = new Map(bases.map(b => [b.product_id, b]));
  const inputs = new Map<string, Component[]>();
  for (const line of lines) {
    const components = inputs.get(line.product_id) ?? [];
    components.push(line);
    inputs.set(line.product_id, components);
  }
  const store = new Map<string, { quantity: number; expiry: string }[]>();
  const balance = new Map(bases.map(b => [b.product_id, Math.max(0, b.on_hand ?? 0)]));
  const units = new Map(lines.map(i => [i.input_id, i.unit]));
  for (const row of rows) units.set(row.ingredientProductId, row.unit);
  for (const lot of lots) {
    const id = lot.ingredient_product_id;
    const unit = formulas.get(id)?.unit ?? units.get(id);
    if (!unit) continue;
    const factor = unitConversionFactor(lot.unit, unit);
    if (factor === null) throw new Error('Lotto con unità incompatibile.');
    const inventory = store.get(id) ?? [];
    inventory.push({ quantity: lot.quantity_remaining * factor, expiry: lot.expiry_date });
    store.set(id, inventory);
  }
  const steps: Step[] = [];
  const purchases = new Map<string, Requirement>();
  const days = [...new Set(rows.map(r => r.planDate))].sort();
  for (const planDate of days) {
    const day = planDate < today ? today : planDate;
    const daily = rows.filter(r => r.planDate === planDate);
    const demand = new Map<string, number>();
    const ingredients = new Map<string, Requirement>();
    for (const row of daily) {
      demand.set(row.ingredientProductId, (demand.get(row.ingredientProductId) ?? 0) + row.totalRequired);
      ingredients.set(row.ingredientProductId, row);
    }
    const dailySteps: Step[] = [];
    for (const b of dependencyOrder([...demand.keys()], formulas, inputs)) {
      const id = b.product_id;
      const required = demand.get(id) ?? 0;
      if (required <= 0) continue;
      const inventory = (store.get(id) ?? []).filter(l => l.expiry >= day && l.quantity > 0)
        .sort((a,b) => a.expiry.localeCompare(b.expiry));
      const available = Math.min(balance.get(id) ?? 0, inventory.reduce((n,l) => n + l.quantity, 0));
      let take = Math.min(required, available);
      for (const lot of inventory) {
        const used = Math.min(take, lot.quantity);
        lot.quantity -= used;
        take -= used;
      }
      const missing = required - available;
      const doses = missing > QUANTITY_EPS ? Math.ceil((missing - QUANTITY_EPS) / b.yield_per_batch) : 0;
      const extra = Math.max(0, doses * b.yield_per_batch - Math.max(0, missing));
      if (extra > QUANTITY_EPS) inventory.push({ quantity: extra, expiry: addDays(day, b.expiry_days) });
      store.set(id, inventory);
      balance.set(id, Math.max(0, available - required) + extra);
      if (!doses) continue;
      const components = inputs.get(id);
      if (!components?.length || !b.is_active) throw new Error(`Verifica la ricetta di ${b.name}.`);
      dailySteps.push({
        recipeId: b.recipe_id, name: b.name, unit: b.unit, day, doses, available, missing,
        firstProductionDay: addDays(day, -b.expiry_days),
      });
      for (const line of components) {
        if (line.required == null) throw new Error(`Unità non convertibile per ${line.name}.`);
        const qty = line.required * doses;
        if (!Number.isFinite(qty) || qty <= 0) throw new Error('Quantità non valida.');
        demand.set(line.input_id, (demand.get(line.input_id) ?? 0) + qty);
        if (!ingredients.has(line.input_id)) {
          ingredients.set(line.input_id, {
            planDate, planId: daily[0].planId, planStatus: daily[0].planStatus,
            ingredientProductId: line.input_id, ingredientName: line.name, unit: line.unit,
            currentStock: line.on_hand ?? 0, currentUnitPrice: line.unit_price,
            supplierId: line.supplier_id, supplierName: line.supplier_name,
            totalRequired: 0, estimatedShortage: 0, estimatedShortageCost: null,
            excludedLines: 0, excludedRecipeIds: [], unitIncompatible: false,
          });
        }
      }
    }
    steps.push(...dailySteps.reverse());
    for (const [id, row] of ingredients) {
      if (formulas.has(id)) continue;
      let take = demand.get(id) ?? 0;
      const totalRequired = (purchases.get(id)?.totalRequired ?? 0) + take;
      // Un lotto usato lunedì non va sottratto di nuovo quando scade martedì.
      const inventory = store.get(id) ?? [];
      let expired = 0;
      for (const lot of inventory.sort((a, b) => a.expiry.localeCompare(b.expiry))) {
        if (lot.expiry < day) {
          expired += lot.quantity;
          continue;
        }
        const used = Math.min(take, lot.quantity);
        lot.quantity -= used;
        take -= used;
      }
      const currentStock = netOfExpiry(row.currentStock, expired);
      const diff = totalRequired - currentStock;
      const estimatedShortage = diff > QUANTITY_EPS ? diff : 0;
      purchases.set(id, { ...row, currentStock, totalRequired, estimatedShortage,
        estimatedShortageCost: row.currentUnitPrice == null ? null : row.currentUnitPrice * estimatedShortage });
    }
  }
  const purchasing = [...purchases.values()];
  const raw = purchasing.map(r => ({ id: r.ingredientProductId, name: r.ingredientName, unit: r.unit,
    required: r.totalRequired, missing: r.estimatedShortage }));
  // Il dettaglio del piano mostra la distinta diretta. Non sommare qui gli
  // ingredienti delle basi, che sono già nel fabbisogno per gli acquisti.
  // Per le basi la vista SQL ha già limitato il saldo ai lotti validi.
  const direct = rows.map(row => {
    const currentStock = purchases.get(row.ingredientProductId)?.currentStock;
    if (currentStock === undefined || currentStock === row.currentStock) return row;
    const gap = row.totalRequired - currentStock;
    const estimatedShortage = gap > QUANTITY_EPS ? gap : 0;
    return { ...row, currentStock, estimatedShortage,
      estimatedShortageCost: row.currentUnitPrice == null ? null : row.currentUnitPrice * estimatedShortage };
  });
  return { steps, raw, productIds: [...formulas.keys()], purchasing, direct };
}
