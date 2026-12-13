import { expect, it } from 'vitest';
import { repeatRows } from '../repeat';

const ingredient = { id: 'flour', unit: 'kg', unitPrice: 2.5, supplierId: 'mill', isActive: true } as const;
const order: Parameters<typeof repeatRows>[0] = {
  status: 'partial', marketplaceOrderId: null, dispatchOutcome: 'delivered', supplierId: 'mill',
  lineItems: [{ id: '1', orderId: 'o', ingredientProductId: 'flour', ingredientName: 'Farina',
    quantity: 10, quantityReceived: 7, unitSnapshot: 'kg', unitPriceSnapshot: 2, lineTotal: 20 }],
};

it('ripete la quantità ordinata al prezzo attuale, anche dopo una ricezione parziale', () => {
  expect(repeatRows(order, [ingredient])).toEqual([{
    ingredientProductId: 'flour', quantity: '10', unitSnapshot: 'kg', unitPriceSnapshot: '2.5',
  }]);
  expect(repeatRows(order, [{ ...ingredient, unitPrice: null }])?.[0].unitPriceSnapshot).toBe('');
});
it('blocca il riordino per ingredienti non disponibili o non compatibili', () => {
  expect(repeatRows(order, [])).toBeNull();
  for (const change of [{ isActive: false }, { unit: 'g' as const }, { supplierId: 'other' }]) {
    expect(repeatRows(order, [{ ...ingredient, ...change }])).toBeNull();
  }
});
it('esclude ordini annullati, bozze, invii incerti e marketplace', () => {
  const excluded: Partial<typeof order>[] = [{ status: 'draft' }, { status: 'cancelled' },
    { dispatchOutcome: 'failed' }, { dispatchOutcome: 'pending' }, { marketplaceOrderId: 'm' }];
  for (const change of excluded) expect(repeatRows({ ...order, ...change }, [ingredient])).toBeNull();
});
