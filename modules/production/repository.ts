// =============================================================================
// modules/production/repository.ts
// Query database per il contesto production.
// =============================================================================

import { addDays } from '@/lib/business-calendar';
import { romeDayStartIso } from '@/modules/inventory/answer';
import { versionsSchema, type Usage, type RecipeVersions, type AvailableLot } from './actual-usage';
import { chunked, readAllPages } from '@/lib/supabase/paging';
import { createClient } from '@/lib/supabase/server';
import { mapSupabaseError, NotFoundError } from '@/lib/errors';
import { toCompletionReport } from './completion-report';
import type { PlanMoveCommand, ProductionPlan, ProductionPlanListItem, ProductionPlanItem, PlanStatus, WeekTemplateItem } from './types';
import type { CreatePlanInput, SaveWeekTemplateInput } from './schemas';
import type { PreflightBomLine, PreflightItem, PreflightLot } from './preflight';
import type { CoverageRecipe } from './coverage';
import type { UnitOfMeasure } from '@/lib/database.types';
import type { Database as GeneratedDatabase } from '@/lib/database.generated';
import { piecesPerBatchOf } from './simulation';

// ---------------------------------------------------------------------------
// Copertura delle ricette secondo le giacenze (modules/production/coverage.ts)
// ---------------------------------------------------------------------------

const COVERAGE_PAGE = 500;

/**
 * Letture per la copertura: ricette ATTIVE dell'organizzazione con la loro
 * distinta e TUTTI i saldi registrati. Solo SELECT con client di sessione (RLS)
 * + filtro org esplicito. Paginato: né il tetto di righe di PostgREST né un
 * `.in()` con centinaia di id possono troncare la risposta in silenzio — una
 * lettura parziale farebbe dire «saldo sconosciuto» o «ricetta non trovata» a
 * torto. Un errore di lettura è un errore: mai un elenco vuoto al suo posto.
 * `recipeIds` null = tutte le ricette attive.
 */
export async function getCoverageData(orgId: string, recipeIds: readonly string[] | null): Promise<{
  recipes: CoverageRecipe[];
  /** SOLO gli ingredienti con un saldo registrato: assente = nessun movimento. */
  stockById: Map<string, number>;
}> {
  const supabase = await createClient();

  type RecipeRow = {
    id: string;
    name: string;
    recipe_ingredients: { quantity: number; unit: UnitOfMeasure; ingredient_products: { id: string; name: string; unit: UnitOfMeasure } | null }[] | null;
  };
  const recipes: CoverageRecipe[] = [];
  for (let from = 0; ; from += COVERAGE_PAGE) {
    let query = supabase
      .from('recipes')
      .select('id, name, recipe_ingredients(quantity, unit, ingredient_products(id, name, unit))')
      .eq('organization_id', orgId)
      .eq('is_active', true);
    if (recipeIds) query = query.in('id', [...recipeIds]);
    const { data, error } = await query.order('name').order('id').range(from, from + COVERAGE_PAGE - 1);
    if (error) throw mapSupabaseError(error);
    const page = (data ?? []) as unknown as RecipeRow[];
    for (const r of page) {
      recipes.push({
        id: r.id,
        name: r.name,
        ingredients: (r.recipe_ingredients ?? []).map((ri) => ({ quantity: Number(ri.quantity), unit: ri.unit, product: ri.ingredient_products })),
      });
    }
    if (page.length < COVERAGE_PAGE) break;
  }

  const stockById = new Map<string, number>();
  if (recipes.length === 0) return { recipes, stockById };
  for (let from = 0; ; from += COVERAGE_PAGE) {
    const { data, error } = await supabase
      .from('inventory_levels')
      .select('ingredient_product_id, current_quantity')
      .eq('organization_id', orgId)
      .order('ingredient_product_id')
      .range(from, from + COVERAGE_PAGE - 1);
    if (error) throw mapSupabaseError(error);
    const page = data ?? [];
    for (const l of page) {
      // Una riga senza numero non è un saldo: resta «sconosciuto», non diventa zero.
      if (l.current_quantity === null || !Number.isFinite(Number(l.current_quantity))) continue;
      stockById.set(l.ingredient_product_id as string, Number(l.current_quantity));
    }
    if (page.length < COVERAGE_PAGE) break;
  }
  return { recipes, stockById };
}

// ---------------------------------------------------------------------------
// Production Plans
// ---------------------------------------------------------------------------

