import { describe, expect, it } from 'vitest';
import { orderBatchRemainder, orderRemainder } from '../detail-quantities';
import type { OrderLineItem } from '../types';
import type { IngredientBatch } from '@/modules/inventory/types';

const line = (id: string, quantity: number, quantityReceived: number, unitSnapshot: OrderLineItem['unitSnapshot'] = 'kg'): OrderLineItem => ({
  id, orderId: 'order', ingredientProductId: 'ingredient', ingredientName: 'Farina',
  quantity, quantityReceived, unitSnapshot, unitPriceSnapshot: null, lineTotal: null,
});

const batch = (quantityReceived: number, unit: IngredientBatch['unit'] = 'kg'): IngredientBatch => ({
  id: 'lot', ingredientProductId: 'ingredient', ingredientName: 'Farina', purchaseOrderId: 'order', lotNumber: 'FEFO',
  expiryDate: '2030-12-01', quantityRemaining: 0, quantityReceived, unit, receivedAt: '2030-11-01', notes: null,
});

describe('riepilogo del residuo', () => {
  it('somma solo le quantità espresse nella stessa unità ed esclude le righe coperte', () => {
    const result = orderRemainder([line('a', 5, 2), line('b', 3, 1), line('c', 7, 0, 'pz'), line('d', 1, 2)]);
    expect(result.openLines.map(({ line }) => line.id)).toEqual(['a', 'b', 'c']);
    expect([...result.amounts]).toEqual([['kg', 5], ['pz', 7]]);
  });
});

describe('lotti da registrare', () => {
  it('usa solo il ricevuto su un ordine parziale', () => {
    expect(orderBatchRemainder([line('a', 5, 2), line('b', 3, 0)], [batch(1)], 'partial'))
      .toMatchObject({ receivedLineCount: 1, pending: [{ line: { id: 'a' }, missing: 1 }] });
  });
  it('considera la quantità ordinata sui ricevuti storici privi di conteggio per riga', () => {
    expect(orderBatchRemainder([line('a', 5, 0)], [], 'received').pending[0].missing).toBe(5);
  });
  it('ripartisce un lotto tra righe senza contarlo due volte', () => {
    const result = orderBatchRemainder([line('a', 2, 2), line('b', 2, 2)], [batch(3)], 'received');
    expect(result.pending.map(({ line, missing }) => [line.id, missing])).toEqual([['b', 1]]);
  });
  it('converte il lotto dall’unità del magazzino e usa la quantità originale anche se già consumata', () => {
    const result = orderBatchRemainder([line('a', 500, 500, 'g'), line('b', 1, 1)], [batch(1)], 'received');
    expect(result.pending.map(({ line, missing }) => [line.id, missing])).toEqual([['b', 0.5]]);
  });
  it('ignora lotti di un’altra grandezza', () => {
    expect(orderBatchRemainder([line('a', 2, 2)], [batch(20, 'l')], 'received').pending[0].missing).toBe(2);
  });
});
