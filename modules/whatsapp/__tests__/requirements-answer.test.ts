// La risposta di `production.requirements` («che cosa manca per il piano di domani?»): il fabbisogno del piano
// confrontato con il magazzino a precisione piena e scritto per intero. Il calcolo è quello vero
// (modules/production/requirements.ts); finto è solo il servizio che legge piano, ricette e saldi.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { aggregateLiveRequirements, type RecipeBomForReq } from '@/modules/production/requirements';

vi.mock('server-only', () => ({}));
const getPlanForDate = vi.fn();
const computePlanRequirements = vi.fn();
vi.mock('@/modules/production/service', () => ({
  getPlanForDate: (...args: unknown[]) => getPlanForDate(...args),
  computePlanRequirements: (...args: unknown[]) => computePlanRequirements(...args),
}));
vi.mock('@/modules/inventory/service', () => ({}));
vi.mock('@/modules/reporting/service', () => ({}));
vi.mock('@/modules/sales/service', () => ({}));
vi.mock('@/modules/sales/analytics', () => ({}));

import { requirements } from '../handlers/production';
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
  computePlanRequirements.mockImplementation(async (items: { recipeId: string; batchCount: number }[]) =>
    aggregateLiveRequirements(rows.map(([r]) => r), new Map(items.map((i) => [i.recipeId, i.batchCount])), new Map(Object.entries(stock))));
}
const answer = async () => (await requirements.answer(requirements.schema.parse({ date: TOMORROW }) as never, ctx)).join('\n');

beforeEach(() => { getPlanForDate.mockReset(); computePlanRequirements.mockReset(); });

describe('fabbisogno del piano con scorte in kg e dosi in grammi', () => {
  it('0,4 g con saldo zero e due dosi da 1,4 g con 2 g: entrambi mancano, e le quantità si leggono', async () => {
    plan([[glassa, 1], [frollini, 2]], { vaniglia: 0, cannella: 0.002 });
    const out = await answer();
    expect(out).toContain('• Vaniglia Bourbon: servono 0,0004 kg, in magazzino 0 kg → mancano 0,0004 kg');
    expect(out).toContain('• Cannella: servono 0,0028 kg, in magazzino 0,002 kg → mancano 0,0008 kg');
    expect(out).toMatch(/Mancano 2 ingredienti\./);
    expect(out).not.toMatch(/Il magazzino copre tutto/);
  });

  it('una dose da 1,4 g con 2 g basta; i numeri di sempre non cambiano; il rumore dei float non è una mancanza', async () => {
    plan([[frollini, 1], [brioche, 3], [sciroppo, 1], [bagna, 1]], { cannella: 0.002, burro: 1.5, zucchero: 0.3 });
    const out = await answer();
    expect(out).toContain('• Cannella: servono 0,0014 kg, in magazzino 0,002 kg');
    expect(out).toContain('• Burro: servono 1,5 kg, in magazzino 1,5 kg');
    expect(out).toContain('• Zucchero: servono 0,3 kg, in magazzino 0,3 kg');
    expect(out).not.toMatch(/mancano/);
    expect(out).toMatch(/Il magazzino copre tutto\./);
  });
});
