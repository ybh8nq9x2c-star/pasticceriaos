import { BusinessRuleError } from '@/lib/errors';
import type { UnitOfMeasure } from '@/lib/database.types';
import { unitConversionFactor } from '@/lib/units';
import { sumRequirements, type RecipeBomForReq } from './requirements';

export type Formula = RecipeBomForReq & {
  name: string;
  yield: number;
  product?: { id: string; unit: UnitOfMeasure };
};
export type Scale = { quantity: number; unit: 'pieces'|'batches'; whole: 'none'|'bases'|'all' };
type Need = {
  id: string; name: string; unit: UnitOfMeasure; required: number;
  sources: { parent: string; batches: number; perBatch: number }[];
};
type Batch = {
  id: string; name: string; unit: UnitOfMeasure; yield: number;
  required: number; batches: number; extra: number;
};

function positive(n: number) {
  if (!Number.isFinite(n) || n <= 0) throw new BusinessRuleError('Verifica quantità e rese delle ricette.');
  return n;
}

// Niente scorte o ordini. La distinta teorica parte da zero, anche se ci sono lotti disponibili.
// Prima di arrotondare una base condivisa occorre il fabbisogno di tutti i suoi utilizzatori.
export function scaleRecipe(root: Formula, bases: Map<string, Formula>, request: Scale) {
  const sorted: Formula[] = [];
  const visiting = new Set<string>();
  const completed = new Set<string>();
  function visit(r: Formula) {
    if (visiting.has(r.id)) throw new BusinessRuleError('La distinta contiene un collegamento circolare.');
    if (completed.has(r.id)) return;
    if (!r.ingredients.length) throw new BusinessRuleError('Mancano ingredienti in una delle ricette.');
    visiting.add(r.id);
    for (const line of r.ingredients) {
      positive(line.quantity);
      if (!line.product) throw new BusinessRuleError('Un ingrediente della ricetta non è disponibile.');
      const base = bases.get(line.product.id);
      if (base) visit(base);
    }
    visiting.delete(r.id);
    completed.add(r.id);
    sorted.push(r);
  }
  visit(root);
  const needs = new Map<string, Need>();
  const steps: Batch[] = [];
  const output = positive(request.quantity) * (request.unit === 'batches' ? positive(root.yield) : 1);
  for (const recipe of sorted.reverse()) {
    const product = recipe.product;
    const demand = product ? needs.get(product.id) : null;
    const unit = product?.unit ?? 'pz';
    const factor = demand ? unitConversionFactor(demand.unit, unit) : 1;
    if (!factor || (product && !demand)) throw new BusinessRuleError('Verifica le unità della resa e degli ingredienti.');
    const required = demand ? positive(demand.required * factor) : output;
    const fraction = positive(required / positive(recipe.yield));
    const whole = request.whole === 'all' || (request.whole === 'bases' && product);
    // Solo la tolleranza relativa per il rumore di un prodotto tra decimali.
    const batches = whole ? Math.max(1, Math.ceil(fraction - 8 * Number.EPSILON * fraction)) : fraction;
    const extra = whole ? Math.max(0, batches * recipe.yield - required) : 0;
    steps.push({ id: recipe.id, name: recipe.name, unit, required, yield: recipe.yield, batches, extra });
    for (const part of sumRequirements([recipe], new Map([[recipe.id, 1]]))) {
      if (part.excluded.length) throw new BusinessRuleError('Un ingrediente ha un’unità incompatibile con la ricetta.');
      const id = part.ingredientProductId;
      const need: Need = needs.get(id) ?? { id, name: part.ingredientName, unit: part.unit, required: 0, sources: [] };
      need.sources.push({ parent: recipe.name, batches, perBatch: part.required });
      need.required = positive(need.required + batches * part.required);
      needs.set(id, need);
    }
  }
  return { steps, needs, raw: [...needs.values()].filter(n => !bases.has(n.id)) };
}
