import { describe, it, expect } from 'vitest';
import { summarizePickups, nextWeekday, addDays, longDateLabel } from '../pickup-summary';
import type { CustomerOrder } from '../types';

const order = (o: Partial<CustomerOrder> & { items?: CustomerOrder['items'] }): CustomerOrder => ({
  id: 'o1', customerName: 'Rossi', customerPhone: null, customerEmail: null,
  pickupDate: '2026-11-29', pickupTime: null, notes: null, status: 'confirmed',
  totalAmount: null, depositPaid: null, createdAt: '2026-11-20T10:00:00Z', items: [], ...o,
});
const item = (recipeId: string | null, quantity: number, name = 'Torta') => ({
  id: `${recipeId}-${quantity}`, recipeId, recipeName: recipeId ? name : null, description: name,
  quantity, unitPrice: null, notes: null,
});

describe('summarizePickups', () => {
  const date = '2026-11-29';

  it('somma per prodotto e divide per stato', () => {
    const s = summarizePickups([
      order({ id: 'a', status: 'pending', items: [item('r1', 2, 'Sacher')] }),
      order({ id: 'b', status: 'ready', items: [item('r1', 1, 'Sacher'), item('r2', 1, 'Millefoglie')] }),
      order({ id: 'c', status: 'delivered', items: [item('r1', 1, 'Sacher')] }),
    ], date);
    const sacher = s.products.find((p) => p.recipeId === 'r1')!;
    expect(sacher.total).toBe(4);
    expect(sacher.toDeliver).toBe(3);
    expect(sacher.byStatus).toEqual({ pending: 2, ready: 1, delivered: 1 });
    expect(s.orderCount).toBe(3);
    expect(s.ordersByStatus).toEqual({ pending: 1, ready: 1, delivered: 1 });
    expect(s.totalPieces).toBe(5);
    expect(s.piecesToDeliver).toBe(4);
    expect(s.products[0].recipeId).toBe('r1'); // più pezzi prima
  });

  it('annullate fuori dai totali ma contate', () => {
    const s = summarizePickups([order({ status: 'cancelled', items: [item('r1', 3)] })], date);
    expect(s.totalPieces).toBe(0);
    expect(s.orderCount).toBe(0);
    expect(s.cancelledOrders).toBe(1);
  });

  it('solo il giorno scelto', () => {
    const s = summarizePickups([order({ pickupDate: '2026-11-28', items: [item('r1', 3)] })], date);
    expect(s.products).toEqual([]);
  });

  it('voce libera senza ricetta: raggruppata per descrizione e marcata', () => {
    const s = summarizePickups([
      order({ id: 'a', items: [item(null, 1, 'Torta  di compleanno')] }),
      order({ id: 'b', items: [item(null, 2, 'torta  di compleanno ')] }),
    ], date);
    expect(s.products).toHaveLength(1);
    expect(s.products[0].freeText).toBe(true);
    expect(s.products[0].total).toBe(3);
  });
});

describe('date esplicite', () => {
  it('prossimo sabato, oggi incluso', () => {
    expect(nextWeekday('2026-11-26', 6)).toBe('2026-11-28'); // giovedì → sabato
    expect(nextWeekday('2026-11-28', 6)).toBe('2026-11-28');
    expect(nextWeekday('2026-11-29', 6)).toBe('2026-12-05');
  });
  it('addDays attraversa il mese', () => {
    expect(addDays('2026-11-30', 1)).toBe('2026-12-01');
  });
  it('etichetta lunga in italiano', () => {
    expect(longDateLabel('2026-11-28')).toBe('sabato 28 novembre');
  });
});
