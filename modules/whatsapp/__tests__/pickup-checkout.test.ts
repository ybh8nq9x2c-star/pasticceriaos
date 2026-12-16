import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionContext } from '../contract';
import { counterAvailability } from '@/modules/sales/counter-availability';
import { applyWrite, previewWrite, runRead } from '../registry';
import { recoverProposal, settleProposal } from '../settle';
import type { ProposalRow } from '../repository';
import { CATALOG, TODAY } from './fixtures';

vi.mock('server-only', () => ({}));
const services = vi.hoisted(() => ({
  listCustomerOrders: vi.fn(), getCustomerOrder: vi.fn(), changeCustomerOrderStatus: vi.fn(),
  getSalesRegime: vi.fn(), getOrderAccount: vi.fn(), readCounterSnapshot: vi.fn(),
  sellPickup: vi.fn(), transitionProposal: vi.fn(),
}));
vi.mock('@/modules/customers/service', () => services);
vi.mock('@/modules/customers/quote-service', () => services);
vi.mock('@/modules/sales/analytics', () => services);
vi.mock('@/modules/sales/counter-service', () => services);
vi.mock('@/modules/sales/service', () => services);
vi.mock('../repository', () => services);

const ctx: ActionContext = {
  today: TODAY, channel: 'telegram', now: new Date(TODAY), userId: 'u', organizationId: 'o', source: null,
  requestKey: '00000000-0000-4000-8000-000000000057', catalog: CATALOG,
};
const id = '11111111-1111-4111-8111-111111111111';
const action = 'bookings.set_status';
const request = { customerName: 'Maria', status: 'delivered' };
const order = {
  id, customerName: request.customerName, status: 'ready', pickupDate: TODAY, totalAmount: 12,
  items: [{ id: 'item', recipeId: 'r-brioche', description: 'Brioche', quantity: 6, unitPrice: 2 }],
};
const account = { order, paid: 12, due: 0, refundable: 0, reversedSaleIds: [], payments: [], saleId: null };
const proposal = (payload: Record<string, unknown>, fingerprint: string | null = null) => ({
  id, payload, fingerprint, action_id: action, request_key: ctx.requestKey, revision: 1, source_event_id: null,
} as ProposalRow);
const preview = async () => (await previewWrite(action, request, 'baker', ctx)).result;

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://laboratorio.example.test');
  services.listCustomerOrders.mockResolvedValue([order]);
  services.getCustomerOrder.mockResolvedValue(order);
  services.getSalesRegime.mockResolvedValue({ regime: 'manual' });
  services.getOrderAccount.mockResolvedValue(account);
  services.sellPickup.mockResolvedValue({ linesAbsorbedByCount: 0, linesDeducted: 1, saleId: 'sale' });
  services.transitionProposal.mockResolvedValue(true);
});
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

