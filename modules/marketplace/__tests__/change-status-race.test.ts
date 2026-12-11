import { describe, it, expect, vi, beforeEach } from 'vitest';

// Cambio di stato condizionato allo stato letto (SUPPLIER_RELEASE.md §4): se fra la lettura e
// l'aggiornamento un altro operatore muove l'ordine, l'UPDATE non tocca righe e si rilegge.
// Qui il database è finto per forzare proprio quella finestra, che in E2E è difficile da colpire.

vi.mock('server-only', () => ({}));
vi.mock('@/modules/identity/service', () => ({ requireSession: async () => ({ organizationId: 'sup', userId: 'u1' }) }));
vi.mock('@/modules/identity/workspace', () => ({
  getAccountType: async () => 'supplier',
  requireCustomerSession: vi.fn(),
  requireSupplierSession: vi.fn(),
}));

const ORDER = '11111111-1111-4111-8111-111111111111';
const reads: string[] = [];
let updateRows: { id: string }[] = [];
const updates: Record<string, unknown>[] = [];
// L'update condizionato: i filtri raccolti dicono su quale stato è stato fatto.
const audits: unknown[] = [];

function fakeDb() {
  return {
    from(table: string) {
      const filters: Record<string, unknown> = {};
      const q = {
        select: () => q,
        eq: (k: string, v: unknown) => { filters[k] = v; return q; },
        maybeSingle: async () => ({ data: { id: ORDER, status: reads.shift(), customer_org_id: 'cust', supplier_org_id: 'sup' }, error: null }),
        update: () => upd,
        insert: async (row: unknown) => { audits.push(row); return { error: null }; },
      };
      const upd = {
        eq: (k: string, v: unknown) => { filters[k] = v; return upd; },
        select: async () => { updates.push({ table, ...filters }); return { data: updateRows, error: null }; },
      };
      return q;
    },
  };
}

vi.mock('../db', () => ({
  createMarketplaceClient: async () => fakeDb(),
  generateConnectionKey: vi.fn(),
  hashConnectionKey: vi.fn(),
}));

import { changeOrderStatus } from '../service';
import { OrderStatusMovedError } from '../errors';

describe('changeOrderStatus · finestra fra lettura e aggiornamento', () => {
  beforeEach(() => { reads.length = 0; updates.length = 0; audits.length = 0; updateRows = []; });

  it('aggiorna solo se lo stato è ancora quello letto', async () => {
    reads.push('submitted');
    updateRows = [{ id: ORDER }];
    const r = await changeOrderStatus({ orderId: ORDER, toStatus: 'accepted' });
    expect(r).toMatchObject({ status: 'accepted', alreadyDone: false, customerOrgId: 'cust' });
    expect(updates).toEqual([{ table: 'marketplace_orders', id: ORDER, status: 'submitted' }]);
    expect(audits).toHaveLength(1);
  });

  it('un collega ha accettato nel frattempo: nessuna riga, si rilegge, esito «era già» senza audit', async () => {
    reads.push('submitted', 'accepted');
    const r = await changeOrderStatus({ orderId: ORDER, toStatus: 'accepted' });
    expect(r).toMatchObject({ status: 'accepted', alreadyDone: true });
    expect(audits).toHaveLength(0);
  });

  it('la pasticceria ha annullato nel frattempo: errore con lo stato vero', async () => {
    reads.push('submitted', 'cancelled');
    const err = await changeOrderStatus({ orderId: ORDER, toStatus: 'accepted' }).catch((e) => e);
    expect(err).toBeInstanceOf(OrderStatusMovedError);
    expect(err.currentStatus).toBe('cancelled');
    expect(err.message).toContain('adesso è «annullato»');
    expect(audits).toHaveLength(0);
  });

  it('comando ripetuto su un ordine già nello stato chiesto: nessun aggiornamento', async () => {
    reads.push('accepted');
    const r = await changeOrderStatus({ orderId: ORDER, toStatus: 'accepted' });
    expect(r.alreadyDone).toBe(true);
    expect(updates).toHaveLength(0);
  });
});
