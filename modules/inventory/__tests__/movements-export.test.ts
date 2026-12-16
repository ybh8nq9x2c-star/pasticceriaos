import { createClient as supabaseClient } from '@supabase/supabase-js';
import { beforeEach, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/inventory/movements/export/route';
import { AuthError } from '@/lib/errors';
import { createClient } from '@/lib/supabase/server';
import { READ_PAGE } from '@/lib/supabase/paging';
import { listMovementsWithSources, readMovementPage } from '../service';
import { movementSource } from '../provenance';
import { MOVEMENTS_EXPORT_LIMIT } from '../schemas';

const session = vi.hoisted(() => vi.fn(async () => ({ userId: 'owner' })));
const account = vi.hoisted(() => vi.fn(async (): Promise<string | null> => 'customer'));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
vi.mock('@/modules/identity/service', () => ({ requireOrgId: async () => 'org', requireSession: session }));
vi.mock('@/modules/identity/workspace', () => ({ getAccountType: account }));
vi.mock('@/modules/ordering/service', () => ({ listOpenOrderLines: vi.fn() }));
beforeEach(() => { vi.clearAllMocks(); });

const ingredient = '12345678-1234-4123-a123-123456789012';
const filter = { ingredient, tipo: 'waste', dal: '2026-03-29', al: '2026-03-29' } as const;
const download = () => GET(new Request(`https://test.invalid/api/inventory/movements/export?${new URLSearchParams(filter)}`));
const at = '2026-03-29T10:01:02.123456+00:00';
const id = (n: number) => `12345678-1234-4123-a123-${String(n).padStart(12, '0')}`;

/** Client reale, risposte in memoria. A parità di orario decide l'id. */
function ledger(total: number, { cap = READ_PAGE, failPage, omitCount }: { cap?: number; failPage?: number; omitCount?: boolean } = {}) {
  const requests: URLSearchParams[] = [];
  const db = supabaseClient('https://test.invalid', 'test', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (url) => {
      const params = new URL(String(url)).searchParams;
      requests.push(params);
      if (requests.length === failPage) return Response.json({ message: 'Pagina non disponibile' }, { status: 400 });
      const cursor = params.get('or')?.match(/id\.lt\.[\da-f-]+-(\d{12})/);
      const first = cursor ? Number(cursor[1]) - 1 : total;
      const length = Math.min(first, cap, Number(params.get('limit')));
      const page = Array.from({ length }, (_, i) => ({
        id: id(first - i), created_at: at, organization_id: 'org', ingredient_product_id: ingredient,
        ingredient_products: { name: 'Farina' }, movement_type: 'waste', unit: 'kg', quantity_delta: -0.0004,
        notes: '=nota', reference_type: null, reference_id: null,
      }));
      if (omitCount) return Response.json(page);
      return Response.json(page, { headers: { 'Content-Range': `${length ? `0-${length - 1}` : '*'}/${first}` } });
    } },
  });
  vi.mocked(createClient).mockResolvedValue(db as unknown as Awaited<ReturnType<typeof createClient>>);
  return requests;
}

it('avvia insieme le due verifiche e attende entrambe prima di leggere i movimenti', async () => {
  const pendingSession = Promise.withResolvers<{ userId: string }>();
  const pendingAccount = Promise.withResolvers<string>();
  session.mockReturnValueOnce(pendingSession.promise);
  account.mockReturnValueOnce(pendingAccount.promise);
  const calls = ledger(1);
  const response = download();
  expect(session).toHaveBeenCalledOnce();
  expect(account).toHaveBeenCalledOnce();
  pendingSession.resolve({ userId: 'owner' });
  await new Promise(resolve => setImmediate(resolve));
  expect(createClient).not.toHaveBeenCalled();
  pendingAccount.resolve('customer');
  expect((await response).status).toBe(200);
  expect(calls).toHaveLength(1);
});

it('senza sessione risponde 401 anche se fallisce la verifica del tipo di account', async () => {
  session.mockRejectedValueOnce(new AuthError());
  account.mockRejectedValueOnce(new Error('Servizio non disponibile'));
  expect((await download()).status).toBe(401);
  expect(createClient).not.toHaveBeenCalled();
});

it.each(['supplier', null])('risponde 403 prima di valutare i filtri per account %s', async accountType => {
  account.mockResolvedValueOnce(accountType);
  const response = await GET(new Request('https://test.invalid/api/inventory/movements/export?tipo=inesistente'));
  expect(response.status).toBe(403);
  expect(createClient).not.toHaveBeenCalled();
});