export async function listPlans(orgId: string): Promise<ProductionPlanListItem[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('production_plans')
    .select('id, plan_date, status, notes, completed_at, created_at, production_plan_items(id)')
    .eq('organization_id', orgId)
    .order('plan_date', { ascending: false });

  if (error) throw mapSupabaseError(error);

  return (data ?? []).map((r) => ({
    id:          r.id,
    planDate:    r.plan_date,
    status:      r.status,
    notes:       r.notes,
    itemsCount:  Array.isArray(r.production_plan_items) ? r.production_plan_items.length : 0,
    completedAt: r.completed_at,
    createdAt:   r.created_at,
  }));
}

export async function getPlanById(id: string): Promise<ProductionPlan> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('production_plans')
    .select(`
      *,
      production_plan_items (
        id,
        recipe_id,
        batch_count,
        posted_batch_count,
        notes,
        sort_order,
        recipes ( name, emoji, base_portions, yield_quantity, yield_unit )
      )
    `)
    .eq('id', id)
    .single();

  if (error) throw mapSupabaseError(error);
  if (!data) throw new NotFoundError('Piano di produzione');
  return toPlan(data);
}

/**
 * Il piano (non annullato) di un giorno, con le righe, in UNA lettura. UNIQUE(org,
 * plan_date) vale sui piani non annullati: al più uno. Lo usano la home («Cosa
 * prepariamo oggi?») e il canale: prima servivano l'elenco di tutti i piani e
 * poi il dettaglio.
 */
export async function getPlanByDate(orgId: string, planDate: string): Promise<ProductionPlan | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('production_plans')
    .select(`
      *,
      production_plan_items (
        id,
        recipe_id,
        batch_count,
        posted_batch_count,
        notes,
        sort_order,
        recipes ( name, emoji, base_portions, yield_quantity, yield_unit )
      )
    `)
    .eq('organization_id', orgId)
    .eq('plan_date', planDate)
    .neq('status', 'cancelled')
    .order('created_at', { ascending: false })
    .limit(1);

  if (error) throw mapSupabaseError(error);
  return data && data[0] ? toPlan(data[0]) : null;
}

/**
 * Piano + righe in UNA transazione (RPC save_production_plan, 063). Nuovo piano
 * se planId è null; altrimenti aggiorna testata e (se items != null) sostituisce
 * le righe in bozza preservando le infornate già postate da produzione rapida.
 */
export async function movePlanItems(command: PlanMoveCommand, requestKey: string): Promise<string> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase.rpc('move_plan_items', { p_command: command, p_request_key: requestKey });
  if (error) throw mapSupabaseError(error);
  return data;
}

export async function savePlan(args: {
  planId: string | null;
  planDate: string | null;
  notes: string | null;
  items: CreatePlanInput['items'] | null;
}): Promise<string> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('save_production_plan' as never, {
    p_plan_id: args.planId,
    p_plan_date: args.planDate,
    p_notes: args.notes,
    p_items: args.items
      ? args.items.map((item, idx) => ({
          recipe_id: item.recipeId,
          batch_count: item.batchCount,
          notes: item.notes || null,
          sort_order: item.sortOrder ?? idx,
        }))
      : null,
  } as never);
  if (error) throw mapSupabaseError(error);
  return data as unknown as string;
}

/**
 * V5 — letture per il preflight della conferma (modules/production/preflight.ts):
 * righe con infornate già postate, resa, distinta base, saldi e lotti attivi.
 * Solo SELECT con client di sessione (RLS) + filtro org esplicito.
 */
