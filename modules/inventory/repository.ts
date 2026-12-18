// =============================================================================
// modules/inventory/repository.ts
// Query database per il contesto inventory.
// =============================================================================

import { addDays, businessToday } from '@/lib/business-calendar';
import { createClient } from '@/lib/supabase/server';
import { STOCK_EXCEPTION_FILTER } from '@/lib/inventory-row-filters';
import { DatabaseError, mapSupabaseError, NotFoundError } from '@/lib/errors';
import { chunked, exactCount, READ_PAGE, readAllPages } from '@/lib/supabase/paging';
import type { Database as GeneratedDatabase } from '@/lib/database.generated';
import type { UnitOfMeasure } from '@/lib/database.types';
import type { TodayCountRow } from './types';
import type { InventoryLevel, InventoryMovement, LowStockAlert, IngredientBatch, ExpiringBatch, AnswerBatch } from './types';
import type { CreateMovementInput, UpdateThresholdInput } from './schemas';
import { lotCountHistorySchema, lotCountResultSchema, lotReviewRowSchema, type ReconcileLotsInput } from './schemas';
import { referenceKey, type ReceiptDocument, type ResolvedReference } from './provenance';
import { romeDayStartIso, nextIsoDay, type PlannedBatches } from './answer';

// ---------------------------------------------------------------------------
// Inventory Levels
// ---------------------------------------------------------------------------

