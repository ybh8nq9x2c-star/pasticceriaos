// =============================================================================
// modules/catalog/repository.ts
// Query database per il contesto catalog.
// RLS garantisce già il filtraggio per org; passiamo orgId per defense in depth.
// =============================================================================

import type { Database as GeneratedDatabase } from '@/lib/database.generated';
import { businessToday } from '@/lib/business-calendar';
import { createClient } from '@/lib/supabase/server';
import { readAllPages } from '@/lib/supabase/paging';
import { mapSupabaseError, NotFoundError } from '@/lib/errors';
import type { Supplier, IngredientProduct, IngredientListItem, Recipe, RecipeListItem } from './types';
import type { IngredientPriceSource, OrgRole, UnitOfMeasure } from '@/lib/database.types';
import type { UpdateRecipeInput, CreateSupplierInput, UpdateSupplierInput, CreateIngredientInput, EditIngredientInput, UpdateIngredientInput, CreateRecipeInput, CompleteRecipeYieldInput } from './schemas';

// ---------------------------------------------------------------------------
// Suppliers
// ---------------------------------------------------------------------------

export async function listSuppliers(orgId: string, activeOnly = true): Promise<Supplier[]> {
  const supabase = await createClient();
  const { data, error } = await readAllPages((start, end) => {
    const query = supabase.from('suppliers').select('*').eq('organization_id', orgId)
      .order('name').order('id').range(start, end);
    return activeOnly ? query.eq('is_active', true) : query;
  });
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map(toSupplier);
}

export async function getSupplierById(id: string): Promise<Supplier> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('suppliers')
    .select('*')
    .eq('id', id)
    .single();

  if (error) throw mapSupabaseError(error);
  if (!data) throw new NotFoundError('Fornitore');
  return toSupplier(data);
}

export async function insertSupplier(orgId: string, input: CreateSupplierInput): Promise<Supplier> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('suppliers')
    .insert({
      organization_id: orgId,
      name:  input.name,
      email: input.email,
      phone: input.phone || null,
      notes: input.notes || null,
    })
    .select()
    .single();

  if (error) throw mapSupabaseError(error);
  return toSupplier(data);
}

export async function patchSupplier(id: string, input: UpdateSupplierInput): Promise<Supplier> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('suppliers')
    .update({
      name:      input.name,
      email:     input.email,
      phone:     input.phone === undefined ? undefined : input.phone || null,
      notes:     input.notes === undefined ? undefined : input.notes || null,
      is_active: input.isActive,
    })
    .eq('id', id)
    .select()
    .single();

  if (error) throw mapSupabaseError(error);
  return toSupplier(data);
}

// ---------------------------------------------------------------------------
// IngredientProducts
// ---------------------------------------------------------------------------

export async function listIngredients(orgId: string, activeOnly = true, withPriceSource = false): Promise<IngredientListItem[]> {
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await readAllPages((start, end) => {
    const query = supabase.from('ingredient_products')
      .select('*, suppliers(id, name), preparations(product_id)')
      .eq('organization_id', orgId).order('name').order('id').range(start, end);
    return activeOnly ? query.eq('is_active', true) : query;
  });
  if (error) throw mapSupabaseError(error);
  if (!withPriceSource) return data.map(row => ({ ...toIngredient(row), isPreparation: !!row.preparations }));
  const provisional = await readAllPages((start, end) => supabase.from('v_price_heads')
    .select('id, unit_price').eq('organization_id', orgId).eq('source', 'ddt_provisional')
    .order('id').range(start, end));
  if (provisional.error) throw mapSupabaseError(provisional.error);
  const prices = new Map(provisional.data.map(row => [row.id, row.unit_price]));
  return data.map(row => ({
    ...toIngredient(row), isPreparation: !!row.preparations, provisional: prices.get(row.id) === row.unit_price,
  }));
}

/** Per gli acquisti bastano unità, prezzo e riferimenti per la ricerca.
 * Escludi i prodotti preparati in laboratorio senza caricare ricette o lotti. */
