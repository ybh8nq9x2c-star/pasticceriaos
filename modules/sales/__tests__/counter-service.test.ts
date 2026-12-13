// Vendita rapida del Banco: ordine dei controlli sul server prima della scrittura.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CustomerOrder } from '@/modules/customers/types';
import type { FinishedGoodTheoretical } from '@/modules/reporting/types';

const BRIOCHE = '11111111-1111-4111-8111-111111111111';
const state = {
  role: 'owner', existing: null as string | null, goods: [] as FinishedGoodTheoretical[] | Error, orders: [] as CustomerOrder[] | Error,
  quick: {} as Record<string, number> | Error,
  /** Con quale giornata (o istante) è stata chiesta ogni lettura. */
  asked: { goods: [] as string[], pickups: [] as string[], quickSince: [] as string[] },
};
const ingestSale = vi.fn();

vi.mock('@/modules/identity/service', () => ({
  requireSession: async () => ({ organizationId: 'org', userId: 'u', role: state.role }),
  requireOrgId: async () => 'org',
}));
vi.mock('@/modules/reporting/service', () => ({
  getFinishedGoodsTheoretical: async (day: string) => { state.asked.goods.push(day); if (state.goods instanceof Error) throw state.goods; return state.goods; },
}));
vi.mock('@/modules/customers/service', () => ({
  getPickupSummary: async (day: string) => { state.asked.pickups.push(day); if (state.orders instanceof Error) throw state.orders; return { summary: null, orders: state.orders }; },
}));
vi.mock('../repository', () => ({
  readCounterPrices: async () => [{ id: BRIOCHE, sell_price_per_portion: 1.5, base_portions: 20, yield_quantity: 20, yield_unit: 'pz' }],
  findSaleIdByExternal: async () => state.existing,
  listQuickSalePiecesSince: async (_org: string, since: string) => { state.asked.quickSince.push(since); if (state.quick instanceof Error) throw state.quick; return { passage: state.quick, linked: {} }; },
}));
vi.mock('../service', () => ({ ingestSale: (...a: unknown[]) => ingestSale(...a) }));

import { todayISODate } from '@/lib/utils';
import { counterDay, recordCounterSale } from '../counter-service';

const goods = (remaining: number, soldQty = 0): FinishedGoodTheoretical[] => [{
  sellableProductId: BRIOCHE, productName: 'Brioche', producedQty: remaining + soldQty, soldQty, wastedQty: 0, openingQty: 0, remainingTheoretical: remaining,
}];
const booking = (id: string, quantity: number, status: CustomerOrder['status'] = 'confirmed', pickupTime = '09:00:00'): CustomerOrder => ({
  id, customerName: `Cliente ${id}`, customerPhone: null, customerEmail: null, pickupDate: '2026-12-10', pickupTime, notes: null,
  status, totalAmount: null, depositPaid: null, createdAt: '2026-12-09T10:00:00Z',
  items: [{ id: `${id}-1`, recipeId: BRIOCHE, recipeName: 'Brioche', description: 'Brioche', quantity, unitPrice: null, notes: null }],
});
const sale = (quantity: number, confirmed?: string, day?: string) => ({ externalSaleId: 'banco-k1', confirmed, day, lines: [{ recipeId: BRIOCHE, name: 'Brioche', quantity }] });

