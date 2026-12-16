import { beforeEach, expect, it, vi } from 'vitest';
import { DatabaseError } from '@/lib/errors';
import { READ_PAGE } from '@/lib/supabase/paging';
import { createClient } from '@/lib/supabase/server';
import { getAnswerBatch, listActiveBatches, listLotCoverage, searchLots } from '../repository';
import { loadStockExitLotsAction } from '../actions';
import { stockExitLotSelection } from '../lot-selection';

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
const session = vi.hoisted(() => vi.fn());
vi.mock('@/modules/identity/service', () => ({ requireSession: session }));
vi.mock('@/modules/ordering/service', () => ({}));
vi.mock('@/modules/customers/service', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const id = '11111111-1111-4111-8111-111111111111';
const query = {
  from: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
  gt: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), ilike: vi.fn().mockReturnThis(),
  in: vi.fn().mockReturnThis(), range: vi.fn(), limit: vi.fn(), maybeSingle: vi.fn(),
};

const row = {
  ingredient_product_id: 'burro', ingredient_products: { name: 'Burro' },
  lot_number: 'BUR_1', expiry_date: '2027-01-02', quantity_remaining: 1, unit: 'kg',
};
const rows = Array.from({ length: 2 * READ_PAGE + 1 }, (_, index) => ({ ...row, id: String(index) }));

beforeEach(() => {
  vi.clearAllMocks();
  session.mockResolvedValue({ role: 'owner', organizationId: 'org' });
  vi.mocked(createClient).mockResolvedValue(query as unknown as Awaited<ReturnType<typeof createClient>>);
  query.range.mockImplementation((from, to) => ({ data: rows.slice(from, to + 1), error: null }));
});

it('legge tutti i lotti con residuo per l’ingrediente scelto in ordine di scadenza', async () => {
  const result = await listActiveBatches('org', 'burro');
  expect(result.map(r => r.id)).toEqual(rows.map(r => r.id));
  expect(query.range).toHaveBeenCalledTimes(3);
  expect(query.eq).toHaveBeenCalledWith('organization_id', 'org');
  expect(query.eq).toHaveBeenCalledWith('ingredient_product_id', 'burro');
  expect(query.eq).toHaveBeenCalledWith('is_active', true);
  expect(query.gt).toHaveBeenCalledWith('quantity_remaining', 0);
  expect(query.order.mock.calls).toEqual(Array(3).fill([['expiry_date'], ['received_at'], ['id']]).flat());
});

it('non mostra una lista parziale se la seconda pagina non è disponibile', async () => {
  query.range.mockResolvedValueOnce({ data: rows.slice(0, READ_PAGE), error: null })
    .mockResolvedValueOnce({ data: null, error: { message: 'Dati non disponibili' } });
  await expect(listActiveBatches('org', 'burro')).rejects.toBeInstanceOf(DatabaseError);
});

it('carica lotti e copertura solo per il prodotto scelto e la pasticceria della sessione', async () => {
  query.range.mockResolvedValue({ data: [], error: null });
  await expect(loadStockExitLotsAction(id)).resolves.toMatchObject({ status: 'ready', lots: [], coverage: null });
  expect(query.eq.mock.calls.filter(([field]) => field === 'organization_id')).toEqual(Array(2).fill(['organization_id', 'org']));
  expect(query.eq).toHaveBeenCalledWith('ingredient_product_id', id);
  expect(query.in).toHaveBeenCalledWith('ingredient_product_id', [id]);
});

it('ferma la lettura in caso di identificativo non valido o ruolo di sola lettura', async () => {
  await expect(loadStockExitLotsAction('')).resolves.toMatchObject({ status: 'error' });
  session.mockResolvedValueOnce({ role: 'viewer', organizationId: 'org' });
  await expect(loadStockExitLotsAction(id)).resolves.toMatchObject({ status: 'error' });
  expect(query.from).not.toHaveBeenCalled();
});

