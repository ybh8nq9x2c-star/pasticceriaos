import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionContext } from '../contract';
import { ovenCheckRead } from '../handlers/oven';
import { coverage } from '../handlers/coverage';
import { planCheck } from '../handlers/simulation';
import { computePlanRequirements, loadSimulationWorld } from '@/modules/production/service';

// I gestori e le letture di produzione sono reali. Si simulano le fonti esterne.
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({}));
vi.mock('@/modules/identity/service', () => ({ requireOrgId: async () => 'org' }));
vi.mock('@/modules/customers/service', () => ({ getPickupSummary: async () => ({ orders: [] }) }));
vi.mock('@/modules/ordering/service', () => ({ listOpenOrderLines: async () => [] }));
vi.mock('@/modules/reporting/service', () => ({}));
vi.mock('@/modules/sales/counter-service', () => ({}));
vi.mock('@/modules/production/repository', () => ({
  getPlanByDate: async () => null,
  listOpenPlansFrom: async () => [],
  getSimulationRecipes: async () => [recipe],
  getRegisteredStock: async () => ({ burro: 4.75 }),
  getCoverageData: async () => ({ recipes: [recipe], stockById: new Map([['burro', 4.75]]) }),
  getOvenProfile: async () => ({ piecesPerLoad: 30, prepMinutes: 20, restMinutes: 60, bakeMinutes: 20 }),
  listOvens: async () => [{ id: 'oven', name: 'Forno', capacityLoads: 2 }],
  listOccupations: async () => [],
}));
vi.mock('@/modules/production/preparation-repository', () => ({
  planningLots: (...args: unknown[]) => lots(...args), availableBases: async () => [],
}));

const lots = vi.fn();
const recipeId = 'c0d1391e-1bda-4a14-9be6-11aa190ff309';
const recipe = {
  id: recipeId, name: 'Brioche', piecesPerBatch: 20, portionsPerBatch: 20,
  ingredients: [{ product: { id: 'burro', name: 'Burro', unit: 'kg' }, quantity: 500, unit: 'g' }],
};
const today = '2026-12-14';
const date = '2026-12-15';
const ctx = { today, now: new Date('2026-12-14T05:30:00Z'), catalog: { recipes: [recipe] } } as ActionContext;
const lot = { ingredient_product_id: 'burro', quantity_remaining: 2000, unit: 'g', expiry_date: '2026-12-13' };
const oven = async (pieces: number) => {
  const result = await ovenCheckRead.answer({ recipeId, date, time: '07:30', pieces }, ctx);
  return (Array.isArray(result) ? result : result.lines).join('\n');
};

describe('Telegram e sito · ingredienti per le brioche delle 7.30', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(ctx.now);
    lots.mockReset().mockResolvedValue([lot]);
  });
  afterEach(() => vi.useRealTimers());

  it('su 4,75 kg di burro ne esclude 2 e indica la mancanza anche se il forno è libero', async () => {
    const text = await oven(120);
    expect(text).toContain('per 120 brioche mancano 250 g di burro');
    expect(text).toContain('Di burro servono 3 kg. Puoi usarne 2,75 kg. Ho escluso 2 kg');
    expect(text).toContain('Orario: sì');
    expect(text).not.toMatch(/ingredienti bastano|1,75 kg/);
    expect(lots).toHaveBeenCalledWith('org', ['burro']);
    expect(await oven(60)).toContain('di burro restano 1,25 kg');
  });

  it('sei dosi richiedono la stessa quantità sia nella verifica della ricetta sia in bozza', async () => {
    const checked = await coverage.answer({ items: [{ recipeId, batches: 6 }] }, ctx);
    const text = (Array.isArray(checked) ? checked : checked.lines).join('\n');
    expect(text).toContain('Bastano per 5 dosi');
    expect(text).toContain('disponibili 2,75 kg (esclusi 2 kg già scaduti) → mancano 250 g');
    const proposal = await planCheck.preview({ planDate: date, items: [{
      recipeId, recipeName: recipe.name, batchCount: 6, requestedPieces: null, piecesPerBatch: 20, line: '6 dosi di brioche',
    }] }, ctx);
    expect(proposal).toMatchObject({
      kind: 'ready', title: 'Per 6 dosi di Brioche mancano 250 g di burro',
      confirmLabel: 'Salva in bozza', resolved: { short: ['250 g di burro'] },
    });
  });

  it('cambia l’impronta quando la scadenza passa da oggi al giorno della produzione', async () => {
    const request = { planDate: date, recipeIds: [recipeId] };
    lots.mockResolvedValue([{ ...lot, expiry_date: today }]);
    const plan = [{ recipeId, batchCount: 6 }];
    expect(await computePlanRequirements(plan)).toMatchObject([{ currentStock: 4.75, shortage: 0 }]);
    expect(await computePlanRequirements(plan, date)).toMatchObject([{ currentStock: 2.75, shortage: 0.25 }]);
    const before = await loadSimulationWorld(request);
    expect(before.world.expired).toEqual({ burro: 2 });
    lots.mockResolvedValue([{ ...lot, expiry_date: date }]);
    const after = await loadSimulationWorld(request);
    expect(after.world.expired).toBeUndefined();
    expect(after.fingerprint).not.toBe(before.fingerprint);
    expect(await oven(120)).toContain('di burro restano 1,75 kg');
  });

  it('una lettura lotti incompleta interrompe la verifica', async () => {
    lots.mockRejectedValue(new Error('lettura interrotta'));
    await expect(oven(120)).rejects.toThrow('lettura interrotta');
    await expect(coverage.answer({}, ctx)).rejects.toThrow('lettura interrotta');
  });
});