export async function listOrderIngredients(orgId: string) {
  const db = await createClient<GeneratedDatabase>();
  const { data, error } = await readAllPages((start, end) => db.from('ingredient_products')
    .select('id, name, sku, unit, unit_price, supplier_id, preparations(product_id)')
    .eq('organization_id', orgId).eq('is_active', true)
    .order('name').order('id').range(start, end));
  if (error) throw mapSupabaseError(error);
  return data.filter(item => !item.preparations).map(item => ({
    id: item.id, name: item.name, sku: item.sku, unit: item.unit,
    supplierId: item.supplier_id, unitPrice: item.unit_price, isActive: true,
  }));
}

export async function listSupplierTargets(orgId: string, ids: string[]) {
  const db = await createClient<GeneratedDatabase>();
  const { data, error } = await db.from('ingredient_products')
    .select('id, preparations(product_id)').eq('organization_id', orgId)
    .eq('is_active', true).in('id', ids);
  if (error) throw mapSupabaseError(error);
  return data.map(row => ({ id: row.id, isPreparation: !!row.preparations }));
}

export async function getIngredientById(id: string): Promise<IngredientProduct> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('ingredient_products')
    .select('*, suppliers(id, name)')
    .eq('id', id)
    .single();

  if (error) throw mapSupabaseError(error);
  if (!data) throw new NotFoundError('Ingrediente');
  return toIngredient(data);
}

export async function insertIngredient(orgId: string, input: CreateIngredientInput): Promise<IngredientProduct> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('ingredient_products')
    .insert({
      organization_id: orgId,
      name:        input.name,
      sku:         input.sku || null,
      unit:        input.unit,
      supplier_id: input.supplierId || null,
      vat_rate:    input.vatRate ?? null,
      // ADR 007 (069): il prodotto nasce senza prezzo; il service lo registra
      // con record_ingredient_price (il guard rifiuta un unit_price dal client).
      notes:       input.notes || null,
    })
    .select('*, suppliers(id, name)')
    .single();

  if (error) throw mapSupabaseError(error);
  return toIngredient(data);
}

function ingredientPatch(input: UpdateIngredientInput) {
  // V6: scrive SOLO i campi passati. Prima un patch parziale (es. solo il prezzo,
  // o la disattivazione) azzerava sku, fornitore e note («undefined || null»).
  // ADR 007 (069): il prezzo NON passa di qui (proiezione del registro prezzi):
  // il service lo registra con recordIngredientPrice.
  const patch: {
    name?: string; sku?: string | null; unit?: UpdateIngredientInput['unit']; supplier_id?: string | null;
    notes?: string | null; is_active?: boolean; vat_rate?: number | null;
  } = {};
  if (input.vatRate !== undefined)    patch.vat_rate = input.vatRate;
  if (input.name !== undefined)       patch.name = input.name;
  if (input.sku !== undefined)        patch.sku = input.sku || null;
  if (input.unit !== undefined)       patch.unit = input.unit;
  if (input.supplierId !== undefined) patch.supplier_id = input.supplierId || null;
  if (input.notes !== undefined)      patch.notes = input.notes || null;
  if (input.isActive !== undefined)   patch.is_active = input.isActive;
  return patch;
}

export async function editIngredient(id: string, input: EditIngredientInput): Promise<void> {
  const db = await createClient<GeneratedDatabase>();
  const { error } = await db.rpc('edit_ingredient', {
    p_ingredient_product_id: id,
    p_expected_updated_at: input.updatedAt,
    p_patch: {
      ...ingredientPatch(input),
      ...(input.unitPrice !== undefined && { unit_price: input.unitPrice }),
    },
  });
  if (error) throw mapSupabaseError(error);
}

