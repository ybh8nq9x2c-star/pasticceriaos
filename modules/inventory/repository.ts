// =============================================================================
// modules/inventory/repository.ts
// Query database per il contesto inventory.
// =============================================================================

import { createClient } from '@/lib/supabase/server';
import { mapSupabaseError, NotFoundError } from '@/lib/errors';
import type { InventoryLevel, InventoryMovement, LowStockAlert, IngredientBatch, ExpiringBatch } from './types';
import type { CreateMovementInput, UpdateThresholdInput } from './schemas';

// ---------------------------------------------------------------------------
// Inventory Levels
// ---------------------------------------------------------------------------

export async function listInventoryLevels(orgId: string): Promise<InventoryLevel[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('inventory_levels')
    .select('*, ingredient_products(name, unit)')
    .eq('organization_id', orgId)
    .order('ingredient_products(name)');

  if (error) throw mapSupabaseError(error);
  return (data ?? []).map(toLevel);
}

export async function getLevelByIngredient(
  orgId: string,
  ingredientProductId: string,
): Promise<InventoryLevel | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('inventory_levels')
    .select('*, ingredient_products(name, unit)')
    .eq('organization_id', orgId)
    .eq('ingredient_product_id', ingredientProductId)
    .single();

  if (error && error.code !== 'PGRST116') throw mapSupabaseError(error);
  if (!data) return null;
  return toLevel(data);
}

export async function upsertThreshold(
  orgId: string,
  input: UpdateThresholdInput,
): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase
    .from('inventory_levels')
    .update({ min_threshold: input.minThreshold })
    .eq('organization_id', orgId)
    .eq('ingredient_product_id', input.ingredientProductId);

  if (error) throw mapSupabaseError(error);
}

// ---------------------------------------------------------------------------
// Inventory Movements (append-only)
// ---------------------------------------------------------------------------

export async function listMovements(
  orgId: string,
  ingredientProductId?: string,
  limit = 100,
): Promise<InventoryMovement[]> {
  const supabase = await createClient();
  let query = supabase
    .from('inventory_movements')
    .select('*, ingredient_products(name)')
    .eq('organization_id', orgId)
    .order('created_at', { ascending: false })
    .limit(limit);

  if (ingredientProductId) {
    query = query.eq('ingredient_product_id', ingredientProductId);
  }

  const { data, error } = await query;
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map(toMovement);
}

/**
 * Movimento manuale materie prime. Unico write-path client verso il ledger:
 * RPC record_inventory_movement (059, SECURITY DEFINER) — l'app non ha più
 * privilegi INSERT su inventory_movements. Poi rilegge la riga (SELECT, RLS).
 */
export async function insertMovement(
  orgId: string,
  input: CreateMovementInput,
): Promise<InventoryMovement> {
  const supabase = await createClient();
  const { data: id, error } = await supabase.rpc('record_inventory_movement' as never, {
    p_ingredient_product_id: input.ingredientProductId,
    p_movement_type:         input.movementType,
    p_quantity_delta:        input.quantityDelta,
    p_unit:                  input.unit,
    p_notes:                 input.notes || null,
    p_reference_type:        input.referenceType || null,
    p_reference_id:          input.referenceId || null,
  } as never);
  if (error) throw mapSupabaseError(error);

  const { data, error: readErr } = await supabase
    .from('inventory_movements')
    .select('*, ingredient_products(name)')
    .eq('organization_id', orgId)
    .eq('id', id as unknown as string)
    .single();
  if (readErr) throw mapSupabaseError(readErr);
  return toMovement(data);
}

// ---------------------------------------------------------------------------
// Lotti ingredienti (HACCP-lite)
// ---------------------------------------------------------------------------

export async function insertBatch(
  orgId: string,
  input: {
    ingredientProductId: string;
    purchaseOrderId: string | null;
    supplierId: string | null;
    lotNumber: string | null;
    expiryDate: string;
    quantity: number;
    unit: string;
    notes: string | null;
  },
): Promise<string> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('ingredient_batches')
    .insert({
      organization_id:       orgId,
      ingredient_product_id: input.ingredientProductId,
      purchase_order_id:     input.purchaseOrderId,
      supplier_id:           input.supplierId,
      lot_number:            input.lotNumber,
      expiry_date:           input.expiryDate,
      quantity_received:     input.quantity,
      quantity_remaining:    input.quantity,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      unit:                  input.unit as any,
      notes:                 input.notes,
    })
    .select('id')
    .single();
  if (error) throw mapSupabaseError(error);
  return data.id as string;
}