export async function listInventoryLevels(orgId: string): Promise<InventoryLevel[]> {
  const supabase = await createClient();
  // A pagine con ordinamento stabile (nome, poi id): oltre 1000 righe il max_rows troncava in silenzio.
  const { data, error } = await readAllPages((from, to) => supabase
    .from('inventory_levels')
    .select('*, ingredient_products(name, unit)')
    .eq('organization_id', orgId)
    .order('ingredient_products(name)')
    .order('id')
    .range(from, to));

  if (error) throw mapSupabaseError(error);
  return data.map(toLevel);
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

export async function updateThreshold(
  orgId: string,
  input: UpdateThresholdInput,
): Promise<number | null> {
  const supabase = await createClient();
  // Solo il primo movimento crea il livello. Il valore visto protegge da modifiche concorrenti.
  const { data, error } = await supabase
    .from('inventory_levels')
    .update({ min_threshold: input.minThreshold })
    .eq('organization_id', orgId)
    .eq('ingredient_product_id', input.ingredientProductId)
    .eq('min_threshold', input.expectedThreshold)
    .select('min_threshold')
    .maybeSingle();

  if (error) throw mapSupabaseError(error);
  return data ? Number(data.min_threshold) : null;
}

// ---------------------------------------------------------------------------
// Inventory Movements (append-only)
// ---------------------------------------------------------------------------

export interface MovementFilter {
  ingredientProductId?: string;
  movementType?: string;
  /** Giorno iniziale incluso, `YYYY-MM-DD` (ora di Roma). */
  from?: string;
  /** Giorno finale incluso, `YYYY-MM-DD` (ora di Roma). */
  to?: string;
}

/** Giorno incluso fino alla mezzanotte locale successiva, anche al cambio d'ora. */
export async function listDeltasThrough(orgId: string, ingredientIds: string[], day: string) {
  const supabase = await createClient();
  const end = romeDayStartIso(nextIsoDay(day));
  const { data, error } = await readAllPages((from, to) => supabase
    .from('inventory_movements')
    .select('ingredient_product_id,quantity_delta,unit')
    .eq('organization_id', orgId)
    .in('ingredient_product_id', ingredientIds)
    .lt('created_at', end)
    .order('created_at')
    .order('id')
    .range(from, to));
  if (error) throw mapSupabaseError(error);
  return data;
}

export async function listMovements(
  orgId: string,
  filter: MovementFilter = {},
  limit = 100,
  withTotal = false,
): Promise<{ rows: InventoryMovement[]; total: number | null }> {
  const supabase = await createClient<GeneratedDatabase>();
  const start = filter.from && romeDayStartIso(filter.from);
  const end = filter.to && romeDayStartIso(nextIsoDay(filter.to));
  const rows: InventoryMovement[] = [];
  let total: number | null = null;
  while (rows.length < Math.min(limit, total ?? limit)) {
    const last = rows.at(-1);
    const count = !last && (withTotal || limit > READ_PAGE);
    let query = supabase.from('inventory_movements')
      .select(
        'id,organization_id,ingredient_product_id,ingredient_products(name),movement_type,quantity_delta,unit,reference_type,reference_id,receipt_line_id,notes,created_at,performed_by',
        count ? { count: 'exact' } : undefined,
      )
      .eq('organization_id', orgId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(Math.min(READ_PAGE, limit - rows.length));

    if (filter.ingredientProductId) query = query.eq('ingredient_product_id', filter.ingredientProductId);
    if (filter.movementType) query = query.eq('movement_type', filter.movementType as never);
    if (start) query = query.gte('created_at', start);
    if (end) query = query.lt('created_at', end);
    // L'offset slitterebbe se arrivasse un movimento durante lo scaricamento.
    // Il cursore usa solo valori del registro e conserva i microsecondi di Postgres.
    if (last) query = query.or(`created_at.lt."${last.createdAt}",and(created_at.eq."${last.createdAt}",id.lt.${last.id})`);

    const result = await query;
    if (result.error) throw mapSupabaseError(result.error);
    if (count) total = exactCount(result, 'Movimenti');
    if (!result.data?.length) {
      if (total !== null && rows.length < total) throw new DatabaseError('Lettura incompleta dei movimenti.');
      break;
    }
    rows.push(...result.data.map(toMovement));
    if (total === null) break;
  }
  return { rows, total };
}

export interface InventoryCountResult {
  movementId: string | null;
  previous: number;
  counted: number;
  delta: number;
  unit: UnitOfMeasure;
  /** true = stessa richiesta già registrata: è l'esito di allora, nessun nuovo movimento. */
  replayed: boolean;
}

type CommandOwner = { org: string; user: string; inspectOnly: boolean };

/** Chiave ed effetto sono registrati nella stessa transazione (089, 092).
 * Rileggere il movimento originale anche se il saldo è già cambiato. */
async function committedMovement(owner: CommandOwner, key: string, scope: 'inventory.exit' | 'inventory.count',
  product: string, unit: UnitOfMeasure, quantity: number, previous?: number) {
  const db = await createClient<GeneratedDatabase>();
  const { data: command, error } = await db.from('command_keys').select('created_by,result')
    .eq('organization_id', owner.org).eq('scope', scope).eq('request_key', key).maybeSingle();
  if (error) throw mapSupabaseError(error);
  if (!command) {
    // Il tempo trascorso da solo non prova che il primo tentativo si sia fermato.
    if (owner.inspectOnly) throw new DatabaseError('Movimento non ancora verificabile.');
    return null;
  }
  const result = command.result as Record<string, unknown>;
  const mismatch = () => new DatabaseError('Esito del movimento da verificare.');
  if (command.created_by !== owner.user || typeof result?.movement_id !== 'string') throw mismatch();
  const { data: move, error: readError } = await db.from('inventory_movements')
    .select('movement_type,quantity_delta,qty_before,qty_after,unit')
    .eq('organization_id', owner.org).eq('performed_by', owner.user)
    .eq('ingredient_product_id', product).eq('id', result.movement_id).maybeSingle();
  if (readError) throw mapSupabaseError(readError);
  const count = scope === 'inventory.count';
  if (!move || move.unit !== unit || result.unit !== unit ||
      move.movement_type !== (count ? 'manual_adjustment' : 'waste') ||
      Number(move.quantity_delta) !== (count ? Number(result.delta) : -quantity) ||
      Number(move.qty_before) !== Number(count ? result.previous : result.qty_before) ||
      Number(move.qty_after) !== Number(count ? result.counted : result.qty_after) ||
      (count ? Number(result.counted) !== quantity || Number(result.previous) !== previous
        : result.kind !== 'waste' || result.ingredient_product_id !== product || Number(result.quantity) !== quantity)) {
    throw mismatch();
  }
  return { ...result, replayed: true };
}

/**
 * Conteggio assoluto di una materia prima (089): saldo letto sotto lock, confronto con il saldo
 * visto, chiave di richiesta. Il delta lo calcola il database, mai l'app.
 */
export async function recordInventoryCount(input: {
  verify?: CommandOwner;
  ingredientProductId: string; counted: number; unit: UnitOfMeasure; expectedBalance?: number; requestKey?: string;
}): Promise<InventoryCountResult> {
  const supabase = await createClient();
  const confirmed = input.verify && input.requestKey
    ? await committedMovement(input.verify, input.requestKey, 'inventory.count', input.ingredientProductId, input.unit, input.counted, input.expectedBalance) : null;
  const { data, error } = confirmed ? { data: confirmed, error: null } : await supabase.rpc('record_inventory_count' as never, {
    p_ingredient_product_id: input.ingredientProductId,
    p_counted: input.counted,
    p_unit: input.unit,
    p_expected_balance: input.expectedBalance ?? null,
    p_request_key: input.requestKey ?? null,
  } as never);
  if (error) throw mapSupabaseError(error);
  const r = data as unknown as { movement_id: string | null; previous: number; counted: number; delta: number; unit: UnitOfMeasure; replayed: boolean };
  return { movementId: r.movement_id, previous: Number(r.previous), counted: Number(r.counted), delta: Number(r.delta), unit: r.unit, replayed: Boolean(r.replayed) };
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
  const supabase = await createClient<GeneratedDatabase>();
  const args = {
    p_ingredient_product_id: input.ingredientProductId,
    p_movement_type: input.movementType,
    p_quantity_delta: input.quantityDelta,
    p_unit: input.unit,
    p_notes: input.notes || undefined,
    p_reference_type: input.referenceType || undefined,
    p_reference_id: input.referenceId || undefined,
  };
  const { data: id, error } = input.requestKey
    ? await supabase.rpc('record_inventory_movement_once', { ...args, p_request_key: input.requestKey })
    : await supabase.rpc('record_inventory_movement', args);
  if (error) throw mapSupabaseError(error);

  const { data, error: readErr } = await supabase
    .from('inventory_movements')
    .select('*, ingredient_products(name)')
    .eq('organization_id', orgId)
    .eq('id', id!)
    .single();
  if (readErr) throw mapSupabaseError(readErr);
  return toMovement(data);
}

// ---------------------------------------------------------------------------
// Lotti ingredienti (HACCP-lite)
// ---------------------------------------------------------------------------

export async function insertBatch(input: {
  ingredientProductId: string;
  purchaseOrderId: string | null;
  lotNumber: string | null;
  expiryDate: string;
  quantity: number;
  unit: UnitOfMeasure;
  notes: string | null;
}): Promise<string> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase.rpc('assign_ingredient_batch', {
    p_product: input.ingredientProductId,
    p_order: input.purchaseOrderId,
    p_lot: input.lotNumber,
    p_expiry: input.expiryDate,
    p_quantity: input.quantity,
    p_unit: input.unit,
    p_notes: input.notes,
  } as GeneratedDatabase['public']['Functions']['assign_ingredient_batch']['Args']);
  if (error) throw mapSupabaseError(error);
  if (!data) throw new NotFoundError('Lotto');
  return data;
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
  const limitIso = addDays(businessToday(), withinDays);

  const { data, error } = await readAllPages((from, to) => supabase
    .from('v_expiring_batches')
    .select('*')
    .eq('organization_id', orgId)
    .lte('expiry_date', limitIso)
    .order('expiry_date').order('batch_id').range(from, to));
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

// Solo le colonne che identificano la segnalazione vista. Stesso filtro di Magazzino.
export async function listStockAlertVersions(orgId: string) {
  const db = await createClient();
  const { data, error } = await readAllPages((from, to) => db.from('v_inventory_stock_full')
    .select('ingredient_product_id, current_quantity, min_threshold, last_updated_at')
    .eq('organization_id', orgId).or(STOCK_EXCEPTION_FILTER)
    .order('ingredient_product_id').range(from, to));
  if (error) throw mapSupabaseError(error);
  return data.map(r => [r.ingredient_product_id, r.current_quantity, r.min_threshold, r.last_updated_at]);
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
  /** 092: chiave del comando (replay senza secondo scarto). */
  requestKey?: string;
}): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase.rpc('record_finished_goods_waste' as never, {
    p_recipe_id: row.recipeId,
    p_quantity:  row.quantity,
    p_notes:     row.notes,
    p_request_key: row.requestKey ?? null,
  } as never);
  if (error) throw mapSupabaseError(error);
}

