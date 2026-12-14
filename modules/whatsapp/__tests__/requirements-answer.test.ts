// La risposta di `production.requirements` («che cosa manca per il piano di domani?»): il fabbisogno del piano
// confrontato con il magazzino a precisione piena e scritto per intero. Il calcolo è quello vero
// (modules/production/requirements.ts). I servizi che leggono il piano, le scorte e le basi sono simulati.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aggregateLiveRequirements, type RecipeBomForReq } from '@/modules/production/requirements';

vi.mock('server-only', () => ({}));
const getPlanForDate = vi.fn();
const computePlanRequirements = vi.fn();
const createPlan = vi.fn();
const getIngredientRequirements = vi.fn();
const getPreparationPlan = vi.fn();
const internalProductIds = vi.fn();
vi.mock('@/modules/production/service', () => ({
  createPlan: (...args: unknown[]) => createPlan(...args),
  getPlanForDate: (...args: unknown[]) => getPlanForDate(...args),
  computePlanRequirements: (...args: unknown[]) => computePlanRequirements(...args),
}));
vi.mock('@/modules/inventory/service', () => ({}));
vi.mock('@/modules/reporting/service', () => ({
  getIngredientRequirements: (...args: unknown[]) => getIngredientRequirements(...args),
}));
vi.mock('@/modules/production/preparation-service', () => ({
  getPreparationPlan: (...args: unknown[]) => getPreparationPlan(...args),
  internalProductIds: () => internalProductIds(),
}));
vi.mock('@/modules/sales/service', () => ({}));
vi.mock('@/modules/sales/analytics', () => ({}));

import { planSet, planView, requirements } from '../handlers/production';
import type { ActionContext } from '../contract';
import { CATALOG, TODAY } from './fixtures';

const ctx: ActionContext = { today: TODAY, now: new Date(`${TODAY}T08:00:00Z`), userId: 'u', organizationId: 'o', catalog: CATALOG, source: null, requestKey: '00000000-0000-4000-8000-000000000000' };
const TOMORROW = '2026-12-03';
const vaniglia = { id: 'vaniglia', name: 'Vaniglia Bourbon', unit: 'kg' as const };
const cannella = { id: 'cannella', name: 'Cannella', unit: 'kg' as const };
const burro = { id: 'burro', name: 'Burro', unit: 'kg' as const };
const glassa: RecipeBomForReq = { id: 'glassa', ingredients: [{ quantity: 0.4, unit: 'g', product: vaniglia }] };
const frollini: RecipeBomForReq = { id: 'frollini', ingredients: [{ quantity: 1.4, unit: 'g', product: cannella }] };
const brioche: RecipeBomForReq = { id: 'brioche', ingredients: [{ quantity: 500, unit: 'g', product: burro }] };
// 0,1 kg + 0,2 kg dello stesso ingrediente: in virgola mobile 0,30000000000000004.
const zucchero = { id: 'zucchero', name: 'Zucchero', unit: 'kg' as const };
const sciroppo: RecipeBomForReq = { id: 'sciroppo', ingredients: [{ quantity: 0.1, unit: 'kg', product: zucchero }] };
const bagna: RecipeBomForReq = { id: 'bagna', ingredients: [{ quantity: 0.2, unit: 'kg', product: zucchero }] };

/** Un piano per domani con queste righe; il fabbisogno lo calcola `aggregateLiveRequirements` sui saldi dati. */
function plan(rows: [RecipeBomForReq, number][], stock: Record<string, number>) {
  getPlanForDate.mockResolvedValue({ id: 'p', planDate: TOMORROW, status: 'draft', items: rows.map(([r, n]) => ({ recipeId: r.id, recipeName: r.id, batchCount: n, totalPortions: n })) });
  const needs = aggregateLiveRequirements(rows.map(([r]) => r), new Map(rows.map(([r, n]) => [r.id, n])), new Map(Object.entries(stock)));
  getIngredientRequirements.mockResolvedValue(needs.map((r) => ({
    ...r, estimatedShortage: r.shortage, unitIncompatible: r.status === 'unit_incompatible',
  })));
}
const answer = async () => {
  const out = await requirements.answer(requirements.schema.parse({ date: TOMORROW }) as never, ctx);
  return (Array.isArray(out) ? out : out.lines).join('\n');
};