export async function listBatchesForOrder(orgId: string, purchaseOrderId: string): Promise<IngredientBatch[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('ingredient_batches')
    .select('*, ingredient_products(name)')
    .eq('organization_id', orgId)
    .eq('purchase_order_id', purchaseOrderId)
    .order('created_at');
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map(toBatch);
}

export async function listExpiringBatches(orgId: string, withinDays: number): Promise<ExpiringBatch[]> {
  const supabase = await createClient();
  const limitDate = new Date();
  limitDate.setDate(limitDate.getDate() + withinDays);
  const limitIso = limitDate.toISOString().slice(0, 10);

  const { data, error } = await supabase
    .from('v_expiring_batches')
    .select('*')
    .eq('organization_id', orgId)
    .lte('expiry_date', limitIso)
    .order('expiry_date');
  if (error) throw mapSupabaseError(error);

  return (data ?? []).map((r) => ({
    batchId:             r.batch_id,
    ingredientProductId: r.ingredient_product_id,
    ingredientName:      r.ingredient_name,
    lotNumber:           r.lot_number,
    expiryDate:          r.expiry_date,
    quantityRemaining:   Number(r.quantity_remaining),
    unit:                r.unit,
    daysToExpiry:        Number(r.days_to_expiry),
    supplierName:        r.supplier_name,
    suggestedRecipes:    r.suggested_recipes ?? [],
  }));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toBatch(row: any): IngredientBatch {
  return {
    id:                  row.id,
    ingredientProductId: row.ingredient_product_id,
    ingredientName:      row.ingredient_products?.name ?? '',
    purchaseOrderId:     row.purchase_order_id,
    lotNumber:           row.lot_number,
    expiryDate:          row.expiry_date,
    quantityReceived:    Number(row.quantity_received),
    quantityRemaining:   Number(row.quantity_remaining),
    unit:                row.unit,
    receivedAt:          row.received_at,
    notes:               row.notes,
  };
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export async function listLowStockAlerts(orgId: string): Promise<LowStockAlert[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('v_low_stock_alerts')
    .select('*')
    .eq('organization_id', orgId);

  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((r) => ({
    ingredientProductId: r.ingredient_product_id,
    ingredientName:      r.ingredient_name,
    supplierName:        r.supplier_name ?? null,
    currentQuantity:     r.current_quantity,
    minThreshold:        r.min_threshold,
    unit:                r.unit,
    alertLevel:          r.alert_level,
  }));
}

// ---------------------------------------------------------------------------
// Mappers
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toLevel(row: any): InventoryLevel {
  return {
    id:                  row.id,
    organizationId:      row.organization_id,
    ingredientProductId: row.ingredient_product_id,
    ingredientName:      row.ingredient_products?.name ?? '',
    unit:                row.ingredient_products?.unit ?? row.unit,
    currentQuantity:     row.current_quantity,
    minThreshold:        row.min_threshold,
    updatedAt:           row.last_updated_at,
  };
}

/**
 * Invenduto PRODOTTI FINITI (waste, delta negativo). Unico write-path client:
 * RPC record_finished_goods_waste (059). La proiezione finished_goods_levels si
 * aggiorna via trigger, mai da qui.
 */
export async function insertFinishedGoodsWaste(row: {
  recipeId: string;
  quantity: number;
  notes: string | null;
}): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase.rpc('record_finished_goods_waste' as never, {
    p_recipe_id: row.recipeId,
    p_quantity:  row.quantity,
    p_notes:     row.notes,
  } as never);
  if (error) throw mapSupabaseError(error);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toMovement(row: any): InventoryMovement {
  return {
    id:                  row.id,
    organizationId:      row.organization_id,
    ingredientProductId: row.ingredient_product_id,
    ingredientName:      row.ingredient_products?.name ?? '',
    movementType:        row.movement_type,
    quantityDelta:       row.quantity_delta,
    unit:                row.unit,
    referenceType:       row.reference_type,
    referenceId:         row.reference_id,
    notes:               row.notes,
    createdAt:           row.created_at,
    createdBy:           row.performed_by,
  };
}

// ---------------------------------------------------------------------------
// V3 — «Quanto ho adesso?»: ricerca e schede risposta. SOLO letture con il
// client di sessione (RLS per org) + filtro esplicito organization_id. Nessuna
// vista o RPC nuova: tabelle e viste esistenti (005, 050, 061, 063).
// ---------------------------------------------------------------------------

/** Pattern `ilike` con i metacaratteri di LIKE neutralizzati. */
export function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

const SEARCH_LIMIT = 20;

export interface IngredientHit { id: string; name: string; unit: string; isActive: boolean; sku: string | null }
export interface RecipeHit { id: string; name: string; emoji: string | null }
export interface LotHit {
  batchId: string; ingredientProductId: string; ingredientName: string;
  lotNumber: string; expiryDate: string; quantityRemaining: number; unit: string;
}

export async function searchIngredients(orgId: string, q: string): Promise<IngredientHit[]> {
  const supabase = await createClient();
  const pattern = likePattern(q);
  const cols = 'id, name, unit, is_active, sku';
  const [byName, bySku, byBarcode] = await Promise.all([
    supabase.from('ingredient_products').select(cols).eq('organization_id', orgId).ilike('name', pattern).order('name').limit(SEARCH_LIMIT),
    supabase.from('ingredient_products').select(cols).eq('organization_id', orgId).ilike('sku', pattern).limit(SEARCH_LIMIT),
    supabase.from('ingredient_products').select(cols).eq('organization_id', orgId).eq('barcode', q).limit(SEARCH_LIMIT),
  ]);
  for (const r of [byName, bySku, byBarcode]) if (r.error) throw mapSupabaseError(r.error);
  const seen = new Map<string, IngredientHit>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const row of [...(byName.data ?? []), ...(bySku.data ?? []), ...(byBarcode.data ?? [])] as any[]) {
    if (!seen.has(row.id)) {
      seen.set(row.id, { id: row.id, name: row.name, unit: row.unit, isActive: row.is_active, sku: row.sku });
    }
  }
  return [...seen.values()].slice(0, SEARCH_LIMIT);
}

export async function searchRecipes(orgId: string, q: string): Promise<RecipeHit[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('recipes')
    .select('id, name, emoji')
    .eq('organization_id', orgId)
    .eq('is_active', true)
    .ilike('name', likePattern(q))
    .order('name')
    .limit(SEARCH_LIMIT);
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((r) => ({ id: r.id, name: r.name, emoji: r.emoji }));
}

export async function searchLots(orgId: string, q: string): Promise<LotHit[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('ingredient_batches')
    .select('id, ingredient_product_id, lot_number, expiry_date, quantity_remaining, unit, ingredient_products(name)')
    .eq('organization_id', orgId)
    .eq('is_active', true)
    .ilike('lot_number', likePattern(q))
    .order('expiry_date')
    .limit(SEARCH_LIMIT);
  if (error) throw mapSupabaseError(error);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return ((data ?? []) as any[]).map((r) => ({
    batchId: r.id,
    ingredientProductId: r.ingredient_product_id,
    ingredientName: (Array.isArray(r.ingredient_products) ? r.ingredient_products[0]?.name : r.ingredient_products?.name) ?? '',
    lotNumber: r.lot_number ?? '',
    expiryDate: r.expiry_date,
    quantityRemaining: Number(r.quantity_remaining),
    unit: r.unit,
  }));
}

export interface LevelSnapshot { productId: string; currentQuantity: number; updatedAt: string }

export async function listIngredientLevelsFor(orgId: string, ids: string[]): Promise<LevelSnapshot[]> {
  if (ids.length === 0) return [];
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('inventory_levels')
    .select('ingredient_product_id, current_quantity, last_updated_at')
    .eq('organization_id', orgId)
    .in('ingredient_product_id', ids);
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((r) => ({
    productId: r.ingredient_product_id, currentQuantity: Number(r.current_quantity), updatedAt: r.last_updated_at,
  }));
}

export async function listFinishedLevelsFor(orgId: string, recipeIds: string[]): Promise<LevelSnapshot[]> {
  if (recipeIds.length === 0) return [];
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('finished_goods_levels')
    .select('recipe_id, current_quantity, updated_at')
    .eq('organization_id', orgId)
    .in('recipe_id', recipeIds);
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((r) => ({
    productId: r.recipe_id, currentQuantity: Number(r.current_quantity), updatedAt: r.updated_at,
  }));
}

export interface LedgerRow {
  id: string;
  movementType: string;
  quantityDelta: number;
  unit: string | null;
  referenceType: string | null;
  notes: string | null;
  createdAt: string;
}

/** Ultimi movimenti di un ingrediente (il primo è l'ultimo registrato). */
export async function listIngredientLedger(orgId: string, ingredientId: string, limit: number): Promise<LedgerRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('inventory_movements')
    .select('id, movement_type, quantity_delta, unit, reference_type, notes, created_at')
    .eq('organization_id', orgId)
    .eq('ingredient_product_id', ingredientId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((r) => ({
    id: r.id, movementType: r.movement_type, quantityDelta: Number(r.quantity_delta), unit: r.unit,
    referenceType: r.reference_type, notes: r.notes, createdAt: r.created_at,
  }));
}

/** Ultimi movimenti di un prodotto finito (registro 050). */
export async function listFinishedLedger(orgId: string, recipeId: string, limit: number): Promise<LedgerRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('finished_goods_movements')
    .select('id, movement_type, quantity_delta, reference_type, notes, created_at')
    .eq('organization_id', orgId)
    .eq('recipe_id', recipeId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((r) => ({
    id: r.id, movementType: r.movement_type, quantityDelta: Number(r.quantity_delta), unit: null,
    referenceType: r.reference_type, notes: r.notes, createdAt: r.created_at,
  }));
}

export async function getIngredientHead(orgId: string, id: string): Promise<IngredientHit | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('ingredient_products')
    .select('id, name, unit, is_active, sku')
    .eq('organization_id', orgId)
    .eq('id', id)
    .maybeSingle();
  if (error) throw mapSupabaseError(error);
  return data ? { id: data.id, name: data.name, unit: data.unit, isActive: data.is_active, sku: data.sku } : null;
}