export async function getPreflightData(orgId: string, planId: string): Promise<{
  versions: RecipeVersions[];
  items: PreflightItem[];
  bomByRecipe: Map<string, PreflightBomLine[]>;
  stockById: Map<string, number>;
  lotsByProduct: Map<string, PreflightLot[]>;
}> {
  const supabase = await createClient();
  const versions = await productionVersions({p_plan:planId});
  const items: PreflightItem[] = [];
  const bomByRecipe = new Map<string, PreflightBomLine[]>();
  for (const { current:r, total, posted } of versions) {
    items.push({ recipeId:r.recipeId, recipeName:r.name, batchCount:total, postedBatchCount:posted, outputPerBatch:r.output });
    bomByRecipe.set(r.recipeId, r.lines.map(l => ({
      quantity:l.quantity, unit:l.unit, product:l.name && l.stockUnit ? { id:l.id, name:l.name, unit:l.stockUnit } : null,
    })));
  }

  const productIds = [...new Set([...bomByRecipe.values()].flat().map((l) => l.product?.id).filter((x): x is string => !!x))];
  const stockById = new Map<string, number>();
  const lotsByProduct = new Map<string, PreflightLot[]>();
  if (productIds.length === 0) return { versions, items, bomByRecipe, stockById, lotsByProduct };

  for (const group of chunked(productIds)) {
    const [levels, lots] = await Promise.all([
      readAllPages((start, end) => supabase.from('inventory_levels')
        .select('ingredient_product_id, current_quantity')
        .eq('organization_id', orgId).in('ingredient_product_id', group)
        .order('ingredient_product_id').range(start, end)),
      readAllPages((start, end) => supabase.from('ingredient_batches')
        .select('id, ingredient_product_id, lot_number, expiry_date, quantity_remaining, unit, received_at')
        .eq('organization_id', orgId).eq('is_active', true).gt('quantity_remaining', 0)
        .in('ingredient_product_id', group)
        .order('expiry_date').order('received_at').order('id').range(start, end)),
    ]);
    if (levels.error) throw mapSupabaseError(levels.error);
    if (lots.error) throw mapSupabaseError(lots.error);
    for (const l of levels.data) stockById.set(l.ingredient_product_id as string, Number(l.current_quantity));
    for (const b of lots.data) {
      const list = lotsByProduct.get(b.ingredient_product_id) ?? [];
      list.push({
        id: b.id, lotNumber: b.lot_number, expiryDate: b.expiry_date,
        quantityRemaining: Number(b.quantity_remaining), unit: b.unit, receivedAt: b.received_at,
      });
      lotsByProduct.set(b.ingredient_product_id, list);
    }
  }
  return { versions, items, bomByRecipe, stockById, lotsByProduct };
}

/**
 * V5 / ADR 008 — creazione con chiave di richiesta (067): lo stesso tentativo
 * ripetuto non crea un secondo piano (replayed = true, stesso id).
 */
export async function createPlanKeyed(args: {
  planDate: string;
  notes: string | null;
  items: CreatePlanInput['items'];
  requestKey: string;
}): Promise<{ id: string; replayed: boolean }> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('save_production_plan' as never, {
    p_plan_id: null,
    p_plan_date: args.planDate,
    p_notes: args.notes,
    p_items: args.items.map((item, idx) => ({
      recipe_id: item.recipeId,
      batch_count: item.batchCount,
      notes: item.notes || null,
      sort_order: item.sortOrder ?? idx,
    })),
    p_request_key: args.requestKey,
  } as never);
  if (error) throw mapSupabaseError(error);
  const res = data as unknown as { id: string; replayed: boolean };
  return { id: res.id, replayed: !!res.replayed };
}

export async function productionVersions(args: {p_plan: string} | {p_recipe: string}) {
  const db = await createClient<GeneratedDatabase>();
  const { data, error } = await db.rpc('production_versions',args);
  if (error) throw mapSupabaseError(error);
  return versionsSchema.parse(data);
}

export async function substitutionCatalog(orgId: string, today: string) {
  const db = await createClient<GeneratedDatabase>();
  const [products, batches, levels] = await Promise.all([
    readAllPages((start, end) => db.from('ingredient_products')
      .select('id,name,unit').eq('organization_id', orgId).eq('is_active', true)
      .order('name').order('id').range(start, end)),
    readAllPages((start, end) => db.from('ingredient_batches')
      .select('id,ingredient_product_id,lot_number,expiry_date,quantity_remaining,unit')
      .eq('organization_id', orgId).eq('is_active', true).gte('expiry_date', today).gt('quantity_remaining', 0)
      .order('expiry_date').order('received_at').order('id').range(start, end)),
    readAllPages((start, end) => db.from('inventory_levels')
      .select('ingredient_product_id,current_quantity').eq('organization_id', orgId)
      .order('ingredient_product_id').range(start, end)),
  ]);
  for (const result of [products, batches, levels]) {
    if (result.error) throw mapSupabaseError(result.error);
  }
  const lots = new Map<string, AvailableLot[]>();
  for (const b of batches.data) {
    const list = lots.get(b.ingredient_product_id) ?? [];
    list.push({ id: b.id, number: b.lot_number, expiry: b.expiry_date, remaining: b.quantity_remaining, unit: b.unit });
    lots.set(b.ingredient_product_id, list);
  }
  const stock = new Map(levels.data.map(l => [l.ingredient_product_id, l.current_quantity]));
  return products.data.map(p => ({ ...p, stock: stock.get(p.id) ?? 0, lots: lots.get(p.id) ?? [] }));
}

