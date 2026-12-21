import { businessDayOf } from '@/lib/business-calendar';
import type { TrendEvent } from './cost-trend';
import type { scaleRecipe } from '@/modules/production/recipe-scale';

type Requirements = ReturnType<typeof scaleRecipe>['raw'];

// La distinta deve riferirsi a un singolo pezzo, comprese le frazioni delle basi.
// Gli eventi sono quelli registrati nel gestionale, non listini retrodatati per competenza.
export function standardCost(raw: Requirements, prices: Map<string, number | null>, events: TrendEvent[], day?: string) {
  const history = new Map<string, TrendEvent>();
  if (day) for (const e of events) {
    if (businessDayOf(e.recordedAt) > day) continue;
    const prev = history.get(e.ingredientProductId);
    // A parità di timestamp il registro è già ordinato per sequenza decrescente.
    if (!prev || Date.parse(prev.recordedAt) < Date.parse(e.recordedAt)) history.set(e.ingredientProductId, e);
  }
  let cost = 0;
  if (!raw.length) return null;
  for (const row of raw) {
    const then = history.get(row.id);
    const price = day ? (then?.unit === row.unit ? then.unitPrice : null) : prices.get(row.id);
    if (price == null || !Number.isFinite(price) || price < 0) return null;
    cost += price * row.required;
  }
  return Number.isFinite(cost) ? cost : null;
}

// Margine standard sul netto, in ordinario. La simulazione non registra prezzi.
// Un prezzo minimo al banco si arrotonda sempre in eccesso al centesimo.
export function directMargin(cost: number, gross: number, vat: number) {
  const net = gross / (1 + vat / 100);
  return { net, margin: net - cost, percent: net > 0 ? (net - cost) * 100 / net : null };
}

export function minimumGross(net: number, vat: number) {
  const cents = net * (100 + vat);
  return Math.ceil(cents - Math.abs(cents) * 8 * Number.EPSILON) / 100;
}
