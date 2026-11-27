import { describe, expect, it } from 'vitest';
import { derivedUnitPrice, formatPriceAmount, formatUnitPrice } from '@/lib/price-format';

describe('formatPriceAmount (070: prezzi al grammo a 8 decimali)', () => {
  it('non riporta 0,00045 a 0,0005 (la differenza dell\'+11%)', () => {
    expect(formatPriceAmount(0.00045)).toBe('0,00045');
    expect(formatPriceAmount(0.0005)).toBe('0,0005');
    expect(formatPriceAmount(0.00045)).not.toBe(formatPriceAmount(0.0005));
  });

  it('sotto 0,01 mostra 3 cifre significative, fino a 8 decimali', () => {
    expect(formatPriceAmount(0.00135)).toBe('0,00135');
    expect(formatPriceAmount(0.0095)).toBe('0,0095');
    expect(formatPriceAmount(0.0085)).toBe('0,0085');
    expect(formatPriceAmount(0.00000123)).toBe('0,00000123');
    expect(formatPriceAmount(0.000000004)).toBe('0,00');
  });

  it('da 0,01 in su resta 2–4 decimali, come prima', () => {
    expect(formatPriceAmount(1.2)).toBe('1,20');
    expect(formatPriceAmount(0.45)).toBe('0,45');
    expect(formatPriceAmount(0.085)).toBe('0,085');
    expect(formatPriceAmount(12.34567)).toBe('12,3457');
    expect(formatPriceAmount(12345.5)).toBe('12.345,50');
    expect(formatPriceAmount(0)).toBe('0,00');
  });
});

describe('formatUnitPrice', () => {
  it('g e ml: affianca il prezzo derivato al kg / litro', () => {
    expect(formatUnitPrice(0.00045, 'g')).toBe('€0,00045/g · €0,45/kg');
    expect(formatUnitPrice(0.00135, 'ml')).toBe('€0,00135/ml · €1,35/l');
    expect(formatUnitPrice(0.0012, 'ml')).toBe('€0,0012/ml · €1,20/l');
  });

  it('le altre unità restano senza derivato', () => {
    expect(formatUnitPrice(0.45, 'kg')).toBe('€0,45/kg');
    expect(formatUnitPrice(0.35, 'pz')).toBe('€0,35/pz');
  });

  it('derived: false per i contesti stretti', () => {
    expect(formatUnitPrice(0.00045, 'g', { derived: false })).toBe('€0,00045/g');
  });

  it('il derivato non mostra rumore di virgola mobile', () => {
    expect(derivedUnitPrice(0.00045, 'g')).toEqual({ value: 0.45, unit: 'kg' });
    expect(derivedUnitPrice(0.45, 'kg')).toBeNull();
  });
});
