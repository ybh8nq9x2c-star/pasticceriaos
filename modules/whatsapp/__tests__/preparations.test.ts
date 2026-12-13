import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseError } from '@/lib/errors';
import { listBases, postBase, type Base } from '@/modules/production/preparation-repository';
import { computePlanRequirements, getRecipeFingerprint } from '@/modules/production/service';
import { getLotCoverage } from '@/modules/inventory/service';
import { makePreparation, preparations } from '../handlers/preparations';
import type { ActionContext } from '../contract';
import { CATALOG, TODAY } from './fixtures';

vi.mock('@/modules/identity/service', () => ({ requireOrgId: async () => 'org' }));
vi.mock('@/modules/production/preparation-repository', () => ({ listBases: vi.fn(), postBase: vi.fn() }));
vi.mock('@/modules/production/service', () => ({ computePlanRequirements: vi.fn(), getRecipeFingerprint: vi.fn() }));
vi.mock('@/modules/inventory/service', () => ({ getLotCoverage: vi.fn() }));

const ctx: ActionContext = {
  today: TODAY, now: new Date(TODAY), catalog: CATALOG, source: null, organizationId: 'org', userId: 'baker',
  requestKey: 'b5838cfb-192f-43e0-8cfc-5e1fc7841af1',
};
const recipeId = 'c799e334-67dc-47f3-82a9-6ac1bfbbc03b';
const fp = 'a'.repeat(32);
const base: Base = {
  recipe_id: recipeId, product_id: 'p', organization_id: 'org', name: 'Crema pasticcera', ingredient_name: 'Crema',
  is_active: true, yield_per_batch: 5, expiry_days: 2, unit: 'kg', available: 2.5, on_hand: 5,
  first_expiry: '2026-12-03', lot_number: 'SL-20261202-AAAAAAAA', expiry_date: '2026-12-04',
  quantity: 3, unit_cost: 2, unit_price: 2, inputs: [], created_at: null,
};
const payload = { recipeId, doses: 2, actual: 8250, unit: 'g' as const };
const coverage = {
  ingredientProductId: 'milk', ledgerQuantity: 10, lotsQuantity: 10, unit: 'l' as const,
  expiredQuantity: 1, openLots: 2, unattributedQuantity: 0, lotsExcessQuantity: 0,
};

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://example.test');
  vi.mocked(listBases).mockResolvedValue([{ ...base }]);
  vi.mocked(getRecipeFingerprint).mockResolvedValue(fp);
  vi.mocked(computePlanRequirements).mockResolvedValue([{
    ingredientProductId: 'milk', ingredientName: 'Latte', unit: 'l', totalRequired: 8, currentStock: 10,
    status: 'ok', shortage: 0, excluded: [],
  }]);
  vi.mocked(getLotCoverage).mockResolvedValue([coverage]);
});
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

