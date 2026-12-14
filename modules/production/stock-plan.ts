import { createHash } from 'node:crypto';
import { recipeCoverage, sharedStock, type CoverageRecipe, type RecipeCoverage } from './coverage';
import { doseSum } from './doses';
import { ingredientUnits, planningStock, type PriorUse } from './planning-stock';
import type { Lot } from './preparation-repository';
import { QUANTITY_EPS } from './requirements';
import type { StockPlanInput } from './schemas';
import type { ProductionPlan, ProductionPlanItem } from './types';

export interface StockPlanResult {
  status: 'ready' | 'partial' | 'blocked';
  message: string | null;
  plan: ProductionPlan | null;
  items: Pick<ProductionPlanItem, 'recipeId' | 'recipeName' | 'batchCount'>[];
  fingerprint: string;
}

interface StockPlanData {
  today: string;
  plan: ProductionPlan | null;
  priorPlans: { planDate: string; items: { recipeId: string; remainingBatches: number }[] }[];
  recipes: CoverageRecipe[];
  stockById: ReadonlyMap<string, number>;
  lots: Lot[];
  bases: { product_id: string; recipe_id: string }[];
}

/**
 * Una ricetta che entra da sola può togliere spazio a due altre. Si torna sulle
 * scelte finché si raggiunge il numero chiesto o si esaurisce la ricerca.
 * Il limite contiene il costo nei cataloghi grandi. La risposta indica quante
 * ricette abbiamo trovato, senza affermare che siano il massimo possibile.
 */
function chooseTogether(candidates: RecipeCoverage[], count: number, avoid: Set<string>): RecipeCoverage[] {
  const preferred = (r: RecipeCoverage) => !avoid.has(r.recipeId);
  candidates.sort((a, b) => Number(preferred(b)) - Number(preferred(a))
    || a.recipeName.localeCompare(b.recipeName, 'it') || a.recipeId.localeCompare(b.recipeId));
  let best: RecipeCoverage[] = [];
  const chosen: RecipeCoverage[] = [];
  let budget = 50_000;
  function search(start: number, used: ReadonlyMap<string, number>) {
    if (chosen.length > best.length) best = [...chosen];
    for (let i = start; i < candidates.length; i++) {
      if (best.length === count || chosen.length + candidates.length - i <= best.length || --budget < 0) return;
      const option = candidates[i];
      // «Cambia prodotti» richiede almeno una ricetta nuova. Le altre possono restare.
      if (!chosen.length && !preferred(option)) return;
      if (option.lines.some(l => (used.get(l.ingredientProductId) ?? 0) + l.required! > l.stock! + QUANTITY_EPS)) continue;
      const next = new Map(used);
      for (const l of option.lines) next.set(l.ingredientProductId, (used.get(l.ingredientProductId) ?? 0) + l.required!);
      chosen.push(option);
      search(i + 1, next);
      chosen.pop();
    }
  }
  search(0, new Map());
  return best;
}

