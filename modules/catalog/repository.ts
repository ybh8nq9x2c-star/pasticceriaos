// =============================================================================
// modules/catalog/repository.ts
// Query database per il contesto catalog.
// RLS garantisce già il filtraggio per org; passiamo orgId per defense in depth.
// =============================================================================

import { createClient } from '@/lib/supabase/server';
import { mapSupabaseError, NotFoundError } from '@/lib/errors';
import type { Supplier, IngredientProduct, Recipe, RecipeListItem } from './types';
import type { CreateSupplierInput, UpdateSupplierInput, CreateIngredientInput, UpdateIngredientInput, CreateRecipeInput } from './schemas';

// ---------------------------------------------------------------------------
// Suppliers
// ---------------------------------------------------------------------------

export async function listSuppliers(orgId: string, activeOnly = true): Promise<Supplier[]> {
  const supabase = await createClient();
  let query = supabase
    .from('suppliers')
    .select('*')
    .eq('organization_id', orgId)
    .order('name');

  if (activeOnly) query = query.eq('is_active', true);

  const { data, error } = await query;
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
      phone:     input.phone || null,
      notes:     input.notes || null,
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

export async function listIngredients(orgId: string, activeOnly = true): Promise<IngredientProduct[]> {
  const supabase = await createClient();
  let query = supabase
    .from('ingredient_products')
    .select('*, suppliers(id, name)')
    .eq('organization_id', orgId)
    .order('name');

  if (activeOnly) query = query.eq('is_active', true);

  const { data, error } = await query;
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map(toIngredient);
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
      unit_price:  input.unitPrice,
      notes:       input.notes || null,
    })
    .select('*, suppliers(id, name)')
    .single();

  if (error) throw mapSupabaseError(error);
  return toIngredient(data);
}

export async function patchIngredient(id: string, input: UpdateIngredientInput): Promise<IngredientProduct> {
  const supabase = await createClient();
  // V6: scrive SOLO i campi passati. Prima un patch parziale (es. solo il prezzo,
  // o la disattivazione) azzerava sku, fornitore e note («undefined || null»).
  const patch: {
    name?: string; sku?: string | null; unit?: UpdateIngredientInput['unit']; supplier_id?: string | null;
    unit_price?: number | null; notes?: string | null; is_active?: boolean;
  } = {};
  if (input.name !== undefined)       patch.name = input.name;
  if (input.sku !== undefined)        patch.sku = input.sku || null;
  if (input.unit !== undefined)       patch.unit = input.unit;
  if (input.supplierId !== undefined) patch.supplier_id = input.supplierId || null;
  if (input.unitPrice !== undefined)  patch.unit_price = input.unitPrice;
  if (input.notes !== undefined)      patch.notes = input.notes || null;
  if (input.isActive !== undefined)   patch.is_active = input.isActive;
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
    .select('id, name, category, emoji, base_portions, is_active, created_at, recipe_ingredients(id)')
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

export async function insertRecipe(orgId: string, input: CreateRecipeInput): Promise<Recipe> {
  const supabase = await createClient();

  // Inserimento ricetta
  const { data: recipe, error: recipeError } = await supabase
    .from('recipes')
    .insert({
      organization_id: orgId,
      name:          input.name,
      category:      input.category || null,
      emoji:         input.emoji || null,
      base_portions: input.basePortions,
      sell_price_per_portion: input.sellPricePerPortion ?? null,
      notes:         input.notes || null,
    })
    .select()
    .single();

  if (recipeError) throw mapSupabaseError(recipeError);

  // Inserimento ingredienti
  if (input.ingredients.length > 0) {
    const { error: ingError } = await supabase
      .from('recipe_ingredients')
      .insert(
        input.ingredients.map((ing, idx) => ({
          recipe_id:             recipe.id,
          ingredient_product_id: ing.ingredientProductId,
          quantity:              ing.quantity,
          unit:                  ing.unit,
          sort_order:            ing.sortOrder ?? idx,
        })),
      );

    if (ingError) throw mapSupabaseError(ingError);
  }

  return getRecipeById(recipe.id);
}

export async function deleteRecipeIngredients(recipeId: string): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase
    .from('recipe_ingredients')
    .delete()
    .eq('recipe_id', recipeId);
  if (error) throw mapSupabaseError(error);
}