export async function patchIngredient(id: string, input: UpdateIngredientInput): Promise<IngredientProduct> {
  const supabase = await createClient();
  const patch = ingredientPatch(input);
  if (Object.keys(patch).length === 0) return getIngredientById(id);
  const { data, error } = await supabase
    .from('ingredient_products')
    .update(patch)
    .eq('id', id)
    .select('*, suppliers(id, name)')
    .single();

  if (error) throw mapSupabaseError(error);
  return toIngredient(data);
}

/**
 * Assegna lo stesso fornitore a più ingredienti in un colpo solo. Aggiorna
 * ESCLUSIVAMENTE supplier_id (non tocca gli altri campi, a differenza di
 * patchIngredient). Ritorna il numero di righe aggiornate.
 */
export async function assignSupplierToIngredients(
  orgId: string,
  ingredientIds: string[],
  supplierId: string,
): Promise<number> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('ingredient_products')
    .update({ supplier_id: supplierId })
    .eq('organization_id', orgId)
    .eq('is_active', true)
    .in('id', ingredientIds)
    .select('id');

  if (error) throw mapSupabaseError(error);
  return (data ?? []).length;
}

// ---------------------------------------------------------------------------
// Recipes
// ---------------------------------------------------------------------------

export async function listRecipes(orgId: string, activeOnly = true): Promise<RecipeListItem[]> {
  const supabase = await createClient();
  let query = supabase
    .from('recipes')
    .select('id, name, category, emoji, base_portions, yield_quantity, yield_unit, is_active, created_at, recipe_ingredients(id)')
    .eq('organization_id', orgId)
    .order('name');

  if (activeOnly) query = query.eq('is_active', true);

  const { data, error } = await query;
  if (error) throw mapSupabaseError(error);

  return (data ?? []).map((r) => ({
    id:               r.id,
    name:             r.name,
    category:         r.category,
    emoji:            r.emoji,
    basePortions:     r.base_portions,
    // Pezzi per dose SOLO se la resa è dichiarata in pezzi: le porzioni non sono pezzi.
    piecesPerBatch:   r.yield_unit === 'pz' && r.yield_quantity !== null && Number(r.yield_quantity) > 0 ? Number(r.yield_quantity) : null,
    isActive:         r.is_active,
    ingredientsCount: Array.isArray(r.recipe_ingredients) ? r.recipe_ingredients.length : 0,
    createdAt:        r.created_at,
  }));
}

export async function getRecipeById(id: string): Promise<Recipe> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('recipes')
    .select(`
      *,
      recipe_ingredients (
        id,
        ingredient_product_id,
        quantity,
        unit,
        sort_order,
        ingredient_products ( name )
      )
    `)
    .eq('id', id)
    .single();

  if (error) throw mapSupabaseError(error);
  if (!data) throw new NotFoundError('Ricetta');
  return toRecipe(data);
}

export async function getRecipeYield(orgId: string, recipeId: string) {
  const db = await createClient<GeneratedDatabase>();
  const { data, error } = await db.from('recipes')
    .select('name, base_portions, yield_quantity, yield_unit, updated_at, preparations(product_id)')
    .eq('organization_id', orgId).eq('id', recipeId).eq('is_active', true).maybeSingle();
  if (error) throw mapSupabaseError(error);
  if (!data) throw new NotFoundError('Ricetta');
  return {
    name: data.name, basePortions: data.base_portions, updatedAt: data.updated_at,
    quantity: data.yield_quantity, unit: data.yield_unit, preparation: !!data.preparations,
  };
}

// La verifica della versione e della resa mancante fa parte dello stesso UPDATE.
export async function completeRecipeYield(orgId: string, input: CompleteRecipeYieldInput) {
  const db = await createClient<GeneratedDatabase>();
  const { data, error } = await db.from('recipes')
    .update({ yield_quantity: input.piecesPerBatch })
    .eq('organization_id', orgId).eq('id', input.recipeId).eq('is_active', true)
    .eq('name', input.name).eq('updated_at', input.updatedAt)
    .is('yield_quantity', null).eq('yield_unit', 'pz')
    .select('yield_quantity').maybeSingle();
  if (error) throw mapSupabaseError(error);
  return data?.yield_quantity === input.piecesPerBatch;
}

