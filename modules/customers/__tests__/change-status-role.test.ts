// Stato di una prenotazione: il ruolo si controlla prima di leggere o scrivere (migration 103 nel database).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthError, BusinessRuleError } from '@/lib/errors';

const state = { role: 'owner' as 'owner' | 'baker' | 'viewer' };
const getOrderById = vi.fn();
const patchStatus = vi.fn();
const regime = vi.fn();
vi.mock('@/modules/sales/analytics', () => ({ getSalesRegime: () => regime() }));

vi.mock('@/modules/identity/service', () => ({
  requireSession: async () => ({ organizationId: 'org', userId: 'u', role: state.role }),
  requireOrgId: async () => 'org',
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => { throw new Error('nessuna lettura attesa'); } }));
vi.mock('../repository', () => ({
  getOrderById: (...a: unknown[]) => getOrderById(...a),
  patchStatus: (...a: unknown[]) => patchStatus(...a),
}));

import { changeCustomerOrderStatus } from '../service';

const ORDER = '11111111-1111-4111-8111-111111111111';

describe('changeCustomerOrderStatus — ruolo', () => {
  beforeEach(() => {
    getOrderById.mockReset().mockResolvedValue({ id: ORDER, status: 'pending' });
    patchStatus.mockReset().mockResolvedValue(undefined);
  });

  it('chi è in sola lettura è rifiutato prima di ogni lettura e di ogni scrittura', async () => {
    state.role = 'viewer';
    await expect(changeCustomerOrderStatus(ORDER, { status: 'confirmed' })).rejects.toBeInstanceOf(AuthError);
    expect(getOrderById).not.toHaveBeenCalled();
    expect(patchStatus).not.toHaveBeenCalled();
  });

  it.each(['owner', 'baker'] as const)('%s fa avanzare lo stato', async (role) => {
    state.role = role;
    await changeCustomerOrderStatus(ORDER, { status: 'confirmed' });
    expect(patchStatus).toHaveBeenCalledWith(ORDER, 'confirmed', 'pending');
  });

  it('in modalità manuale non chiude il ritiro senza vendita', async () => {
    state.role = 'baker';
    getOrderById.mockResolvedValue({ id: ORDER, status: 'ready' });
    regime.mockResolvedValue({ regime: 'manual' });
    await expect(changeCustomerOrderStatus(ORDER, { status: 'delivered' })).rejects.toThrow('consegna e la vendita');
    expect(patchStatus).not.toHaveBeenCalled();
  });

  it('con la cassa collegata la consegna resta separata dallo scontrino', async () => {
    state.role = 'baker';
    getOrderById.mockResolvedValue({ id: ORDER, status: 'ready' });
    regime.mockResolvedValue({ regime: 'pos' });
    await changeCustomerOrderStatus(ORDER, { status: 'delivered' });
    expect(patchStatus).toHaveBeenCalledWith(ORDER, 'delivered', 'ready');
  });

  it('le transizioni restano quelle di prima per chi può scrivere', async () => {
    state.role = 'baker';
    await expect(changeCustomerOrderStatus(ORDER, { status: 'delivered' })).rejects.toBeInstanceOf(BusinessRuleError);
    expect(patchStatus).not.toHaveBeenCalled();
  });
});
