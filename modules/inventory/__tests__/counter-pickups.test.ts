import { beforeEach, describe, expect, it, vi } from 'vitest';
import { summarizePickups } from '@/modules/customers/pickup-summary';
import type { CustomerOrder } from '@/modules/customers/types';
import { romeToday } from '../answer';
import { closeCounterFromForm, getCounterClosePickups } from '../service';

const state = vi.hoisted(() => ({ role: 'owner', load: vi.fn(), post: vi.fn() }));
vi.mock('@/modules/identity/service', () => ({
  requireSession: async () => ({ organizationId: 'org', userId: 'u', role: state.role }),
}));
vi.mock('@/modules/customers/service', () => ({ getPickupSummary: state.load }));
vi.mock('@/modules/ordering/service', () => ({}));
vi.mock('@/lib/supabase/server', () => ({}));
vi.mock('../repository', () => ({ closeCounterBatch: state.post }));

const day = romeToday();
const line = {
  key: '11111111-1111-4111-8111-111111111111', recipeId: '22222222-2222-4222-8222-222222222222',
  counted: 5, waste: 4, expectedBalance: 5,
};
const order = (id: string, status: CustomerOrder['status'], quantity: number, linked = true): CustomerOrder => ({
  id, status, customerName: 'Cliente', customerPhone: null, customerEmail: null, pickupDate: day, pickupTime: '17:00',
  notes: null, createdAt: day, totalAmount: null, depositPaid: null,
  items: [{ id, recipeId: linked ? line.recipeId : null, recipeName: linked ? 'Brioche' : null,
    description: 'Brioche', quantity, unitPrice: null, notes: null }],
});

function bookings(...orders: CustomerOrder[]) {
  state.load.mockResolvedValue({ orders, summary: summarizePickups(orders, day) });
}

describe('Chiusura del banco con ritiri aperti', () => {
  beforeEach(() => {
    state.role = 'owner';
    state.post.mockReset().mockResolvedValue([{ ...line, status: 'recorded' }]);
    state.load.mockReset();
    bookings(order('a', 'ready', 3), order('b', 'delivered', 4), order('c', 'cancelled', 2));
  });

  it('mostra i pezzi ancora da consegnare e chiede conferma anche per uno scarto parziale', async () => {
    expect((await getCounterClosePickups(day)).reserved[line.recipeId]).toMatchObject({ needed: 3, ready: 3 });
    const first = await closeCounterFromForm({ day, lines: [line] });
    expect(first).toMatchObject({ status: 'confirm', conflicts: { short: [{ needed: 3, kept: 1, missing: 2 }] } });
    expect(state.post).not.toHaveBeenCalled();
    if (first.status !== 'confirm') throw new Error('Avviso mancante');
    const result = await closeCounterFromForm({ day, lines: [line], confirmed: first.fingerprint });
    expect(state.load).toHaveBeenCalledTimes(3);
    expect(result.status).toBe('done');
    expect(state.post).toHaveBeenCalledWith([line]);
  });

  it('rilegge i ritiri e invalida la conferma se cambia la prenotazione o il conteggio', async () => {
    const first = await closeCounterFromForm({ day, lines: [line] });
    if (first.status !== 'confirm') throw new Error('Avviso mancante');
    bookings(order('nuovo', 'ready', 3));
    const second = await closeCounterFromForm({ day, lines: [line], confirmed: first.fingerprint });
    expect(second).toMatchObject({ status: 'confirm', changed: true });
    if (second.status !== 'confirm') throw new Error('Avviso mancante');
    const third = await closeCounterFromForm({ day, lines: [{ ...line, waste: 5 }], confirmed: second.fingerprint });
    expect(third).toMatchObject({ status: 'confirm', changed: true, conflicts: { short: [{ missing: 3 }] } });
    expect(state.post).not.toHaveBeenCalled();
  });

  it('conservare i pezzi necessari basta, anche se ci sono prenotazioni annullate o consegnate', async () => {
    const result = await closeCounterFromForm({ day, lines: [{ ...line, waste: 2 }] });
    expect(result.status).toBe('done');
    expect(state.post).toHaveBeenCalledTimes(1);
  });

  it('un nuovo ritiro dopo l’apertura richiede conferma, il tentativo conserva la chiave originale', async () => {
    bookings();
    expect((await getCounterClosePickups(day)).reserved).toEqual({});
    bookings(order('a', 'confirmed', 2));
    const first = await closeCounterFromForm({ day, lines: [line] });
    expect(first).toMatchObject({ status: 'confirm', conflicts: { short: [{ needed: 2, missing: 1 }] } });
    expect(state.post).not.toHaveBeenCalled();
    if (first.status !== 'confirm') throw new Error('Avviso mancante');
    state.post.mockResolvedValue([{ ...line, status: 'replayed' }]);
    const retry = await closeCounterFromForm({ day, lines: [line], confirmed: first.fingerprint });
    expect(retry).toMatchObject({ status: 'done', outcomes: [{ key: line.key, status: 'replayed' }] });
    expect(state.post).toHaveBeenCalledWith([line]);
  });

  it('controlla anche una rettifica senza scarto e segnala le voci senza ricetta', async () => {
    bookings(order('a', 'confirmed', 3), order('b', 'pending', 4, false));
    const result = await closeCounterFromForm({ day, lines: [{ ...line, counted: 2, waste: 0 }] });
    expect(result).toMatchObject({ status: 'confirm', conflicts: { short: [{ missing: 1 }], unlinked: [{ needed: 4 }] } });
    expect(state.post).not.toHaveBeenCalled();
  });

  it('manca la lettura, cambia il giorno o il ruolo è di sola lettura, nessuna scrittura', async () => {
    state.load.mockRejectedValueOnce(new Error('offline'));
    await expect(closeCounterFromForm({ day, lines: [line] })).rejects.toThrow('verificare i ritiri');
    await expect(closeCounterFromForm({ day: '2020-01-01', lines: [line] })).rejects.toThrow('cambiato il giorno');
    state.role = 'viewer';
    await expect(closeCounterFromForm({ day, lines: [line] })).rejects.toThrow('permessi');
    expect(state.load).toHaveBeenCalledTimes(1);
    expect(state.post).not.toHaveBeenCalled();
  });
});
