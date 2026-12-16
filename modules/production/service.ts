// =============================================================================
// modules/production/service.ts
// Business logic per production plans.
// =============================================================================

import { applyUsableStock, internalProductIds } from './preparation-service';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { requireOrgId, requireSession } from '@/modules/identity/service';
import { expectedStock } from '@/lib/fact-state';
import { listOpenOrderLines } from '@/modules/ordering/service';
import { createClient } from '@/lib/supabase/server';
import { AuthError, BusinessRuleError, mapSupabaseError } from '@/lib/errors';
import type { Database as GeneratedDatabase } from '@/lib/database.generated';
import { planningLots, availableBases } from './preparation-repository';
import { ingredientUnits, planningStock, type PriorUse } from './planning-stock';
import * as repo from './repository';
import { aggregateLiveRequirements, QUANTITY_EPS, sumRequirements, type RecipeBomForReq, type LiveRequirement } from './requirements';
import type { SimIncoming, SimWorld } from './simulation';
import { getPickupSummary } from '@/modules/customers/service';
import { readCounterAvailability } from '@/modules/sales/counter-service';
import { counterReservations } from '@/modules/sales/counter-availability';
import type { CustomerOrder } from '@/modules/customers/types';
import { pickupCoverage, type CoverageInput, type CoverageOrder, type PickupCoverage } from './pickup-coverage';
import { computeApplyCandidates } from './template';
import { computePlanPreflight, romeToday, type PreflightResult } from './preflight';
import { recipeCoverage, sharedStock, type RecipeCoverage, type SharedStock } from './coverage';
import { assessStockPlan, type StockPlanResult } from './stock-plan';
import { checkStockPlanSchema, suggestStockPlanSchema, type StockPlanInput } from './schemas';
export type { StockPlanResult } from './stock-plan';
import { quickProduceSummary } from './completion-report';
import { completePlanOptionsSchema, createPlanSchema, ovenWorldSchema, pickupCoverageSchema, quickProduceSchema, recipeCoverageSchema, saveOvenProfileSchema, simulationWorldSchema, updatePlanSchema, saveWeekTemplateSchema } from './schemas';
import type { OvenOccupation, OvenProcess, OvenResource } from './oven-schedule';
import type { PlanCompletionReport, ProductionPlan, ProductionPlanListItem, WeekTemplateDay, ApplyTemplateResult } from './types';
import type { CreatePlanInput, QuickProduceInput, UpdatePlanInput } from './schemas';

export type { LiveRequirement, RecipeCoverage, SharedStock };

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export async function getDailyRuns(day: string) {
  return repo.dailyRuns(await requireOrgId(), day);
}

export async function listPlans(): Promise<ProductionPlanListItem[]> {
  const orgId = await requireOrgId();
  return repo.listPlans(orgId);
}

export async function getPlan(id: string): Promise<ProductionPlan> {
  return repo.getPlanById(id);
}

/** Il piano non annullato di un giorno (YYYY-MM-DD), o null se quel giorno non ne ha. */
export async function getPlanForDate(planDate: string): Promise<ProductionPlan | null> {
  const orgId = await requireOrgId();
  return repo.getPlanByDate(orgId, planDate);
}

// ---------------------------------------------------------------------------
// Settimana tipo (template settimanale → default; piano giornaliero → override)
// ---------------------------------------------------------------------------

/** La settimana tipo come 7 giorni (0=dom..6=sab), anche vuoti, per la UI. */
export async function getWeekTemplate(): Promise<WeekTemplateDay[]> {
  const orgId = await requireOrgId();
  const items = await repo.listTemplateItems(orgId);
  const byDay = new Map<number, WeekTemplateDay['items']>();
  for (let d = 0; d < 7; d++) byDay.set(d, []);
  for (const it of items) {
    byDay.get(it.weekday)!.push({ recipeId: it.recipeId, recipeName: it.recipeName, batchCount: it.batchCount });
  }
  return [...byDay.entries()].map(([weekday, dayItems]) => ({ weekday, items: dayItems }));
}

/** Salva (sostituisce in blocco) la settimana tipo. Riservato a owner/baker. */
export async function saveWeekTemplate(raw: unknown): Promise<void> {
  const session = await requireSession();
  if (session.role === 'viewer') throw new AuthError('Non hai i permessi per modificare la settimana tipo.');
  const input = saveWeekTemplateSchema.parse(raw);
  await repo.replaceTemplateItems(session.organizationId, input);
}