export async function quickProduceRpc(
  recipeId: string, batchCount: number,
  opts: { requestKey?: string; actualOutput?: number; expectedFingerprint?: string; usage?: Usage } = {},
) {
  const db = await createClient<GeneratedDatabase>();
  const args = { p_recipe_id:recipeId, p_batch_count:batchCount, p_request_key:opts.requestKey,
    p_actual_output:opts.actualOutput, p_expected_fingerprint:opts.expectedFingerprint };
  const { data, error } = opts.usage
    ? await db.rpc('quick_produce_measured',{ ...args, p_usage:opts.usage })
    : await db.rpc('quick_produce',args);
  if (error) throw mapSupabaseError(error);
  const id = data && typeof data === 'object' && 'plan_id' in data ? data.plan_id : null;
  return { planId: typeof id === 'string' ? id : null, report: toCompletionReport(data) };
}

export async function completePlanRpc(planId: string, opts: import('./schemas').CompletePlanOptions = {}) {
  const db = await createClient<GeneratedDatabase>();
  const args = { p_plan_id:planId, p_request_key:opts.requestKey,
    p_actuals: opts.actuals?.length ? opts.actuals.map(a => ({recipe_id:a.recipeId, actual_output:a.actualOutput})) : undefined };
  const { data,error } = opts.usage
    ? await db.rpc('complete_production_plan_measured',{...args,p_usage:opts.usage})
    : await db.rpc('complete_production_plan',args);
  if (error) throw mapSupabaseError(error);
  return toCompletionReport(data);
}

/** Pezzi caricati a banco per infornata: la resa dichiarata, altrimenti le porzioni (come la RPC). */
export async function getRecipeOutputPerBatch(orgId: string, recipeId: string): Promise<number | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('recipes')
    .select('base_portions, yield_quantity')
    .eq('id', recipeId)
    .eq('organization_id', orgId)
    .maybeSingle();
  if (error) throw mapSupabaseError(error);
  if (!data) return null;
  const row = data as unknown as { base_portions: number; yield_quantity: number | null };
  return Number(row.yield_quantity ?? row.base_portions);
}

/** Impronta di dosi e resa della ricetta (RPC recipe_production_fingerprint, 092). */
export async function recipeFingerprintRpc(recipeId: string): Promise<string | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('recipe_production_fingerprint' as never, { p_recipe_id: recipeId } as never);
  if (error) throw mapSupabaseError(error);
  return typeof data === 'string' ? data : null;
}

export async function patchPlan(
  id: string,
  fields: {
    planDate?: string;
    notes?: string | null;
    status?: PlanStatus;
    completedAt?: string | null;
  },
): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase
    .from('production_plans')
    .update({
      plan_date:    fields.planDate,
      notes:        fields.notes,
      status:       fields.status,
      completed_at: fields.completedAt,
    })
    .eq('id', id);

  if (error) throw mapSupabaseError(error);
}

// ---------------------------------------------------------------------------
// Mappers
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toPlan(row: any): ProductionPlan {
  return {
    id:             row.id,
    organizationId: row.organization_id,
    planDate:       row.plan_date,
    status:         row.status,
    notes:          row.notes,
    completedAt:    row.completed_at,
    completionReport: toCompletionReport(row.completion_report),
    createdAt:      row.created_at,
    updatedAt:      row.updated_at,
    items: (row.production_plan_items ?? []).map(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (item: any): ProductionPlanItem => ({
        id:           item.id,
        planId:       row.id,
        recipeId:     item.recipe_id,
        recipeName:   item.recipes?.name ?? '',
        recipeEmoji:  item.recipes?.emoji ?? null,
        batchCount:   item.batch_count,
        postedBatchCount: Number(item.posted_batch_count ?? 0),
        basePortions: item.recipes?.base_portions ?? 0,
        piecesPerBatch: piecesPerBatchOf(item.recipes?.yield_quantity, item.recipes?.yield_unit),
        totalPortions: item.batch_count * (item.recipes?.base_portions ?? 0),
        notes:        item.notes,
        sortOrder:    item.sort_order,
      }),
    ).sort((a: ProductionPlanItem, b: ProductionPlanItem) => a.sortOrder - b.sortOrder),
  };
}