export interface StockExitRow {
  movementId: string;
  quantity: number;
  unit: UnitOfMeasure;
  qtyBefore: number;
  qtyAfter: number;
  lots: { batchId: string; lotNumber: string | null; expiryDate: string; quantity: number; unit: UnitOfMeasure }[];
  untrackedQuantity: number;
  replayed: boolean;
}

/** 092: scarto o reso di una materia prima, registro + lotti (RPC record_stock_exit). */
export async function recordStockExitRpc(row: {
  verify?: CommandOwner;
  ingredientProductId: string;
  kind: 'waste' | 'return_to_supplier';
  quantity: number;
  unit: UnitOfMeasure;
  batchId?: string;
  notes?: string | null;
  requestKey?: string;
}): Promise<StockExitRow> {
  const supabase = await createClient();
  const confirmed = row.verify && row.requestKey && row.kind === 'waste'
    ? await committedMovement(row.verify, row.requestKey, 'inventory.exit', row.ingredientProductId, row.unit, row.quantity) : null;
  const { data, error } = confirmed ? { data: confirmed, error: null } : await supabase.rpc('record_stock_exit' as never, {
    p_ingredient_product_id: row.ingredientProductId,
    p_kind: row.kind,
    p_quantity: row.quantity,
    p_unit: row.unit,
    p_batch_id: row.batchId ?? null,
    p_notes: row.notes ?? null,
    p_request_key: row.requestKey ?? null,
  } as never);
  if (error) throw mapSupabaseError(error);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const r = (data ?? {}) as any;
  return {
    movementId: String(r.movement_id ?? ''),
    quantity: Number(r.quantity ?? 0),
    unit: r.unit as UnitOfMeasure,
    qtyBefore: Number(r.qty_before ?? 0),
    qtyAfter: Number(r.qty_after ?? 0),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    lots: (Array.isArray(r.lots) ? r.lots : []).map((l: any) => ({
      batchId: String(l.batch_id ?? ''), lotNumber: l.lot_number ?? null, expiryDate: String(l.expiry_date ?? ''),
      quantity: Number(l.quantity ?? 0), unit: l.unit as UnitOfMeasure,
    })),
    untrackedQuantity: Number(r.untracked_quantity ?? 0),
    replayed: r.replayed === true,
  };
}

export interface LotCoverageRow {
  ingredientProductId: string;
  unit: UnitOfMeasure;
  ledgerQuantity: number;
  lotsQuantity: number;
  expiredQuantity: number;
  openLots: number;
  unattributedQuantity: number;
  lotsExcessQuantity: number;
}