/**
 * Applica la settimana tipo ai PROSSIMI 7 giorni: crea SOLO i piani giornalieri
 * mancanti (un weekday → le sue righe template). I giorni che hanno già un piano
 * (modifica manuale o completato) vengono SALTATI, mai sovrascritti. Nessun
 * effetto su magazzino: i piani nascono 'draft'.
 */
export async function applyWeekTemplate(): Promise<ApplyTemplateResult> {
  const session = await requireSession();
  if (session.role === 'viewer') throw new AuthError('Non hai i permessi per applicare la settimana tipo.');
  const orgId = session.organizationId;

  const template = await repo.listTemplateItems(orgId);
  if (template.length === 0) {
    throw new BusinessRuleError('La settimana tipo è vuota: aggiungi qualche ricetta prima di applicarla.');
  }

  const byWeekday = new Map<number, { recipeId: string; batchCount: number }[]>();
  for (const it of template) {
    const arr = byWeekday.get(it.weekday) ?? [];
    arr.push({ recipeId: it.recipeId, batchCount: it.batchCount });
    byWeekday.set(it.weekday, arr);
  }

  // Prossimi 7 giorni (logica pura/testata): solo i giorni con righe a template.
  const candidates = computeApplyCandidates(byWeekday, new Date());
  const existing = await repo.existingPlanDates(orgId, candidates.map((c) => c.date));

  const created: string[] = [];
  const skipped: string[] = [];
  for (const c of candidates) {
    if (existing.has(c.date)) {
      skipped.push(c.date); // già pianificato → non toccare
      continue;
    }
    const items = c.items.map((it, idx) => ({ recipeId: it.recipeId, batchCount: it.batchCount, sortOrder: idx }));
    try {
      await repo.savePlan({ planId: null, planDate: c.date, notes: 'Da settimana tipo', items });
      created.push(c.date);
    } catch {
      skipped.push(c.date); // race su UNIQUE(org, plan_date): qualcuno l'ha appena creato
    }
  }
  return { created, skipped };
}

// ---------------------------------------------------------------------------
// Fabbisogno LIVE (per il piano NON ancora salvato) — Task 1 "produzione live".
// La matematica è in ./requirements (PURA, testata); qui solo l'I/O. Calcolato
// per item EFFIMERI, così la UI mostra il fabbisogno mentre l'utente compone il
// piano, senza step "calcola" intermedio.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Template ricorrenti (Task 2) — DERIVATI dai piani esistenti (nessuna nuova
// tabella). Suggerisce: l'ultimo piano valido e il piano più recente dello STESSO
// giorno della settimana → la produzione non parte mai da una tela bianca.
// ---------------------------------------------------------------------------

export interface PlanSuggestionItem {
  recipeId: string;
  recipeName: string;
  batchCount: number;
}
export interface PlanSuggestion {
  kind: 'last' | 'sameWeekday';
  planDate: string;
  label: string;
  items: PlanSuggestionItem[];
}

const WEEKDAYS = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
const weekdayOf = (isoDate: string) => new Date(`${isoDate}T00:00:00`).getDay();

export async function getPlanSuggestions(): Promise<PlanSuggestion[]> {
  const orgId = await requireOrgId();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('production_plans')
    .select('id, plan_date, production_plan_items(recipe_id, batch_count, recipes(name))')
    .eq('organization_id', orgId)
    .order('plan_date', { ascending: false })
    .limit(40);
  if (error) throw mapSupabaseError(error);

  const plans = (data ?? [])
    .map((p) => {
      const row = p as unknown as {
        plan_date: string;
        production_plan_items: { recipe_id: string; batch_count: number; recipes: { name: string } | { name: string }[] | null }[];
      };
      const items: PlanSuggestionItem[] = (row.production_plan_items ?? [])
        .filter((i) => i.recipe_id)
        .map((i) => ({
          recipeId: i.recipe_id,
          recipeName: Array.isArray(i.recipes) ? i.recipes[0]?.name ?? '' : i.recipes?.name ?? '',
          batchCount: Number(i.batch_count) || 1,
        }));
      return { planDate: row.plan_date, items };
    })
    .filter((p) => p.items.length > 0);

  if (plans.length === 0) return [];

  const out: PlanSuggestion[] = [];
  const last = plans[0];
  out.push({ kind: 'last', planDate: last.planDate, label: `Ultimo piano · ${last.planDate}`, items: last.items });

  const todayWd = new Date().getDay();
  const sameWeekday = plans.find((p, idx) => idx > 0 && weekdayOf(p.planDate) === todayWd);
  if (sameWeekday) {
    out.push({
      kind: 'sameWeekday',
      planDate: sameWeekday.planDate,
      label: `${WEEKDAYS[todayWd]} scorso · ${sameWeekday.planDate}`,
      items: sameWeekday.items,
    });
  }
  return out;
}

