import { addDays } from '@/lib/business-calendar';
import type { UnitOfMeasure } from '@/lib/database.types';
import { unitConversionFactor } from '@/lib/units';
import { toCents } from '@/modules/fiscal/vat';
import { planPreparations } from '@/modules/production/preparation-plan';
import { QUANTITY_EPS } from '@/modules/production/requirements';
import { stockOverviewFromRows } from '@/modules/reporting/overview';
import type { IngredientRequirement, InventoryStockFull } from '@/modules/reporting/types';
import type { LotReviewRow } from './schemas';

const labels = {
  expired: 'Scaduti', today: 'Scadono oggi', soon: 'Tra 1 e 3 giorni',
  week: 'Tra 4 e 7 giorni', later: 'Oltre 7 giorni', undated: 'Senza data verificabile',
};
type Band = keyof typeof labels;

export interface StockBand {
  key: Band | 'expiring';
  label: string;
  count: number;
  /** Subtotale noto. Se mancano tutti i prezzi, resta sconosciuto. */
  valueCents: number | null;
  unpriced: number;
}

export interface StockLot {
  id: string | null;
  productId: string;
  name: string;
  lot: string | null;
  expiry: string | null;
  isPreparation: boolean;
  band: Band;
  /** Residuo e impieghi nella stessa unità riportata sul lotto. */
  quantity: number;
  unit: UnitOfMeasure;
  /** Euro per unità di magazzino, con la precisione del registro dei prezzi. */
  unitCost: number | null;
  costUnit: UnitOfMeasure;
  valueCents: number | null;
  plannedQuantity: number | null;
  uncoveredQuantity: number | null;
  uncoveredCents: number | null;
}

export interface StockAnalytics {
  today: string;
  through: string;
  balanceCents: number | null;
  unpricedProducts: number;
  products: number;
  bands: StockBand[];
  expiring: StockBand;
  windows: StockWindow[];
  plansAvailable: boolean;
  plannedCents: number | null;
  uncoveredCents: number | null;
  todayUncoveredCents: number | null;
  anomalies: { productId: string; name: string; quantity: number; unit: UnitOfMeasure; reason: string }[];
  lots: StockLot[];
  counter: { recipeId: string; name: string; quantity: number }[] | null;
}

export interface StockWindow {
  days: 0 | 3 | 7;
  through: string;
  expiring: StockBand;
  plannedCents: number | null;
  uncoveredCents: number | null;
}

type PlanArgs = Parameters<typeof planPreparations>;
type Plans = { requirements: IngredientRequirement[]; bases: PlanArgs[1]; inputs: PlanArgs[2] };
type Snapshot = {
  today: string;
  stock: InventoryStockFull[];
  reviews: LotReviewRow[];
  costs: ReadonlyMap<string, number | null> | null;
  plans: Plans | null;
  counter: StockAnalytics['counter'];
};
type Use = { day: string; quantity: number };

// I piani aperti contengono le dosi. Le scelte di lotto fatte al momento
// della produzione sono già nei residui e nelle dosi registrate della 130.
// Per le dosi ancora da produrre si simula il prelievo automatico.
function planUses(plans: Plans | null, reviews: LotReviewRow[], today: string, through: string) {
  if (!plans) return null;
  const registered = new Map(reviews.map((r) => [r.id, r]));
  const uses = new Map<string, Use[]>();
  const add = (product: string, day: string, quantity: number) => {
    const list = uses.get(product) ?? [];
    list.push({ day, quantity });
    uses.set(product, list);
  };
  const rows = plans.requirements.filter((r) =>
    (r.planStatus === 'draft' || r.planStatus === 'in_progress') && r.planDate >= today && r.planDate <= through);
  for (const row of rows) {
    const stock = registered.get(row.ingredientProductId);
    if (row.unitIncompatible || row.excludedLines || row.totalRequired < 0 || (stock && row.unit !== stock.unit)) return null;
    if (row.totalRequired > 0) add(row.ingredientProductId, row.planDate, row.totalRequired);
  }
  if (!plans.bases.some((b) => uses.has(b.product_id))) return uses;

  // Per le basi basta un'unica simulazione su tutti i giorni. I passaggi
  // descrivono solo le dosi aggiuntive, al netto dei lotti ancora utilizzabili.
  const lots = reviews.filter((r) => r.isPreparation).flatMap((r) => r.lots.map((lot) => ({
    ingredient_product_id: r.id, expiry_date: lot.expiry, quantity_remaining: lot.remaining, unit: lot.unit,
  })));
  const byRecipe = new Map(plans.bases.map((b) => [b.recipe_id, b.product_id]));
  const formulas = new Map(plans.bases.map((b) => [b.product_id, b]));
  try {
    const { steps } = planPreparations(rows, plans.bases, plans.inputs, lots, today);
    for (const step of steps) {
      const product = byRecipe.get(step.recipeId);
      for (const line of plans.inputs) {
        if (line.product_id !== product) continue;
        if (line.required === null) return null;
        const stock = registered.get(line.input_id);
        if (stock && line.unit !== stock.unit) return null;
        add(line.input_id, step.day, line.required * step.doses);
      }
    }
  } catch {
    // Composizione incompleta, ciclo o unità incompatibile. Il valore della
    // merce rimane leggibile, l'impiego previsto resta sconosciuto.
    return null;
  }
  // Una base esclusa per anomalie non equivale a una base esaurita. Altrimenti
  // il calcolo attribuirebbe ai suoi ingredienti una lavorazione non verificata.
  for (const product of uses.keys()) {
    const base = formulas.get(product);
    if (base && (base.on_hand ?? 0) !== (registered.get(product)?.balance ?? 0)) return null;
  }
  return uses;
}

