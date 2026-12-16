import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPlanPickups } from '../service';
import { counterAvailability } from '@/modules/sales/counter-availability';
import { applyBookingsToPlan } from '@/lib/passage-receipt';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({}));
vi.mock('@/modules/identity/service', () => ({}));
vi.mock('@/modules/ordering/service', () => ({}));
vi.mock('@/modules/customers/service', () => ({ getPickupSummary: async () => ({ orders }) }));
vi.mock('@/modules/sales/counter-service', () => ({ readCounterAvailability: (...args: unknown[]) => read(...args) }));

const read = vi.fn();
const orders = (['ready', 'delivered', 'cancelled'] as const).map(status => ({
  id: status, customerName: 'Ada', pickupTime: null, status,
  items: [{ id: 'item', recipeId: 'crostate', recipeName: 'Crostata', description: 'Crostata', quantity: 3 }],
}));
const recipes = [{ id: 'crostate', name: 'Crostata', basePortions: 8, piecesPerBatch: 1 }];
const today = '2026-12-15';

describe('Nuovo piano e riserve del giorno', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-14T23:10:00Z'));
    read.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it('alla mezzanotte di Roma conta i ritiri aperti e considera le consegne non ancora scaricate', async () => {
    read.mockResolvedValue(counterAvailability({ orders, stock: [
      { recipeId: 'crostate', name: 'Crostata', onHand: 5, soldToday: 0, quickSoldToday: 0 },
    ] }));
    const data = await getPlanPickups(today);
    expect(read).toHaveBeenCalledWith(today, orders);
    expect(data.orders.map(o => o.id)).toEqual(['ready']);
    expect(data.reservations).toMatchObject([{ reserved: 3, reservedNow: 2, missing: 1, uncertain: true }]);
    expect(applyBookingsToPlan(data.orders, recipes, [], () => 1, data.reservations!).rows).toMatchObject([{ batchCount: '1' }]);
  });

  it('il banco non letto resta distinto dal banco vuoto e lascia visibili le prenotazioni', async () => {
    read.mockResolvedValue(counterAvailability({ orders, stock: null }));
    const data = await getPlanPickups(today);
    expect(data.reservations).toBeNull();
    expect(data.orders).toHaveLength(1);
  });

  it('le prenotazioni di domani richiedono le dosi intere senza usare i prodotti di oggi', async () => {
    const data = await getPlanPickups('2026-12-16');
    expect(read).not.toHaveBeenCalled();
    expect(data.reservations).toEqual([]);
    expect(applyBookingsToPlan(data.orders, recipes, [], () => 1, data.reservations!).rows).toMatchObject([{ batchCount: '3' }]);
  });
});