export async function insertRecipe(orgId: string, input: CreateRecipeInput): Promise<Recipe> {
  const db = await createClient<GeneratedDatabase>();
  const { ingredients, ...header } = input;
  const { data, error } = await db.rpc('create_recipe_with_lines', {
    p_org: orgId, p_header: header, p_lines: ingredients,
  });
  if (error) throw mapSupabaseError(error);
  if (!data) throw new NotFoundError('Ricetta');
  return getRecipeById(data);
}

export async function deleteRecipeIngredients(recipeId: string): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase
    .from('recipe_ingredients')
    .delete()
    .eq('recipe_id', recipeId);
  if (error) throw mapSupabaseError(error);
}

export async function replaceRecipeLines(id: string, lines: CreateRecipeInput['ingredients'], header: Omit<UpdateRecipeInput, 'ingredients'>) {
  const db = await createClient<GeneratedDatabase>();
  const { error } = await db.rpc('replace_recipe_lines', { p_recipe: id, p_lines: lines, p_header: header });
  if (error) throw mapSupabaseError(error);
}

export async function patchRecipe(
  id: string,
  fields: { name?: string; category?: string | null; emoji?: string | null; basePortions?: number; sellPricePerPortion?: number | null; vatRate?: number | null; notes?: string | null; isActive?: boolean },
): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase
    .from('recipes')
    .update({
      name:          fields.name,
      category:      fields.category,
      emoji:         fields.emoji,
      base_portions: fields.basePortions,
      sell_price_per_portion: fields.sellPricePerPortion,
      vat_rate:      fields.vatRate,
      notes:         fields.notes,
      is_active:     fields.isActive,
    })
    .eq('id', id);
  if (error) throw mapSupabaseError(error);
}

// ---------------------------------------------------------------------------
// Listino prezzi fornitore (supplier_price_list, migration 026)
// Storico per valid_from; la riga attiva è quella con is_active = true.
// ---------------------------------------------------------------------------

export interface PriceListEntry {
  id: string;
  ingredientProductId: string;
  ingredientName: string;
  ingredientSku: string | null;
  unit: string;
  unitPrice: number;
  validFrom: string;
}

export async function listSupplierPriceList(
  orgId: string,
  supplierId: string,
): Promise<PriceListEntry[]> {
  const supabase = await createClient();

  // Query base sul listino (nessun embed: la relazione non è dichiarata nei
  // tipi e non va forzata con cast). I dettagli ingrediente arrivano da una
  // seconda query indicizzata per id.
  const { data: rows, error } = await supabase
    .from('supplier_price_list')
    .select('id, ingredient_product_id, unit_price, unit, valid_from')
    .eq('organization_id', orgId)
    .eq('supplier_id', supplierId)
    .eq('is_active', true)
    .order('valid_from', { ascending: false });
  if (error) throw mapSupabaseError(error);
  if (!rows || rows.length === 0) return [];

  const ingredientIds = [...new Set(rows.map((r) => r.ingredient_product_id))];
  const { data: ingredients, error: ingErr } = await supabase
    .from('ingredient_products')
    .select('id, name, sku')
    .in('id', ingredientIds);
  if (ingErr) throw mapSupabaseError(ingErr);

  const byId = new Map((ingredients ?? []).map((i) => [i.id, i]));

  return rows
    .map((r) => {
      const ing = byId.get(r.ingredient_product_id);
      return {
        id:                  r.id,
        ingredientProductId: r.ingredient_product_id,
        ingredientName:      ing?.name ?? '',
        ingredientSku:       ing?.sku ?? null,
        unit:                r.unit,
        unitPrice:           Number(r.unit_price),
        validFrom:           r.valid_from,
      };
    })
    .sort((a, b) => a.ingredientName.localeCompare(b.ingredientName));
}