// ---------------------------------------------------------------------------
// Settimana tipo (production_template_items)
// ---------------------------------------------------------------------------

/** Righe del template settimanale con nome ricetta (solo ricette ancora attive). */
export async function listTemplateItems(orgId: string): Promise<WeekTemplateItem[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('production_template_items')
    .select('weekday, recipe_id, batch_count, sort_order, recipes(name, is_active)')
    .eq('organization_id', orgId)
    .order('weekday')
    .order('sort_order');
  if (error) throw mapSupabaseError(error);
  return (data ?? [])
    .map((r) => {
      const row = r as unknown as {
        weekday: number;
        recipe_id: string;
        batch_count: number;
        recipes: { name: string; is_active: boolean } | { name: string; is_active: boolean }[] | null;
      };
      const rec = Array.isArray(row.recipes) ? row.recipes[0] : row.recipes;
      return {
        weekday: row.weekday,
        recipeId: row.recipe_id,
        recipeName: rec?.name ?? '',
        batchCount: Number(row.batch_count),
        isActive: rec?.is_active ?? false,
      };
    })
    .filter((r) => r.isActive); // una ricetta disattivata non deve generare piani
}

/** Sostituisce IN BLOCCO la settimana tipo dell'org (delete + insert). */
export async function replaceTemplateItems(orgId: string, input: SaveWeekTemplateInput): Promise<void> {
  const supabase = await createClient();
  const { error: delErr } = await supabase.from('production_template_items').delete().eq('organization_id', orgId);
  if (delErr) throw mapSupabaseError(delErr);
  if (input.items.length === 0) return;
  // Indice per dare un sort_order stabile per giorno.
  const perDay = new Map<number, number>();
  const rows = input.items.map((it) => {
    const i = perDay.get(it.weekday) ?? 0;
    perDay.set(it.weekday, i + 1);
    return { organization_id: orgId, weekday: it.weekday, recipe_id: it.recipeId, batch_count: it.batchCount, sort_order: i };
  });
  const { error: insErr } = await supabase.from('production_template_items').insert(rows);
  if (insErr) throw mapSupabaseError(insErr);
}

/** Tra le date passate, quali hanno GIÀ un piano (così l'applicatore le salta). */
export async function existingPlanDates(orgId: string, dates: string[]): Promise<Set<string>> {
  if (dates.length === 0) return new Set();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('production_plans')
    .select('plan_date')
    .eq('organization_id', orgId)
    .in('plan_date', dates);
  if (error) throw mapSupabaseError(error);
  return new Set((data ?? []).map((p) => p.plan_date as string));
}

// ---------------------------------------------------------------------------
// Simulazione «cosa riesco a produrre» (sola lettura, RLS)
// ---------------------------------------------------------------------------

export interface SimulationRecipeRow {
  id: string;
  name: string;
  /** Pezzi per dose: solo se la resa è dichiarata in pezzi (come il catalogo del canale). */
  piecesPerBatch: number | null;
  /** Porzioni per dose (`base_portions`): mai pezzi. */
  portionsPerBatch: number | null;
  ingredients: { quantity: number; unit: UnitOfMeasure; product: { id: string; name: string; unit: UnitOfMeasure } | null }[];
}

/** Ricette per id con distinta e resa. Anche non attive: una riga di piano può puntare a una ricetta archiviata. */
export async function getSimulationRecipes(orgId: string, recipeIds: readonly string[]): Promise<SimulationRecipeRow[]> {
  if (recipeIds.length === 0) return [];
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('recipes')
    .select('id, name, base_portions, yield_quantity, yield_unit, recipe_ingredients(quantity, unit, ingredient_products(id, name, unit))')
    .eq('organization_id', orgId)
    .in('id', [...recipeIds])
    .order('name');
  if (error) throw mapSupabaseError(error);
  type Row = {
    id: string; name: string; base_portions: number | null; yield_quantity: number | null; yield_unit: string | null;
    recipe_ingredients: { quantity: number; unit: UnitOfMeasure; ingredient_products: { id: string; name: string; unit: UnitOfMeasure } | null }[] | null;
  };
  return ((data ?? []) as unknown as Row[]).map((r) => ({
    id: r.id,
    name: r.name,
    piecesPerBatch: piecesPerBatchOf(r.yield_quantity, r.yield_unit),
    portionsPerBatch: Number(r.base_portions) > 0 ? Number(r.base_portions) : null,
    ingredients: (r.recipe_ingredients ?? []).map((ri) => ({ quantity: Number(ri.quantity), unit: ri.unit, product: ri.ingredient_products })),
  }));
}