async function usableIngredients(orgId: string, recipes: RecipeBomForReq[], stock: Map<string, number>, day: string) {
  const units = ingredientUnits(recipes);
  if (!units.size) return planningStock(units, stock, new Set(), [], day);
  const [lots, bases] = await Promise.all([planningLots(orgId, [...units.keys()]), availableBases(orgId)]);
  return planningStock(units, stock, new Set(bases.map(b => b.product_id)), lots, day);
}

export async function computePlanRequirements(
  items: { recipeId: string; batchCount: number }[],
  planDate?: string,
): Promise<LiveRequirement[]> {
  const orgId = await requireOrgId();
  const today = romeToday();
  const date = simulationWorldSchema.shape.planDate.optional().parse(planDate);

  // Aggrega i batch per ricetta (l'utente può avere righe duplicate).
  const batchByRecipe = new Map<string, number>();
  for (const it of items) {
    if (!it.recipeId || !(it.batchCount > 0)) continue;
    batchByRecipe.set(it.recipeId, (batchByRecipe.get(it.recipeId) ?? 0) + it.batchCount);
  }
  const recipeIds = [...batchByRecipe.keys()];
  if (recipeIds.length === 0) return [];

  const recipes = await repo.getSimulationRecipes(orgId, recipeIds);
  const stock = await repo.getRegisteredStock(orgId, [...ingredientUnits(recipes).keys()]);
  const { available: usable } = await usableIngredients(orgId, recipes, new Map(Object.entries(stock)), date && date > today ? date : today);
  return aggregateLiveRequirements(recipes, batchByRecipe, usable);
}

export interface RecipeCoverageReport {
  /** Una voce per ricetta valutata, in ordine di nome (o nell'ordine chiesto). */
  recipes: RecipeCoverage[];
  /** Ricette chieste per id che non sono fra le attive leggibili con questa sessione. */
  notFound: string[];
  /** Scorte contese fra le ricette coperte: ciascuna è valutata da sola. */
  shared: SharedStock[];
}

/**
 * «Con le giacenze registrate, quali ricette posso fare?» / «mi bastano gli
 * ingredienti per N dosi di X?». Sola lettura, con la sessione di chi chiede
 * (RLS + organizzazione della sessione: un id di un'altra pasticceria non
 * trova nulla). Senza `items`: tutte le ricette attive, una dose ciascuna.
 * La copertura usa il saldo utilizzabile oggi, senza gli impegni dei piani aperti. Un errore
 * di lettura è propagato: mai un elenco vuoto o un «non lo so» al suo posto.
 */
export async function getRecipeCoverage(raw: unknown = {}): Promise<RecipeCoverageReport> {
  const orgId = await requireOrgId();
  const { items } = recipeCoverageSchema.parse(raw);

  // La stessa ricetta chiesta due volte: le dosi si sommano.
  const wanted = new Map<string, number>();
  for (const it of items ?? []) wanted.set(it.recipeId, (wanted.get(it.recipeId) ?? 0) + it.batches);

  const { recipes, stockById: registered } = await repo.getCoverageData(orgId, items ? [...wanted.keys()] : null);
  const { available: stockById, expired } = await usableIngredients(orgId, recipes, registered, romeToday());
  const byId = new Map(recipes.map((r) => [r.id, r]));
  const evaluated = items
    ? [...wanted.entries()].flatMap(([id, batches]) => (byId.has(id) ? [recipeCoverage(byId.get(id)!, batches, stockById, expired)] : []))
    : recipes.map((r) => recipeCoverage(r, 1, stockById, expired));
  return {
    recipes: evaluated,
    notFound: items ? [...wanted.keys()].filter((id) => !byId.has(id)) : [],
    shared: sharedStock(evaluated),
  };
}

/** Una dose per prodotto, in aggiunta alle righe della bozza. Nessuna prenotazione di magazzino. */
export async function suggestStockPlan(raw: unknown): Promise<StockPlanResult> {
  const orgId = await requireOrgId();
  return readStockPlan(orgId, suggestStockPlanSchema.parse(raw));
}

/** Rilegge le stesse scorte al momento della conferma. Non sostituisce le ricette scelte. */
export async function checkStockPlan(raw: unknown): Promise<StockPlanResult> {
  const orgId = await requireOrgId();
  return readStockPlan(orgId, checkStockPlanSchema.parse(raw));
}

