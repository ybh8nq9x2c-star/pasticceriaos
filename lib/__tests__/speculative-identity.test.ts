// Identità speculativa: la verifica col server Auth resta obbligatoria e decide da sola; la lettura
// anticipata conta solo per lo stesso id, e ogni caso dubbio torna al percorso sequenziale.
import { describe, expect, it, vi } from 'vitest';
import { speculativeSubject, verifyUserWithSpeculation, SPECULATION_MIN_TTL_S } from '../supabase/speculative-identity';

const NOW = Date.UTC(2026, 11, 5, 18, 0, 0);
const b64url = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const jwt = (payload: Record<string, unknown>) => `${b64url({ alg: 'HS256' })}.${b64url(payload)}.firma`;
const fresh = (sub = 'u-1') => jwt({ sub, exp: NOW / 1000 + 3600 });
const USER = { id: 'u-1', email: 'titolare@example.test' };

function client(opts: { token?: string | null; sessionError?: unknown; user?: unknown; userError?: unknown }) {
  const getSession = vi.fn(async () => ({
    data: { session: opts.token === undefined ? null : opts.token === null ? null : { access_token: opts.token } },
    error: opts.sessionError ?? null,
  }));
  // Il token passato è controllato dalle asserzioni toHaveBeenCalledWith.
  const getUser = vi.fn((...args: [jwt?: string]) => Promise.resolve({
    data: { user: (opts.user === undefined ? USER : opts.user) as never },
    error: opts.userError ?? null,
    args,
  }));
  return { auth: { getSession, getUser } };
}

describe('speculativeSubject', () => {
  it('legge sub da un token ben formato e lontano dalla scadenza', () => {
    expect(speculativeSubject({ access_token: fresh() }, NOW)).toEqual({ sub: 'u-1', token: fresh() });
  });

  it('nessuna speculazione con token assente, malformato, senza sub o vicino alla scadenza', () => {
    expect(speculativeSubject(null, NOW)).toBeNull();
    expect(speculativeSubject({ access_token: 'non-un-jwt' }, NOW)).toBeNull();
    expect(speculativeSubject({ access_token: 'a.%%%.c' }, NOW)).toBeNull();
    expect(speculativeSubject({ access_token: jwt({ exp: NOW / 1000 + 3600 }) }, NOW)).toBeNull();
    expect(speculativeSubject({ access_token: jwt({ sub: 'u-1' }) }, NOW)).toBeNull();
    expect(speculativeSubject({ access_token: jwt({ sub: 'u-1', exp: NOW / 1000 + SPECULATION_MIN_TTL_S - 1 }) }, NOW)).toBeNull();
    expect(speculativeSubject({ access_token: jwt({ sub: 'u-1', exp: NOW / 1000 - 10 }) }, NOW)).toBeNull();
  });
});

describe('verifyUserWithSpeculation', () => {
  it('verifica col token della sessione e lettura partono insieme; il risultato vale per lo stesso id', async () => {
    // Ognuna delle due attende che anche l'altra sia partita: in sequenza il test non finirebbe.
    let started = 0;
    let release!: () => void;
    const both = new Promise<void>((r) => { release = r; });
    const arrive = async () => { if (++started === 2) release(); await both; };
    const c = client({ token: fresh() });
    const verify = c.auth.getUser.getMockImplementation()!;
    c.auth.getUser.mockImplementation(async (t?: string) => { await arrive(); return verify(t); });
    const read = vi.fn(async (id: string) => { await arrive(); return { org: 'o-1', id }; });
    const r = await verifyUserWithSpeculation(c, read, NOW);
    expect(c.auth.getUser).toHaveBeenCalledWith(fresh());
    expect(read).toHaveBeenCalledWith('u-1');
    expect(r).toEqual({ user: USER, error: null, speculative: { ok: true, value: { org: 'o-1', id: 'u-1' } } });
  });

  it('sessione revocata (verifica fallita) con token non scaduto: nessun utente, lettura scartata', async () => {
    const c = client({ token: fresh(), user: null, userError: { name: 'AuthSessionMissingError' } });
    const r = await verifyUserWithSpeculation(c, async () => ({ org: 'o-1' }), NOW);
    expect(r.user).toBeNull();
    expect(r.speculative).toBeNull();
    expect(r.error).toBeTruthy();
  });

  it('id verificato diverso dal sub del token: lettura scartata (il chiamante rilegge)', async () => {
    const c = client({ token: fresh('u-altro') });
    const r = await verifyUserWithSpeculation(c, async () => ({ org: 'o-x' }), NOW);
    expect(r.user).toEqual(USER);
    expect(r.speculative).toBeNull();
  });

  it('lettura speculativa fallita: l’errore torna al chiamante, la verifica resta valida', async () => {
    const boom = new Error('rete');
    const c = client({ token: fresh() });
    const r = await verifyUserWithSpeculation(c, async () => { throw boom; }, NOW);
    expect(r.user).toEqual(USER);
    expect(r.speculative).toEqual({ ok: false, error: boom });
  });

  it('senza sessione o con token vicino alla scadenza: percorso sequenziale, nessuna lettura anticipata', async () => {
    for (const token of [undefined, jwt({ sub: 'u-1', exp: NOW / 1000 + 30 })]) {
      const c = client({ token });
      const read = vi.fn();
      const r = await verifyUserWithSpeculation(c, read, NOW);
      expect(read).not.toHaveBeenCalled();
      expect(c.auth.getUser).toHaveBeenCalledWith();
      expect(r.speculative).toBeNull();
    }
  });

  it('refresh fallito in getSession: nessun utente e nessun secondo tentativo', async () => {
    const c = client({ token: null, sessionError: { name: 'AuthApiError', message: 'refresh_token_not_found' } });
    const read = vi.fn();
    const r = await verifyUserWithSpeculation(c, read, NOW);
    expect(r.user).toBeNull();
    expect(c.auth.getUser).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it('client senza getSession (canale): solo getUser, come prima', async () => {
    const getUser = vi.fn(async () => ({ data: { user: USER as never }, error: null }));
    const read = vi.fn();
    const r = await verifyUserWithSpeculation({ auth: { getUser } }, read, NOW);
    expect(r.user).toEqual(USER);
    expect(read).not.toHaveBeenCalled();
  });
});
