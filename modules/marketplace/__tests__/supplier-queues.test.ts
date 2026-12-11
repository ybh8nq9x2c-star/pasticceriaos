import { describe, it, expect } from 'vitest';
import { SUPPLIER_QUEUES, OPEN_ORDER_STATUSES, supplierNextStep, canTransition, type MarketplaceOrderStatus } from '../types';

describe('code del fornitore', () => {
  it('ogni stato aperto sta in una sola coda; bozza, consegnato e annullato in nessuna', () => {
    expect(new Set(OPEN_ORDER_STATUSES).size).toBe(OPEN_ORDER_STATUSES.length);
    for (const s of ['draft', 'delivered', 'cancelled'] as MarketplaceOrderStatus[]) expect(supplierNextStep(s)).toBeNull();
  });
  it('il comando di ogni coda è una transizione permessa al fornitore', () => {
    for (const q of SUPPLIER_QUEUES) expect(canTransition(q.status, q.next, 'supplier')).toBe(true);
  });
  it('etichette coerenti col gesto', () => {
    expect(supplierNextStep('submitted')).toMatchObject({ queue: { label: 'Da accettare' }, action: 'Accetta ordine' });
    expect(supplierNextStep('accepted')).toMatchObject({ queue: { label: 'Da preparare' }, action: 'Metti in preparazione' });
    expect(supplierNextStep('in_preparation')).toMatchObject({ queue: { label: 'Da spedire' }, action: 'Segna come spedito' });
    expect(supplierNextStep('shipped')).toMatchObject({ queue: { label: 'Da consegnare' }, action: 'Segna come consegnato' });
  });
});
