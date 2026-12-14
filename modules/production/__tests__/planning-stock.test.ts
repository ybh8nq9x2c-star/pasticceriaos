import { describe, expect, it } from 'vitest';
import { planningStock } from '../planning-stock';

const units = new Map([['burro', 'kg' as const]]);
const stock = new Map([['burro', 4.75]]);
const today = '2026-12-14';
const tomorrow = '2026-12-15';
const lot = (expiry: string, grams: number) => ({
  ingredient_product_id: 'burro', unit: 'g' as const, expiry_date: expiry, quantity_remaining: grams,
});

describe('Lotti utilizzabili nel giorno della produzione', () => {
  it('conta i lotti che scadono nel giorno scelto, esclude il residuo dei giorni prima e conserva la quota senza lotto', () => {
    const lots = [lot('2026-12-13', 1000), lot(today, 1000), lot(tomorrow, 2500)];
    expect(planningStock(units, stock, new Set(), lots, today).available.get('burro')).toBe(3.75);
    expect(planningStock(units, stock, new Set(), lots, tomorrow).available.get('burro')).toBe(2.75);
    expect(stock.get('burro')).toBe(4.75);
  });

  it('dei lotti che scadono oggi esclude solo il residuo dopo le dosi di oggi', () => {
    const lots = [lot(tomorrow, 2750), lot(today, 1000), lot('2026-12-13', 1000)];
    const { expired, available, usedBeforeExpiry } = planningStock(units, stock, new Set(), lots, tomorrow,
      [{ date: today, ingredientId: 'burro', quantity: 0.75 }]);
    expect(expired.burro).toBe(1.25);
    expect(usedBeforeExpiry.get('burro')).toBe(0.75);
    expect(available.get('burro')! - 0.75).toBe(2.75);
    expect(lots[1].quantity_remaining).toBe(1000);
  });

  it('per una base vale il minore tra saldo e lotti validi, senza togliere di nuovo gli scaduti', () => {
    const bases = new Set(['burro']);
    const lots = [lot(today, 2000), lot(tomorrow, 1500)];
    expect(planningStock(units, stock, bases, lots, tomorrow).available.get('burro')).toBe(1.5);
    expect(planningStock(units, new Map([['burro', 1]]), bases, lots, tomorrow).available.get('burro')).toBe(1);
  });

  it('mantiene distinti saldo mancante, negativo e merce interamente scaduta', () => {
    const lots = [lot(today, 5000)];
    expect(planningStock(units, new Map(), new Set(), lots, tomorrow).available.has('burro')).toBe(false);
    expect(planningStock(units, new Map([['burro', -1]]), new Set(), lots, tomorrow).available.get('burro')).toBe(-1);
    expect(planningStock(units, stock, new Set(), lots, tomorrow).available.get('burro')).toBe(0);
    expect(() => planningStock(units, stock, new Set(), [{ ...lots[0], unit: 'l' }], tomorrow)).toThrow(/unità/);
  });
});
