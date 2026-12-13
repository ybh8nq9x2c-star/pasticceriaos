import { describe, expect, it } from 'vitest';
import { canReceiveOrderInFull } from '../review';

const item = { id: 'riga-1', ingredientProductId: 'burro', quantity: 10, quantityReceived: 0, unitSnapshot: 'kg' as const };
const line = {
  orderLineItemId: item.id, productId: item.ingredientProductId, unit: item.unitSnapshot,
  qtyExpected: 10, qtyPosted: 0, qtyReceived: 0, lineStatus: 'matched' as const,
  lotNumber: null, expiryDate: null, discrepancyReason: null, documentKey: null, openReason: null,
};

describe('Ricevuto tutto', () => {
  it('accetta la riga intatta e il parziale già contabilizzato con il residuo corretto', () => {
    expect(canReceiveOrderInFull([line], [item])).toBe(true);
    const partial = { ...line, qtyReceived: 4, qtyPosted: 4 };
    expect(canReceiveOrderInFull([partial], [{ ...item, quantityReceived: 4 }])).toBe(true);
    expect(canReceiveOrderInFull([partial], [{ ...item, quantityReceived: 6 }])).toBe(false);
  });

  it('non sostituisce una quantità scritta in bozza o una variazione successiva al parziale', () => {
    expect(canReceiveOrderInFull([{ ...line, qtyReceived: 4 }], [item])).toBe(false);
    expect(canReceiveOrderInFull([{ ...line, qtyReceived: 7, qtyPosted: 4 }], [{ ...item, quantityReceived: 4 }])).toBe(false);
  });

  it('richiede la verifica di lotti, documenti o discrepanze', () => {
    for (const edit of [{ lotNumber: 'A' }, { expiryDate: '2027-01-02' }, { documentKey: 'DDT-10' },
      { discrepancyReason: 'Sacco rotto' }, { openReason: 'Da verificare' }]) {
      expect(canReceiveOrderInFull([{ ...line, ...edit }], [item])).toBe(false);
    }
  });

  it('ferma righe mancanti, doppie, fuori ordine o assegnate a un altro prodotto', () => {
    expect(canReceiveOrderInFull([], [item])).toBe(false);
    expect(canReceiveOrderInFull([line, line], [item])).toBe(false);
    expect(canReceiveOrderInFull([line, { ...line, offOrder: true, orderLineItemId: null }], [item])).toBe(false);
    expect(canReceiveOrderInFull([{ ...line, productId: 'latte' }], [item])).toBe(false);
  });
});