export async function listLotReview(orgId: string, product?: string) {
  const db = await createClient<GeneratedDatabase>();
  const { data, error } = await readAllPages((from, to) => {
    const query = db.from('v_inventory_lot_review').select('*').eq('organization_id', orgId);
    if (product) query.eq('ingredient_product_id', product);
    return query.order('name').order('ingredient_product_id').range(from, to);
  });
  if (error) throw mapSupabaseError(error);
  return lotReviewRowSchema.array().parse(data);
}

/** Stesse due schede di Ricevimenti. Un DDT futuro non entra nel controllo di oggi. */
export async function countReceiptsForStocktake(orgId: string, today: string, tab: 'open' | 'expected') {
  const db = await createClient<GeneratedDatabase>();
  const result = await db.from('purchase_receipts').select('id', { head: true, count: 'exact' })
    .eq('organization_id', orgId).eq('mode', 'bakery')
    .in('status', tab === 'open' ? ['draft', 'partial'] : ['expected'])
    .lt('created_at', romeDayStartIso(nextIsoDay(today)))
    .or(`ddt_date.is.null,ddt_date.lte.${today}`);
  if (result.error) throw mapSupabaseError(result.error);
  return exactCount(result, 'Ricevimenti');
}

export async function listPlanLinesForStocktake(orgId: string, today: string) {
  const db = await createClient<GeneratedDatabase>();
  const { data, error } = await readAllPages((from, to) => db.from('production_plan_items')
    .select('production_plan_id, batch_count, posted_batch_count, production_plans!inner(plan_date)')
    .eq('production_plans.organization_id', orgId)
    .in('production_plans.status', ['draft', 'in_progress'])
    .lte('production_plans.plan_date', today)
    .order('id').range(from, to));
  if (error) throw mapSupabaseError(error);
  return data;
}

export async function reconcileInventoryLots(input: ReconcileLotsInput) {
  const db = await createClient<GeneratedDatabase>();
  const { data, error } = await db.rpc('reconcile_inventory_lots', {
    p_product: input.product, p_expected: input.expected, p_lots: input.lots, p_reason: input.reason,
    p_key: input.requestKey, p_add: input.addition,
  });
  if (error) throw mapSupabaseError(error);
  return lotCountResultSchema.parse(data);
}

export async function listRecentLotCounts(orgId: string, product: string) {
  const db = await createClient<GeneratedDatabase>();
  const { data, error } = await db.from('inventory_lot_counts')
    .select('id, created_at, created_by, reason, balance, unit, counts')
    .eq('organization_id', orgId).eq('ingredient_product_id', product)
    .order('created_at', { ascending: false }).order('id').limit(10);
  if (error) throw mapSupabaseError(error);
  return lotCountHistorySchema.array().parse(data);
}

/** 092: registro contro lotti, per ingrediente (vista v_inventory_lot_coverage). */
export async function listLotCoverage(orgId: string, ingredientProductIds?: string[]): Promise<LotCoverageRow[]> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await readAllPages((from, to) => {
    const query = supabase.from('v_inventory_lot_coverage')
      .select('ingredient_product_id, unit, ledger_quantity, lots_quantity, expired_quantity, open_lots, unattributed_quantity, lots_excess_quantity')
      .eq('organization_id', orgId);
    if (ingredientProductIds?.length) query.in('ingredient_product_id', ingredientProductIds);
    return query.order('ingredient_product_id').range(from, to);
  });
  if (error) throw mapSupabaseError(error);
  return data.map((r) => ({
    ingredientProductId: String(r.ingredient_product_id),
    unit: r.unit as UnitOfMeasure,
    ledgerQuantity: Number(r.ledger_quantity ?? 0),
    lotsQuantity: Number(r.lots_quantity ?? 0),
    expiredQuantity: Number(r.expired_quantity ?? 0),
    openLots: Number(r.open_lots ?? 0),
    unattributedQuantity: Number(r.unattributed_quantity ?? 0),
    lotsExcessQuantity: Number(r.lots_excess_quantity ?? 0),
  }));
}

/** V7 (072): chiusura banco, esito per riga dalla RPC. */
export async function closeCounterBatch(
  lines: { key: string; recipeId: string; counted: number; waste: number; expectedBalance: number }[],
): Promise<{
  key: string; recipeId: string; status: string; code: string | null; message: string | null;
  counted: number | null; wasted: number | null; kept: number | null; difference: number | null;
}[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('close_counter_batch' as never, {
    // 092: contato e scarto distinti; la differenza sul registrato è una rettifica di conteggio.
    p_lines: lines.map((l) => ({ key: l.key, recipe_id: l.recipeId, counted: l.counted, waste: l.waste, expected_balance: l.expectedBalance })),
    p_notes: 'Chiusura banco',
  } as never);
  if (error) throw mapSupabaseError(error);
  const rows = Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
  const num = (v: unknown): number | null => (v === undefined || v === null ? null : Number(v));
  return rows.map((r) => ({
    key: String(r.key ?? ''),
    recipeId: String(r.recipe_id ?? ''),
    status: String(r.status ?? 'failed'),
    code: typeof r.code === 'string' ? r.code : null,
    message: typeof r.message === 'string' ? r.message : null,
    counted: num(r.counted), wasted: num(r.wasted), kept: num(r.kept), difference: num(r.difference),
  }));
}