function anomaly(item: InventoryStockFull, row: LotReviewRow | undefined) {
  if (item.currentQuantity < 0) return 'Saldo negativo';
  if (!row) return item.currentQuantity === 0 ? null : 'Dettaglio lotti mancante';
  if (row.balance !== item.currentQuantity) return 'Saldo cambiato durante la lettura';
  if (row.unit !== item.unit || row.incompatible || row.lots.some((l) => !unitConversionFactor(l.unit, row.unit))) {
    return 'Unità di misura incompatibili';
  }
  if (row.excess > 0 || row.tracked > row.balance + QUANTITY_EPS) return 'Lotti superiori al saldo';
  return null;
}

function bandOf(expiry: string, today: string, third: string, through: string): Band {
  if (expiry < today) return 'expired';
  if (expiry === today) return 'today';
  if (expiry <= third) return 'soon';
  return expiry <= through ? 'week' : 'later';
}

function inWindow(lot: StockLot) {
  return lot.band === 'today' || lot.band === 'soon' || lot.band === 'week';
}

function euros(lot: StockLot, quantity: number) {
  if (lot.unitCost == null) return null;
  const conversion = unitConversionFactor(lot.unit, lot.costUnit);
  return conversion === null ? null : quantity * conversion * lot.unitCost;
}

// Arrotondare ogni singolo lotto prima di sommare può azzerare centinaia
// di piccoli importi. Per il subtotale si mantiene la precisione del registro.
function summarize(key: StockBand['key'], rows: StockLot[]): StockBand {
  let total = 0, unpriced = 0;
  for (const lot of rows) {
    const value = euros(lot, lot.quantity);
    if (value === null) unpriced++;
    else total += value;
  }
  return {
    key, label: key === 'expiring' ? 'In scadenza' : labels[key], count: rows.length, unpriced,
    valueCents: rows.length && unpriced === rows.length ? null : toCents(total),
  };
}

function uncovered(rows: StockLot[], plansAvailable: boolean) {
  if (!plansAvailable) return null;
  let amount = 0;
  for (const lot of rows) {
    if (lot.uncoveredQuantity === null) return null;
    const value = euros(lot, lot.uncoveredQuantity);
    if (value === null) return null;
    amount += value;
  }
  return toCents(amount);
}

function expiryWindow(lots: StockLot[], days: StockWindow['days'], through: string, plansAvailable: boolean): StockWindow {
  const rows = lots.filter((lot) => inWindow(lot) && lot.expiry !== null && lot.expiry <= through);
  const expiring = summarize('expiring', rows);
  const uncoveredCents = uncovered(rows, plansAvailable);
  const plannedCents = expiring.valueCents === null || uncoveredCents === null ? null : expiring.valueCents - uncoveredCents;
  return { days, through, expiring, uncoveredCents, plannedCents };
}