export interface RecipeHead { id: string; name: string; emoji: string | null; piecesPerBatch: number }

export async function getRecipeHead(orgId: string, id: string): Promise<RecipeHead | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('recipes')
    .select('id, name, emoji, yield_quantity, base_portions')
    .eq('organization_id', orgId)
    .eq('id', id)
    .maybeSingle();
  if (error) throw mapSupabaseError(error);
  if (!data) return null;
  return {
    id: data.id, name: data.name, emoji: data.emoji,
    // Stessa resa della chiusura piano (050/060): yield_quantity, fallback base_portions.
    piecesPerBatch: Number(data.yield_quantity ?? data.base_portions ?? 0),
  };
}

/** Lotti attivi con residuo di un ingrediente (validi e scaduti: li divide `splitBatches`). */
export async function listActiveBatches(orgId: string, ingredientId: string) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('ingredient_batches')
    .select('id, lot_number, expiry_date, quantity_remaining, unit')
    .eq('organization_id', orgId)
    .eq('ingredient_product_id', ingredientId)
    .eq('is_active', true)
    .gt('quantity_remaining', 0)
    .order('expiry_date')
    .limit(50);
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((r) => ({
    id: r.id, lotNumber: r.lot_number, expiryDate: r.expiry_date,
    quantityRemaining: Number(r.quantity_remaining), unit: r.unit,
  }));
}