describe('consegna richiesta in chat', () => {
  it('il banco mostra quanti pezzi sono già riservati e quanti mancano', async () => {
    const stock = [{ recipeId: 'r-brioche', name: 'Brioche', onHand: 4, soldToday: 0, quickSoldToday: 0 }];
    const availability = counterAvailability({ stock, orders: [{ ...order, status: 'ready', pickupTime: '15:00' }] });
    services.readCounterSnapshot.mockResolvedValue({ stock: [], availability });
    const answer = (await runRead('counter.remaining', {}, 'baker', ctx)).join('\n');
    expect(answer).toContain('a banco 4 · riservati 4 su 6 per i ritiri · liberi ora 0');
    expect(answer).toContain('Mancano 2');
  });

  it('la conferma di un ritiro già pagato chiude la vendita senza un secondo incasso', async () => {
    const result = await preview();
    if (result.kind !== 'ready') throw new Error('Manca la proposta');
    expect(result.confirmLabel).toBe('Consegna e vendi');
    expect(result.lines.join(' ')).toContain('6 × Brioche a 2,00 €');
    expect(result.lines.join(' ')).toContain('da incassare 0,00 €');
    expect(services.sellPickup).not.toHaveBeenCalled();
    const receipt = await applyWrite(action, result.resolved, 'baker', ctx);
    expect(services.sellPickup).toHaveBeenCalledWith({
      source: 'manual', externalSaleId: 'ritiro-' + ctx.requestKey,
      lines: [{ externalProductRef: 'Brioche', recipeId: 'r-brioche', quantity: 6, unitPrice: 2 }],
    }, { orderId: id, requestKey: ctx.requestKey, expectedPaid: 12, collect: 0, previousSales: 0 });
    expect(receipt.next).toBeUndefined();
    expect(services.changeCustomerOrderStatus).not.toHaveBeenCalled();
  });

  it('un acconto dopo la proposta invalida il vecchio pulsante, il saldo ha una conferma separata', async () => {
    services.getOrderAccount.mockResolvedValue({ ...account, paid: 0, due: 12 });
    const initial = await previewWrite(action, request, 'baker', ctx);
    const row = proposal({ draft: { actionId: action, payload: request } }, initial.fingerprint);
    services.transitionProposal.mockResolvedValueOnce(row);
    services.getOrderAccount.mockResolvedValue({ ...account, paid: 5, due: 7 });
    const changed = await settleProposal(row, 'baker', async () => ctx);
    expect(services.sellPickup).not.toHaveBeenCalled();
    if (changed.outcome !== 'changed' || changed.prepared.result.kind !== 'ready') throw new Error('Manca il nuovo riepilogo');
    expect(changed.prepared.result.lines.join(' ')).toContain('da incassare 7,00 €');
    const receipt = await applyWrite(action, changed.prepared.result.resolved, 'baker', ctx);
    expect(services.sellPickup).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ expectedPaid: 5, collect: 0 }));
    expect(receipt.next).toEqual({ actionId: 'bookings.balance', payload: { orderId: id } });
  });

  it('riprende solo la vendita interrotta con la stessa chiave, mai il vecchio cambio di stato', async () => {
    const ready = await preview();
    if (ready.kind !== 'ready') throw new Error('Manca la proposta');
    await applyWrite(action, ready.resolved, 'baker', ctx);
    const retry = await recoverProposal(proposal({ applying: ready.resolved }), 'baker', async () => ctx);
    expect(retry.outcome).toBe('applied');
    expect(services.sellPickup.mock.calls[1]).toEqual(services.sellPickup.mock.calls[0]);
    const old = await recoverProposal(proposal({ applying: { ...request, sale: 'manual', orderId: id } }), 'baker', async () => ctx);
    expect(old.outcome).toBe('uncertain');
    expect(services.sellPickup).toHaveBeenCalledTimes(2);
    expect(services.changeCustomerOrderStatus).not.toHaveBeenCalled();
  });

  it.each([{ recipeId: null }, { unitPrice: null }, { unitPrice: 3 }])('rimanda al sito in caso di riga incompleta o incoerente %o', async patch => {
    services.getOrderAccount.mockResolvedValue({ ...account, order: { ...order, items: [{ ...order.items[0], ...patch }] } });
    expect(await preview()).toMatchObject({ kind: 'blocked', message: expect.stringContaining('/sales/new?ordine=' + id) });
    expect(services.sellPickup).not.toHaveBeenCalled();
  });

  it('con un acconto indica quanto manca e indirizza alla scheda se l’ordine è ancora in produzione', async () => {
    services.getOrderAccount.mockResolvedValue({ ...account, order: { ...order, status: 'in_production' }, paid: 5, due: 7 });
    const result = await preview();
    expect(result).toMatchObject({ kind: 'blocked', message: expect.stringContaining('/customers/' + id) });
    expect(result).toMatchObject({ message: expect.stringContaining('da incassare 7,00 €') });
    expect(services.changeCustomerOrderStatus).not.toHaveBeenCalled();
  });

  it('indirizza alla scheda anche quando manca la conferma della prenotazione', async () => {
    services.getOrderAccount.mockResolvedValue({ ...account, order: { ...order, status: 'pending' } });
    const result = await preview();
    expect(result).toMatchObject({ kind: 'blocked', message: expect.stringContaining('/customers/' + id) });
    expect(result).toMatchObject({ message: expect.stringContaining('Da confermare') });
    expect(services.changeCustomerOrderStatus).not.toHaveBeenCalled();
  });

  it('se cambia modalità, ferma anche una vecchia conferma POS prima dei passi intermedi', async () => {
    services.getCustomerOrder.mockResolvedValue({ ...order, status: 'confirmed' });
    services.getSalesRegime.mockResolvedValueOnce({ regime: 'pos' });
    const result = await preview();
    if (result.kind !== 'ready') throw new Error('Manca la proposta POS');
    await expect(applyWrite(action, result.resolved, 'baker', ctx)).rejects.toThrow(/modalità di vendita/u);
    expect(services.changeCustomerOrderStatus).not.toHaveBeenCalled();
  });

  it('con la cassa collegata la chat conferma solo la consegna', async () => {
    services.getSalesRegime.mockResolvedValue({ regime: 'pos' });
    const result = await preview();
    if (result.kind !== 'ready') throw new Error('Manca la proposta POS');
    services.getCustomerOrder.mockResolvedValueOnce(order).mockResolvedValueOnce({ ...order, status: 'delivered' });
    const receipt = await applyWrite(action, result.resolved, 'baker', ctx);
    expect(services.changeCustomerOrderStatus).toHaveBeenCalledTimes(1);
    expect(services.changeCustomerOrderStatus).toHaveBeenCalledWith(id, { status: 'delivered' });
    expect(receipt.lines.join(' ')).toContain('scontrino della cassa');
  });
});
