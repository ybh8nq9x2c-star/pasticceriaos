import { z } from 'zod';
import { businessToday } from '@/lib/business-calendar';
import { requireOrgId } from '@/modules/identity/service';
import {
  allergenSummary, declarationSchema, recipeReviewSchema,
  type Declaration, type RecipeReview, type LotLabel,
} from './allergens';
import * as repo from './allergen-repository';

const id = z.string().uuid();
const common = {
  reviewedAt: z.string().nullable(), revision: z.string(), stale: z.boolean(), traces: z.array(z.string()),
};
const declaration = z.object({
  ...common, composition: z.string(), source: z.string(), contains: z.array(z.string()),
});
const recipeReview = z.object({ ...common, expiryDays: z.number().int().nullable() });

export async function getDeclaration(productId: string): Promise<Declaration | null> {
  await requireOrgId();
  return declaration.nullable().parse(await repo.review(id.parse(productId), false));
}

export async function getRecipeReview(recipeId: string): Promise<RecipeReview | null> {
  await requireOrgId();
  return recipeReview.nullable().parse(await repo.review(id.parse(recipeId), true));
}

export async function saveDeclaration(raw: unknown) {
  await requireOrgId();
  const data = declarationSchema.parse(raw);
  await repo.saveReview({
    p_id: data.id, p_recipe: false, p_reviewed: true, p_revision: data.revision,
    p_composition: data.composition, p_source: data.source, p_contains: data.contains, p_traces: data.traces,
  });
}

export async function saveRecipeReview(raw: unknown) {
  await requireOrgId();
  const data = recipeReviewSchema.parse(raw);
  await repo.saveReview({
    p_id: data.id, p_recipe: true, p_reviewed: true, p_revision: data.revision,
    p_days: data.expiryDays, p_contains: [], p_traces: data.traces,
  });
}

export async function getRecipeAllergens(recipeId: string) {
  await requireOrgId();
  return allergenSummary(await repo.preview(id.parse(recipeId)));
}

function lotLabel(row: repo.LotRow): LotLabel {
  const { contains, traces, ingredients, issues } = allergenSummary(row.evidence);
  return {
    id: row.id, recipeId: row.recipe_id, name: row.name, lot: row.lot_code, producedOn: row.produced_on,
    expiresOn: row.expires_on, kind: z.enum(['base', 'finished']).parse(row.kind),
    contains, traces, ingredients, issues,
  };
}

export async function listLotLabels(recipeIds?: string[]): Promise<LotLabel[]> {
  const org = await requireOrgId();
  const rows = recipeIds === undefined ? await repo.latestLots(org)
    : await repo.counterLots(org, [...new Set(z.array(id).parse(recipeIds))], businessToday());
  return rows.map(lotLabel);
}

// Anche per i semilavorati. Si filtra prima del limite, così un lotto di una ricetta
// prodotta di rado compare anche se le ultime 50 registrazioni riguardano altre ricette.
export async function recentLotLabels(filter: { recipeId?: string; producedOn?: string }): Promise<LotLabel[]> {
  const org = await requireOrgId();
  const data = z.object({ recipeId: id.optional(), producedOn: z.string().date().optional() }).strict().parse(filter);
  return (await repo.latestLots(org, data)).map(lotLabel);
}

export async function searchLotLabels(raw: string): Promise<LotLabel[]> {
  const org = await requireOrgId();
  const code = z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{1,64}$/).safeParse(raw);
  if (!code.success) return [];
  const row = await repo.lotByCode(org, code.data);
  return row ? [lotLabel(row)] : [];
}

export async function getLotLabel(lotId: string): Promise<LotLabel | null> {
  const org = await requireOrgId();
  const row = await repo.findLot(org, id.parse(lotId));
  return row ? lotLabel(row) : null;
}