interface PlanJoin { organization_id: string; plan_date: string; status: string }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const one = <T,>(v: any): T | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null));

/** Righe di piani aperti da `fromDate` per le ricette indicate. */
async function listOpenPlanItems(orgId: string, recipeIds: string[], fromDate: string) {
  if (recipeIds.length === 0) return [];
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('production_plan_items')
    .select('production_plan_id, recipe_id, batch_count, production_plans!inner(organization_id, plan_date, status)')
    .eq('production_plans.organization_id', orgId)
    .in('production_plans.status', ['draft', 'in_progress'])
    .gte('production_plans.plan_date', fromDate)
    .in('recipe_id', recipeIds)
    .limit(500);
  if (error) throw mapSupabaseError(error);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return ((data ?? []) as any[]).map((r) => {
    const p = one<PlanJoin>(r.production_plans);
    return {
      planId: r.production_plan_id as string,
      recipeId: r.recipe_id as string,
      batchCount: Number(r.batch_count),
      planDate: p?.plan_date ?? '',
      planStatus: p?.status ?? '',
    };
  });
}

/** Fabbisogno dei piani futuri per un ingrediente: BOM × impasti, unità della ricetta. */
export async function listPlannedUseLines(orgId: string, ingredientId: string, fromDate: string) {
  const supabase = await createClient();
  const { data: bom, error } = await supabase
    .from('recipe_ingredients')
    .select('recipe_id, quantity, unit, recipes!inner(organization_id)')
    .eq('recipes.organization_id', orgId)
    .eq('ingredient_product_id', ingredientId)
    .limit(500);
  if (error) throw mapSupabaseError(error);
  const perRecipe = new Map<string, { quantity: number; unit: string }[]>();
  for (const b of bom ?? []) {
    const arr = perRecipe.get(b.recipe_id) ?? [];
    arr.push({ quantity: Number(b.quantity), unit: b.unit });
    perRecipe.set(b.recipe_id, arr);
  }
  const items = await listOpenPlanItems(orgId, [...perRecipe.keys()], fromDate);
  return items.flatMap((it) =>
    (perRecipe.get(it.recipeId) ?? []).map((b) => ({
      planId: it.planId, planDate: it.planDate, planStatus: it.planStatus,
      batchCount: it.batchCount, quantityPerBatch: b.quantity, unit: b.unit,
    })),
  );
}

