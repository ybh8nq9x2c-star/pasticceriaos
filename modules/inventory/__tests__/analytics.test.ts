import { describe, expect, it } from 'vitest';
import { addDays } from '@/lib/business-calendar';
import type { UnitOfMeasure } from '@/lib/database.types';
import type { IngredientRequirement, InventoryStockFull } from '@/modules/reporting/types';
import type { LotReviewRow } from '../schemas';
import { stockAnalytics } from '../analytics-model';

const today = '2026-03-29'; // passaggio all'ora legale a Roma
const day = (offset: number) => addDays(today, offset);

function product(id: string, quantity: number, price: number | null): InventoryStockFull {
  return {
    ingredientProductId: id, ingredientName: id, unit: 'kg', unitPrice: price, currentQuantity: quantity,
    stockValue: price === null ? null : price * quantity, isActive: true,
    stockStatus: 'ok', minThreshold: 0, supplierName: null,
  };
}

function lot(id: string, days: number, remaining: number, unit: UnitOfMeasure = 'kg') {
  return { id, lot: id, expiry: day(days), unit, remaining, received: remaining, receivedAt: '2026-03-18T12:00:00Z' };
}

function review(id: string, balance: number, lots: LotReviewRow['lots'], untracked = 0): LotReviewRow {
  return {
    id, name: id, balance, lots, untracked, unit: 'kg', supplier: null, isPreparation: false,
    tracked: balance - untracked, incompatible: false, expired: 0, excess: 0, missing: 0,
    missingCount: 0, lastMissingAt: null, lastCountAt: null, lastReason: null,
  };
}

function need(ingredientProductId: string, totalRequired: number, days = 0): IngredientRequirement {
  return {
    ingredientProductId, ingredientName: ingredientProductId, unit: 'kg', totalRequired, planId: day(days),
    planDate: day(days), planStatus: 'draft', currentStock: 0, currentUnitPrice: 1, estimatedShortage: 0,
    estimatedShortageCost: null, supplierName: null, supplierId: null, unitIncompatible: false,
    excludedLines: 0, excludedRecipeIds: [],
  };
}

function sample(): Parameters<typeof stockAnalytics>[0] {
  return {
    today, stock: [product('burro', 4.75, 8)],
    reviews: [review('burro', 4.75, [lot('A', -1, 1), lot('B', 0, 1000, 'g'), lot('C', 1, 2.5)], 0.25)],
    plans: { requirements: [need('burro', .75)], bases: [], inputs: [] }, costs: new Map(), counter: [],
  };
}