describe('recordCounterSale', () => {
  beforeEach(() => {
    Object.assign(state, { role: 'owner', existing: null, goods: goods(20), orders: [booking('a', 12)], quick: {}, asked: { goods: [], pickups: [], quickSince: [] } });
    ingestSale.mockReset();
    ingestSale.mockResolvedValue({ saleId: 's1', status: 'processed', linesTotal: 1, linesDeducted: 1, linesNeedingAttention: 0, movementsCreated: 1 });
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  it('entro i pezzi liberi: scrive subito, nota semplice', async () => {
    const res = await recordCounterSale(sale(8));
    expect(res).toMatchObject({ kind: 'recorded', replayed: false, overridden: false });
    expect(ingestSale.mock.calls[0][1]).toMatchObject({ externalSaleId: 'banco-k1', notes: 'Vendita al banco', lines: [{ recipeId: BRIOCHE, quantity: 8, unitPrice: 1.5 }] });
  });

  it('ferma la vendita quando il prezzo mostrato è cambiato', async () => {
    const input = sale(1);
    await expect(recordCounterSale({ ...input, lines: [{ ...input.lines[0], shownPrice: 1 }] }))
      .rejects.toThrow('Il prezzo è cambiato');
    expect(ingestSale).not.toHaveBeenCalled();
  });

  it('applica alla vendita il prezzo digitato anche se è zero', async () => {
    const input = sale(1);
    await recordCounterSale({ ...input, lines: [{ ...input.lines[0], shownPrice: 1.5, enteredPrice: 0 }] });
    expect(ingestSale.mock.calls[0][1].lines[0].unitPrice).toBe(0);
  });

  it('oltre i liberi: nessuna scrittura, torna l\'avviso', async () => {
    const res = await recordCounterSale(sale(9));
    expect(res.kind).toBe('confirm');
    expect(ingestSale).not.toHaveBeenCalled();
  });

  it('«Vendi comunque» con l\'impronta vista: scrive, e la nota dice che cosa si vedeva', async () => {
    const first = await recordCounterSale(sale(9));
    if (first.kind !== 'confirm') throw new Error('atteso avviso');
    const res = await recordCounterSale(sale(9, first.fingerprint));
    expect(res).toMatchObject({ kind: 'recorded', overridden: true });
    expect(ingestSale).toHaveBeenCalledTimes(1);
    expect(ingestSale.mock.calls[0][1].notes).toBe('Vendita al banco. Vendi comunque: Brioche 1 oltre i liberi (a banco 20, per i ritiri 12, mancanti dopo 1).');
  });

  it('una seconda cassa vende mentre si decide: la conferma di prima non vale, avviso con i numeri nuovi', async () => {
    const first = await recordCounterSale(sale(9));
    if (first.kind !== 'confirm') throw new Error('atteso avviso');
    state.goods = goods(15);
    const res = await recordCounterSale(sale(9, first.fingerprint));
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

  it('ritiro consegnato con la sua vendita e prenotazione annullata non chiedono pezzi: tutto il saldo è libero', async () => {
    state.goods = goods(14, 6);
    state.orders = [booking('a', 6, 'delivered'), booking('b', 6, 'cancelled')];
    expect((await recordCounterSale(sale(14))).kind).toBe('recorded');
  });

  it('il caso del rilascio (20 a registro, 6 consegnati senza vendita, 6 prenotati): 9 pezzi NON passano, nessuna scrittura', async () => {
    state.orders = [booking('a', 6, 'delivered', '08:30:00'), booking('b', 6)];
    expect((await recordCounterSale(sale(8))).kind).toBe('recorded');
    ingestSale.mockClear();
    const res = await recordCounterSale(sale(9));
    expect(res).toMatchObject({ kind: 'confirm', changed: false, check: { lines: [{ free: 14, sureFree: 8, over: 1, uncertain: true, missingAfter: 1 }] } });
    expect(ingestSale).not.toHaveBeenCalled();
    if (res.kind !== 'confirm') throw new Error('atteso avviso');
    expect(res.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    await recordCounterSale(sale(9, res.fingerprint));
    expect(ingestSale.mock.calls[0][1].notes).toBe('Vendita al banco. Vendi comunque: Brioche 9 con liberi incerti (a banco 20, per i ritiri 6, consegnati oggi 6, vendite possibili dei ritiri 0, liberi da 8 a 14, mancanti dopo fino a 1).');
  });

  it('caso inverso: la vendita del ritiro è registrata (saldo 14, venduti 6): 8 passano senza avviso, 9 avvisano per i ritiri aperti', async () => {
    state.goods = goods(14, 6);
    state.orders = [booking('a', 6, 'delivered', '08:30:00'), booking('b', 6)];
    expect((await recordCounterSale(sale(8))).kind).toBe('recorded');
    const res = await recordCounterSale(sale(9));
    expect(res).toMatchObject({ kind: 'confirm', check: { lines: [{ free: 8, sureFree: 8, over: 1, uncertain: false }] } });
  });

  it('i 6 venduti erano vendite rapide al passaggio: non valgono per il ritiro consegnato, 3 pezzi chiedono', async () => {
    state.goods = goods(14, 6);
    state.quick = { [BRIOCHE]: 6 };
    state.orders = [booking('a', 6, 'delivered', '08:30:00'), booking('b', 6)];
    expect(await recordCounterSale(sale(3))).toMatchObject({ kind: 'confirm', check: { lines: [{ free: 8, sureFree: 2, over: 1, uncertain: true }] } });
  });

  it('cambia la fascia del ritiro a quantità invariata mentre si decide: «Vendi comunque» di prima non vale, torna l\'avviso col ritiro nuovo', async () => {
    state.orders = [booking('a', 6, 'confirmed', '08:30:00'), booking('b', 6, 'confirmed', '09:00:00')];
    const first = await recordCounterSale(sale(9));
    if (first.kind !== 'confirm') throw new Error('atteso avviso');
    // Stessi 12 pezzi, stessi 8 liberi: il ritiro delle 08:30 passa alle 09:30, quindi il pezzo manca a lui.
    state.orders = [booking('a', 6, 'confirmed', '09:30:00'), booking('b', 6, 'confirmed', '09:00:00')];
    const res = await recordCounterSale(sale(9, first.fingerprint));
    expect(res).toMatchObject({ kind: 'confirm', changed: true, check: { lines: [{ reserved: 12, free: 8, over: 1, shortAfter: [{ time: '09:30', customers: [{ name: 'Cliente a' }] }] }] } });
    expect(ingestSale).not.toHaveBeenCalled();
    if (res.kind !== 'confirm') throw new Error('atteso avviso');
    expect((await recordCounterSale(sale(9, res.fingerprint))).kind).toBe('recorded');
  });

  it('sola lettura: rifiutato prima di ogni lettura', async () => {
    state.role = 'viewer';
    await expect(recordCounterSale(sale(1))).rejects.toThrow('Non hai i permessi');
  });
});

// La giornata del laboratorio è quella di Roma: pagina, registro, ritiri, vendite rapide e controllo usano lo stesso giorno.
describe('giornata del laboratorio (Europe/Rome)', () => {
  const TZ = process.env.TZ;
  beforeEach(() => {
    Object.assign(state, { role: 'owner', existing: null, goods: goods(20), orders: [booking('a', 12)], quick: {}, asked: { goods: [], pickups: [], quickSince: [] } });
    ingestSale.mockReset();
    ingestSale.mockResolvedValue({ saleId: 's1', status: 'processed', linesTotal: 1, linesDeducted: 1, linesNeedingAttention: 0, movementsCreated: 1 });
    vi.spyOn(console, 'info').mockImplementation(() => {});
    process.env.TZ = 'UTC'; // come il server di produzione
    vi.useFakeTimers();
  });
  afterEach(() => { vi.useRealTimers(); if (TZ === undefined) delete process.env.TZ; else process.env.TZ = TZ; });

  it('00:30 italiane dell\'11 dicembre, in UTC è ancora il 10: tutte le letture chiedono l\'11', async () => {
    vi.setSystemTime(new Date('2026-12-10T23:30:00Z'));
    expect(new Date().toISOString().slice(0, 10)).toBe('2026-12-10');
    expect(todayISODate()).toBe('2026-12-11');
    expect(counterDay()).toBe('2026-12-11');
    expect((await recordCounterSale(sale(8, undefined, '2026-12-11'))).kind).toBe('recorded');
    expect(state.asked).toEqual({ goods: ['2026-12-11'], pickups: ['2026-12-11'], quickSince: ['2026-12-10T23:00:00.000Z'] });
  });

  it('con l\'ora legale (00:30 del 2 luglio, in UTC le 22:30 del 1°): stessa regola', async () => {
    vi.setSystemTime(new Date('2026-07-01T22:30:00Z'));
    expect(new Date().toISOString().slice(0, 10)).toBe('2026-07-01');
    expect(todayISODate()).toBe('2026-07-02');
    await recordCounterSale(sale(8));
    expect(state.asked).toEqual({ goods: ['2026-07-02'], pickups: ['2026-07-02'], quickSince: ['2026-07-01T22:00:00.000Z'] });
  });

  it('23:30 italiane: è ancora la giornata di oggi', async () => {
    vi.setSystemTime(new Date('2026-12-10T22:30:00Z'));
    expect(counterDay()).toBe('2026-12-10');
  });

  it('pagina lasciata aperta al cambio di data: mostrava il 10, sul server è l\'11 → niente scrittura, niente letture, pagina da rileggere', async () => {
    vi.setSystemTime(new Date('2026-12-10T23:30:00Z'));
    expect(await recordCounterSale(sale(1, undefined, '2026-12-10'))).toEqual({ kind: 'day_changed', day: '2026-12-11' });
    expect(ingestSale).not.toHaveBeenCalled();
    expect(state.asked.goods).toEqual([]);
  });

  it('avviso visto alle 23:59, «Vendi comunque» alle 00:01: la conferma di ieri non vale', async () => {
    vi.setSystemTime(new Date('2026-12-10T22:59:00Z'));
    const first = await recordCounterSale(sale(9, undefined, '2026-12-10'));
    if (first.kind !== 'confirm') throw new Error('atteso avviso');
    vi.setSystemTime(new Date('2026-12-10T23:01:00Z'));
    expect((await recordCounterSale(sale(9, first.fingerprint, '2026-12-10'))).kind).toBe('day_changed');
    // Anche da una pagina che non manda la giornata: stessi numeri, ma l'impronta comprende il giorno.
    expect(await recordCounterSale(sale(9, first.fingerprint))).toMatchObject({ kind: 'confirm', changed: true });
    expect(ingestSale).not.toHaveBeenCalled();
  });

  it('ritentativo a cavallo della mezzanotte di una vendita già registrata: resta la stessa vendita', async () => {
    vi.setSystemTime(new Date('2026-12-10T23:30:00Z'));
    state.existing = 's1';
    expect(await recordCounterSale(sale(1, undefined, '2026-12-10'))).toMatchObject({ kind: 'recorded', saleId: 's1', replayed: true });
    expect(ingestSale).not.toHaveBeenCalled();
  });
});
