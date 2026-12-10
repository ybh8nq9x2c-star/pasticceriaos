// Vendita rapida del Banco: ordine dei controlli sul server prima della scrittura.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CustomerOrder } from '@/modules/customers/types';
import type { FinishedGoodTheoretical } from '@/modules/reporting/types';

const BRIOCHE = '11111111-1111-4111-8111-111111111111';
const state = { role: 'owner', existing: null as string | null, goods: [] as FinishedGoodTheoretical[] | Error, orders: [] as CustomerOrder[] | Error };
const ingestSale = vi.fn();

vi.mock('@/modules/identity/service', () => ({ requireSession: async () => ({ organizationId: 'org', userId: 'u', role: state.role }) }));
vi.mock('@/modules/reporting/service', () => ({
  getTodayFinishedGoodsTheoreticalSummary: async () => { if (state.goods instanceof Error) throw state.goods; return state.goods; },
}));
vi.mock('@/modules/customers/service', () => ({
  getPickupSummary: async () => { if (state.orders instanceof Error) throw state.orders; return { summary: null, orders: state.orders }; },
}));
vi.mock('../repository', () => ({ findSaleIdByExternal: async () => state.existing }));
vi.mock('../service', () => ({ ingestSale: (...a: unknown[]) => ingestSale(...a) }));

import { recordCounterSale } from '../counter-service';

const goods = (remaining: number): FinishedGoodTheoretical[] => [{
  sellableProductId: BRIOCHE, productName: 'Brioche', producedQty: remaining, soldQty: 0, wastedQty: 0, openingQty: 0, remainingTheoretical: remaining,
}];
const booking = (id: string, quantity: number, status: CustomerOrder['status'] = 'confirmed'): CustomerOrder => ({
  id, customerName: `Cliente ${id}`, customerPhone: null, customerEmail: null, pickupDate: '2026-12-10', pickupTime: '09:00:00', notes: null,
  status, totalAmount: null, depositPaid: null, createdAt: '2026-12-09T10:00:00Z',
  items: [{ id: `${id}-1`, recipeId: BRIOCHE, recipeName: 'Brioche', description: 'Brioche', quantity, unitPrice: null, notes: null }],
});
const sale = (quantity: number, confirmed?: string) => ({ externalSaleId: 'banco-k1', confirmed, lines: [{ recipeId: BRIOCHE, name: 'Brioche', quantity }] });

describe('recordCounterSale', () => {
  beforeEach(() => {
    Object.assign(state, { role: 'owner', existing: null, goods: goods(20), orders: [booking('a', 12)] });
    ingestSale.mockReset();
    ingestSale.mockResolvedValue({ saleId: 's1', status: 'processed', linesTotal: 1, linesDeducted: 1, linesNeedingAttention: 0, movementsCreated: 1 });
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  it('entro i pezzi liberi: scrive subito, nota semplice', async () => {
    const res = await recordCounterSale(sale(8));
    expect(res).toMatchObject({ kind: 'recorded', replayed: false, overridden: false });
    expect(ingestSale.mock.calls[0][1]).toMatchObject({ externalSaleId: 'banco-k1', notes: 'Vendita al banco', lines: [{ recipeId: BRIOCHE, quantity: 8 }] });
  });

  it('oltre i liberi: nessuna scrittura, torna l\'avviso', async () => {
    const res = await recordCounterSale(sale(9));
    expect(res.kind).toBe('confirm');
    expect(ingestSale).not.toHaveBeenCalled();
  });

  it('«Vendi comunque» con l\'impronta vista: scrive, e la nota dice che cosa si vedeva', async () => {
    const first = await recordCounterSale(sale(9));
    if (first.kind !== 'confirm') throw new Error('atteso avviso');
    const res = await recordCounterSale(sale(9, first.check.fingerprint));
    expect(res).toMatchObject({ kind: 'recorded', overridden: true });
    expect(ingestSale).toHaveBeenCalledTimes(1);
    expect(ingestSale.mock.calls[0][1].notes).toBe('Vendita al banco. Vendi comunque: Brioche 1 oltre i liberi (a banco 20, per i ritiri 12, mancanti dopo 1).');
  });

  it('una seconda cassa vende mentre si decide: la conferma di prima non vale, avviso con i numeri nuovi', async () => {
    const first = await recordCounterSale(sale(9));
    if (first.kind !== 'confirm') throw new Error('atteso avviso');
    state.goods = goods(15);
    const res = await recordCounterSale(sale(9, first.check.fingerprint));
    expect(res).toMatchObject({ kind: 'confirm', changed: true });
    if (res.kind === 'confirm') expect(res.check.lines[0]).toMatchObject({ onHand: 15, free: 3, over: 6 });
    expect(ingestSale).not.toHaveBeenCalled();
  });

  it('pagina vecchia: 8 erano liberi all\'apertura, ora 3 → il server avvisa anche senza avviso sul telefono', async () => {
    state.goods = goods(15);
    expect((await recordCounterSale(sale(8))).kind).toBe('confirm');
  });

  it('chiave già registrata (secondo tocco, ritentativo): stessa vendita, nessun avviso, nessuna scrittura', async () => {
    state.existing = 's1';
    state.goods = goods(0);
    expect(await recordCounterSale(sale(9))).toEqual({ kind: 'recorded', saleId: 's1', replayed: true, overridden: false, summary: null });
    expect(ingestSale).not.toHaveBeenCalled();
  });

  it('ritiri non leggibili: si chiede conferma dicendo che il dato manca', async () => {
    state.orders = new Error('giù');
    const res = await recordCounterSale(sale(1));
    expect(res).toMatchObject({ kind: 'confirm', check: { pickupsKnown: false } });
  });

  it('ritiro consegnato e prenotazione annullata non chiedono pezzi', async () => {
    state.orders = [booking('a', 6, 'delivered'), booking('b', 6, 'cancelled')];
    expect((await recordCounterSale(sale(20))).kind).toBe('recorded');
  });

  it('sola lettura: rifiutato prima di ogni lettura', async () => {
    state.role = 'viewer';
    await expect(recordCounterSale(sale(1))).rejects.toThrow('Non hai i permessi');
  });
});
