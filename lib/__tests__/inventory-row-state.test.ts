import { describe, expect, it } from 'vitest';
import { sortStockRows, stockRowState } from '@/lib/inventory-row-state';
import type { InventoryStockFull } from '@/modules/reporting/types';

function stock(name: string, overrides: Partial<InventoryStockFull> = {}): InventoryStockFull {
  return {
    ingredientProductId: name,
    ingredientName: name,
    supplierName: null,
    unit: 'kg',
    unitPrice: null,
    currentQuantity: 12,
    minThreshold: 6,
    stockStatus: 'ok',
    stockValue: null,
    isActive: true,
    ...overrides,
  };
}

describe('stato operativo delle scorte', () => {
  it('richiede il conteggio di un saldo negativo anche senza soglia', () => {
    expect(stockRowState(stock('Farina', { currentQuantity: -2, minThreshold: 0 }))).toEqual({
      state: 'to_verify', label: 'Da verificare', reason: 'sotto zero', action: 'verify',
    });
  });

  it('propone un ordine per una scorta esaurita con soglia positiva', () => {
    expect(stockRowState(stock('Farina', { currentQuantity: 0, stockStatus: 'out_of_stock' }))).toEqual({
      state: 'to_do', label: 'Da fare', reason: 'esaurito (soglia 6 kg)', action: 'order',
    });
  });

  it.each([0, -1])('con soglia %i lo zero risulta registrato', (minThreshold) => {
    expect(stockRowState(stock('Farina', { currentQuantity: 0, minThreshold, stockStatus: 'out_of_stock' }))).toEqual({
      state: 'recorded', label: 'Registrato', reason: 'zero registrato', action: 'open',
    });
  });

  it.each(['critical', 'low'] as const)('propone un ordine per lo stato %s e formatta la soglia', (stockStatus) => {
    expect(stockRowState(stock('Olio', { unit: 'l', currentQuantity: 1, minThreshold: 2.5, stockStatus }))).toEqual({
      state: 'to_do', label: 'Da fare', reason: 'sotto soglia 2,5 l', action: 'order',
    });
  });

  it('apre la scheda con un saldo regolare', () => {
    expect(stockRowState(stock('Farina'))).toEqual({
      state: 'recorded', label: 'Registrato', reason: 'sopra soglia', action: 'open',
    });
  });

  it('mantiene prioritaria un’eccezione disattivata', () => {
    const inactive = stock('Farina', { isActive: false, currentQuantity: -1 });
    expect(sortStockRows([stock('Burro'), inactive]).map(({ stock, status }) => [stock.ingredientName, status.state]))
      .toEqual([['Farina', 'to_verify'], ['Burro', 'recorded']]);
  });

  it('mette un disattivato con giacenza regolare in fondo', () => {
    const inactive = stock('Burro', { isActive: false });
    expect(sortStockRows([inactive, stock('Farina')]).map(({ stock }) => stock.ingredientName)).toEqual(['Farina', 'Burro']);
  });

  it('ordina per stato, urgenza e nome senza cambiare l’input', () => {
    const original = [
      stock('Disattivato', { isActive: false }),
      stock('Zucchero'),
      stock('Olio', { stockStatus: 'low', currentQuantity: 5 }),
      stock('Farina', { stockStatus: 'critical', currentQuantity: 1, isActive: false }),
      stock('Avena'),
      stock('Cacao', { stockStatus: 'out_of_stock', currentQuantity: 0 }),
      stock('Burro', { currentQuantity: -1 }),
    ];
    const input = Object.freeze(original);
    expect(sortStockRows(input).map(({ stock }) => stock.ingredientName))
      .toEqual(['Burro', 'Cacao', 'Farina', 'Olio', 'Avena', 'Zucchero', 'Disattivato']);
    expect(input[0].ingredientName).toBe('Disattivato');
  });
});

describe('stato operativo delle scorte · soglia per intero', () => {
  it('una soglia di 0,0004 kg si legge intera, non «soglia 0 kg»', () => {
    expect(stockRowState(stock('Vaniglia', { currentQuantity: 0, minThreshold: 0.0004, stockStatus: 'out_of_stock' })).reason)
      .toBe('esaurito (soglia 0,0004 kg)');
  });
});