/** Nome e pezzi per dose (resa in pezzi) delle ricette prenotate: per la copertura dei ritiri. */
export async function getRecipeYields(orgId: string, recipeIds: readonly string[]): Promise<{ id: string; name: string; piecesPerBatch: number | null }[]> {
  if (recipeIds.length === 0) return [];
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('recipes').select('id, name, yield_quantity, yield_unit').eq('organization_id', orgId).in('id', [...recipeIds]);
  if (error) throw mapSupabaseError(error);
  return ((data ?? []) as unknown as { id: string; name: string; yield_quantity: number | null; yield_unit: string | null }[])
    .map((r) => ({ id: r.id, name: r.name, piecesPerBatch: piecesPerBatchOf(r.yield_quantity, r.yield_unit) }));
}

/**
 * Pezzi caricati a banco DAL piano, per ricetta: i movimenti `production_output` che la conferma o la produzione
 * rapida scrivono con riferimento al piano (l'ottenuto dichiarato, altrimenti dosi × resa). È il «prodotto».
 */
export async function getPlanOutputs(orgId: string, planId: string): Promise<Record<string, number>> {
  const supabase = await createClient();
  const { data, error } = await readAllPages((start, end) => supabase
    .from('finished_goods_movements').select('recipe_id, quantity_delta')
    .eq('organization_id', orgId).eq('movement_type', 'production_output')
    .eq('reference_type', 'production_plan').eq('reference_id', planId).order('id').range(start, end));
  if (error) throw mapSupabaseError(error);
  const out: Record<string, number> = {};
  for (const r of (data ?? []) as { recipe_id: string; quantity_delta: number }[]) out[r.recipe_id] = (out[r.recipe_id] ?? 0) + Number(r.quantity_delta);
  return out;
}

/** Saldi REGISTRATI degli ingredienti chiesti: assente = nessun movimento (sconosciuto, non zero). */
export async function getRegisteredStock(orgId: string, ingredientIds: readonly string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  if (ingredientIds.length === 0) return out;
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('inventory_levels')
    .select('ingredient_product_id, current_quantity')
    .eq('organization_id', orgId)
    .in('ingredient_product_id', [...ingredientIds]);
  if (error) throw mapSupabaseError(error);
  for (const l of data ?? []) {
    if (l.current_quantity === null || !Number.isFinite(Number(l.current_quantity))) continue;
    out[l.ingredient_product_id as string] = Number(l.current_quantity);
  }
  return out;
}

/**
 * Lotti attivi con residuo che scadono PRIMA del giorno simulato, per ingrediente e unità del lotto: la parte
 * del saldo registrato che quel giorno non si può usare (la conferma della produzione salta i lotti scaduti, 066).
 */
export async function getExpiredLots(orgId: string, ingredientIds: readonly string[], beforeDate: string): Promise<{ ingredientId: string; quantity: number; unit: UnitOfMeasure }[]> {
  if (ingredientIds.length === 0) return [];
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('ingredient_batches')
    .select('ingredient_product_id, quantity_remaining, unit')
    .eq('organization_id', orgId)
    .eq('is_active', true)
    .gt('quantity_remaining', 0)
    .lt('expiry_date', beforeDate)
    .in('ingredient_product_id', [...ingredientIds])
    .limit(2000);
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((b) => ({ ingredientId: b.ingredient_product_id as string, quantity: Number(b.quantity_remaining), unit: b.unit as UnitOfMeasure }));
}