export function assessStockPlan(input: StockPlanInput, data: StockPlanData): StockPlanResult {
  const { planDate } = input;
  const { plan, today, priorPlans, recipes, stockById, bases, lots } = data;
  const blocked = (message: string): StockPlanResult => ({
    status: 'blocked', message, plan, items: [], fingerprint: '',
  });
  if (planDate < today) return blocked('Scegli oggi o una data futura.');
  if (plan && plan.status !== 'draft') return blocked('Posso aggiungere prodotti solo a un piano in bozza.');
  const byId = new Map(recipes.map(r => [r.id, r]));
  const byRecipe = (a: { recipeId: string }, b: { recipeId: string }) => a.recipeId.localeCompare(b.recipeId);
  const planned = new Set(plan?.items.map(i => i.recipeId));
  const internal = new Set(bases.map(b => b.recipe_id));
  const prior: PriorUse[] = [];
  for (const other of [...priorPlans].sort((a, b) => a.planDate.localeCompare(b.planDate))) {
    if (other.planDate < today || other.planDate >= planDate) continue;
    for (const item of [...other.items].sort(byRecipe)) {
      if (item.remainingBatches <= 0) continue;
      const recipe = byId.get(item.recipeId);
      const row = recipe && recipeCoverage(recipe, doseSum(item.remainingBatches), stockById);
      if (!row || row.status === 'incomplete' || row.lines.some(l => l.required === null)) {
        return blocked('Controlla le ricette dei piani precedenti. Mi mancano i dati per calcolare le scorte già impegnate.');
      }
      for (const line of row.lines) {
        prior.push({ ingredientId: line.ingredientProductId, date: other.planDate, quantity: line.required! });
      }
    }
  }
  // planningStock toglie solo il residuo scaduto dopo gli usi precedenti.
  // Restano da sottrarre, una sola volta, tutte le dosi ancora da produrre.
  const { available } = planningStock(ingredientUnits(recipes), stockById,
    new Set(bases.map(b => b.product_id)), lots, planDate, prior);
  for (const { ingredientId, quantity } of prior) {
    if (available.has(ingredientId)) available.set(ingredientId, available.get(ingredientId)! - quantity);
  }
  const draft: RecipeCoverage[] = [];
  const draftItems = [...(plan?.items ?? [])].sort(byRecipe);
  for (const item of draftItems) {
    const remaining = doseSum(item.batchCount - item.postedBatchCount);
    if (remaining <= 0) continue;
    const recipe = byId.get(item.recipeId);
    const row = recipe && recipeCoverage(recipe, remaining, available);
    if (!row || row.status !== 'covered') {
      return blocked(`Controlla ${item.recipeName} nella bozza. Non riesco a coprire le dosi ancora da produrre con le scorte registrate.`);
    }
    draft.push(row);
    for (const l of row.lines) available.set(l.ingredientProductId, l.stock! - l.required!);
  }

  const selectable = (id: string) => !planned.has(id) && !internal.has(id);
  let selected: RecipeCoverage[];
  let message: string | null = null;
  if ('items' in input) {
    selected = [];
    const seen = new Set<string>();
    for (const { recipeId, batchCount } of input.items) {
      const recipe = byId.get(recipeId);
      if (!recipe || !selectable(recipeId) || seen.has(recipeId)) {
        return blocked('La selezione contiene prodotti già in piano, ripetuti o non disponibili. Chiedimi una nuova proposta.');
      }
      const row = recipeCoverage(recipe, batchCount, available);
      if (row.status === 'short') {
        return blocked(`Le scorte di ${row.lines[0].ingredientName} non bastano per ${recipe.name}. Riduci le dosi o cambia prodotto.`);
      }
      if (row.status !== 'covered') return blocked(`Controlla la ricetta e le giacenze per ${recipe.name}. Mi mancano i dati per verificare le dosi.`);
      seen.add(recipeId);
      selected.push(row);
    }
    const short = sharedStock(selected).find(l => l.exceeds);
    if (short) return blocked(`Le scorte di ${short.ingredientName} non bastano per tutti i prodotti. Riduci le dosi o cambia prodotti.`);
  } else {
    const candidates = [...byId.values()].filter(r => selectable(r.id))
      .map(r => recipeCoverage(r, 1, available)).filter(r => r.status === 'covered');
    const avoid = new Set(input.avoidRecipeIds);
    selected = chooseTogether(candidates, input.count, avoid);
    if (!selected.length) return blocked(avoid.size
      ? 'Con le scorte disponibili non ho trovato altri prodotti da proporti.'
      : 'Con le scorte registrate non ho trovato prodotti da aggiungere. Controlla le giacenze e le ricette.');
    if (selected.length < input.count) {
      message = `Con le scorte disponibili ho trovato ${selected.length} ${selected.length === 1 ? 'prodotto' : 'prodotti'} su ${input.count}.`;
    }
  }

  // Una ricetta estranea o un altro ordine di lettura non cambiano la conferma.
  const signature = (rows: RecipeCoverage[]) => rows.map(row => [
    row.recipeId, row.recipeName, row.batches,
    row.lines.map(l => [l.ingredientProductId, l.unit, l.required, l.stock]).sort(),
  ]).sort();
  const fingerprint = createHash('sha256').update(JSON.stringify([
    planDate, plan?.id, plan?.updatedAt, draftItems.map(i => [i.recipeId, i.batchCount, i.postedBatchCount]),
    signature(draft), signature(selected),
  ])).digest('hex');
  return {
    status: message ? 'partial' : 'ready', message, plan, fingerprint,
    items: selected.map(r => ({ recipeId: r.recipeId, recipeName: r.recipeName, batchCount: r.batches })),
  };
}
