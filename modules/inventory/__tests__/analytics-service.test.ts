import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getStockAnalytics } from '../analytics';

const repo = vi.hoisted(() => ({
  stock: vi.fn(), review: vi.fn(), plans: vi.fn(), counter: vi.fn(), costs: vi.fn(),
  currentOrg: vi.fn(), workspace: vi.fn(), bases: vi.fn(), inputs: vi.fn(),
}));
vi.mock('@/modules/identity/service', () => ({ requireOrgId: repo.currentOrg }));
vi.mock('@/modules/identity/workspace', () => ({ getAccountType: repo.workspace }));
vi.mock('@/modules/production/preparation-repository', () => ({ listBases: repo.bases, preparationInputs: repo.inputs }));
vi.mock('@/modules/reporting/repository', () => ({ listInventoryStockFull: repo.stock }));
vi.mock('../repository', () => ({ listLotReview: repo.review }));
vi.mock('../analytics-repository', () => ({
  listAnalyticsCounter: repo.counter, listAnalyticsLotCosts: repo.costs, listAnalyticsRequirements: repo.plans,
}));

const review = {
  id: 'id', name: 'Base', balance: 2, unit: 'kg', tracked: 2, untracked: 0, isPreparation: true,
  lots: [{ id: 'L1', lot: 'crema', unit: 'kg', remaining: 2, expiry: '2026-10-25' }],
};
const need = {
  planStatus: 'draft', planDate: '2026-10-25', ingredientProductId: 'id', totalRequired: 1, unit: 'kg',
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-24T22:30:00Z')); // 00:30 del 25 a Roma
  repo.currentOrg.mockResolvedValue('org');
  repo.workspace.mockResolvedValue('customer');
  repo.stock.mockResolvedValue([{
    ingredientProductId: 'id', ingredientName: 'Base', unit: 'kg', currentQuantity: 2,
    unitPrice: 3, stockValue: 6, stockStatus: 'ok',
  }]);
  repo.review.mockResolvedValue([review]);
  repo.costs.mockResolvedValue(new Map([['L1', 4]]));
  repo.plans.mockResolvedValue([]);
  repo.counter.mockResolvedValue([]);
});

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('Accesso e indisponibilità delle fonti delle scadenze', () => {
  it.each(['supplier', null])('nega la lettura prima di interrogare il magazzino del workspace %s', async account => {
    repo.workspace.mockResolvedValue(account);
    await expect(getStockAnalytics()).rejects.toThrow();
    expect(repo.review).not.toHaveBeenCalled();
    expect(repo.stock).not.toHaveBeenCalled();
    expect(repo.plans).not.toHaveBeenCalled();
    expect(repo.counter).not.toHaveBeenCalled();
  });

  it('legge solo la pasticceria verificata e usa giorni civili di Roma anche a cavallo del cambio d’ora', async () => {
    const result = await getStockAnalytics();
    expect(repo.stock).toHaveBeenCalledWith('org');
    expect(repo.review).toHaveBeenCalledWith('org');
    expect(repo.costs).toHaveBeenCalledWith('org', ['L1']);
    expect(repo.plans).toHaveBeenCalledWith('org', '2026-10-25', '2026-11-01');
    expect(repo.counter).toHaveBeenCalledWith('org');
    expect(repo.inputs).not.toHaveBeenCalled();
    expect(result).toMatchObject({ balanceCents: 600, todayUncoveredCents: 800, plansAvailable: true });
  });

  it('conserva il costo di lotto se non rispondono i piani o il banco', async () => {
    repo.plans.mockRejectedValue(new Error('piani'));
    repo.counter.mockRejectedValue(new Error('banco'));
    expect(await getStockAnalytics()).toMatchObject({
      balanceCents: 600, expiring: { valueCents: 800, count: 1 }, plansAvailable: false,
      todayUncoveredCents: null, plannedCents: null, uncoveredCents: null, counter: null,
    });
  });

  it('in sintesi conserva i totali senza leggere il banco né inviare le righe dei lotti', async () => {
    repo.counter.mockResolvedValue([{ recipeId: 'r', name: 'Torta', quantity: 3 }]);
    const summary = await getStockAnalytics('summary');
    expect(repo.counter).not.toHaveBeenCalled();
    expect(repo.review).toHaveBeenCalledTimes(1);
    const detail = await getStockAnalytics();
    expect(detail.counter).toHaveLength(1);
    expect(detail.lots).toHaveLength(1);
    expect(summary).toEqual({ ...detail, lots: [], counter: null });
  });

  it('con soli ingredienti già identificati evita la lettura delle basi e conserva gli impieghi', async () => {
    repo.review.mockResolvedValue([{ ...review, isPreparation: false }]);
    repo.plans.mockResolvedValue([need]);
    expect(await getStockAnalytics('summary')).toMatchObject({
      todayUncoveredCents: 300, plannedCents: 300, plansAvailable: true,
    });
    expect(repo.bases).not.toHaveBeenCalled();
    expect(repo.inputs).not.toHaveBeenCalled();
  });

  it('per una base identificata legge in parallelo ricette e ingredienti, una volta sola', async () => {
    repo.plans.mockResolvedValue([need]);
    repo.bases.mockImplementation(async () => {
      await Promise.resolve();
      expect(repo.inputs).toHaveBeenCalledWith('org');
      return [{ product_id: 'id', recipe_id: 'r', unit: 'kg', on_hand: 2, yield_per_batch: 2 }];
    });
    repo.inputs.mockResolvedValue([]);
    expect(await getStockAnalytics()).toMatchObject({ todayUncoveredCents: 400, plansAvailable: true });
    expect(repo.review).toHaveBeenCalledTimes(1);
    expect(repo.inputs).toHaveBeenCalledTimes(1);
    expect(repo.bases).toHaveBeenCalledTimes(1);
  });

  it('non tratta come materia prima una base esaurita che manca nella verifica dei lotti', async () => {
    repo.review.mockResolvedValue([{ ...review, isPreparation: false }]);
    repo.plans.mockResolvedValue([{ ...need, ingredientProductId: 'crema' }]);
    repo.bases.mockResolvedValue([{
      product_id: 'crema', recipe_id: 'r', is_active: true, unit: 'kg', on_hand: 0, yield_per_batch: 2, expiry_days: 1,
    }]);
    repo.inputs.mockResolvedValue([{ product_id: 'crema', input_id: 'id', required: 1, unit: 'kg' }]);
    expect(await getStockAnalytics('summary')).toMatchObject({ todayUncoveredCents: 300, plansAvailable: true });
    expect(repo.inputs).toHaveBeenCalledWith('org');
  });

  it('non sostituisce un costo di lotto mancante con l’ultimo costo del catalogo', async () => {
    repo.costs.mockRejectedValue(new Error('lavorazioni'));
    expect(await getStockAnalytics()).toMatchObject({
      balanceCents: 600, expiring: { valueCents: null, count: 1, unpriced: 1 }, todayUncoveredCents: null,
    });
  });

  it('la lettura fallita dei lotti non diventa una lista vuota', async () => {
    repo.review.mockRejectedValue(new Error('lotti illeggibili'));
    await expect(getStockAnalytics()).rejects.toThrow('lotti illeggibili');
  });
});