export async function countActivePriceListEntries(orgId: string, supplierId: string): Promise<number> {
  const supabase = await createClient();
  const { count, error } = await supabase
    .from('supplier_price_list')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', orgId)
    .eq('supplier_id', supplierId)
    .eq('is_active', true);
  if (error) throw mapSupabaseError(error);
  return count ?? 0;
}

export async function upsertSupplierPrice(params: {
  orgId: string;
  supplierId: string;
  ingredientProductId: string;
  unitPrice: number;
  unit: string;
}): Promise<void> {
  const supabase = await createClient();
  const today = businessToday();

  // Riga attiva esistente per la tripletta
  const { data: active, error: selErr } = await supabase
    .from('supplier_price_list')
    .select('id, valid_from')
    .eq('organization_id', params.orgId)
    .eq('supplier_id', params.supplierId)
    .eq('ingredient_product_id', params.ingredientProductId)
    .eq('is_active', true)
    .maybeSingle();
  if (selErr) throw mapSupabaseError(selErr);

  if (active && active.valid_from === today) {
    // Stesso giorno: correggi la riga senza creare storico fasullo.
    const { error } = await supabase
      .from('supplier_price_list')
      .update({ unit_price: params.unitPrice, unit: params.unit as never })
      .eq('id', active.id);
    if (error) throw mapSupabaseError(error);
    return;
  }

  if (active) {
    // Chiudi la voce precedente (lo storico resta interrogabile per valid_from).
    const { error } = await supabase
      .from('supplier_price_list')
      .update({ is_active: false })
      .eq('id', active.id);
    if (error) throw mapSupabaseError(error);
  }

  const { error: insErr } = await supabase.from('supplier_price_list').insert({
    organization_id:       params.orgId,
    supplier_id:           params.supplierId,
    ingredient_product_id: params.ingredientProductId,
    unit_price:            params.unitPrice,
    unit:                  params.unit as never,
    valid_from:            today,
  });
  if (insErr) throw mapSupabaseError(insErr);
}

