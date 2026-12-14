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

async function openPlans(orgId: string, today: string) {
  const requirements = await listAnalyticsRequirements(orgId, today, addDays(today, 7));
  if (!requirements.length) return { requirements, bases: [], inputs: [] };
  const bases = await listBases(orgId);
  const ingredients = new Set(requirements.map((row) => row.ingredientProductId));
  const inputs = bases.some((base) => ingredients.has(base.product_id)) ? await preparationInputs(orgId) : [];
  return { requirements, bases, inputs };
}

/** Stessa lettura per pagina e canali. Non accetta parametri di organizzazione o di ruolo. */
export async function getStockAnalytics(): Promise<StockAnalytics> {
  const [orgId, accountType] = await Promise.all([requireOrgId(), getAccountType()]);
  if (accountType !== 'customer') throw new AuthError('Analisi disponibile solo per la pasticceria.');
  const today = businessToday();
  const [stock, details, plans, counter] = await Promise.all([
    listInventoryStockFull(orgId),
    listLotReview(orgId).then(async (reviews) => {
      const ids = reviews.flatMap((row) => row.isPreparation ? row.lots.map((lot) => lot.id) : []);
      const costs = ids.length ? await listAnalyticsLotCosts(orgId, ids).catch(() => null) : new Map<string, number>();
      return { reviews, costs };
    }),
    openPlans(orgId, today).catch(() => null),
    listAnalyticsCounter(orgId).catch(() => null),
  ]);
  return stockAnalytics({ today, stock, ...details, plans, counter });
}