beforeEach(() => {
  vi.resetAllMocks();
  getPreparationPlan.mockImplementation(async (rows) => ({ steps: [], purchasing: rows }));
});
afterEach(() => { vi.unstubAllEnvs(); });

describe('piano di un giorno passato', () => {
  const date = '2026-12-01';
  const previous = async () => {
    const out = await planView.answer({ date }, ctx);
    return (Array.isArray(out) ? out : out.lines).join('\n');
  };
  it('distingue piano e dosi registrate e apre soltanto quel piano', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://laboratorio.example.test');
    const id = '11111111-1111-4111-8111-111111111111';
    getPlanForDate.mockResolvedValue({ id, status: 'in_progress', items: [{ recipeName: 'Brioche', batchCount: 3, postedBatchCount: 1 }] });
    const text = await previous();
    expect(getPlanForDate).toHaveBeenCalledWith(date);
    expect(text).toContain('Brioche · piano 3 dosi · registrate 1 · da controllare 2');
    expect(text).toContain('https://laboratorio.example.test/production/' + id);
    expect(text).toContain('secondo scarico');
    expect(createPlan).not.toHaveBeenCalled();
  });
  it('nessun arretrato presunto su piano completato o assente', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', '');
    getPlanForDate.mockResolvedValueOnce({ id: 'p', status: 'completed', items: [{ recipeName: 'Brioche', batchCount: 3, postedBatchCount: 3 }] })
      .mockResolvedValueOnce(null);
    const closed = await previous();
    expect(closed).toContain('già chiuso');
    expect(closed).not.toContain('da controllare');
    expect(await previous()).toContain('Non trovo un piano');
    expect(createPlan).not.toHaveBeenCalled();
  });
});

describe('fabbisogno del piano con scorte in kg e dosi in grammi', () => {
  it('0,4 g con saldo zero e due dosi da 1,4 g con 2 g: entrambi mancano, e le quantità si leggono', async () => {
    plan([[glassa, 1], [frollini, 2]], { vaniglia: 0, cannella: 0.002 });
    const out = await answer();
    expect(out).toContain('• Vaniglia Bourbon: servono 0,0004 kg, in magazzino 0 kg → mancano 0,0004 kg');
    expect(out).toContain('• Cannella: servono 0,0028 kg, in magazzino 0,002 kg → mancano 0,0008 kg');
    expect(out).toMatch(/mancano 2 ingredienti\./);
    expect(out).not.toMatch(/copre tutto/iu);
  });

  it('una dose da 1,4 g con 2 g basta; i numeri di sempre non cambiano; il rumore dei float non è una mancanza', async () => {
    plan([[frollini, 1], [brioche, 3], [sciroppo, 1], [bagna, 1]], { cannella: 0.002, burro: 1.5, zucchero: 0.3 });
    const out = await answer();
    // Coperto: una riga, nessun elenco di ciò che basta.
    expect(out).not.toMatch(/mancano|Cannella|Burro|Zucchero/);
    expect(out).toMatch(/il magazzino copre tutto\./);
  });
});