// ---------------------------------------------------------------------------
// Mappers (DB row → domain type)
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toSupplier(row: any): Supplier {
  return {
    id:             row.id,
    organizationId: row.organization_id,
    supplierOrgId:  row.supplier_org_id ?? null,
    name:           row.name,
    email:          row.email,
    phone:          row.phone,
    notes:          row.notes,
    isActive:       row.is_active,
    createdAt:      row.created_at,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toIngredient(row: any): IngredientProduct {
  return {
    id:             row.id,
    organizationId: row.organization_id,
    supplierId:     row.supplier_id,
    supplierName:   row.suppliers?.name ?? null,
    name:           row.name,
    sku:            row.sku,
    unit:           row.unit,
    unitPrice:      row.unit_price,
    vatRate:        row.vat_rate === null || row.vat_rate === undefined ? null : Number(row.vat_rate),
    notes:          row.notes,
    isActive:       row.is_active,
    createdAt:      row.created_at,
    updatedAt:      row.updated_at,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toRecipe(row: any): Recipe {
  return {
    id:             row.id,
    organizationId: row.organization_id,
    name:           row.name,
    category:       row.category,
    emoji:          row.emoji,
    basePortions:   row.base_portions,
    sellPricePerPortion: row.sell_price_per_portion !== null && row.sell_price_per_portion !== undefined
      ? Number(row.sell_price_per_portion)
      : null,
    vatRate:        row.vat_rate === null || row.vat_rate === undefined ? null : Number(row.vat_rate),
    notes:          row.notes,
    isActive:       row.is_active,
    createdAt:      row.created_at,
    updatedAt:      row.updated_at,
    ingredients: (row.recipe_ingredients ?? []).map(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (ri: any) => ({
        id:                  ri.id,
        recipeId:            row.id,
        ingredientProductId: ri.ingredient_product_id,
        ingredientName:      ri.ingredient_products?.name ?? '',
        quantity:            ri.quantity,
        unit:                ri.unit,
        sortOrder:           ri.sort_order,
      }),
    ),
  };
}

// ---------------------------------------------------------------------------
// Origine del prezzo (V4 → ADR 007): testata prezzo + registro prezzi.
// ---------------------------------------------------------------------------

export interface PriceHead { id: string; name: string; unitPrice: number | null; unit: string; provisional: boolean }

export async function listPriceHeads(orgId: string, ids: string[]): Promise<PriceHead[]> {
  if (ids.length === 0) return [];
  const supabase = await createClient<GeneratedDatabase>();
  const { data, error } = await supabase
    .from('v_price_heads')
    .select('id, name, unit_price, unit, source')
    .eq('organization_id', orgId)
    .in('id', ids);
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((r) => ({ id: r.id, name: r.name, unitPrice: r.unit_price === null ? null : Number(r.unit_price), unit: r.unit, provisional: r.source === 'ddt_provisional' }));
}

// ---------------------------------------------------------------------------
// ADR 007 (069) — Registro prezzi: scrittura solo via RPC, letture con RLS.
// ---------------------------------------------------------------------------

export async function recordIngredientPrice(params: {
  ingredientProductId: string;
  unitPrice: number;
  unit: UnitOfMeasure;
  source: IngredientPriceSource;
  sourceId?: string | null;
  notes?: string | null;
  allowLate?: boolean;
}): Promise<string> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('record_ingredient_price', {
    p_ingredient_product_id: params.ingredientProductId,
    p_unit_price: params.unitPrice,
    p_unit: params.unit,
    p_source: params.source,
    p_source_id: params.sourceId ?? null,
    p_notes: params.notes ?? null,
    p_allow_late: params.allowLate ?? false,
  });
  if (error) throw mapSupabaseError(error);
  return data as string;
}

/**
 * 091 — data di validità del prezzo corrente per ingrediente: la data della
 * fattura se l'ultimo evento viene da una fattura, altrimenti il giorno
 * (Europe/Rome) in cui è stato registrato. Serve alla regola delle fatture tardive.
 */
export async function listPriceHeadDates(ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('ingredient_price_head_dates', { p_ingredient_product_ids: ids });
  if (error) throw mapSupabaseError(error);
  const rows = (data ?? []) as { ingredient_product_id: string; head_date: string | null }[];
  return new Map(rows.filter((r) => r.head_date !== null).map((r) => [r.ingredient_product_id, r.head_date as string]));
}

export interface PriceEventRow {
  id: string;
  seq: number;
  ingredientProductId: string;
  unitPrice: number;
  unit: UnitOfMeasure;
  source: GeneratedDatabase['public']['Enums']['ingredient_price_source'];
  sourceId: string | null;
  recordedAt: string;
  recordedBy: string | null;
  notes: string | null;
}

const EVENT_COLS = 'id, seq, ingredient_product_id, unit_price, unit, source, source_id, recorded_at, recorded_by, notes';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toPriceEvent(r: any): PriceEventRow {
  return {
    id: r.id, seq: Number(r.seq), ingredientProductId: r.ingredient_product_id,
    unitPrice: Number(r.unit_price), unit: r.unit, source: r.source, sourceId: r.source_id,
    recordedAt: r.recorded_at, recordedBy: r.recorded_by, notes: r.notes,
  };
}

/** Ultimo evento (seq più alto) per ogni ingrediente. */
export async function listLatestPriceEvents(orgId: string, ids: string[]): Promise<Map<string, PriceEventRow>> {
  const out = new Map<string, PriceEventRow>();
  if (ids.length === 0) return out;
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('ingredient_price_events')
    .select(EVENT_COLS)
    .eq('organization_id', orgId)
    .in('ingredient_product_id', ids)
    .order('seq', { ascending: false })
    .limit(5000);
  if (error) throw mapSupabaseError(error);
  for (const r of data ?? []) {
    const e = toPriceEvent(r);
    if (!out.has(e.ingredientProductId)) out.set(e.ingredientProductId, e);
  }
  return out;
}

/** Storico di più ingredienti in una lettura (dettaglio costi: confronto con una data passata). */
export async function listPriceEventsFor(orgId: string, ids: string[]): Promise<PriceEventRow[]> {
  if (ids.length === 0) return [];
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('ingredient_price_events')
    .select(EVENT_COLS)
    .eq('organization_id', orgId)
    .in('ingredient_product_id', ids)
    .order('seq', { ascending: false })
    .limit(5000);
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map(toPriceEvent);
}

/** Storico di un ingrediente, dal più recente. */
export async function listPriceEvents(orgId: string, ingredientId: string, limit: number): Promise<PriceEventRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('ingredient_price_events')
    .select(EVENT_COLS)
    .eq('organization_id', orgId)
    .eq('ingredient_product_id', ingredientId)
    .order('seq', { ascending: false })
    .limit(limit);
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map(toPriceEvent);
}

/** Righe di fattura già applicate (eventi `invoice` con source_id = riga). */
export async function listAppliedInvoiceLineIds(orgId: string, lineIds: string[]): Promise<Set<string>> {
  if (lineIds.length === 0) return new Set();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('ingredient_price_events')
    .select('source_id')
    .eq('organization_id', orgId)
    .eq('source', 'invoice')
    .in('source_id', lineIds);
  if (error) throw mapSupabaseError(error);
  return new Set((data ?? []).map((r) => r.source_id).filter((x): x is string => !!x));
}

export interface InvoiceLineRef { lineId: string; documentId: string; number: string | null; date: string }

/** Righe di fattura o DDT → documento (solo documenti dell'org). */
export async function resolveInvoiceLines(orgId: string, lineIds: string[]): Promise<Map<string, InvoiceLineRef>> {
  const out = new Map<string, InvoiceLineRef>();
  if (lineIds.length === 0) return out;
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('document_line_items')
    .select('id, document_id, commercial_documents!inner(organization_id, document_number, document_date)')
    .eq('commercial_documents.organization_id', orgId)
    .in('id', lineIds);
  if (error) throw mapSupabaseError(error);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const r of (data ?? []) as any[]) {
    const d = Array.isArray(r.commercial_documents) ? r.commercial_documents[0] : r.commercial_documents;
    if (!d) continue;
    out.set(r.id, { lineId: r.id, documentId: r.document_id, number: d.document_number, date: d.document_date });
  }
  return out;
}

export interface OrderRef { orderId: string; orderDate: string; supplierId: string | null }

export async function resolveOrders(orgId: string, orderIds: string[]): Promise<Map<string, OrderRef>> {
  const out = new Map<string, OrderRef>();
  if (orderIds.length === 0) return out;
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('purchase_orders')
    .select('id, order_date, supplier_id')
    .eq('organization_id', orgId)
    .in('id', orderIds);
  if (error) throw mapSupabaseError(error);
  for (const r of data ?? []) out.set(r.id, { orderId: r.id, orderDate: r.order_date, supplierId: r.supplier_id });
  return out;
}

/** Ruolo dei membri dell'org (per dire «dal titolare» senza inventare nomi). */
export async function listMemberRoles(orgId: string): Promise<Map<string, OrgRole>> {
  const supabase = await createClient();
  const { data, error } = await supabase.from('org_members').select('user_id, role').eq('organization_id', orgId);
  if (error) throw mapSupabaseError(error);
  return new Map((data ?? []).map((m) => [m.user_id, m.role]));
}

export async function listSupplierNames(orgId: string, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const supabase = await createClient();
  const { data, error } = await supabase.from('suppliers').select('id, name').eq('organization_id', orgId).in('id', ids);
  if (error) throw mapSupabaseError(error);
  return new Map((data ?? []).map((s) => [s.id, s.name]));
}