export function stockAnalytics({ today, stock, reviews, costs, plans, counter }: Snapshot): StockAnalytics {
  const { stock: overview } = stockOverviewFromRows(stock, []);
  const through = addDays(today, 7);
  const third = addDays(today, 3);
  const byProduct = new Map(reviews.map((row) => [row.id, row]));
  const anomalies: StockAnalytics['anomalies'] = [];
  const reconciled: LotReviewRow[] = [];
  const prices = new Map<string, number | null>();
  for (const item of stock) {
    const row = byProduct.get(item.ingredientProductId);
    const reason = anomaly(item, row);
    if (reason) {
      anomalies.push({ productId: item.ingredientProductId, name: item.ingredientName,
        quantity: item.currentQuantity, unit: item.unit, reason });
    } else if (row && item.currentQuantity > 0) {
      prices.set(row.id, item.unitPrice);
      reconciled.push(row);
    }
  }

  const uses = planUses(plans, reconciled, today, through);
  const lots: StockLot[] = [];
  for (const row of reconciled) {
    const common = { productId: row.id, name: row.name, costUnit: row.unit, isPreparation: row.isPreparation };
    const price = prices.get(row.id) ?? null;
    // v_inventory_lot_review ordina per scadenza, ricevimento e id (come
    // post_production_items). Gli scaduti sono già inclusi nella quota tracciata.
    const dated: StockLot[] = row.lots.map((batch) => {
      const band = bandOf(batch.expiry, today, third, through);
      const lot: StockLot = {
        ...common, id: batch.id, lot: batch.lot, expiry: batch.expiry, band,
        quantity: batch.remaining, unit: batch.unit, unitCost: row.isPreparation ? costs?.get(batch.id) ?? null : price,
        valueCents: null, plannedQuantity: null, uncoveredQuantity: null, uncoveredCents: null,
      };
      const amount = euros(lot, lot.quantity);
      lot.valueCents = amount === null ? null : toCents(amount);
      if (uses && inWindow(lot)) lot.plannedQuantity = 0;
      return lot;
    });
    for (const use of (uses?.get(row.id) ?? []).sort((a, b) => a.day.localeCompare(b.day))) {
      let needed = use.quantity;
      for (const lot of dated) {
        if (needed <= QUANTITY_EPS) break;
        if (lot.plannedQuantity === null || !lot.expiry || lot.expiry < use.day) continue;
        const factor = unitConversionFactor(lot.unit, row.unit)!; // verificato da anomaly
        const take = Math.min(lot.quantity - lot.plannedQuantity, needed / factor);
        lot.plannedQuantity += take;
        needed -= take * factor;
      }
    }
    for (const lot of dated) {
      if (lot.plannedQuantity !== null) {
        lot.uncoveredQuantity = Math.max(0, lot.quantity - lot.plannedQuantity);
        const amount = euros(lot, lot.uncoveredQuantity);
        lot.uncoveredCents = amount === null ? null : toCents(amount);
      }
      lots.push(lot);
    }
    if (row.untracked > 0) {
      const unitCost = row.isPreparation ? null : price;
      lots.push({ ...common, id: null, lot: null, expiry: null, band: 'undated', quantity: row.untracked,
        unit: row.unit, unitCost, valueCents: unitCost === null ? null : toCents(row.untracked * unitCost),
        plannedQuantity: null, uncoveredQuantity: null, uncoveredCents: null });
    }
  }

  const order: Record<Band, number> = { today: 0, soon: 1, week: 2, expired: 3, later: 4, undated: 5 };
  lots.sort((a, b) => order[a.band] - order[b.band] || (a.expiry ?? '').localeCompare(b.expiry ?? ''));
  const windows = [
    expiryWindow(lots, 0, today, uses !== null), expiryWindow(lots, 3, third, uses !== null),
    expiryWindow(lots, 7, through, uses !== null),
  ];
  const { expiring, plannedCents, uncoveredCents } = windows[2];
  return {
    today, through, products: overview.total, unpricedProducts: overview.unpriced,
    balanceCents: overview.total && overview.unpriced === overview.total ? null : toCents(overview.valueKnown),
    bands: (Object.keys(labels) as Band[]).map((key) => summarize(key, lots.filter((lot) => lot.band === key))),
    windows, expiring, plansAvailable: uses !== null, uncoveredCents, plannedCents,
    todayUncoveredCents: windows[0].uncoveredCents,
    anomalies, lots, counter,
  };
}