async function readStockPlan(orgId: string, input: StockPlanInput) {
  const today = romeToday();
  const { planDate } = input;
  const [plan, priorPlans, bases, { recipes, stockById }] = await Promise.all([
    repo.getPlanByDate(orgId, planDate),
    planDate > today ? repo.listOpenPlansFrom(orgId, today, planDate) : [],
    availableBases(orgId),
    repo.getCoverageData(orgId, null, true),
  ]);
  const lots = await planningLots(orgId, [...ingredientUnits(recipes).keys()]);
  return assessStockPlan(input, { today, plan, priorPlans, recipes, stockById, lots, bases });
}

/**
 * «Cosa riesco a produrre il giorno X?» — tutto ciò che la simulazione (modules/production/simulation.ts)
 * legge, in una volta e con la sessione di chi chiede (RLS): le ricette chieste e quelle della bozza del
 * giorno con distinta e resa, i saldi REGISTRATI dei loro ingredienti, la merce attesa dagli ordini aperti
 * (stesse regole dell'«atteso» del magazzino, `expectedStock`: un invio non attestato non è in arrivo), il
 * consumo degli altri piani aperti da oggi in poi (solo le dosi non ancora postate), diviso fra i giorni PRIMA
 * di quello simulato (usano il saldo per primi) e quelli DOPO, i lotti che scadono prima del giorno simulato e la
 * bozza del giorno. Il piano del giorno simulato (uno solo per giorno, UNIQUE) non entra mai negli «altri».
 * L'impronta cambia se cambia uno di questi dati: chi salva rilegge e confronta prima di scrivere.
 */
export async function loadSimulationWorld(raw: unknown): Promise<{ world: SimWorld; fingerprint: string }> {
  const orgId = await requireOrgId();
  const { planDate, recipeIds } = simulationWorldSchema.parse(raw);
  const today = romeToday();
  const [plan, others] = await Promise.all([repo.getPlanByDate(orgId, planDate), repo.listOpenPlansFrom(orgId, today, planDate)]);
  const dayIds = new Set([...recipeIds, ...(plan?.items ?? []).map((i) => i.recipeId)]);
  const allIds = new Set([...dayIds, ...others.flatMap((p) => p.items.map((i) => i.recipeId))]);
  const recipes = await repo.getSimulationRecipes(orgId, [...allIds]);
  const dayRecipes = recipes.filter((r) => dayIds.has(r.id));
  const units = ingredientUnits(dayRecipes);

  const [registered, openLines, lots, bases, bookings, produced] = await Promise.all([
    repo.getRegisteredStock(orgId, [...units.keys()]), listOpenOrderLines(), planningLots(orgId, [...units.keys()]), availableBases(orgId),
    getPickupSummary(planDate), plan ? repo.getPlanOutputs(orgId, plan.id) : Promise.resolve({} as Record<string, number>),
  ]);
  // Ritiri del giorno sulle ricette simulate (e le voci senza ricetta): l'anteprima dice se le dosi li coprono e
  // quanti pezzi restano per il banco. Entrano nell'impronta: un ritiro annullato dopo l'anteprima la rende vecchia.
  const pickupOrders: CoverageOrder[] = bookings.orders
    .filter((o) => o.items.some((i) => !i.recipeId || dayIds.has(i.recipeId)))
    .map((o) => ({
      id: o.id, customerName: o.customerName, pickupTime: o.pickupTime, status: o.status,
      items: o.items.filter((i) => !i.recipeId || dayIds.has(i.recipeId)).map((i) => ({ id: i.id, recipeId: i.recipeId, description: i.description, quantity: Number(i.quantity) })),
    }));
  const incoming: SimIncoming[] = [];
  const unconfirmedIncoming: SimWorld['unconfirmedIncoming'] = [];
  for (const line of openLines) {
    const unit = units.get(line.ingredientProductId);
    if (!unit) continue;
    // Una riga alla volta con le regole dell'«atteso»: residuo, invio attestato, stessa unità del magazzino.
    const expected = expectedStock([line], unit);
    if (expected.unconfirmedOrderIds.length > 0) unconfirmedIncoming.push({ ingredientId: line.ingredientProductId, orderId: line.orderId });
    if (expected.quantity > QUANTITY_EPS) {
      incoming.push({ ingredientId: line.ingredientProductId, orderId: line.orderId, quantity: expected.quantity, expectedDate: line.expectedDate, supplierName: line.supplierName });
    }
  }

  const committed: SimWorld['committed'] = {};
  const prior: PriorUse[] = [];
  for (const other of others) {
    const batches = new Map(other.items.map((i) => [i.recipeId, i.remainingBatches]));
    const side = other.planDate < planDate ? 'before' : 'after';
    for (const sum of sumRequirements(recipes.filter((r) => batches.has(r.id)), batches)) {
      if (!units.has(sum.ingredientProductId) || sum.required <= QUANTITY_EPS) continue;
      const c = (committed[sum.ingredientProductId] ??= { before: { quantity: 0, dates: [] }, after: { quantity: 0, dates: [] } })[side];
      c.quantity += sum.required;
      if (side === 'before') prior.push({ ingredientId: sum.ingredientProductId, date: other.planDate, quantity: sum.required });
      if (!c.dates.includes(other.planDate)) c.dates.push(other.planDate);
    }
  }

  const { stock, expired, usedBeforeExpiry } = planningStock(units, new Map(Object.entries(registered)),
    new Set(bases.map(b => b.product_id)), lots, planDate > today ? planDate : today, prior);
  for (const [id, quantity] of usedBeforeExpiry) committed[id].before.usedBeforeExpiry = quantity;

  const world: SimWorld = {
    date: planDate,
    recipes: dayRecipes.map((r) => ({ id: r.id, name: r.name, piecesPerBatch: r.piecesPerBatch, portionsPerBatch: r.portionsPerBatch, ingredients: r.ingredients })),
    stock,
    incoming,
    unconfirmedIncoming,
    committed,
    ...(Object.keys(expired).length > 0 ? { expired } : {}),
    ...(pickupOrders.length > 0
      ? { pickups: {
          orders: pickupOrders, produced, posted: Object.fromEntries((plan?.items ?? []).map((i) => [i.recipeId, i.postedBatchCount])),
          counter: await todayCounter(planDate, bookings.orders, produced, dayIds),
        } }
      : {}),
    plan: plan
      ? { id: plan.id, status: plan.status, updatedAt: plan.updatedAt, items: plan.items.map((i) => ({ recipeId: i.recipeId, batchCount: i.batchCount, notes: i.notes })) }
      : null,
  };
  return { world, fingerprint: createHash('sha256').update(JSON.stringify(world)).digest('hex') };
}

