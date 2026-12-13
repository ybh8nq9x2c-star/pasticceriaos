import { expect, it, vi } from 'vitest';
import { CATALOG, TODAY } from './fixtures';
import type { ActionContext } from '../contract';
import { planComplete, quickProduce } from '../handlers/production';

vi.mock('server-only', () => ({}));
const getUsageRecipe = vi.hoisted(() => vi.fn());
vi.mock('@/modules/production/service', () => ({
  getPlanForDate: async () => ({ id: 'p', status: 'draft', items: [] }),
  getUsageRecipe,
  getDailyRuns: async () => [],
  getPlanPreflight: async () => ({
    exceptions: [{kind: 'unit_incompatible', recipeId: 'r', recipeName: 'Frolla'}],
  }),
}));

const ctx: ActionContext = {
  today: TODAY, now: new Date(`${TODAY}T08:00:00Z`), userId: 'u', organizationId: 'o', catalog: CATALOG,
  source: null, requestKey: '00000000-0000-4000-8000-000000000000',
};

const item = {recipeId: 'r', recipeName: 'Crema', batchCount: 2, line: 'Crema', requestedPieces: null, piecesPerBatch: 12};
const current = {
  recipeId: 'r', name: 'Crema al limone', output: 15, fingerprint: 'f'.repeat(32),
  lines: [{ id: 'i', name: 'Farina', quantity: 150, unit: 'g', stockUnit: 'kg' }],
};

it('non offre una conferma della rapida per una ricetta vuota', async () => {
  getUsageRecipe.mockResolvedValueOnce({current: {...current, lines: []}});
  const result = await quickProduce.preview({items: [item]}, ctx);
  expect(result).toMatchObject({kind: 'blocked', message: expect.stringContaining('Crema')});
});

it('mostra e porta alla conferma nome, resa e impronta della versione letta insieme agli ingredienti', async () => {
  getUsageRecipe.mockClear().mockResolvedValueOnce({current});
  const result = await quickProduce.preview({items: [item]}, ctx);
  expect(getUsageRecipe).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({
    kind: 'ready',
    lines: expect.arrayContaining([expect.stringContaining('Crema al limone · 2 dosi · 30 a banco')]),
    resolved: {items: [{recipeName: current.name, expected: 30, fingerprint: current.fingerprint}]},
  });
});

it('non usa dosi ricavate da una resa superata se in chat sono stati indicati i pezzi', async () => {
  getUsageRecipe.mockResolvedValueOnce({current});
  const result = await quickProduce.preview({items: [{...item, requestedPieces: 15}]}, ctx);
  expect(result).toMatchObject({kind: 'blocked', message: expect.stringContaining('quante dosi')});
});

it('senza versione non presenta il riepilogo', async () => {
  getUsageRecipe.mockResolvedValueOnce(null);
  const result = await quickProduce.preview({items: [item]}, ctx);
  expect(result).toMatchObject({kind: 'blocked', message: expect.stringContaining('verificare la versione')});
});

it('prima della chiusura del piano segnala la ricetta da correggere', async () => {
  const result = await planComplete.preview({planDate: TODAY}, ctx);
  expect(result).toMatchObject({kind: 'blocked', message: expect.stringContaining('Frolla')});
});