export async function patchRecipe(
  id: string,
  fields: { name?: string; category?: string | null; emoji?: string | null; basePortions?: number; sellPricePerPortion?: number | null; notes?: string | null; isActive?: boolean },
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
  const today = new Date().toISOString().slice(0, 10);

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
// V4 — Origine del prezzo: fatti registrati che il prezzo corrente può
// eguagliare. SOLO letture (client di sessione + RLS + filtro org).
// ---------------------------------------------------------------------------

export interface PriceHead { id: string; unitPrice: number | null; unit: string }

export async function listPriceHeads(orgId: string, ids: string[]): Promise<PriceHead[]> {
  if (ids.length === 0) return [];
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('ingredient_products')
    .select('id, unit_price, unit')
    .eq('organization_id', orgId)
    .in('id', ids);
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((r) => ({ id: r.id, unitPrice: r.unit_price === null ? null : Number(r.unit_price), unit: r.unit }));
}

export interface LastOrderPriceRow {
  ingredientProductId: string;
  orderId: string;
  orderDate: string;
  orderCreatedAt: string;
  supplierId: string;
  unitPriceSnapshot: number;
  lineUnit: string;
}

/**
 * Per ogni ingrediente, la riga d'ordine PIÙ RECENTE con prezzo (ordini inviati,
 * confermati, parziali o ricevuti: le bozze e gli annullati non sono un fatto).
 * «Più recente» = data ordine, poi creazione.
 */
export async function listLastOrderPrices(orgId: string, ids: string[]): Promise<Map<string, LastOrderPriceRow>> {
  const out = new Map<string, LastOrderPriceRow>();
  if (ids.length === 0) return out;
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('order_line_items')
    .select('ingredient_product_id, unit, unit_price_snapshot, purchase_order_id, purchase_orders!inner(organization_id, status, order_date, created_at, supplier_id)')
    .eq('purchase_orders.organization_id', orgId)
    .in('purchase_orders.status', ['sent', 'confirmed', 'partial', 'received'])
    .in('ingredient_product_id', ids)
    .not('unit_price_snapshot', 'is', null)
    .limit(5000);
  if (error) throw mapSupabaseError(error);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const r of (data ?? []) as any[]) {
    const po = Array.isArray(r.purchase_orders) ? r.purchase_orders[0] : r.purchase_orders;
    if (!po) continue;
    const row: LastOrderPriceRow = {
      ingredientProductId: r.ingredient_product_id, orderId: r.purchase_order_id,
      orderDate: po.order_date, orderCreatedAt: po.created_at, supplierId: po.supplier_id,
      unitPriceSnapshot: Number(r.unit_price_snapshot), lineUnit: r.unit,
    };
    const prev = out.get(row.ingredientProductId);
    if (!prev || `${row.orderDate}|${row.orderCreatedAt}` > `${prev.orderDate}|${prev.orderCreatedAt}`) {
      out.set(row.ingredientProductId, row);
    }
  }
  return out;
}

export interface ActivePriceListRow {
  ingredientProductId: string; supplierId: string; unitPrice: number; unit: string; validFrom: string;
}

export async function listActivePriceListFor(orgId: string, ids: string[]): Promise<ActivePriceListRow[]> {
  if (ids.length === 0) return [];
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('supplier_price_list')
    .select('ingredient_product_id, supplier_id, unit_price, unit, valid_from')
    .eq('organization_id', orgId)
    .eq('is_active', true)
    .in('ingredient_product_id', ids);
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map((r) => ({
    ingredientProductId: r.ingredient_product_id, supplierId: r.supplier_id,
    unitPrice: Number(r.unit_price), unit: r.unit, validFrom: r.valid_from,
  }));
}

export async function listSupplierNames(orgId: string, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const supabase = await createClient();
  const { data, error } = await supabase.from('suppliers').select('id, name').eq('organization_id', orgId).in('id', ids);
  if (error) throw mapSupabaseError(error);
  return new Map((data ?? []).map((s) => [s.id, s.name]));
}