it('blocca il download se la verifica del tipo di account genera un errore', async () => {
  account.mockRejectedValueOnce(new Error('Servizio non disponibile'));
  expect((await download()).status).toBe(500);
  expect(createClient).not.toHaveBeenCalled();
});

it.each([0, 1000, 1200, 5000, 5001])('esporta i movimenti su %i corrispondenze senza ripetizioni', async total => {
  const calls = ledger(total);
  const response = await download();
  const n = Math.min(total, MOVEMENTS_EXPORT_LIMIT);
  expect(response.status).toBe(200);
  expect(response.headers.get('X-Export-Rows')).toBe(String(n));
  expect(response.headers.get('X-Export-Truncated')).toBe(String(total > n));
  expect(response.headers.get('Content-Disposition')?.includes('_PARZIALE.csv')).toBe(total > n);
  const [header, ...lines] = (await response.text()).trimEnd().split('\r\n');
  expect(header).toBe('movimento_id,data_ora_utc,tipo,tipo_descrizione,ingrediente_id,ingrediente,quantita,unita,riferimento_tipo,riferimento_id,note');
  expect(lines.map(line => line.split(',')[0])).toEqual(Array.from({ length: n }, (_, i) => id(total - i)));
  if (n) expect(lines[n - 1]).toContain("Farina,-0.0004,kg,,,'=nota");
  expect(calls).toHaveLength(Math.max(1, Math.ceil(n / READ_PAGE)));
  for (const [i, params] of calls.entries()) {
    expect(params.get('organization_id')).toBe('eq.org');
    expect(params.get('ingredient_product_id')).toBe(`eq.${ingredient}`);
    expect(params.get('movement_type')).toBe('eq.waste');
    expect(params.getAll('created_at')).toEqual(['gte.2026-03-28T23:00:00.000Z', 'lt.2026-03-29T22:00:00.000Z']);
    expect(params.get('order')).toBe('created_at.desc,id.desc');
    expect(Number(params.get('limit'))).toBeLessThanOrEqual(READ_PAGE);
    if (i) expect(params.get('or')).toBe(`(created_at.lt."${at}",and(created_at.eq."${at}",id.lt.${id(total - i * READ_PAGE + 1)}))`);
  }
});

it('mostra le quantità senza attendere la verifica del piano collegato', async () => {
  const plan = Promise.withResolvers<Response>();
  const calls: URL[] = [];
  const db = supabaseClient('https://test.invalid', 'test', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async input => {
      const request = new URL(String(input));
      calls.push(request);
      if (request.pathname.endsWith('/production_plans')) return plan.promise;
      return Response.json([{
        id: id(1), created_at: at, organization_id: 'org', ingredient_product_id: ingredient,
        ingredient_products: { name: 'Farina' }, movement_type: 'production_usage', quantity_delta: -1,
        unit: 'kg', reference_type: 'production_plan', reference_id: id(2),
      }], { headers: { 'Content-Range': '0-0/1' } });
    } },
  });
  vi.mocked(createClient).mockResolvedValue(db as unknown as Awaited<ReturnType<typeof createClient>>);
  const page = await readMovementPage({}, 25);
  expect(page.rows[0].quantityDelta).toBe(-1);
  expect(page.total).toBe(1);
  plan.resolve(Response.json([{ id: id(2), plan_date: '2026-03-29' }]));
  const verified = await page.references;
  expect(verified.partial).toBe(false);
  expect(movementSource(page.rows[0], verified.index).href).toContain(id(2));
  expect(calls.map(r => r.searchParams.get('organization_id'))).toEqual(['eq.org', 'eq.org']);
});

it('mostra allo storico il totale filtrato senza scaricare tutte le pagine', async () => {
  const requests = ledger(5100);
  const page = await listMovementsWithSources(filter, 100, true);
  expect(page.total).toBe(5100);
  expect(page.rows).toHaveLength(100);
  expect(requests).toHaveLength(1);
});

it('prosegue anche se il limite della singola lettura è più basso', async () => {
  const requests = ledger(1200, { cap: 500 });
  const response = await download();
  expect(response.headers.get('X-Export-Rows')).toBe('1200');
  expect(requests).toHaveLength(3);
});

it('se la seconda pagina fallisce non consegna un CSV incompleto', async () => {
  ledger(1200, { failPage: 2 });
  const response = await download();
  expect(response.status).toBe(500);
  expect(response.headers.has('Content-Disposition')).toBe(false);
});

it('senza il conteggio esatto non consegna il CSV', async () => {
  ledger(1, { omitCount: true });
  const response = await download();
  expect(response.status).toBe(500);
  expect(response.headers.has('Content-Disposition')).toBe(false);
});
