// Sessione e guard del workspace dopo la riduzione dei giri di rete (PERFORMANCE_REVIEW.md, B2):
// la verifica con il server Auth resta una e obbligatoria, e ogni esito negativo resta un rifiuto.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getUser = vi.fn();
const rpc = vi.fn();
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser } }) }));
vi.mock('@/modules/marketplace/db', () => ({ createMarketplaceClient: async () => ({ rpc }) }));
const getMemberWithOrganization = vi.fn();
vi.mock('../repository', () => ({ getMemberWithOrganization: (...a: unknown[]) => getMemberWithOrganization(...a) }));
const redirect = vi.fn((to: string): never => { throw new Error(`REDIRECT ${to}`); });
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));

const { requireSession, requireOrgId } = await import('../service');
const { requireCustomerSession, requireSupplierSession } = await import('../workspace');
const { AuthError } = await import('@/lib/errors');

const USER = { id: 'u-1', email: 'titolare@example.test' };
const MEMBER = { id: 'm-1', organizationId: 'o-1', userId: 'u-1', role: 'owner', createdAt: '2026-01-01' };

beforeEach(() => {
  vi.clearAllMocks();
  getUser.mockResolvedValue({ data: { user: USER }, error: null });
  getMemberWithOrganization.mockResolvedValue({ member: MEMBER, organizationName: 'Pasticceria Esempio' });
  rpc.mockResolvedValue({ data: 'customer', error: null });
});

describe('requireSession', () => {
  it('verifica l’utente col server Auth una sola volta e legge appartenenza e organizzazione insieme', async () => {
    const s = await requireSession();
    expect(s).toEqual({ userId: 'u-1', email: 'titolare@example.test', organizationId: 'o-1', organizationName: 'Pasticceria Esempio', role: 'owner' });
    expect(getUser).toHaveBeenCalledTimes(1);
    expect(getMemberWithOrganization).toHaveBeenCalledWith('u-1');
  });

  it('senza utente verificato rifiuta senza leggere l’appartenenza', async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: { message: 'invalid JWT' } });
    await expect(requireSession()).rejects.toBeInstanceOf(AuthError);
    expect(getMemberWithOrganization).not.toHaveBeenCalled();
  });

  it('senza appartenenza o con organizzazione non visibile rifiuta', async () => {
    getMemberWithOrganization.mockResolvedValueOnce(null);
    await expect(requireSession()).rejects.toBeInstanceOf(AuthError);
    getMemberWithOrganization.mockResolvedValueOnce({ member: MEMBER, organizationName: null });
    await expect(requireSession()).rejects.toThrow('Organizzazione non trovata');
  });
});

describe('requireOrgId', () => {
  it('una sola verifica Auth (prima l’appartenenza la ripeteva in sequenza)', async () => {
    await expect(requireOrgId()).resolves.toBe('o-1');
    expect(getUser).toHaveBeenCalledTimes(1);
  });

  it('appartenenza revocata: rifiuta', async () => {
    getMemberWithOrganization.mockResolvedValue(null);
    await expect(requireOrgId()).rejects.toBeInstanceOf(AuthError);
  });
});

describe('guard del workspace con letture in parallelo', () => {
  it('pasticceria sul suo workspace: passa', async () => {
    await expect(requireCustomerSession()).resolves.toMatchObject({ orgId: 'o-1', accountType: 'customer' });
  });

  it('pasticceria sul workspace fornitore: rimandata alla sua home', async () => {
    await expect(requireSupplierSession()).rejects.toThrow('REDIRECT /dashboard');
  });

  it('tipo non determinabile: pagina di accesso negato, mai il contenuto', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'boom' } });
    await expect(requireCustomerSession()).rejects.toThrow('REDIRECT /unauthorized?from=customer');
  });

  it('sessione non valida: login, anche se il tipo arriva', async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: null });
    await expect(requireCustomerSession()).rejects.toThrow('REDIRECT /login');
  });
});