it('non abilita l’uscita se il numero di lotti cambia tra le letture', async () => {
  query.range.mockResolvedValue({ data: [{ ...row, id, open_lots: 2 }], error: null });
  await expect(loadStockExitLotsAction(id)).resolves.toMatchObject({ status: 'error', error: expect.stringMatching(/lotti sono cambiati/) });
});

it('dopo un rifiuto mantiene B anche se A scade prima e blocca la riprova finché il nuovo residuo non è confermato', () => {
  const a = { id: 'a', lotNumber: 'A', quantityRemaining: 3, expiryDate: '2027-01-01', unit: 'kg' as const };
  const b = { ...a, id: 'b', lotNumber: 'B', quantityRemaining: 1, expiryDate: '2027-02-01' };
  const partial = { ...b, quantityRemaining: 0.75 };
  expect(stockExitLotSelection([a, b], b, false)).toMatchObject({ current: b, blocked: false });
  expect(stockExitLotSelection([a, partial], b, false)).toMatchObject({ current: partial, changed: true, blocked: true });
  expect(stockExitLotSelection([a, partial], partial, false)).toMatchObject({ changed: false, blocked: false });
  expect(stockExitLotSelection([a], b, false)).toMatchObject({ required: true, missing: true, blocked: true });
  expect(stockExitLotSelection([], b, false)).toMatchObject({ required: true, missing: true, blocked: true });
  expect(stockExitLotSelection([a], a, false).blocked).toBe(false);
  expect(stockExitLotSelection([a, b], null, true).blocked).toBe(true);
  expect(stockExitLotSelection([a, b], null, false).blocked).toBe(false);
});

it('legge la copertura anche per gli ingredienti oltre la prima pagina', async () => {
  const coverage = rows.map(r => ({ ingredient_product_id: r.id, unit: 'kg', lots_quantity: 2, ledger_quantity: 3 }));
  query.range.mockImplementation((from, to) => ({ data: coverage.slice(from, to + 1), error: null }));
  const result = await listLotCoverage('org');
  expect(result).toHaveLength(rows.length);
  expect(result.at(-1)).toMatchObject({ ingredientProductId: rows.at(-1)?.id, lotsQuantity: 2, ledgerQuantity: 3 });
  expect(query.order).toHaveBeenCalledWith('ingredient_product_id');
});

it('trova il codice esatto esaurito oltre i primi 20 risultati, senza duplicati né caratteri jolly', async () => {
  const empty = { ...row, id: 'target', quantity_remaining: 0 };
  const partial = rows.slice(0, 20).map(r => ({ ...r, lot_number: 'BUR_1-' + r.id }));
  query.limit.mockResolvedValueOnce({ data: partial, error: null })
    .mockResolvedValueOnce({ data: [empty], error: null });
  const result = await searchLots('org', 'BUR_1');
  expect(query.ilike.mock.calls).toEqual([['lot_number', '%BUR\\_1%'], ['lot_number', 'BUR\\_1']]);
  expect(result).toHaveLength(20);
  expect(result[0]).toMatchObject({ batchId: 'target', quantityRemaining: 0, ingredientName: 'Burro' });
  expect(new Set(result.map(l => l.batchId)).size).toBe(20);
});

it('rilegge il lotto esaurito solo per la pasticceria e l’ingrediente della scheda', async () => {
  query.maybeSingle.mockResolvedValueOnce({ data: { ...row, id: 'lotto', quantity_remaining: 0 }, error: null });
  const lot = await getAnswerBatch('org', 'burro', 'lotto');
  expect(query.eq.mock.calls).toEqual([
    ['organization_id', 'org'], ['ingredient_product_id', 'burro'], ['is_active', true], ['id', 'lotto'],
  ]);
  expect(query.gt).not.toHaveBeenCalled();
  expect(lot).toMatchObject({ id: 'lotto', lotNumber: 'BUR_1', quantityRemaining: 0 });
});
