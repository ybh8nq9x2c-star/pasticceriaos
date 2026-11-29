import { describe, expect, it } from 'vitest';
import { includeDeviceDrafts, todayFocus } from '../today-focus';
import { sourceStampText } from '../source-status';

const read = { label: 'registro', ok: true, at: '2026-11-29T09:42:00.000Z' };
const reads = { orders: read, lots: read, counter: read, receipts: read, drafts: read };
const base = { reads, userId: 'me', today: '2026-11-29', closingTime: true, canWrite: true };
const order = { orderId: 'po', supplierName: 'Rossi', status: 'confirmed', expectedDate: base.today,
  orderDate: base.today, sentAt: null, lineItemsCount: 1, totalAmount: 0, dispatchOutcome: 'delivered' };
const lot = { batchId: 'lot', ingredientProductId: 'ing', ingredientName: 'burro', lotNumber: null,
  expiryDate: base.today, quantityRemaining: 3, unit: 'kg' as const, daysToExpiry: 0,
  supplierName: null, suggestedRecipes: [] };

describe('Come va: priorità e onestà delle letture', () => {
  it('ordina i problemi per urgenza e accorpa lotti omogenei', () => {
    const focus = todayFocus({ ...base, orders: [order], lots: [{ ...lot, batchId: 'secondo', daysToExpiry: 2 }, lot],
      counter: [{ remainingTheoretical: 7 }] });
    expect(focus.urgent?.kind).toBe('expiry');
    expect(focus.urgent?.text).toContain('2 lotti');
    expect(focus.others.map((item) => item.kind)).toEqual(['delivery', 'leftovers']);
  });

  it('presenta un ordine con ricevimento già aperto una volta sola', () => {
    const focus = todayFocus({ ...base, orders: [order], receipts: [{ purchaseOrderId: 'po', linesCount: 1, sourceDocumentId: null }] });
    expect(focus.urgent?.kind).toBe('resume');
    expect(focus.others).toHaveLength(0);
  });

  it('dichiara il controllo solo a fonti complete, con orario di Roma', () => {
    const focus = todayFocus(base);
    expect(focus.allClear).toBe(true);
    expect(sourceStampText(focus.source)).toBe('Dati letti alle 10:42');
  });

  it('mantiene un problema noto ma non inferisce fatti dalla lettura fallita', () => {
    const missing = { ...reads, orders: { ...read, label: 'ordini fornitore', ok: false } };
    const partial = todayFocus({ ...base, reads: missing, orders: [order], lots: [lot] });
    expect(partial.source.state).toBe('partial');
    expect(partial.urgent?.kind).toBe('expiry');
    expect(partial.others).toHaveLength(0);
    const unknown = todayFocus({ ...base, reads: missing, orders: [order] });
    expect(unknown.urgent).toBeUndefined();
    expect(unknown.allClear).toBe(false);
    expect(sourceStampText(unknown.source)).toContain('Fonte non disponibile: ordini fornitore');
  });

  it('distingue un invio manuale da un ordine atteso e le bozze altrui', () => {
    const focus = todayFocus({ ...base, orders: [{ ...order, status: 'sent', dispatchOutcome: 'manual' }], drafts: [{ ownerId: 'other' }] });
    expect(focus.urgent?.kind).toBe('dispatch');
    expect(focus.urgent?.text).toContain('Da inviare a mano');
    expect(focus.others).toHaveLength(0);
  });
  it('accorpa le bozze del dispositivo e segnala se il browser non le può leggere', () => {
    const focus = todayFocus({ ...base, drafts: [{ ownerId: 'me' }] });
    const combined = includeDeviceDrafts(focus, 1, read.at);
    expect(combined.urgent?.text).toBe('Ci sono 2 bozze da riprendere.');
    expect(combined.others).toHaveLength(0);
    const unknown = includeDeviceDrafts(todayFocus(base), null, read.at);
    expect(unknown.allClear).toBe(false);
    expect(sourceStampText(unknown.source)).toContain('bozze del dispositivo');
  });

});