/** Una riga di counter_counts corrisponde a un conteggio anche quando produce zero o due movimenti. */
export async function listTodayCounts(orgId: string, kind: 'materia' | 'banco', day: string): Promise<TodayCountRow[]> {
  const supabase = await createClient<GeneratedDatabase>();
  if (kind === 'materia') {
    const start = romeDayStartIso(day);
    const end = romeDayStartIso(nextIsoDay(day));
    const { data, error } = await readAllPages((from, to) => supabase
      .from('inventory_movements')
      .select('id, ingredient_product_id, quantity_delta, unit, notes, created_at, ingredient_products(name)')
      .eq('organization_id', orgId)
      .eq('movement_type', 'manual_adjustment')
      .gte('created_at', start)
      .lt('created_at', end)
      .order('created_at', { ascending: false })
      .order('id')
      .range(from, to));
    if (error) throw mapSupabaseError(error);
    return data.map(r => ({
      id: r.id, itemId: r.ingredient_product_id, at: r.created_at, kind: 'rettifica',
      name: r.ingredient_products?.name ?? 'Ingrediente',
      delta: Number(r.quantity_delta), unit: r.unit, note: r.notes,
    }));
  }
  const { data, error } = await readAllPages((from, to) => supabase
    .from('counter_counts')
    .select('id, recipe_id, counted, wasted, kept, difference, created_at, recipes(name)')
    .eq('organization_id', orgId)
    .eq('business_date', day)
    .order('created_at', { ascending: false })
    .order('id')
    .range(from, to));
  if (error) throw mapSupabaseError(error);
  return data.map(r => ({
    id: r.id, itemId: r.recipe_id, at: r.created_at, kind: 'chiusura',
    name: r.recipes?.name ?? 'Prodotto',
    counted: Number(r.counted), wasted: Number(r.wasted),
    kept: Number(r.kept ?? r.counted - r.wasted), difference: Number(r.difference),
  }));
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
    receiptLineId:       row.receipt_line_id ?? null,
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
  const supabase = await createClient<GeneratedDatabase>();
  const find = (pattern: string) => supabase
    .from('ingredient_batches')
    .select('id, ingredient_product_id, lot_number, expiry_date, quantity_remaining, unit, ingredient_products(name)')
    .eq('organization_id', orgId)
    .eq('is_active', true)
    .ilike('lot_number', pattern)
    .order('expiry_date').order('id')
    .limit(SEARCH_LIMIT);
  const pattern = likePattern(q);
  const { data, error } = await find(pattern);
  if (error) throw mapSupabaseError(error);
  let matches = data ?? [];
  // Se la prima pagina è piena il codice esatto può essere oltre il limite.
  // Togliamo solo i due % esterni, mantenendo l'escape dei caratteri del codice.
  if (matches.length === SEARCH_LIMIT) {
    const exact = await find(pattern.slice(1, -1));
    if (exact.error) throw mapSupabaseError(exact.error);
    const byId = new Map([...(exact.data ?? []), ...matches].map(row => [row.id, row]));
    matches = Array.from(byId.values()).slice(0, SEARCH_LIMIT);
  }
  return matches.map((r) => ({
    batchId: r.id,
    ingredientProductId: r.ingredient_product_id,
    ingredientName: r.ingredient_products?.name ?? '',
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

// PostgREST applica il limite sulla relazione incorporata per ciascun prodotto.
// Due letture totali anche con più risultati, senza scaricare il registro completo.
export async function searchLastMovements(orgId: string, ids: string[], kind: 'materia' | 'finito') {
  const result = new Map<string, { movementType: string; createdAt: string } | null>();
  if (!ids.length) return result;
  const db = await createClient<GeneratedDatabase>();
  const { data, error } = kind === 'materia'
    ? await db.from('ingredient_products')
      .select('id, last:inventory_movements!inventory_movements_ingredient_product_id_fkey(movement_type, created_at)')
      .eq('organization_id', orgId).in('id', ids).eq('last.organization_id', orgId)
      .order('created_at', { ascending: false, referencedTable: 'last' }).limit(1, { referencedTable: 'last' })
    : await db.from('recipes')
      .select('id, last:finished_goods_movements!finished_goods_movements_recipe_id_fkey(movement_type, created_at)')
      .eq('organization_id', orgId).in('id', ids).eq('last.organization_id', orgId)
      .order('created_at', { ascending: false, referencedTable: 'last' }).limit(1, { referencedTable: 'last' });
  if (error) throw mapSupabaseError(error);
  for (const row of data ?? []) {
    const last = row.last[0];
    result.set(row.id, last ? { movementType: last.movement_type, createdAt: last.created_at } : null);
  }
  return result;
}

export interface LedgerRow {
  receiptLineId?: string | null;
  id: string;
  movementType: string;
  quantityDelta: number;
  unit: string | null;
  referenceType: string | null;
  referenceId: string | null;
  notes: string | null;
  createdAt: string;
}

/** Ultimi movimenti di un ingrediente (il primo è l'ultimo registrato). */
export async function listIngredientLedger(orgId: string, ingredientId: string, limit: number): Promise<LedgerRow[]> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase
    .from('inventory_movements')
    .select('id, movement_type, quantity_delta, unit, reference_type, reference_id, receipt_line_id, notes, created_at')
    .eq('organization_id', orgId)
    .eq('ingredient_product_id', ingredientId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(limit);
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((r) => ({
    id: r.id, movementType: r.movement_type, quantityDelta: Number(r.quantity_delta), unit: r.unit,
    receiptLineId: r.receipt_line_id,
    referenceType: r.reference_type, referenceId: r.reference_id, notes: r.notes, createdAt: r.created_at,
  }));
}

/** Ultimi movimenti di un prodotto finito (registro 050). */
export async function listFinishedLedger(orgId: string, recipeId: string, limit: number): Promise<LedgerRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('finished_goods_movements')
    .select('id, movement_type, quantity_delta, reference_type, reference_id, notes, created_at')
    .eq('organization_id', orgId)
    .eq('recipe_id', recipeId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(limit);
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((r) => ({
    id: r.id, movementType: r.movement_type, quantityDelta: Number(r.quantity_delta), unit: null,
    referenceType: r.reference_type, referenceId: r.reference_id, notes: r.notes, createdAt: r.created_at,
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

/** Il lotto richiesto può essere esaurito. Lo rileggiamo solo per l'ingrediente e la pasticceria della scheda. */
async function answerBatchQuery(orgId: string, ingredientId: string) {
  const supabase = await createClient();
  return () => supabase
    .from('ingredient_batches')
    .select('id, lot_number, expiry_date, quantity_remaining, unit')
    .eq('organization_id', orgId)
    .eq('ingredient_product_id', ingredientId)
    .eq('is_active', true);
}

function toAnswerBatch(row: Pick<GeneratedDatabase['public']['Tables']['ingredient_batches']['Row'],
  'id' | 'lot_number' | 'expiry_date' | 'quantity_remaining' | 'unit'>): AnswerBatch {
  return {
    id: row.id, lotNumber: row.lot_number, expiryDate: row.expiry_date,
    quantityRemaining: Number(row.quantity_remaining), unit: row.unit,
  };
}

export async function getAnswerBatch(orgId: string, ingredientId: string, batchId: string) {
  const query = await answerBatchQuery(orgId, ingredientId);
  const { data, error } = await query().eq('id', batchId).maybeSingle();
  if (error) throw mapSupabaseError(error);
  return data ? toAnswerBatch(data) : null;
}

/** Lotti attivi con residuo di un ingrediente (validi e scaduti: li divide `splitBatches`). */
export async function listActiveBatches(orgId: string, ingredientId: string) {
  const query = await answerBatchQuery(orgId, ingredientId);
  const { data, error } = await readAllPages((from, to) => query()
    .gt('quantity_remaining', 0)
    .order('expiry_date').order('received_at').order('id')
    .range(from, to));
  if (error) throw mapSupabaseError(error);
  return data.map(toAnswerBatch);
}

interface PlanJoin { organization_id: string; plan_date: string; status: string }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const one = <T,>(v: any): T | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null));

/** Righe di piani aperti da `fromDate` per le ricette indicate. */
async function listOpenPlanItems(orgId: string, recipeIds: string[], fromDate: string) {
  if (recipeIds.length === 0) return [];
  const supabase = await createClient<GeneratedDatabase>();
  const items: (PlannedBatches & { recipeId: string })[] = [];
  for (const ids of chunked(recipeIds)) {
    const { data, error } = await readAllPages((from, to) => supabase
      .from('production_plan_items')
      .select('production_plan_id, recipe_id, batch_count, posted_batch_count, production_plans!inner(organization_id, plan_date, status)')
      .eq('production_plans.organization_id', orgId)
      .in('production_plans.status', ['draft', 'in_progress'])
      .gte('production_plans.plan_date', fromDate)
      .in('recipe_id', ids)
      .order('id').range(from, to));
    if (error) throw mapSupabaseError(error);
    for (const r of data) {
      const p = one<PlanJoin>(r.production_plans);
      items.push({
        planId: r.production_plan_id,
        recipeId: r.recipe_id,
        batchCount: Number(r.batch_count),
        postedBatchCount: Number(r.posted_batch_count),
        planDate: p?.plan_date ?? '',
        planStatus: p?.status ?? '',
      });
    }
  }
  return items;
}

/** Fabbisogno dei piani futuri per un ingrediente: BOM × impasti, unità della ricetta. */
export async function listPlannedUseLines(orgId: string, ingredientId: string, fromDate: string) {
  const supabase = await createClient();
  const { data: bom, error } = await readAllPages((from, to) => supabase
    .from('recipe_ingredients')
    .select('recipe_id, quantity, unit, recipes!inner(organization_id)')
    .eq('recipes.organization_id', orgId)
    .eq('ingredient_product_id', ingredientId)
    .order('id').range(from, to));
  if (error) throw mapSupabaseError(error);
  const perRecipe = new Map<string, { quantity: number; unit: string }[]>();
  for (const b of bom) {
    const arr = perRecipe.get(b.recipe_id) ?? [];
    arr.push({ quantity: Number(b.quantity), unit: b.unit });
    perRecipe.set(b.recipe_id, arr);
  }
  const items = await listOpenPlanItems(orgId, [...perRecipe.keys()], fromDate);
  return items.flatMap((it) =>
    (perRecipe.get(it.recipeId) ?? []).map((b) => ({
      ...it, quantityPerBatch: b.quantity, unit: b.unit,
    })),
  );
}

/** Produzione pianificata di un prodotto finito (impasti dei piani aperti futuri). */
export async function listPlannedOutputLines(orgId: string, recipeId: string, fromDate: string, piecesPerBatch: number) {
  const items = await listOpenPlanItems(orgId, [recipeId], fromDate);
  return items.map((it) => ({ ...it, piecesPerBatch }));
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

// ---------------------------------------------------------------------------
// V4 — Provenienza: rilettura dei riferimenti dei movimenti. SOLO letture con
// il client di sessione (RLS) + filtro esplicito organization_id: un id che
// appartiene a un'altra org semplicemente non torna, e la UI non mostra il link.
// ---------------------------------------------------------------------------

export interface ResolvedReferences {
  index: Map<string, ResolvedReference>;
  /** Almeno una lettura è fallita: alcuni riferimenti restano solo etichetta. */
  partial: boolean;
}

export async function resolveReferences(
  orgId: string,
  refs: { purchase_receipt: string[]; purchase_order: string[]; production_plan: string[]; sale_line: string[] },
): Promise<ResolvedReferences> {
  const supabase = await createClient<GeneratedDatabase>();
  const index = new Map<string, ResolvedReference>();
  let partial = false;

  const [receipts, orders, plans, saleLines] = await Promise.all([
    refs.purchase_receipt.length
      ? supabase.from('purchase_receipts')
          .select('id, ddt_number, ddt_date, supplier_id, source_document_id, completed_at, created_at, purchase_receipt_lines!purchase_receipt_lines_receipt_id_fkey(id, part_of, document_key, qty_posted, document_line_items!document_line_items_receipt_line_id_fkey(document_id))')
          .eq('organization_id', orgId).in('id', refs.purchase_receipt)
      : null,
    refs.purchase_order.length
      ? supabase.from('purchase_orders').select('id, order_date, supplier_id')
          .eq('organization_id', orgId).in('id', refs.purchase_order)
      : null,
    refs.production_plan.length
      ? supabase.from('production_plans').select('id, plan_date')
          .eq('organization_id', orgId).in('id', refs.production_plan)
      : null,
    refs.sale_line.length
      ? supabase.from('sale_lines').select('id, sale_id, product_name_snapshot')
          .eq('organization_id', orgId).in('id', refs.sale_line)
      : null,
  ]);
  for (const r of [receipts, orders, plans, saleLines]) if (r?.error) partial = true;

  const receiptRows = receipts?.data ?? [];
  const orderRows = orders?.data ?? [];
  const supplierIds = [...new Set([...receiptRows, ...orderRows].map((r) => r.supplier_id).filter((x): x is string => !!x))];
  const documentIds = [...new Set(receiptRows.flatMap(r => [
    r.source_document_id, ...r.purchase_receipt_lines.flatMap(l => l.document_line_items.map(d => d.document_id)),
  ]).filter((x): x is string => !!x))];
  const saleIds = [...new Set((saleLines?.data ?? []).map((l) => l.sale_id))];

  const [suppliers, documents, sales] = await Promise.all([
    supplierIds.length
      ? supabase.from('suppliers').select('id, name').eq('organization_id', orgId).in('id', supplierIds)
      : null,
    documentIds.length
      ? supabase.from('commercial_documents').select('id, document_number, document_date, created_at').eq('organization_id', orgId).in('id', documentIds)
      : null,
    saleIds.length
      ? supabase.from('sales').select('id, sold_at').eq('organization_id', orgId).in('id', saleIds)
      : null,
  ]);
  for (const r of [suppliers, documents, sales]) if (r?.error) partial = true;

  const supplierName = new Map((suppliers?.data ?? []).map((s) => [s.id, s.name as string]));
  const docs = new Map((documents?.data ?? []).map(d => [d.id, {
    documentId: d.id, ddtNumber: d.document_number, ddtDate: d.document_date, documentCreatedAt: d.created_at,
  }]));
  const saleById = new Map((sales?.data ?? []).map((s) => [s.id, s.sold_at as string]));

  for (const r of receiptRows) {
    const header = r.source_document_id ? docs.get(r.source_document_id) : null;
    const lines = r.purchase_receipt_lines;
    const byId = new Map(lines.map(l => [l.id, l]));
    const byLine = new Map<string, ReceiptDocument | null>();
    for (const line of lines) {
      if (!line.qty_posted) continue;
      const parent = line.part_of ? byId.get(line.part_of) : line;
      const ids = new Set(parent?.document_line_items.map(d => d.document_id));
      const [id] = ids;
      byLine.set(line.id, ids.size === 1 ? docs.get(id) ?? null : null);
    }
    // Se tutte le righe caricate appartengono allo stesso documento anche lo storico è univoco.
    const specific = lines.some(l => l.document_key || l.document_line_items.length)
      && (!header || [...byLine.values()].some(d => d?.documentId !== header.documentId));
    index.set(referenceKey('purchase_receipt', r.id), {
      type: 'purchase_receipt', id: r.id, ddtNumber: r.ddt_number, ddtDate: r.ddt_date,
      supplierName: r.supplier_id ? supplierName.get(r.supplier_id) ?? null : null,
      completedAt: r.completed_at, createdAt: r.created_at,
      documentId: header?.documentId ?? null, documentCreatedAt: header?.documentCreatedAt,
      ...(specific ? { documentsByLine: byLine } : {}),
    });
  }
  for (const o of orderRows) {
    index.set(referenceKey('purchase_order', o.id), {
      type: 'purchase_order', id: o.id, orderDate: o.order_date, supplierName: supplierName.get(o.supplier_id) ?? null,
    });
  }
  for (const p of plans?.data ?? []) {
    index.set(referenceKey('production_plan', p.id), { type: 'production_plan', id: p.id, planDate: p.plan_date });
  }
  for (const l of saleLines?.data ?? []) {
    const soldAt = saleById.get(l.sale_id);
    if (!soldAt) continue; // testata non leggibile → niente link
    index.set(referenceKey('sale_line', l.id), {
      type: 'sale_line', id: l.id, saleId: l.sale_id, soldAt, productName: l.product_name_snapshot,
    });
  }
  return { index, partial };
}

/** Movimenti materie prime generati da un piano di produzione (resoconto). */
export async function listPlanIngredientMovements(orgId: string, planId: string): Promise<InventoryMovement[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('inventory_movements')
    .select('*, ingredient_products(name)')
    .eq('organization_id', orgId)
    .eq('reference_type', 'production_plan')
    .eq('reference_id', planId)
    .order('created_at', { ascending: true });
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map(toMovement);
}

export interface PlanFinishedMovement {
  id: string; recipeId: string; recipeName: string; movementType: string;
  quantityDelta: number; notes: string | null; createdAt: string;
}

/** Movimenti prodotti finiti generati da un piano (+pezzi a banco). */
export async function listPlanFinishedMovements(orgId: string, planId: string): Promise<PlanFinishedMovement[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('finished_goods_movements')
    .select('id, recipe_id, movement_type, quantity_delta, notes, created_at')
    .eq('organization_id', orgId)
    .eq('reference_type', 'production_plan')
    .eq('reference_id', planId)
    .order('created_at', { ascending: true });
  if (error) throw mapSupabaseError(error);
  const rows = data ?? [];
  const recipeIds = [...new Set(rows.map((r) => r.recipe_id))];
  const names = new Map<string, string>();
  if (recipeIds.length) {
    const { data: rec } = await supabase.from('recipes').select('id, name').eq('organization_id', orgId).in('id', recipeIds);
    for (const r of rec ?? []) names.set(r.id, r.name);
  }
  return rows.map((r) => ({
    id: r.id, recipeId: r.recipe_id, recipeName: names.get(r.recipe_id) ?? 'Prodotto', movementType: r.movement_type,
    quantityDelta: Number(r.quantity_delta), notes: r.notes, createdAt: r.created_at,
  }));
}

/**
 * V5 — ultimo movimento registrato da un riferimento (ricevimento, piano):
 * chi l'ha postato e quando. Prima il registro materie prime, poi i finiti.
 * Solo lettura, client di sessione + filtro org.
 */
export async function getLastPosting(
  orgId: string,
  referenceType: 'purchase_receipt' | 'production_plan',
  referenceId: string,
): Promise<{ performedBy: string | null; createdAt: string } | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('inventory_movements')
    .select('performed_by, created_at')
    .eq('organization_id', orgId)
    .eq('reference_type', referenceType)
    .eq('reference_id', referenceId)
    .order('created_at', { ascending: false })
    .limit(1);
  if (error) throw mapSupabaseError(error);
  if (data && data[0]) return { performedBy: data[0].performed_by, createdAt: data[0].created_at };
  if (referenceType !== 'production_plan') return null;
  const { data: fg, error: fgErr } = await supabase
    .from('finished_goods_movements')
    .select('performed_by, created_at')
    .eq('organization_id', orgId)
    .eq('reference_type', referenceType)
    .eq('reference_id', referenceId)
    .order('created_at', { ascending: false })
    .limit(1);
  if (fgErr) throw mapSupabaseError(fgErr);
  return fg && fg[0] ? { performedBy: fg[0].performed_by, createdAt: fg[0].created_at } : null;
}
