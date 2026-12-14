import { describe, expect, it } from 'vitest';
import { addDays } from '@/lib/business-calendar';
import { comparableDays, estimateDemand, productionNeed, validateDemand, weightedDemand } from '../demand-model';
import { demandInput, observationInput, type DemandProduct, type DemandSample } from '../demand-schemas';
import { comparePeriods, summarizePeriod, type SalesDay } from '../coverage';

const target = '2026-12-15';
const today = '2026-12-14';
function sample(weeks: number, quantity = 81): DemandSample {
  const day = addDays(target, -7 * weeks);
  return { day, knownOn: day, quantity, coverage: 'complete', state: 'available', gaps: [],
    ambiguous: false, returns: 0, closures: 0, uncertain: false, unlinked: false };
}
const history = Array.from({ length: 28 }, (_, i) => sample(28 - i));
const product: DemandProduct = {
  recipeId: '13400000-1111-4000-8000-000000000001', name: 'Cornetto', active: true, sold: 100, unit: 'pz',
  receipts: 68, since: history[0].day, targetState: 'planned', piecesPerBatch: 12, remaining: 5, posted: 0,
  booked: 11, firstPickup: '08:00', history,
};

describe('previsione per la produzione', () => {
  it('pesa le settimane effettive ed esclude il giorno speciale', () => {
    const ordinary = [72,76,80,74,78,82,84,86].map((n, i) => sample(9 - i, n));
    expect(weightedDemand(ordinary, target, 2)).toBeCloseTo(82.00);
    expect(weightedDemand(ordinary, target, 8)).toBeCloseTo(79.80);
    const result = estimateDemand({ ...product, history: [...ordinary, { ...sample(1, 200), state: 'special' }] }, today, target, 8, false, false);
    expect(result).toMatchObject({ weighted: 80.59, mean: 79, validDays: 8, forecast: null, extraPieces: null });
    expect(result.history[0].reason).toMatch(/eccezionale/);
  });
  it('riusa le date fra ricette rispettando il giorno di creazione e i turni già trascorsi', () => {
    const future = addDays(today, 28);
    const days = comparableDays(today, future);
    expect(days).toHaveLength(52);
    expect(days[0]).toBe(addDays(today, -7));
    expect(days.at(-1)).toBe(addDays(today, -364));
    const recent = { ...product, since: addDays(today, -14) };
    const older = { ...product, since: addDays(today, -21) };
    expect(estimateDemand(recent, today, future, 0, false, false, days).history).toHaveLength(2);
    expect(estimateDemand(older, today, future, 0, false, false, days).history).toHaveLength(3);
  });
  it('conserva il peso delle settimane mancanti nelle prove con un anticipo di otto giorni', () => {
    const samples = history.filter((_, i) => i % 6 !== 2).map((s, i) => ({ ...s, quantity: 50 + i }));
    const { method, holdout } = validateDemand(samples, 8, true)!.candidate;
    const expected = samples.slice(-4).map(test => {
      const train = samples.filter(s => s.day < addDays(test.day, -8)).slice(-method.size);
      return weightedDemand(train, test.day, method.half)! - test.quantity;
    });
    expect(holdout).toEqual(expected);
  });
  it('conta una sola volta disponibili e ritiri e completa le dosi frazionarie', () => {
    expect(productionNeed(81,11,8,5,12)).toEqual({ extraPieces: 24, extraBatches: 2, surplus: 0 });
    expect(productionNeed(81,11,8,5.5,12)).toEqual({ extraPieces: 18, extraBatches: 1.5, surplus: 0 });
    expect(productionNeed(81,11,8,7.5,12)).toEqual({ extraPieces: 0, extraBatches: 0, surplus: 6 });
  });
  it('misura l’errore fuori campione, avverte sul ritiro e usa il riferimento semplice in caso di parità', () => {
    const result = estimateDemand(product, today, target, 8, false, true);
    expect(result).toMatchObject({ forecast: 81, mae: 0, bias: 0, extraPieces: 24, extraBatches: 2, pickupShortage: 0, method: 'Ultimo giorno omologo' });
    expect(result.warnings.join(' ')).toContain('08:00');
  });
  it('una correzione tardiva non entra mai nella stima di una data precedente', () => {
    const corrected = history.map(s => ({ ...s, knownOn: today }));
    expect(validateDemand(corrected, 1, true)).toBeNull();
    expect(validateDemand(history, 1, true)?.folds).toBe(16);
  });
  it('distingue la vendita nulla da una giornata incompleta e non somma i ritiri ambigui', () => {
    const modified: DemandSample[] = [
      { ...sample(1), ambiguous: true }, { ...sample(2), returns: 1 }, { ...sample(3), coverage: 'no_data' },
      { ...sample(4), closures: 1 }, { ...sample(5), uncertain: true }, { ...sample(6,0), coverage: 'manual' },
    ];
    const result = estimateDemand({ ...product, history: [...history, ...modified] }, today, target, 0, false, true);
    expect(result.history.slice(0,6).map(s => s.quantity)).toEqual([null, null, null, null, null, 0]);
    expect(result.forecast).toBeNull();
    expect(result.warnings.join(' ')).toContain('non separabili');
  });
  it('sospende il suggerimento in caso di esaurimenti ripetuti o di assegnazione incerta', () => {
    const stockouts: DemandSample[] = [1,2].map(n => ({ ...sample(n), state: 'stockout', gaps: [{ from:'11:05', to:null }] }));
    const result = estimateDemand({ ...product, history:[...history, ...stockouts] }, today, target, 0, false, true);
    expect(result.forecast).toBeNull();
    expect(result.history[0].reason).toContain('11:05');
    expect(estimateDemand(product,today,target,0,true,true).extraPieces).toBeNull();
    expect(estimateDemand({ ...product, remaining:0 },today,target,0,true,true).pickupShortage).toBe(11);
    expect(estimateDemand({ ...product, piecesPerBatch:null },today,target,0,false,true).extraBatches).toBeNull();
    expect(estimateDemand(product,today,target,null,false,true).pickupShortage).toBeNull();
    expect(estimateDemand(product,today,today,8,false,true).forecast).toBeNull();
  });
  it('accetta più interruzioni solo in ordine e rifiuta date impossibili', () => {
    const raw = { day: today, recipeIds:[product.recipeId], state:'stockout', key:product.recipeId,
      gaps:[{ from:'09:15', to:'10:00' },{ from:'12:00', to:null }] };
    expect(observationInput.safeParse(raw).success).toBe(true);
    expect(observationInput.safeParse({ ...raw, gaps:[...raw.gaps].reverse() }).success).toBe(false);
    expect(demandInput(today).safeParse({ from:'2026-02-30', to:today, targetDay:target }).success).toBe(false);
    expect(demandInput(today).safeParse({ from:today, to:today, targetDay:addDays(today,32) }).success).toBe(false);
  });
});

it('confronta solo periodi con tutte le chiusure e gli importi', () => {
  const base: SalesDay = {
    day: today, coverage:'complete', receipts:1, reversedReceipts:0, grossAmount:5, netAmount:5, reversedAmount:0,
    amountMissing:0, posReceipts:1, manualReceipts:0, pendingEvents:0, unitsLinked:1, unitsUnlinked:0, closureReceipts:1,
    closureAmount:5, missingReceipts:0,
  };
  const full = summarizePeriod([base]);
  for (const coverage of ['open','manual','unverified'] as const) {
    const summary = summarizePeriod([{ ...base, coverage }]);
    expect(summary.caveats.length).toBeGreaterThan(0);
    expect(comparePeriods(full,summary).deltaAmount).toBeNull();
  }
  expect(comparePeriods(full,summarizePeriod([{ ...base, amountMissing:1 }])).deltaAmount).toBeNull();
});
