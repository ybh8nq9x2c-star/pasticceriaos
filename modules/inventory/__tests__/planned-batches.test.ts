import { expect, it, vi } from 'vitest';
import { READ_PAGE } from '@/lib/supabase/paging';
import { createClient } from '@/lib/supabase/server';
import { listPlannedOutputLines, listPlannedUseLines } from '../repository';
import { finishedFuture, plannedUse } from '../answer';

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

const today = '2026-12-16';
const item = {
  recipe_id: 'r', production_plan_id: 'p', batch_count: 2, posted_batch_count: 2,
  production_plans: { organization_id: 'org', plan_date: today, status: 'draft' },
};

it.each([
  { posted: 2, kg: 0, pieces: 0, plans: 0 },
  { posted: 1, kg: 1, pieces: 12, plans: 1 },
  { posted: 1.25, kg: 0.75, pieces: 9, plans: 1 },
])('in un piano aperto con $posted dosi già registrate su 2 calcola solo il residuo', async ({ posted, kg, pieces, plans }) => {
  const rows = [...Array(READ_PAGE).fill(item), { ...item, production_plan_id: 'p2', posted_batch_count: posted }];
  const query = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), gte: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
    range: (start: number, end: number) => Promise.resolve({ data: rows.slice(start, end + 1), error: null }),
  };
  const db = { from: (table: string) => table === 'recipe_ingredients'
    ? { ...query, range: async () => ({ data: [{ recipe_id: 'r', quantity: 1000, unit: 'g' }], error: null }) }
    : query };
  vi.mocked(createClient).mockResolvedValue(db as unknown as Awaited<ReturnType<typeof createClient>>);

  const ingredients = await listPlannedUseLines('org', 'flour', today);
  const finished = await listPlannedOutputLines('org', 'r', today, 12);
  expect(query.select).toHaveBeenCalledWith(expect.stringContaining('posted_batch_count'));
  expect(query.eq).toHaveBeenCalledWith('production_plans.organization_id', 'org');
  expect(plannedUse(ingredients, 'kg', today)).toMatchObject({ quantity: kg, planCount: plans });
  expect(finishedFuture([], finished, today)).toMatchObject({ plannedOutput: pieces, plannedPlans: plans });
});
