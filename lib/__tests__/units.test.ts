// =============================================================================
// Conversione unità (audit R1): mirror della funzione DB unit_conversion_factor.
// Garantisce che TS e DB restino allineati su cosa è convertibile e con che
// fattore — la deduzione magazzino (vendita E produzione) ne dipende.
// =============================================================================

import { describe, it, expect } from 'vitest';
import { formatQuantityFull, isUnitConvertible, orderQuantityFor, unitConversionFactor } from '../units';
import type { UnitOfMeasure } from '@/lib/database.types';

const UNITS: UnitOfMeasure[] = ['g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio'];

describe('unitConversionFactor', () => {
  it('identità = 1 per ogni unità', () => {
    for (const u of UNITS) expect(unitConversionFactor(u, u)).toBe(1);
  });

  it('coppie metriche peso/volume', () => {
    expect(unitConversionFactor('g', 'kg')).toBe(0.001);
    expect(unitConversionFactor('kg', 'g')).toBe(1000);
    expect(unitConversionFactor('ml', 'l')).toBe(0.001);
    expect(unitConversionFactor('l', 'ml')).toBe(1000);
  });

  it('cross-grandezza → null (NON convertibile)', () => {
    const nonConvertible: [UnitOfMeasure, UnitOfMeasure][] = [
      ['g', 'pz'], ['pz', 'g'], ['g', 'ml'], ['kg', 'l'], ['ml', 'g'],
      ['pz', 'foglio'], ['bustina', 'g'], ['foglio', 'pz'], ['l', 'kg'],
    ];
    for (const [a, b] of nonConvertible) {
      expect(unitConversionFactor(a, b)).toBeNull();
      expect(isUnitConvertible(a, b)).toBe(false);
    }
  });

  it('round-trip g↔kg e ml↔l preserva la quantità fisica', () => {
    expect(500 * unitConversionFactor('g', 'kg')! * unitConversionFactor('kg', 'g')!).toBe(500);
    expect(250 * unitConversionFactor('ml', 'l')!).toBe(0.25);
  });
});

// (Il re-export convertFactor di sales/bom è stato rimosso con il dominio 050:
// il BOM non appartiene più al flusso vendita. lib/units resta l'unica fonte
// di verità TS, mirror della funzione DB unit_conversion_factor.)

describe('formatQuantityFull — una quantità per intero nei confronti con il magazzino', () => {
  it('i decimali che il database conserva, convertiti in kg, si leggono tutti', () => {
    expect(formatQuantityFull(0.0004)).toBe('0,0004'); // 0,4 g in kg
    expect(formatQuantityFull(0.0028)).toBe('0,0028');
    expect(formatQuantityFull(0.0000001)).toBe('0,0000001'); // 0,0001 g in kg
    expect(formatQuantityFull(12.3456)).toBe('12,3456');
  });

  it('i numeri di sempre non cambiano; sparisce solo il rumore dei float; mai «-0»', () => {
    expect(formatQuantityFull(0.5)).toBe('0,5');
    expect(formatQuantityFull(840)).toBe('840');
    expect(formatQuantityFull(1234.5)).toBe('1234,5');
    expect(formatQuantityFull(-3)).toBe('-3');
    expect(formatQuantityFull(0.75 - 0.6)).toBe('0,15');
    expect(formatQuantityFull(0.0028 - 0.002)).toBe('0,0008');
    expect(formatQuantityFull(-0.0004)).toBe('-0,0004');
    expect(formatQuantityFull(-0)).toBe('0');
    expect(formatQuantityFull(-1e-12)).toBe('0');
  });
});

describe('orderQuantityFor — quanto ordinare per coprire una mancanza', () => {
  it('per eccesso al millesimo: una mancanza positiva non diventa mai un ordine da 0', () => {
    expect(orderQuantityFor(0.0004)).toBe(0.001);
    expect(orderQuantityFor(0.0008)).toBe(0.001);
    expect(orderQuantityFor(0.0121)).toBe(0.013);
    expect(orderQuantityFor(1e-9)).toBe(0.001);
  });

  it('le quantità al millesimo restano com\'erano, anche con il rumore dei float', () => {
    expect(orderQuantityFor(0.15)).toBe(0.15);
    expect(orderQuantityFor(0.75 - 0.6)).toBe(0.15);
    expect(orderQuantityFor(400)).toBe(400);
    expect(orderQuantityFor(0)).toBe(0);
    expect(orderQuantityFor(-2)).toBe(0);
  });
});