/**
 * «Ho coperto tutti i ritiri di domani mattina?»: prenotazioni del giorno (tutti gli stati), piano del giorno e
 * pezzi già caricati a banco dal piano, ripartiti per fascia da UNA funzione pura (pickup-coverage.ts), la stessa
 * dell'anteprima della simulazione. Solo letture con la sessione (RLS per organizzazione).
 */
export async function getPickupCoverage(raw: unknown): Promise<PickupCoverage> {
  return pickupCoverage(await getPickupCoverageInput(raw));
}

/** Nel nuovo piano il banco copre solo i ritiri di oggi. Per valutare le consegne dubbie servono
 * tutti gli stati, ma alla bozza passano solo gli ordini aperti e i dati necessari per produrre. */
export async function getPlanPickups(date: string) {
  const { orders } = await getPickupSummary(date);
  const open = orders.filter(o => o.status !== 'cancelled' && o.status !== 'delivered');
  const reservations = date === romeToday() && open.some(o => o.items.some(i => i.recipeId))
    ? counterReservations(await readCounterAvailability(date, orders))
    : [];
  return {
    reservations, readAt: new Date().toISOString(),
    orders: open.map(({ id, customerName, pickupTime, items }) => ({
      id, customerName, pickupTime,
      items: items.map(({ recipeId, recipeName, description, quantity }) => ({ recipeId, recipeName, description, quantity })),
    })),
  };
}

export type PlanPickups = Awaited<ReturnType<typeof getPlanPickups>>;

async function todayCounter(date: string, orders: CustomerOrder[], produced: Record<string, number>, ids: ReadonlySet<string>) {
  if (date !== romeToday() || orders.length === 0 || ids.size === 0) return undefined;
  const availability = await readCounterAvailability(date, orders);
  if (!availability.stockKnown || !availability.pickupsKnown) return null;
  return Object.fromEntries(availability.products.filter(p => ids.has(p.recipeId)).map(p => [p.recipeId, {
    onHand: p.onHand, unverifiedDeliveries: p.unverifiedDeliveries, produced: produced[p.recipeId] ?? 0,
  }]));
}

/**
 * Ciò che la ripartizione legge (prenotazioni, piano, pezzi caricati dal piano), senza calcolarla: serve a chi deve
 * dire PRIMA di una conferma che cosa cambierebbe (la sfornata effettiva: «ne sono uscite 54 invece di 60»).
 */