/** Piani aperti (bozza o in corso) da `fromDate` in poi, escluso il giorno simulato: le dosi non ancora postate. */
export async function listOpenPlansFrom(orgId: string, fromDate: string, excludeDate: string): Promise<{
  planDate: string;
  items: { recipeId: string; remainingBatches: number }[];
}[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('production_plans')
    .select('plan_date, production_plan_items(recipe_id, batch_count, posted_batch_count)')
    .eq('organization_id', orgId)
    .in('status', ['draft', 'in_progress'])
    .gte('plan_date', fromDate)
    .neq('plan_date', excludeDate)
    .order('plan_date');
  if (error) throw mapSupabaseError(error);
  type Row = { plan_date: string; production_plan_items: { recipe_id: string; batch_count: number; posted_batch_count: number | null }[] | null };
  return ((data ?? []) as unknown as Row[]).map((p) => ({
    planDate: p.plan_date,
    items: (p.production_plan_items ?? [])
      .map((i) => ({ recipeId: i.recipe_id, remainingBatches: Math.max(Number(i.batch_count) - Number(i.posted_batch_count ?? 0), 0) }))
      .filter((i) => i.remainingBatches > 0),
  }));
}

/** Il piano creato con una chiave di richiesta (doppio tocco, risposta persa): esiste già? */
export async function getPlanIdByRequestKey(orgId: string, requestKey: string): Promise<{ id: string; planDate: string } | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('production_plans')
    .select('id, plan_date')
    .eq('organization_id', orgId)
    .eq('request_key', requestKey)
    .neq('status', 'cancelled')
    .limit(1);
  if (error) throw mapSupabaseError(error);
  return data && data[0] ? { id: data[0].id as string, planDate: data[0].plan_date as string } : null;
}

// ── Forno per le 7:30 (punto 5, migration 099): dati espliciti del laboratorio, in sola lettura ──
export interface OvenProfileRow {
  resourceId: string | null;
  piecesPerLoad: number | null;
  prepMinutes: number | null;
  restMinutes: number | null;
  bakeMinutes: number | null;
}
export interface OvenRow { id: string; name: string; capacityLoads: number | null }
export interface OccupationRow { id: string; start: string; end: string; label: string }

export async function getOvenProfile(orgId: string, recipeId: string): Promise<OvenProfileRow | null> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase
    .from('recipe_oven_profiles')
    .select('resource_id, pieces_per_load, prep_minutes, rest_minutes, bake_minutes')
    .eq('organization_id', orgId)
    .eq('recipe_id', recipeId)
    .maybeSingle();
  if (error) throw mapSupabaseError(error);
  return data ? {
    resourceId: data.resource_id, piecesPerLoad: data.pieces_per_load, prepMinutes: data.prep_minutes,
    restMinutes: data.rest_minutes, bakeMinutes: data.bake_minutes,
  } : null;
}

/** I forni dell'organizzazione, dal primo registrato (la stessa regola di `save_oven_profile`). */
export async function listOvens(orgId: string): Promise<OvenRow[]> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase
    .from('production_resources')
    .select('id, name, capacity_loads, created_at')
    .eq('organization_id', orgId)
    .eq('kind', 'oven')
    .order('created_at', { ascending: true })
    .order('id', { ascending: true });
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((r) => ({ id: r.id, name: r.name, capacityLoads: r.capacity_loads }));
}

/** Occupazioni del forno che toccano [from, until). */
export async function listOccupations(orgId: string, resourceId: string, from: string, until: string): Promise<OccupationRow[]> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase
    .from('resource_occupations')
    .select('id, starts_at, ends_at, label')
    .eq('organization_id', orgId)
    .eq('resource_id', resourceId)
    .lt('starts_at', until)
    .gt('ends_at', from)
    .order('starts_at', { ascending: true })
    .limit(200);
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((r) => ({ id: r.id, start: r.starts_at, end: r.ends_at, label: r.label }));
}

/** Le dichiarazioni del laboratorio comprendono anche gli zeri, che non spostano prodotti a banco. */
export async function dailyRuns(orgId: string, day: string) {
  const db = await createClient<GeneratedDatabase>();
  const { data, error } = await readAllPages((start, end) => db.from('production_usage_history')
    .select('id,recipe_id,posted_at,batches,declared_output,expected:version_used->>output')
    .eq('organization_id', orgId).not('plan_id', 'is', null)
    .gte('posted_at', romeDayStartIso(day)).lt('posted_at', romeDayStartIso(addDays(day, 1)))
    .order('posted_at', { ascending: false }).order('id').range(start, end));
  if (error) throw mapSupabaseError(error);
  return data.map(r => ({
    id: r.id, recipeId: r.recipe_id, at: r.posted_at, doses: Number(r.batches),
    declared: r.declared_output == null ? null : Number(r.declared_output),
    expected: r.expected == null ? null : Number((Number(r.expected) * r.batches).toFixed(8)),
  }));
}
