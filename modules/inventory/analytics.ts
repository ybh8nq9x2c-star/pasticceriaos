import { addDays, businessToday } from '@/lib/business-calendar';
import { AuthError } from '@/lib/errors';
import { requireOrgId } from '@/modules/identity/service';
import { getAccountType } from '@/modules/identity/workspace';
import { listBases, preparationInputs } from '@/modules/production/preparation-repository';
import { listInventoryStockFull } from '@/modules/reporting/repository';
import { listLotReview } from './repository';
import { listAnalyticsCounter, listAnalyticsLotCosts, listAnalyticsRequirements } from './analytics-repository';
import { stockAnalytics, type StockAnalytics } from './analytics-model';

export type { StockAnalytics, StockBand, StockLot } from './analytics-model';

async function openPlans(orgId: string, today: string, reviews: ReturnType<typeof listLotReview>) {
  const [requirements, rows] = await Promise.all([
    listAnalyticsRequirements(orgId, today, addDays(today, 7)), reviews,
  ]);
  if (!requirements.length) return { requirements, bases: [], inputs: [] };
  // La verifica dei lotti indica già quali prodotti sono basi. Un ingrediente
  // assente dalla verifica potrebbe essere una base esaurita, da preparare.
  const kinds = new Map(rows.map((row) => [row.id, row.isPreparation]));
  if (requirements.every((row) => kinds.get(row.ingredientProductId) === false)) {
    return { requirements, bases: [], inputs: [] };
  }
  if (requirements.some((row) => kinds.get(row.ingredientProductId))) {
    const [bases, inputs] = await Promise.all([listBases(orgId), preparationInputs(orgId)]);
    return { requirements, bases, inputs };
  }
  const bases = await listBases(orgId);
  const ingredients = new Set(requirements.map((row) => row.ingredientProductId));
  const inputs = bases.some((base) => ingredients.has(base.product_id)) ? await preparationInputs(orgId) : [];
  return { requirements, bases, inputs };
}

/** Stessa lettura per pagina e canali. Non accetta parametri di organizzazione o di ruolo. */
export async function getStockAnalytics(view: 'summary' | 'detail' = 'detail'): Promise<StockAnalytics> {
  const [orgId, accountType] = await Promise.all([requireOrgId(), getAccountType()]);
  if (accountType !== 'customer') throw new AuthError('Analisi disponibile solo per la pasticceria.');
  const today = businessToday();
  const reviews = listLotReview(orgId);
  const [stock, details, plans, counter] = await Promise.all([
    listInventoryStockFull(orgId),
    reviews.then(async (rows) => {
      const ids = rows.flatMap((row) => row.isPreparation ? row.lots.map((lot) => lot.id) : []);
      const costs = ids.length ? await listAnalyticsLotCosts(orgId, ids).catch(() => null) : new Map<string, number>();
      return { reviews: rows, costs };
    }),
    openPlans(orgId, today, reviews).catch(() => null),
    view === 'detail' ? listAnalyticsCounter(orgId).catch(() => null) : null,
  ]);
  const result = stockAnalytics({ today, stock, ...details, plans, counter });
  return view === 'summary' ? { ...result, lots: [] } : result;
}