export async function getPickupCoverageInput(raw: unknown): Promise<CoverageInput> {
  const orgId = await requireOrgId();
  const { date, until, recipeIds } = pickupCoverageSchema.parse(raw);
  const [{ orders }, plan] = await Promise.all([getPickupSummary(date), repo.getPlanByDate(orgId, date)]);
  const ids = [...new Set(orders.flatMap((o) => o.items.map((i) => i.recipeId)).filter((id): id is string => !!id))];
  const [recipes, produced] = await Promise.all([repo.getRecipeYields(orgId, ids), plan ? repo.getPlanOutputs(orgId, plan.id) : Promise.resolve({} as Record<string, number>)]);
  return {
    date, until, orders, recipes, produced, recipeIds: recipeIds ?? null,
    counter: await todayCounter(date, orders, produced, new Set(recipeIds ?? ids)),
    plan: plan ? { id: plan.id, status: plan.status, items: plan.items.map((i) => ({ recipeId: i.recipeId, batches: i.batchCount, postedBatches: i.postedBatchCount })) } : null,
  };
}

/** Il piano già creato con questa chiave di richiesta, se c'è: un secondo salvataggio la riconosce. */
export async function findPlanByRequestKey(requestKey: string): Promise<{ id: string; planDate: string } | null> {
  const orgId = await requireOrgId();
  if (!z.string().uuid().safeParse(requestKey).success) return null;
  return repo.getPlanIdByRequestKey(orgId, requestKey);
}

/**
 * V5 — cosa farà «Conferma produzione» (stesse regole della RPC 066), calcolato
 * prima del tap: consumi per ingrediente, lotti FEFO (scaduti esclusi),
 * eccezioni. Solo letture: non tocca il magazzino.
 */
export async function getPlanPreflight(planId: string): Promise<PreflightResult> {
  const orgId = await requireOrgId();
  const data = await repo.getPreflightData(orgId, planId);
  await applyUsableStock(orgId, data.stockById);
  return { ...computePlanPreflight({ ...data, today: romeToday() }), versions:data.versions };
}

export async function getUsageRecipe(recipeId:string) {
  await requireOrgId();
  return (await repo.productionVersions({p_recipe:z.string().uuid().parse(recipeId)}))[0] ?? null;
}

