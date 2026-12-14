import { describe, expect, it } from 'vitest';
import { previewKey, previewRows, replenishment, type SupplyLine } from '../replenishment';
import type { InventoryStockFull } from '@/modules/reporting/types';

const today = '2026-12-14';
const tomorrow = '2026-12-15';
const stock: InventoryStockFull = {
  ingredientProductId: 'flour', ingredientName: 'Farina', supplierName: 'Molino', supplierId: 's',
  unit: 'kg', currentQuantity: 4, minThreshold: 10, stockStatus: 'low', isActive: true, unitPrice: 1, stockValue: 4,
};
const line: SupplyLine = {
  ingredientProductId: 'flour', orderId: 'a', supplierName: 'Altro molino', expectedDate: tomorrow,
  orderStatus: 'confirmed', dispatchOutcome: null, quantityOrdered: 12, quantityReceived: 0, unit: 'kg',
};

describe('Riordino da Magazzino', () => {
  it('limita la copertura al giorno scelto senza toccare la giacenza', () => {
    expect(replenishment(stock, [line], today, today)).toMatchObject({ due: 0, later: 12, quantity: 16 });
    expect(replenishment(stock, [line], today, tomorrow)).toMatchObject({ due: 12, later: 0, quantity: 4 });
    expect(stock.currentQuantity).toBe(4);
  });
  it('sottrae solo il residuo, converte g in kg e arrotonda per eccesso', () => {
    expect(replenishment(stock, [{ ...line, orderStatus: 'partial', quantityOrdered: 13000, quantityReceived: 1000.1, unit: 'g' }], today, tomorrow).quantity).toBe(4.001);
  });
  it('esclude saldi negativi, articoli disattivati, zero senza soglia e righe senza fornitore', () => {
    for (const change of [{currentQuantity: -1}, {isActive: false}, {currentQuantity: 0, minThreshold: 0}, {supplierId: null}]) {
      expect(previewKey(previewRows([{...stock, ...change}], [], today, tomorrow))).toBe('[]');
    }
  });
  it('blocca la proposta se ci sono ordini dubbi o bozze, anche insieme ad arrivi validi', () => {
    for (const change of [{orderStatus: 'draft'}, {orderStatus: 'sent', dispatchOutcome: 'failed'}, {expectedDate: null}, {expectedDate: '2026-12-13'}, {unit: 'l' as const}]) {
      const plan = replenishment(stock, [line, {...line, ...change, orderId: 'b'}], today, tomorrow);
      expect(plan.reviewId).toBe('b');
      expect(plan.quantity).toBe(0);
    }
  });
  it('non ripropone righe coperte o in bozza dopo un esito parziale', () => {
    const sugar = {...stock, ingredientProductId: 'sugar', supplierId: 's2'};
    for (const previous of [{...line, quantityOrdered: 16}, {...line, orderStatus: 'draft'}]) {
      expect(previewKey(previewRows([stock, sugar], [previous], today, tomorrow)))
        .toEqual(previewKey(previewRows([sugar], [], today, tomorrow)));
    }
  });
  it('distingue modifiche alla giacenza, al prezzo, al fornitore e agli arrivi', () => {
    const key = previewKey(previewRows([stock], [line], today, today));
    for (const change of [{currentQuantity: 5}, {supplierId: 'other'}, {unitPrice: 5}]) {
      expect(previewKey(previewRows([{...stock, ...change}], [line], today, today))).not.toBe(key);
    }
    expect(previewKey(previewRows([stock], [line], today, tomorrow))).not.toBe(key);
  });
});