describe('Semilavorati nella chat del sito e su Telegram', () => {
  it('distingue la scorta utilizzabile dalla giacenza e dal totale prodotto nel lotto', async () => {
    const reply = await preparations.answer({ recipeId }, ctx);
    if (Array.isArray(reply)) throw new Error('Manca la scheda del semilavorato');
    const text = reply.lines.join(' ');
    expect(text).toContain('Crema pasticcera · 2,5 kg disponibili');
    expect(text).toContain('prima scadenza 03/12/2026');
    expect(text).toContain('5 kg per dose');
    expect(text).toContain('Giacenza registrata 5 kg');
    expect(text).toContain('Ultimo lotto SL-20261202-AAAAAAAA · prodotti 3 kg · scadenza 04/12/2026 · €2,00/kg');
    expect(text).toContain('/production?base=' + recipeId + '#semilavorati');
    expect(reply.offers).toEqual([{ actionId: 'production.allergens', label: 'Allergeni del lotto', payload: { lot: base.lot_number } }]);
    expect(postBase).not.toHaveBeenCalled();
  });

  it('non inventa un costo o una scheda per una base senza lotti', async () => {
    vi.mocked(listBases).mockResolvedValue([{ ...base, lot_number: null, expiry_date: null, available: 0,
      on_hand: 0, first_expiry: null, unit_cost: null, quantity: null }]);
    const reply = await preparations.answer({}, ctx);
    expect(reply).toMatchObject({ offers: [], lines: expect.arrayContaining(['Nessun lotto registrato.']) });
    expect(JSON.stringify(reply)).not.toContain('€');
    vi.mocked(listBases).mockResolvedValue([]);
    expect(await preparations.answer({}, ctx)).toEqual([expect.stringContaining('Non ci sono semilavorati')]);
    expect(await makePreparation.preview(payload, ctx)).toMatchObject({ kind: 'blocked' });
  });

  it('un esempio da copiare non trasforma 1250 g in 1,25 g', async () => {
    vi.mocked(listBases).mockResolvedValue([{ ...base, unit: 'g', yield_per_batch: 1250 }]);
    const reply = await preparations.answer({}, ctx);
    expect(JSON.stringify(reply)).toContain('1 dose di Crema pasticcera, ottenuti 1250 g');
  });

  it('accetta dosi frazionarie e rifiuta dosi troppo precise, pezzi non interi, unità ignote o campi estranei', () => {
    expect(makePreparation.schema.safeParse(payload).success).toBe(true);
    expect(makePreparation.schema.safeParse({ ...payload, doses: 1.5 }).success).toBe(true);
    for (const change of [{ doses: 0.00001 }, { actual: -3 }, { actual: 1.4, unit: 'pz' }, { unit: 'casse' }, { requestKey: ctx.requestKey }]) {
      expect(makePreparation.schema.safeParse({ ...payload, ...change }).success).toBe(false);
    }
    expect(preparations.schema.safeParse({ recipeId, organization: 'altra' }).success).toBe(false);
  });

  it('mostra il calcolo prima del carico e apre gli allergeni del lotto restituito dalla scrittura', async () => {
    const preview = await makePreparation.preview(payload, ctx);
    if (preview.kind !== 'ready') throw new Error('Manca il riepilogo');
    const text = preview.lines.join(' ');
    expect(text).toContain('2 dosi · resa prevista 10 kg');
    expect(text).toContain('Carico in magazzino 8,25 kg · scadenza 04/12/2026');
    expect(text).toContain('Latte · 8 l');
    expect(computePlanRequirements).toHaveBeenCalledWith([{ recipeId, batchCount: 2 }]);
    expect(postBase).not.toHaveBeenCalled();

    const lot = 'SL-20261202-BBBBBBBB';
    vi.mocked(postBase).mockResolvedValue({ quantity: 8.25, unit: 'kg', lot_number: lot, expiry_date: '2026-12-04', unit_cost: 1 });
    const first = await makePreparation.apply(preview.resolved, ctx);
    const replay = await makePreparation.apply(preview.resolved, ctx);
    const args = { p_recipe: recipeId, p_doses: 2, p_actual: 8.25, p_key: ctx.requestKey, p_expected: `${fp}|5|2|${TODAY}` };
    expect(postBase).toHaveBeenNthCalledWith(1, args);
    expect(postBase).toHaveBeenNthCalledWith(2, args);
    expect(makePreparation.idempotent).toBe(true);
    expect(first.next).toEqual({ actionId: 'production.allergens', payload: { lot } });
    expect(first.lines.join(' ')).toContain('/production?lotto=' + lot + '#etichette');
    expect(replay.next).toEqual(first.next);
  });

  it('cambia l’impronta al cambio della resa e del giorno', async () => {
    const preview = await makePreparation.preview(payload, ctx);
    vi.mocked(listBases).mockResolvedValue([{ ...base, yield_per_batch: 4.5, expiry_days: 0 }]);
    const next = await makePreparation.preview(payload, { ...ctx, today: '2026-12-03' });
    if (next.kind !== 'ready' || preview.kind !== 'ready') throw new Error('Manca il riepilogo');
    expect(next.resolved.input.expected).not.toBe(preview.resolved.input.expected);
    expect(next.resolved.input.expected).toBe(`${fp}|4.5|0|2026-12-03`);
    expect(next.lines.join(' ')).toContain('scadenza 03/12/2026');
  });

  it('impedisce i carichi con unità incompatibili o troppo piccole e con scorta scaduta', async () => {
    expect(await makePreparation.preview({ ...payload, unit: 'l' }, ctx)).toMatchObject({ kind: 'blocked' });
    expect(await makePreparation.preview({ ...payload, actual: 0.01 }, ctx)).toMatchObject({ kind: 'blocked' });
    vi.mocked(getLotCoverage).mockResolvedValue([{ ...coverage, expiredQuantity: 3 }]);
    expect(await makePreparation.preview(payload, ctx)).toMatchObject({ kind: 'blocked', message: expect.stringContaining('servono 8 l, disponibili 7 l') });
    expect(postBase).not.toHaveBeenCalled();
  });

  it('tratta una ricevuta illeggibile come esito incerto e recuperabile', async () => {
    const preview = await makePreparation.preview(payload, ctx);
    if (preview.kind !== 'ready') throw new Error('Manca il riepilogo');
    vi.mocked(postBase).mockResolvedValue(null);
    await expect(makePreparation.apply(preview.resolved, ctx)).rejects.toBeInstanceOf(DatabaseError);
  });
});