describe('semilavorati nel fabbisogno del piano', () => {
  const crema = { id: 'crema', name: 'Base · Crema', unit: 'kg' as const };
  const torta: RecipeBomForReq = { id: 'torta', ingredients: [{ quantity: 800, unit: 'g', product: crema }] };
  const steps = [
    { recipeId: 'pasta', name: 'Pasta di nocciole', unit: 'g', doses: 1, missing: 30, available: 20 },
    { recipeId: 'crema', name: 'Crema', unit: 'kg', doses: 2, missing: 0.6, available: 0.2 },
  ];

  it('mostra le basi in ordine di preparazione e apre la prima con le dosi giuste, senza ordinarle', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://forno.example/');
    plan([[torta, 1]], { crema: 0.2 });
    getPreparationPlan.mockResolvedValue({ steps, purchasing: [
      { ingredientName: 'Latte', unit: 'l', totalRequired: 1, estimatedShortage: 0 },
    ] });
    const out = await requirements.answer({ date: TOMORROW }, ctx);
    expect(getIngredientRequirements).toHaveBeenCalledWith('p');
    expect(getPreparationPlan).toHaveBeenCalledWith([expect.objectContaining({ ingredientProductId: 'crema', currentStock: 0.2 })]);
    expect(out).toMatchObject({ offers: [] });
    if (Array.isArray(out)) throw new Error('Atteso il riepilogo delle basi');
    expect(out.lines[1]).toBe('1. Pasta di nocciole · 1 dose · disponibili 20 g, mancano 30 g');
    expect(out.lines[2]).toBe('2. Crema · 2 dosi · disponibili 0,2 kg, mancano 0,6 kg');
    expect(out.lines.join('\n')).toContain('https://forno.example/production?base=pasta&dosi=1#semilavorati');
    expect(out.lines.join('\n')).not.toMatch(/Latte|copre tutto|ordina/iu);
  });

  it('propone solo le materie prime mancanti e indica il percorso se manca il dominio', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', '');
    plan([[torta, 1], [glassa, 1]], { crema: 0.2 });
    getPreparationPlan.mockResolvedValue({ steps, purchasing: [
      { ingredientName: 'Vaniglia Bourbon', unit: 'kg', totalRequired: 0.0012, estimatedShortage: 0.0004 },
    ] });
    const out = await requirements.answer({ date: TOMORROW }, ctx);
    expect(out).toMatchObject({ offers: [{ actionId: 'orders.from_plan', payload: { from: TOMORROW, to: TOMORROW } }] });
    if (Array.isArray(out)) throw new Error('Atteso il riepilogo delle basi');
    expect(out.lines.join('\n')).toContain('Vaniglia Bourbon · servono 0,0012 kg, mancano 0,0004 kg');
    expect(out.lines.join('\n')).toContain('Produzione › Semilavorati');
  });

  it('rispetta la disponibilità ricalcolata alla data del piano anche se il primo saldo basta', async () => {
    plan([[torta, 1]], { crema: 1 });
    getPreparationPlan.mockResolvedValue({ steps, purchasing: [] });
    const out = await answer();
    expect(out).toContain('Crema · 2 dosi');
    expect(out).not.toContain('copre tutto');
  });

  it('verifica le scadenze sul giorno del piano dopo il salvataggio, anche se oggi la base basta', async () => {
    getPlanForDate.mockResolvedValue(null);
    computePlanRequirements.mockResolvedValue([{ ingredientProductId: 'crema', shortage: 0 }]);
    internalProductIds.mockResolvedValue(new Set(['crema']));
    const item = { recipeId: 'torta', recipeName: 'Torta', batchCount: 1, line: 'Torta', requestedPieces: null, piecesPerBatch: 1 };
    const out = await planSet.preview({ planDate: TOMORROW, items: [item] }, ctx);
    if (out.kind !== 'ready') throw new Error('Attesa la bozza');
    createPlan.mockResolvedValue({ planDate: TOMORROW, items: [item] });
    const receipt = await planSet.apply(out.resolved, ctx);
    expect(receipt.next).toEqual({ actionId: 'production.requirements', payload: { date: TOMORROW } });
  });

  it.each(['completed', 'cancelled'])('nessuna preparazione per un piano %s', async (status) => {
    getPlanForDate.mockResolvedValue({ id: 'p', status });
    const out = await answer();
    expect(out).toMatch(/completato|annullato/u);
    expect(getIngredientRequirements).not.toHaveBeenCalled();
  });
});
