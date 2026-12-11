import { describe, expect, it } from 'vitest';
import { netOfVat, normalizeVatRate, scorporo, toCents, vatOn, vatRateField } from '../vat';
import { marginBasisNote, recipeCostState } from '@/modules/reporting/cost-status';

describe('aliquote', () => {
  it('ammette solo 4, 5, 10, 22', () => {
    expect([4, '5', '10', 22, '22,0'].map(normalizeVatRate)).toEqual([4, 5, 10, 22, 22]);
    expect([0, 21, '', null, 'dieci', 10.5].map(normalizeVatRate)).toEqual([null, null, null, null, null, null]);
  });
  it('campo di form: assente non tocca, vuoto azzera, valore sbagliato è un errore', () => {
    expect(vatRateField.parse(undefined)).toBeUndefined();
    expect(vatRateField.parse('')).toBeNull();
    expect(vatRateField.parse('10')).toBe(10);
    expect(vatRateField.safeParse('21').success).toBe(false);
  });
});

describe('scorporo (art. 27 DPR 633/1972)', () => {
  it('divide per 104, 110, 122 e arrotonda al centesimo; l’imposta è la differenza', () => {
    expect(scorporo(11000, 10)).toEqual({ taxableCents: 10000, vatCents: 1000 });
    expect(scorporo(10400, 4)).toEqual({ taxableCents: 10000, vatCents: 400 });
    expect(scorporo(12200, 22)).toEqual({ taxableCents: 10000, vatCents: 2200 });
    expect(scorporo(100, 22)).toEqual({ taxableCents: 82, vatCents: 18 });
    expect(scorporo(220, 10)).toEqual({ taxableCents: 200, vatCents: 20 });
  });
  it('imponibile + imposta = corrispettivo, sempre', () => {
    for (const gross of [1, 99, 101, 12345, 999999]) for (const rate of [4, 5, 10, 22]) {
      const { taxableCents, vatCents } = scorporo(gross, rate);
      expect(taxableCents + vatCents).toBe(gross);
    }
  });
  it('centesimi senza errori di virgola mobile', () => {
    expect(toCents(1.005)).toBe(101);
    expect(toCents(19.99)).toBe(1999);
    expect(vatOn(10000, 22)).toBe(2200);
    expect(vatOn(333, 10)).toBe(33);
  });
});

const lines = [
  { ingredientProductId: 'a', ingredientName: 'Farina', unitPrice: 1, lineCost: 6, vatRate: 4 },
  { ingredientProductId: 'b', ingredientName: 'Burro', unitPrice: 8, lineCost: 4, vatRate: 10 },
];
const base = { basePortions: 10, sellPricePerPortion: 2.2, lines };

describe('margine per regime (stessa regola di v_recipe_costs, 105)', () => {
  it('regime non indicato: come prima della 105', () => {
    const s = recipeCostState(base);
    expect(s.kind === 'complete' && [s.marginBasis, s.marginPct]).toEqual(['as_entered', 54.5]);
  });
  it('ordinario: margine sul prezzo senza IVA', () => {
    const s = recipeCostState({ ...base, vat: { regime: 'ordinario', sellVatRate: 10 } });
    if (s.kind !== 'complete') throw new Error('atteso completo');
    expect(s.marginBasis).toBe('net_of_vat');
    expect(s.revenuePerPortion).toBeCloseTo(netOfVat(2.2, 10), 10);
    expect(s.marginPct).toBe(50);
    expect(s.marginPerPortion).toBeCloseTo(1, 10);
    expect(marginBasisNote({ ...s, vatMissingCount: 0 })).toContain('€2,20 in vetrina con IVA al 10% sono €2,00');
  });
  it('ordinario senza aliquota: il margine non si calcola, mai un’aliquota presunta', () => {
    const s = recipeCostState({ ...base, vat: { regime: 'ordinario', sellVatRate: null } });
    expect(s.kind === 'complete' && [s.marginBasis, s.marginPct, s.costPerPortion]).toEqual(['sell_vat_rate_missing', null, 1]);
  });
  it('forfettario: l’IVA pagata sugli ingredienti è un costo', () => {
    const s = recipeCostState({ ...base, vat: { regime: 'forfettario', sellVatRate: 10 } });
    if (s.kind !== 'complete') throw new Error('atteso completo');
    // IVA pagata: 6 × 4% + 4 × 10% = 0,64 sul batch → 0,064 a porzione
    expect(s.marginBasis).toBe('vat_as_cost');
    expect(s.marginCostPerPortion).toBeCloseTo(1.064, 10);
    expect(s.revenuePerPortion).toBe(2.2);
    expect(s.marginPct).toBe(51.6);
  });
  it('forfettario con un’aliquota mancante: il margine non si calcola', () => {
    const s = recipeCostState({ ...base, lines: [lines[0], { ...lines[1], vatRate: null }], vat: { regime: 'forfettario', sellVatRate: null } });
    if (s.kind !== 'complete') throw new Error('atteso completo');
    expect([s.marginBasis, s.marginPct, s.vatMissing.map((v) => v.ingredientName)]).toEqual(['purchase_vat_missing', null, ['Burro']]);
  });
});