describe('Analisi delle scadenze', () => {
  it('valorizza il burro una volta sola e distingue 250 g senza impiego dai 250 g senza data', () => {
    const input = sample();
    const result = stockAnalytics(input);
    expect(result).toMatchObject({
      today, through: '2026-04-05', balanceCents: 3800, products: 1, unpricedProducts: 0,
      expiring: { count: 2, valueCents: 2800 }, uncoveredCents: 2200, todayUncoveredCents: 200, plannedCents: 600,
    });
    expect(result.bands.map(b => b.valueCents)).toEqual([800, 800, 2000, 0, 0, 200]);
    expect(result.lots[0]).toMatchObject({
      id: 'B', quantity: 1000, unit: 'g', costUnit: 'kg', unitCost: 8, plannedQuantity: 750, uncoveredQuantity: 250,
      valueCents: 800, uncoveredCents: 200,
    });
    expect(result.lots.at(-1)).toMatchObject({ band: 'undated', expiry: null, plannedQuantity: null, valueCents: 200 });
    expect(input).toEqual(sample());
  });

  it('applica FEFO sul solo residuo, include la scadenza stessa ed esclude il piano tardivo o già chiuso', () => {
    const input = sample();
    input.plans!.requirements = [
      { ...need('burro', 1), planStatus: 'completed' }, { ...need('burro', 2), planStatus: 'cancelled' },
      { ...need('burro', .5, 1), planStatus: 'in_progress' }, need('burro', .75), need('burro', 4, 2),
    ];
    expect(stockAnalytics(input)).toMatchObject({ plannedCents: 1000, todayUncoveredCents: 200, uncoveredCents: 1800 });
  });

  it('ripartisce anche i giorni di confine e comprende oggi + 7, mai oggi + 8', () => {
    const input = sample();
    input.stock = [product('burro', 8, 1)];
    input.reviews = [review('burro', 8, [-1, 0, 1, 3, 4, 7, 8].map(n => lot('L' + n, n, 1)), 1)];
    input.plans!.requirements = [need('burro', 3, 4)];
    const result = stockAnalytics(input);
    expect(result.bands.map(b => b.count)).toEqual([1, 1, 2, 2, 1, 1]);
    expect(result.expiring.valueCents).toBe(500);
    expect(result.plannedCents).toBe(200);
    expect(result.uncoveredCents).toBe(300);
    expect(result.windows.map(w => [w.days, w.expiring.valueCents, w.plannedCents, w.uncoveredCents])).toEqual([
      [0, 100, 0, 100], [3, 300, 0, 300], [7, 500, 200, 300],
    ]);
  });

  it('valorizza i lotti di base al costo della lavorazione. La base senza lotto o senza costo resta scoperta', () => {
    const input = sample();
    input.stock = [product('crema', 4, 9)];
    input.reviews = [{ ...review('crema', 4, [lot('A', 0, 1), lot('B', 0, 1), lot('C', 1, 1)], 1), isPreparation: true }];
    input.costs = new Map([['A', 5], ['B', 6], ['C', null]]);
    input.plans!.requirements = [need('crema', 1.5)];
    const result = stockAnalytics(input);
    expect(result.balanceCents).toBe(3600);
    expect(result.expiring).toMatchObject({ valueCents: 1100, unpriced: 1, count: 3 });
    expect(result.todayUncoveredCents).toBe(300);
    expect(result.uncoveredCents).toBeNull();
    expect(result.lots.map(l => l.unitCost)).toEqual([5, 6, null, null]);
    expect(result.lots.at(-1)?.plannedQuantity).toBeNull();
  });

  it('aggiunge il burro di una sola dose di crema mancante e non ricalcola quello dei lotti pronti', () => {
    const input = sample();
    input.stock.push(product('crema', 3, 2));
    input.reviews.push({ ...review('crema', 3, [lot('D', 0, 3)]), isPreparation: true });
    input.costs = new Map([['D', 2]]);
    input.plans = {
      requirements: [need('crema', 4), need('crema', 2, 1), need('burro', .25)],
      bases: [{ recipe_id: 'base', product_id: 'crema', name: 'Crema', on_hand: 3,
        unit: 'kg', expiry_days: 1, yield_per_batch: 4, is_active: true }],
      inputs: [{ product_id: 'crema', input_id: 'burro', name: 'Burro', required: .5, unit: 'kg',
        on_hand: 4.75, supplier_name: null, supplier_id: null, unit_price: 8 }],
    };
    const result = stockAnalytics(input);
    expect(result.lots.find(l => l.id === 'B')?.plannedQuantity).toBe(750);
    expect(result.lots.find(l => l.id === 'C')?.plannedQuantity).toBe(0);
    expect(result.lots.find(l => l.id === 'D')?.plannedQuantity).toBe(3);
    expect(result.todayUncoveredCents).toBe(200);
    // Con una base non riconciliata non possiamo dedurre dal piano quanto burro serve davvero.
    input.reviews[1].excess = 1;
    expect(stockAnalytics(input)).toMatchObject({ plansAvailable: false, todayUncoveredCents: null });
  });

  it('isola saldi negativi, unità incompatibili, eccessi e letture discordanti', () => {
    const input = sample();
    input.stock.push(product('a', -1, 2), product('b', 2, 2), product('c', 1, 2), product('d', 1, 2));
    input.reviews.push(review('a', -1, []), review('b', 2, [lot('Z', 1, 1, 'l')]),
      { ...review('c', 1, [lot('Y', 0, 3)]), excess: 2 }, review('d', 2, [lot('X', 0, 2)]));
    input.counter = [{ recipeId: 'croissant', name: 'Croissant', quantity: -2 }];
    const result = stockAnalytics(input);
    expect(result.anomalies.map(a => a.name)).toEqual(['a', 'b', 'c', 'd']);
    expect(result.balanceCents).toBe(4400);
    expect(result.expiring.valueCents).toBe(2800);
    expect(result.counter).toEqual(input.counter);
  });

  it('non confonde assenza di prezzo, prezzo zero, saldo vuoto e fonte assente', () => {
    const input = sample();
    input.stock = [product('burro', 4.75, null)];
    expect(stockAnalytics(input)).toMatchObject({
      balanceCents: null, expiring: { valueCents: null, unpriced: 2 }, plannedCents: null, uncoveredCents: null,
    });
    input.stock = [product('burro', 4.75, 0)];
    expect(stockAnalytics(input)).toMatchObject({ balanceCents: 0, uncoveredCents: 0 });
    input.plans = null;
    input.counter = null;
    expect(stockAnalytics(input)).toMatchObject({ balanceCents: 0, uncoveredCents: null, plansAvailable: false, counter: null });
    expect(stockAnalytics({ ...sample(), stock: [], reviews: [] })).toMatchObject({ balanceCents: 0, uncoveredCents: 0, lots: [] });
  });

  it('conserva i valori senza inventare impieghi se la ricetta ha una riga non convertibile', () => {
    const input = sample();
    input.plans!.requirements[0].unitIncompatible = true;
    const result = stockAnalytics(input);
    expect(result).toMatchObject({ balanceCents: 3800, plannedCents: null, todayUncoveredCents: null, plansAvailable: false });
    expect(result.lots[0].uncoveredQuantity).toBeNull();
  });

  it('somma oltre 1.000 lotti e arrotonda il totale dopo la moltiplicazione', () => {
    const input = sample();
    input.stock = [product('burro', 1.2, 0.45)];
    input.reviews = [review('burro', 1.2, Array.from({ length: 1200 }, (_, i) => lot(String(i), 0, 1, 'g')))];
    input.plans!.requirements = [need('burro', 1)];
    const result = stockAnalytics(input);
    expect(result.expiring).toMatchObject({ count: 1200, valueCents: 54 });
    expect(result.plannedCents).toBe(45);
    expect(result.todayUncoveredCents).toBe(9);
  });
});
