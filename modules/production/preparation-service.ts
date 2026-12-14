import { businessToday } from '@/lib/business-calendar';
import { DatabaseError } from '@/lib/errors';
import type { IngredientRequirement } from '@/modules/reporting/types';
import { planPreparations } from './preparation-plan';
import { requireOrgId } from '@/modules/identity/service';
import { formatQuantityFull } from '@/lib/units';
import { formatUnitPrice } from '@/lib/price-format';
import { makePreparationSchema, preparationSchema, preparationReceipt } from './preparation-schemas';
import * as repo from './preparation-repository';

export async function getPreparationForProduct(productId: string) {
  return repo.findBase(await requireOrgId(), productId);
}

export async function listPreparations() {
  const rows = await repo.listBases(await requireOrgId());
  return rows.sort((a,b) => a.name.localeCompare(b.name, 'it'));
}

export async function getPreparationPlan(requirements: IngredientRequirement[]) {
  const org = await requireOrgId();
  const today = businessToday();
  const bases = requirements.length ? await repo.listBases(org) : [];
  const products = new Set(bases.map(b => b.product_id));
  if (!requirements.some(r => products.has(r.ingredientProductId))) {
    const ids = [...new Set(requirements.map(r => r.ingredientProductId))];
    const lots = ids.length ? await repo.planningLots(org, ids) : [];
    const plan = planPreparations(requirements, [], [], lots, today);
    // Il riordino di più giorni somma le righe originali e usa una sola volta
    // il saldo al netto dei residui scaduti nel periodo.
    return { ...plan, productIds: [...products], purchasing: plan.direct };
  }
  const lines = await repo.preparationInputs(org);
  const lots = await repo.planningLots(org, [...new Set([...products, ...lines.map(l => l.input_id), ...requirements.map(r => r.ingredientProductId)])]);
  return planPreparations(requirements, bases, lines, lots, today);
}

export async function internalProductIds() {
  return new Set((await repo.availableBases(await requireOrgId())).map(b => b.product_id));
}

export async function applyUsableStock(org: string, stock: Map<string, number>) {
  for (const row of await repo.availableBases(org)) stock.set(row.product_id, row.available ?? 0);
}

export async function configurePreparation(raw: unknown) {
  await requireOrgId();
  const data = preparationSchema.parse(raw);
  await repo.setBase({ p_recipe: data.recipeId, p_unit: data.unit, p_yield: data.yieldPerBatch, p_days: data.expiryDays });
}

export async function makePreparation(raw: unknown) {
  return (await makePreparationWithReceipt(raw)).message;
}

// Il sito mostra il messaggio. L’agente usa anche il codice assegnato dalla stessa
// transazione per aprire la scheda del lotto, anche dopo un reinvio della conferma.
export async function makePreparationWithReceipt(raw: unknown) {
  await requireOrgId();
  const data = makePreparationSchema.parse(raw);
  const result = preparationReceipt.safeParse(await repo.postBase({
    p_recipe: data.recipeId, p_doses: data.doses, p_actual: data.actual, p_key: data.requestKey,
    p_expected: data.expected, p_usage: data.usage,
  }));
  // Un esito illeggibile dopo la chiamata non prova che il carico sia fallito.
  if (!result.success || result.data.quantity !== data.actual || !result.data.lot_number.trim()) {
    throw new DatabaseError('Non ho potuto verificare la ricevuta del semilavorato.');
  }
  const receipt = result.data;
  const price = receipt.unit_cost == null ? 'Costo non disponibile. Manca almeno un prezzo.'
    : formatUnitPrice(receipt.unit_cost, receipt.unit);
  const action = receipt.replayed ? 'Carico già registrato' : 'Carico registrato';
  const message = `${action} · ${formatQuantityFull(receipt.quantity)} ${receipt.unit} · lotto ${receipt.lot_number} · scadenza ${receipt.expiry_date.split('-').reverse().join('/')} · ${price}`;
  return { message, receipt };
}