/** Produzione pianificata di un prodotto finito (impasti dei piani aperti futuri). */
export async function listPlannedOutputLines(orgId: string, recipeId: string, fromDate: string, piecesPerBatch: number) {
  const items = await listOpenPlanItems(orgId, [recipeId], fromDate);
  return items.map((it) => ({
    planId: it.planId, planDate: it.planDate, planStatus: it.planStatus, batchCount: it.batchCount, piecesPerBatch,
  }));
}

/** Prenotazioni cliente future per un prodotto finito (righe con ricetta collegata). */
export async function listReservationLines(orgId: string, recipeId: string, fromDate: string) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('customer_order_items')
    .select('customer_order_id, quantity, customer_orders!inner(organization_id, pickup_date, status)')
    .eq('customer_orders.organization_id', orgId)
    .gte('customer_orders.pickup_date', fromDate)
    .eq('recipe_id', recipeId)
    .limit(500);
  if (error) throw mapSupabaseError(error);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return ((data ?? []) as any[]).map((r) => {
    const o = one<{ pickup_date: string; status: string }>(r.customer_orders);
    return {
      customerOrderId: r.customer_order_id as string,
      pickupDate: o?.pickup_date ?? '',
      status: o?.status ?? '',
      quantity: Number(r.quantity),
    };
  });
}

/** Riga di oggi della vista 063 (riporto + movimenti del giorno) per un prodotto finito. */
export async function getFinishedTodayRow(orgId: string, recipeId: string, businessDate: string) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('v_finished_goods_daily_theoretical')
    .select('opening_qty, produced_qty, sold_qty, wasted_qty, remaining_theoretical' as never)
    .eq('organization_id', orgId)
    .eq('sellable_product_id', recipeId)
    .eq('business_date', businessDate)
    .maybeSingle();
  if (error) throw mapSupabaseError(error);
  if (!data) return null;
  const r = data as unknown as Record<string, number | string | null>;
  return {
    openingQty: Number(r.opening_qty ?? 0),
    producedQty: Number(r.produced_qty ?? 0),
    soldQty: Number(r.sold_qty ?? 0),
    wastedQty: Number(r.wasted_qty ?? 0),
    remaining: Number(r.remaining_theoretical ?? 0),
  };
}