export async function getSubstitutes() {
  const orgId = await requireOrgId();
  const [products,bases] = await Promise.all([repo.substitutionCatalog(orgId, romeToday()), internalProductIds()]);
  return products.map(p => ({...p,base:bases.has(p.id)}));
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

export async function createPlan(raw: unknown): Promise<ProductionPlan & { replayed: boolean }> {
  await requireOrgId();
  const input: CreatePlanInput = createPlanSchema.parse(raw);
  // 063: testata + righe atomiche (prima: due insert separati → piani senza righe)
  // V5 / ADR 008: con la chiave della bozza il ritentativo non urta la data
  // «già occupata» e non crea un secondo piano.
  if (input.requestKey) {
    const { id, replayed } = await repo.createPlanKeyed({
      planDate: input.planDate, notes: input.notes || null, items: input.items, requestKey: input.requestKey,
    });
    return { ...(await repo.getPlanById(id)), replayed };
  }
  const id = await repo.savePlan({
    planId: null, planDate: input.planDate, notes: input.notes || null, items: input.items,
  });
  return { ...(await repo.getPlanById(id)), replayed: false };
}

export async function updatePlan(id: string, raw: unknown): Promise<ProductionPlan> {
  const input: UpdatePlanInput = updatePlanSchema.parse(raw);

  // Recupera piano corrente per validazioni stato
  const existing = await repo.getPlanById(id);

  // Regola: non si può modificare un piano completato o cancellato
  if (existing.status === 'completed' || existing.status === 'cancelled') {
    throw new BusinessRuleError(
      `Non è possibile modificare un piano in stato '${existing.status}'.`,
    );
  }

  // INVARIANTE CONTABILE: il completamento passa SOLO da completePlan() (RPC
  // transazionale che scarica il magazzino). Un PATCH a 'completed' qui
  // marcherebbe il piano completo SENZA movimenti production_usage.
  if (input.status === 'completed') {
    throw new BusinessRuleError(
      'Usa l\'azione "Segna come completato": il completamento registra anche i consumi a magazzino.',
    );
  }

  if (input.items && input.items.length > 0 && existing.status !== 'draft') {
    throw new BusinessRuleError('Gli ingredienti possono essere modificati solo su piani in bozza.');
  }
  // 063: data, note e righe in UNA transazione (RPC). Le infornate già postate da
  // produzione rapida sono protette (P0047).
  await repo.savePlan({
    planId: id,
    planDate: input.planDate ?? null,
    notes: input.notes ?? existing.notes,
    items: input.items && input.items.length > 0 ? input.items : null,
  });
  // Cambio di stato non contabile (es. draft → in_progress): separato e invariato.
  if (input.status && input.status !== existing.status) {
    await repo.patchPlan(id, { status: input.status, completedAt: null });
  }

  return repo.getPlanById(id);
}

export async function completePlan(id: string, rawOptions: unknown = {}): Promise<PlanCompletionReport | null> {
  const options = completePlanOptionsSchema.parse(rawOptions ?? {});
  const existing = await repo.getPlanById(id);

  // 092: con la chiave il reinvio della stessa conferma restituisce l'esito già registrato
  // (lo decide la RPC, in transazione). Senza chiave un piano completato resta rifiutato qui.
  if (existing.status !== 'completed' && existing.planDate > romeToday()) {
    throw new BusinessRuleError('Puoi completare la produzione dal giorno del piano.');
  }
  if (existing.status === 'completed' && !options.requestKey) {
    throw new BusinessRuleError('Il piano è già completato.');
  }
  if (existing.status === 'cancelled') {
    throw new BusinessRuleError('Non è possibile completare un piano cancellato.');
  }

  // Chiusura piano = write-path TRANSAZIONALE (RPC 019): inserisce i movimenti
  // production_usage (negativi) per ogni ingrediente × batch e poi marca il piano
  // 'completed', atomicamente. Niente scarico parziale né doppio scarico al retry.
  return repo.completePlanRpc(id, options);
}

/** 092: impronta di dosi e resa, da portare nella proposta e confrontare alla conferma. */
export async function getRecipeFingerprint(recipeId: string): Promise<string | null> {
  await requireOrgId();
  return repo.recipeFingerprintRpc(z.string().uuid().parse(recipeId));
}

/**
 * 092: ciò che la proposta di «produzione fatta» deve mostrare e portare con sé:
 * pezzi previsti per infornata (come li calcola la RPC) e impronta della ricetta.
 */
export async function getProducedProposal(recipeId: string): Promise<{ outputPerBatch: number | null; fingerprint: string | null }> {
  const orgId = await requireOrgId();
  const id = z.string().uuid().parse(recipeId);
  const [outputPerBatch, fingerprint] = await Promise.all([
    repo.getRecipeOutputPerBatch(orgId, id),
    repo.recipeFingerprintRpc(id),
  ]);
  return { outputPerBatch, fingerprint };
}

/**
 * Scarico produzione RAPIDO: "ho prodotto N infornate di questa ricetta".
 * Si appoggia al path CANONICO (piano di una ricetta → completamento
 * transazionale): inserisce i movimenti production_usage e consuma i lotti FEFO,
 * esattamente come un piano normale. NESSUN secondo write-path di scarico stock.
 * Se il completamento fallisce, il piano-bozza viene annullato (niente bozze orfane).
 */
export async function quickProduce(raw: unknown): Promise<{ planId: string | null; summary: string; report: PlanCompletionReport | null }> {
  const input: QuickProduceInput = quickProduceSchema.parse(raw);
  // 063: UNA RPC — find-or-create del piano di OGGI, +N infornate postate subito
  // (posted_batch_count). Ripetibile più volte al giorno, anche a piano completato;
  // il completamento successivo non riscarica queste infornate. Prima: un nuovo
  // piano per ogni rapida → collisione con UNIQUE(org, plan_date) dalla seconda.
  // 092: chiave del comando (replay senza secondo consumo), ottenuto effettivo e impronta
  // della ricetta vista alla proposta.
  // 093: se il piano di oggi prevede la ricetta, le infornate contano PRIMA fra quelle previste e non
  // ancora registrate; solo l'eccedenza allunga il piano. `report.planLine` dice come è stata contata.
  const { planId, report } = await repo.quickProduceRpc(input.recipeId, input.batchCount, {
    requestKey: input.requestKey, actualOutput: input.actualOutput, expectedFingerprint: input.expectedFingerprint, usage:input.usage,
  });
  return { planId, summary: quickProduceSummary(report), report };
}


export async function cancelPlan(id: string): Promise<void> {
  const existing = await repo.getPlanById(id);

  if (existing.status === 'completed') {
    throw new BusinessRuleError('Non è possibile cancellare un piano già completato.');
  }

  await repo.patchPlan(id, { status: 'cancelled' });
}

// ── Forno per le 7:30 (punto 5, migration 099) ───────────────────────────────

export interface OvenWorld {
  process: OvenProcess;
  /** Il forno della ricetta o il primo dell'organizzazione; null = nessun forno registrato. */
  oven: (OvenResource & { id: string }) | null;
  occupations: OvenOccupation[];
  /** Impronta dei dati letti: il salvataggio per i lavori futuri non applica se nel frattempo cambiano. */
  fingerprint: string;
}

/** Occupazioni dichiarate dei forni del laboratorio, comprese quelle a cavallo della mezzanotte. */
export async function ovenOccupations(raw: unknown) {
  const orgId = await requireOrgId();
  const { from, until } = ovenWorldSchema.omit({ recipeId: true }).parse(raw);
  const ovens = await repo.listOvens(orgId);
  return Promise.all(ovens.map(async oven => ({
    name: oven.name, occupations: await repo.listOccupations(orgId, oven.id, from, until),
  })));
}

/**
 * Dati espliciti del laboratorio per il calcolo a ritroso (modules/production/oven-schedule.ts), letti con la
 * sessione di chi chiede (RLS). Sola lettura: nessuna occupazione nasce da qui, il forno non si prenota.
 */
export async function loadOvenWorld(raw: unknown): Promise<OvenWorld> {
  const orgId = await requireOrgId();
  const { recipeId, from, until } = ovenWorldSchema.parse(raw);
  const [profile, ovens] = await Promise.all([repo.getOvenProfile(orgId, recipeId), repo.listOvens(orgId)]);
  const oven = ovens.find((o) => o.id === profile?.resourceId) ?? ovens[0] ?? null;
  const occupations = oven ? await repo.listOccupations(orgId, oven.id, from, until) : [];
  const process: OvenProcess = {
    piecesPerLoad: profile?.piecesPerLoad ?? null, prepMinutes: profile?.prepMinutes ?? null,
    restMinutes: profile?.restMinutes ?? null, bakeMinutes: profile?.bakeMinutes ?? null,
  };
  const fingerprint = createHash('sha256')
    .update(JSON.stringify({ process, oven: oven ? { id: oven.id, capacity: oven.capacityLoads } : null }))
    .digest('hex').slice(0, 16);
  return {
    process,
    oven: oven ? { id: oven.id, name: oven.name, capacityLoads: oven.capacityLoads } : null,
    occupations: occupations.map((o) => ({ start: new Date(o.start), end: new Date(o.end), label: o.label })),
    fingerprint,
  };
}

/** Salva i dati del forno di una ricetta per i lavori futuri: titolare e chi produce (la RPC lo ricontrolla). */
export async function saveOvenProfile(raw: unknown): Promise<OvenProcess & { capacityLoads: number | null }> {
  await requireOrgId();
  const { recipeId, values } = saveOvenProfileSchema.parse(raw);
  const supabase = await createClient<GeneratedDatabase>();
  const payload: Record<string, number> = {};
  if (values.piecesPerLoad !== undefined) payload.pieces_per_load = values.piecesPerLoad;
  if (values.prepMinutes !== undefined) payload.prep_minutes = values.prepMinutes;
  if (values.restMinutes !== undefined) payload.rest_minutes = values.restMinutes;
  if (values.bakeMinutes !== undefined) payload.bake_minutes = values.bakeMinutes;
  if (values.capacityLoads !== undefined) payload.capacity_loads = values.capacityLoads;
  const { data, error } = await supabase.rpc('save_oven_profile', { p_recipe_id: recipeId, p_values: payload });
  if (error) throw mapSupabaseError(error);
  const saved = data as Record<string, number | null>;
  return {
    piecesPerLoad: saved.pieces_per_load ?? null, prepMinutes: saved.prep_minutes ?? null,
    restMinutes: saved.rest_minutes ?? null, bakeMinutes: saved.bake_minutes ?? null, capacityLoads: saved.capacity_loads ?? null,
  };
}

/** Sposta soltanto le dosi in bozza, con verifica delle quantità viste su entrambi i giorni. */
export async function movePlanItems(command: import('./types').PlanMoveCommand, requestKey: string) {
  await requireOrgId();
  if (!command || !requestKey) throw new BusinessRuleError('La proposta va aggiornata prima di spostare il piano.');
  const id = await repo.movePlanItems(command, requestKey);
  return repo.getPlanById(id);
}
