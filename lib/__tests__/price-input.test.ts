import { describe, it, expect } from 'vitest';
import { parseUnitPriceInput, unitPriceToInput, samePrice } from '@/lib/price-input';

describe('parseUnitPriceInput', () => {
  it('vuoto = prezzo non indicato, 0 = prezzo zero', () => {
    expect(parseUnitPriceInput('')).toEqual({ ok: true, value: null });
    expect(parseUnitPriceInput('   ')).toEqual({ ok: true, value: null });
    expect(parseUnitPriceInput('0')).toEqual({ ok: true, value: 0 });
    expect(parseUnitPriceInput('0,00')).toEqual({ ok: true, value: 0 });
  });

  it('virgola o punto per i decimali, euro e spazi ignorati', () => {
    expect(parseUnitPriceInput('1,35')).toEqual({ ok: true, value: 1.35 });
    expect(parseUnitPriceInput('1.35')).toEqual({ ok: true, value: 1.35 });
    expect(parseUnitPriceInput('€ 1,35')).toEqual({ ok: true, value: 1.35 });
    expect(parseUnitPriceInput('0,00045')).toEqual({ ok: true, value: 0.00045 });
    expect(parseUnitPriceInput('1234,5')).toEqual({ ok: true, value: 1234.5 });
  });

  it('rifiuta i valori ambigui invece di leggerli male', () => {
    for (const v of ['1.234,56', '1,2,3', '1,', ',5', 'abc', '1e3', '0,123456789']) {
      expect(parseUnitPriceInput(v).ok, v).toBe(false);
    }
    expect(parseUnitPriceInput('-1')).toEqual({ ok: false, message: 'Il prezzo non può essere negativo.' });
    expect(parseUnitPriceInput('1000000').ok).toBe(false);
  });

  it('andata e ritorno col campo', () => {
    expect(unitPriceToInput(null)).toBe('');
    expect(unitPriceToInput(1.35)).toBe('1,35');
    expect(parseUnitPriceInput(unitPriceToInput(0.00045))).toEqual({ ok: true, value: 0.00045 });
  });

  it('assente e zero sono prezzi diversi', () => {
    expect(samePrice(null, 0)).toBe(false);
    expect(samePrice(null, null)).toBe(true);
    expect(samePrice(1.35, 1.35)).toBe(true);
    expect(samePrice(1.2, 1.35)).toBe(false);
  });
});
