// =============================================================================
// modules/catalog/service.ts
// Business logic per catalog: suppliers, ingredient_products, recipes.
// Chiamato da actions.ts. Non conosce request/response.
// =============================================================================

import { requireOrgId, requireSession } from '@/modules/identity/service';
import { getErrorMessage, NotFoundError, BusinessRuleError, AuthError } from '@/lib/errors';
import { createClient } from '@/lib/supabase/server';
import { isUnitConvertible } from '@/lib/units';
import { withSupplierChannel, type SupplierChannelInfo } from '@/lib/supplier-channel';
import { listConnectedSuppliers } from '@/modules/marketplace/service';
import type { UnitOfMeasure } from '@/lib/database.types';
import * as repo from './repository';
import { z } from 'zod';
import {
  priceOrigin, priceHistory,
  type PriceOrigin, type PriceEventFact, type PriceRecorder, type PriceHistoryRow,
} from './price-origin';
import {
  createSupplierSchema,
  updateSupplierSchema,
  createIngredientSchema,
  editIngredientSchema,
  updateIngredientSchema,
  assignSupplierBulkSchema,
  createRecipeSchema,
  completeRecipeYieldSchema,
  updateRecipeSchema,
  completeRecipeCostSchema,
  recordPriceSchema,
} from './schemas';
import type { Supplier, IngredientProduct, Recipe, RecipeListItem } from './types';
import type {
  CreateSupplierInput,
  UpdateSupplierInput,
  CreateIngredientInput,
  UpdateIngredientInput,
  AssignSupplierBulkInput,
  CreateRecipeInput,
  UpdateRecipeInput,
} from './schemas';

// ---------------------------------------------------------------------------
// Suppliers
// ---------------------------------------------------------------------------

export async function listSuppliers(activeOnly = true): Promise<Supplier[]> {
  const orgId = await requireOrgId();
  return repo.listSuppliers(orgId, activeOnly);
}

export async function getSupplier(id: string): Promise<Supplier> {
  return repo.getSupplierById(id);
}

export async function createSupplier(raw: unknown): Promise<Supplier> {
  const orgId = await requireOrgId();
  const input: CreateSupplierInput = createSupplierSchema.parse(raw);
  return repo.insertSupplier(orgId, input);
}

export async function updateSupplier(id: string, raw: unknown): Promise<Supplier> {
  const input: UpdateSupplierInput = updateSupplierSchema.parse(raw);
  return repo.patchSupplier(id, input);
}

export async function deactivateSupplier(id: string): Promise<Supplier> {
  return repo.patchSupplier(id, { isActive: false });
}

export type SupplierWithChannel = Supplier & SupplierChannelInfo;

/**
 * Fornitori con il CANALE risolto (BakeryOS interno vs email/manuale), unendo
 * l'anagrafica locale con le connessioni marketplace attive. Le connessioni si
 * leggono in contesto cliente: se il contesto non è un cliente marketplace,
 * degrada onestamente a "tutti email" invece di rompere la pagina.
 */
export async function listSuppliersWithChannel(activeOnly = true): Promise<SupplierWithChannel[]> {
  const [suppliers, connections] = await Promise.all([
    listSuppliers(activeOnly),
    listConnectedSuppliers().catch(() => []),
  ]);
  return withSupplierChannel(suppliers, connections);
}

/** Come sopra per un singolo fornitore (scheda). */
export async function getSupplierWithChannel(
  id: string,
  { reportReadFailure = false }: { reportReadFailure?: boolean } = {},
): Promise<SupplierWithChannel> {
  const connected = listConnectedSuppliers();
  const [supplier, connections] = await Promise.all([
    getSupplier(id),
    reportReadFailure ? connected : connected.catch(() => []),
  ]);
  return withSupplierChannel([supplier], connections)[0];
}

// ---------------------------------------------------------------------------
// IngredientProducts
// ---------------------------------------------------------------------------

export async function listIngredients(activeOnly = true, withPriceSource = false) {
  const orgId = await requireOrgId();
  return repo.listIngredients(orgId, activeOnly, withPriceSource);
}

export async function listOrderIngredients() {
  return repo.listOrderIngredients(await requireOrgId());
}

export async function getIngredient(id: string): Promise<IngredientProduct> {
  return repo.getIngredientById(id);
}

// Stesso prezzo a meno dell'arrotondamento di numeric(10,4).
const PRICE_EPS = 0.000000005; // metà dell'ultima cifra della scala 8 (070)

/**
 * ADR 007 (069): il prezzo è un EVENTO del registro, non una colonna scrivibile.
 * Il prodotto nasce senza prezzo; se il form ne porta uno, lo registriamo come
 * «inserito a mano» (o «import») nell'unità del prodotto. Se la registrazione
 * fallisce, il prodotto resta creato senza prezzo e l'errore lo dice.
 */
export async function createIngredient(raw: unknown, source: 'manual' | 'import' = 'manual'): Promise<IngredientProduct> {
  const orgId = await requireOrgId();
  const input: CreateIngredientInput = createIngredientSchema.parse(raw);
  const created = await repo.insertIngredient(orgId, input);
  if (input.unitPrice === null || input.unitPrice === undefined) return created;
  try {
    await repo.recordIngredientPrice({
      ingredientProductId: created.id, unitPrice: input.unitPrice, unit: created.unit, source,
    });
  } catch (err) {
    throw new BusinessRuleError(
      `«${created.name}» è stato creato, ma il prezzo non è stato registrato: ${getErrorMessage(err)} Inseriscilo dalla scheda dell'ingrediente.`,
    );
  }
  return repo.getIngredientById(created.id);
}

/** Scheda Ingredienti. La RPC controlla la versione e scrive anagrafica e prezzo insieme. */
export async function editIngredient(id: string, raw: unknown): Promise<void> {
  await requireOrgId();
  await repo.editIngredient(z.string().uuid().parse(id), editIngredientSchema.parse(raw));
}

/**
 * Aggiorna l'anagrafica (senza prezzo) e, se il prezzo passato è diverso da
 * quello corrente, registra un evento «inserito a mano». Il prezzo si confronta
 * DOPO l'eventuale cambio di unità (il DB riproietta l'ultimo evento).
 * Un prezzo registrato non si cancella: lo storico è append-only.
 */
export async function updateIngredient(id: string, raw: unknown): Promise<IngredientProduct> {
  const input: UpdateIngredientInput = updateIngredientSchema.parse(raw);
  const { unitPrice, ...fields } = input;
  const updated = await repo.patchIngredient(id, fields);
  if (unitPrice === undefined) return updated;
  if (unitPrice === null) {
    if (updated.unitPrice === null) return updated;
    throw new BusinessRuleError(
      'Un prezzo registrato non si cancella: scrivi il prezzo nuovo. Lo storico resta nella scheda dell\'ingrediente.',
    );
  }
  if (updated.unitPrice !== null && Math.abs(Number(updated.unitPrice) - unitPrice) <= PRICE_EPS) return updated;
  await repo.recordIngredientPrice({ ingredientProductId: id, unitPrice, unit: updated.unit, source: 'manual' });
  return repo.getIngredientById(id);
}

/**
 * Registra un prezzo (unico write-path: RPC record_ingredient_price). Per le
 * fatture `sourceId` è la riga del documento verificato; la RPC lo controlla.
 */
export async function recordIngredientPrice(params: {
  ingredientProductId: string;
  unitPrice: number;
  unit: UnitOfMeasure;
  source: 'manual' | 'invoice' | 'import';
  sourceId?: string | null;
  notes?: string | null;
  allowLate?: boolean;
}): Promise<string> {
  await requireOrgId();
  const p = recordPriceSchema.parse(params);
  return repo.recordIngredientPrice(p);
}

/** 091 — data di validità del prezzo corrente, per la regola delle fatture tardive. */
export async function getPriceHeadDates(rawIds: unknown): Promise<Map<string, string>> {
  await requireOrgId();
  const ids = z.array(z.string().uuid()).max(500).parse(rawIds);
  return repo.listPriceHeadDates(ids);
}

export async function deactivateIngredient(id: string): Promise<IngredientProduct> {
  return repo.patchIngredient(id, { isActive: false });
}

/**
 * Assegna massivamente un fornitore a più ingredienti (per colmare in fretta i
 * buchi che escludono gli ingredienti dal riordino automatico). Verifica che il
 * fornitore esista nell'org corrente (RLS) prima di scrivere. Ritorna il conteggio.
 */
export async function assignSupplierBulk(raw: unknown): Promise<number> {
  const { organizationId: orgId, role } = await requireSession();
  if (role === 'viewer') throw new BusinessRuleError('La scheda è in sola lettura.');
  const input: AssignSupplierBulkInput = assignSupplierBulkSchema.parse(raw);
  const [supplier, targets] = await Promise.all([
    repo.getSupplierById(input.supplierId),
    repo.listSupplierTargets(orgId, input.ingredientIds),
  ]);
  if (!supplier.isActive || supplier.organizationId !== orgId) throw new BusinessRuleError('Fornitore non disponibile.');
  if (targets.length !== input.ingredientIds.length || targets.some(t => t.isPreparation)) {
    throw new BusinessRuleError('Puoi assegnare un fornitore solo a materie prime attive. Ricarica l’elenco e riprova.');
  }
  const count = await repo.assignSupplierToIngredients(orgId, input.ingredientIds, input.supplierId);
  if (count !== targets.length) {
    throw new BusinessRuleError(`L’elenco è cambiato. Aggiornate ${count} schede su ${targets.length}. Ricarica per verificare.`);
  }
  return count;
}

// ---------------------------------------------------------------------------
// Recipes
// ---------------------------------------------------------------------------

export async function listRecipes(activeOnly = true): Promise<RecipeListItem[]> {
  const orgId = await requireOrgId();
  return repo.listRecipes(orgId, activeOnly);
}

export async function getRecipe(id: string): Promise<Recipe> {
  return repo.getRecipeById(id);
}

/**
 * Valida che l'unità di OGNI ingrediente della ricetta sia CONVERTIBILE all'unità
 * di magazzino del prodotto (ingredient_products.unit). Senza questo, una ricetta
 * con grandezza incoerente (es. 'g' per un prodotto venduto a 'pz') produrrebbe
 * deduzioni magazzino errate o silenziosamente saltate (audit R1). g↔kg / ml↔l
 * sono ammessi (convertiti a valle); cross-grandezza è rifiutato qui, alla fonte.
 */
async function assertIngredientUnitsConvertible(
  ingredients: { ingredientProductId: string; unit: UnitOfMeasure }[],
): Promise<void> {
  const ids = [...new Set(ingredients.map((i) => i.ingredientProductId))];
  if (ids.length === 0) return;
  const supabase = await createClient();
  const { data, error } = await supabase.from('ingredient_products').select('id, name, unit').in('id', ids);
  if (error) {
    const { mapSupabaseError } = await import('@/lib/errors');
    throw mapSupabaseError(error);
  }
  const byId = new Map((data ?? []).map((p) => [p.id as string, { name: p.name as string, unit: p.unit as UnitOfMeasure }]));
  const bad: string[] = [];
  for (const ing of ingredients) {
    const prod = byId.get(ing.ingredientProductId);
    if (!prod) throw new BusinessRuleError('Un ingrediente non è disponibile. Controlla la ricetta e riprova.');
    if (!isUnitConvertible(ing.unit, prod.unit)) {
      bad.push(`${prod.name} (ricetta in ${ing.unit}, magazzino in ${prod.unit})`);
    }
  }
  if (bad.length > 0) {
    throw new BusinessRuleError(
      `Unità non compatibile con il magazzino per: ${bad.join('; ')}. ` +
        `Usa la stessa grandezza del prodotto (peso, volume o pezzi): g/kg per i pesi, ml/l per i liquidi.`,
    );
  }
}

export async function getRecipeYield(recipeId: string) {
  return repo.getRecipeYield(await requireOrgId(), z.string().uuid().parse(recipeId));
}

export async function completeRecipeYield(raw: unknown): Promise<void> {
  const { organizationId, role } = await requireSession();
  if (role !== 'owner' && role !== 'baker') throw new AuthError('Non puoi modificare questa ricetta.');
  const input = completeRecipeYieldSchema.parse(raw);
  if (!await repo.completeRecipeYield(organizationId, input)) {
    throw new BusinessRuleError('La ricetta è cambiata. Controlla la resa prima di riprovare.');
  }
}

export async function createRecipe(raw: unknown): Promise<Recipe> {
  const orgId = await requireOrgId();
  const input: CreateRecipeInput = createRecipeSchema.parse(raw);
  await assertIngredientUnitsConvertible(input.ingredients);
  return repo.insertRecipe(orgId, input);
}

export async function updateRecipe(id: string, raw: unknown): Promise<Recipe> {
  const input: UpdateRecipeInput = updateRecipeSchema.parse(raw);

  // Se si sostituiscono gli ingredienti, valida la convertibilità unità PRIMA di
  // toccare il DB (niente ricette con unità incoerente → niente deduzioni errate).
  if (input.ingredients && input.ingredients.length > 0) {
    await assertIngredientUnitsConvertible(input.ingredients);
  }

  // Un eventuale ciclo fra semilavorati deve annullare anche le modifiche alla testata.
  const { ingredients, ...header } = input;
  if (ingredients?.length) await repo.replaceRecipeLines(id, ingredients, header);
  else await repo.patchRecipe(id, header);

  return repo.getRecipeById(id);
}

// ---------------------------------------------------------------------------
// V6 — «Completa il costo» (solo scritture già esistenti)
// ---------------------------------------------------------------------------

export interface CompleteRecipeCostResult {
  savedPrices: number;
  /** Prezzi non salvati, con motivo: si ritenta solo quelli (scrittura idempotente). */
  failedPrices: { ingredientProductId: string; name: string; reason: string }[];
  recipeUpdated: boolean;
}

/**
 * Scrive i prezzi mancanti degli ingredienti di UNA ricetta, e se passati resa e
 * prezzo di vendita, passando da updateIngredient / updateRecipe (stessi schemi,
 * stesso RLS). Non è una transazione: ogni prezzo è un evento indipendente e
 * ridarlo uguale non cambia niente, quindi un errore a metà si ritenta.
 * Un prezzo scritto qui è un evento `manual` del registro prezzi (ADR 007,
 * 069): la ricetta lo mostra come «Inserito a mano da te il …». Ridare lo
 * stesso prezzo non crea un evento nuovo (updateIngredient confronta).
 */
export async function completeRecipeCost(recipeId: string, raw: unknown): Promise<CompleteRecipeCostResult> {
  await requireOrgId();
  const id = z.string().uuid().parse(recipeId);
  const input = completeRecipeCostSchema.parse(raw);

  const recipe = await repo.getRecipeById(id); // RLS: NotFound se non è dell'org
  const names = new Map(recipe.ingredients.map((i) => [i.ingredientProductId, i.ingredientName]));
  const foreign = input.prices.filter((p) => !names.has(p.ingredientProductId));
  if (foreign.length > 0) {
    throw new BusinessRuleError('Uno dei prezzi non appartiene a un ingrediente di questa ricetta.');
  }

  const result: CompleteRecipeCostResult = { savedPrices: 0, failedPrices: [], recipeUpdated: false };
  for (const p of input.prices) {
    try {
      // ADR 007: evento «inserito a mano» nell'unità del prodotto (registro prezzi).
      await updateIngredient(p.ingredientProductId, { unitPrice: String(p.unitPrice) });
      result.savedPrices++;
    } catch (err) {
      result.failedPrices.push({
        ingredientProductId: p.ingredientProductId,
        name: names.get(p.ingredientProductId) ?? 'ingrediente',
        reason: getErrorMessage(err),
      });
    }
  }

  // 105 — aliquote d'acquisto: solo ingredienti di QUESTA ricetta, solo anagrafica (nessun evento di prezzo).
  for (const v of input.vatRates) {
    if (!names.has(v.ingredientProductId)) throw new BusinessRuleError('Una delle aliquote non appartiene a un ingrediente di questa ricetta.');
    if (v.vatRate === undefined || v.vatRate === null) continue;
    await repo.patchIngredient(v.ingredientProductId, { vatRate: v.vatRate });
  }

  const sellVat = input.vatRate !== undefined && input.vatRate !== null ? input.vatRate : undefined;
  if (input.basePortions !== undefined || input.sellPricePerPortion !== undefined || sellVat !== undefined) {
    await updateRecipe(id, {
      ...(input.basePortions !== undefined ? { basePortions: input.basePortions } : {}),
      ...(input.sellPricePerPortion !== undefined ? { sellPricePerPortion: input.sellPricePerPortion } : {}),
      ...(sellVat !== undefined ? { vatRate: sellVat } : {}),
    });
    result.recipeUpdated = true;
  }
  return result;
}

export async function deactivateRecipe(id: string): Promise<void> {
  await repo.patchRecipe(id, { isActive: false });
}

// ---------------------------------------------------------------------------
// Listino prezzi fornitore
// ---------------------------------------------------------------------------

export async function getSupplierPriceList(supplierId: string) {
  const orgId = await requireOrgId();
  return repo.listSupplierPriceList(orgId, supplierId);
}

export async function setSupplierPrice(input: {
  supplierId: string;
  ingredientProductId: string;
  unitPrice: number;
  unit: string;
}): Promise<void> {
  const orgId = await requireOrgId();
  if (!Number.isFinite(input.unitPrice) || input.unitPrice < 0) {
    throw new NotFoundError('Prezzo non valido');
  }
  await repo.upsertSupplierPrice({ orgId, ...input });
}

/**
 * Importa nel listino i prezzi snapshot dell'ULTIMO ordine ricevuto del
 * fornitore. Ritorna quante righe importate e quante saltate (prezzo nullo).
 */
export async function importPricesFromLastReceivedOrder(
  supplierId: string,
): Promise<{ imported: number; skipped: number }> {
  const orgId = await requireOrgId();
  const supabase = (await import('@/lib/supabase/server')).createClient;
  const client = await supabase();

  const { data: order, error } = await client
    .from('purchase_orders')
    .select('id, order_line_items(ingredient_product_id, unit, unit_price_snapshot)')
    .eq('organization_id', orgId)
    .eq('supplier_id', supplierId)
    .eq('status', 'received')
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    const { mapSupabaseError } = await import('@/lib/errors');
    throw mapSupabaseError(error);
  }
  if (!order) return { imported: 0, skipped: 0 };

  let imported = 0;
  let skipped = 0;
  for (const line of order.order_line_items ?? []) {
    if (line.unit_price_snapshot === null) {
      skipped++;
      continue;
    }
    await repo.upsertSupplierPrice({
      orgId,
      supplierId,
      ingredientProductId: line.ingredient_product_id,
      unitPrice: Number(line.unit_price_snapshot),
      unit: line.unit,
    });
    imported++;
  }
  return { imported, skipped };
}

// ---------------------------------------------------------------------------
// Origine e storico del prezzo (V4 → ADR 007). Vedi `price-origin.ts`.
// ---------------------------------------------------------------------------

/** Eventi del registro arricchiti con fonte (fattura, DDT o ordine) e ruolo di chi li ha scritti. */
async function enrichPriceEvents(orgId: string, events: repo.PriceEventRow[]): Promise<PriceEventFact[]> {
  if (events.length === 0) return [];
  const documentLines = [...new Set(events.filter((e) => (e.source === 'invoice' || e.source === 'ddt_provisional') && e.sourceId).map((e) => e.sourceId!))];
  const orderIds = [...new Set(events.filter((e) => e.source === 'order_receipt' && e.sourceId).map((e) => e.sourceId!))];
  const [session, roles, documents, orders] = await Promise.all([
    requireSession().catch(() => null),
    repo.listMemberRoles(orgId).catch(() => null),
    repo.resolveInvoiceLines(orgId, documentLines).catch(() => new Map<string, repo.InvoiceLineRef>()),
    repo.resolveOrders(orgId, orderIds).catch(() => new Map<string, repo.OrderRef>()),
  ]);
  const supplierIds = [...new Set([...orders.values()].map((o) => o.supplierId).filter((x): x is string => !!x))];
  const names = await repo.listSupplierNames(orgId, supplierIds).catch(() => new Map<string, string>());

  return events.map((e) => {
    const recordedBy: PriceRecorder = e.recordedBy === null ? null
      : session?.userId === e.recordedBy ? 'you'
      : roles?.get(e.recordedBy) ?? (roles ? 'former' : null);
    const doc = e.sourceId ? documents.get(e.sourceId) ?? null : null;
    const ord = e.source === 'order_receipt' && e.sourceId ? orders.get(e.sourceId) ?? null : undefined;
    return {
      id: e.id, source: e.source, sourceId: e.sourceId, unitPrice: e.unitPrice, unit: e.unit,
      recordedAt: e.recordedAt, recordedBy, notes: e.notes,
      ...(e.source === 'invoice' ? { invoice: doc } : {}),
      ...(e.source === 'ddt_provisional' ? { ddt: doc } : {}),
      ...(ord !== undefined ? {
        order: ord && { orderId: ord.orderId, orderDate: ord.orderDate, supplierName: ord.supplierId ? names.get(ord.supplierId) ?? null : null },
      } : {}),
    };
  });
}

/**
 * Origine del prezzo corrente per più ingredienti (ricetta, analisi, scheda):
 * l'ULTIMO evento del registro. Se il registro non si legge, «non disponibile»,
 * mai «inserito a mano».
 */
export async function getPriceOrigins(rawIds: unknown): Promise<Map<string, PriceOrigin>> {
  const orgId = await requireOrgId();
  const ids = [...new Set(z.array(z.string().uuid()).max(200).parse(rawIds))];
  const out = new Map<string, PriceOrigin>();
  if (ids.length === 0) return out;

  const [heads, latest] = await Promise.all([
    repo.listPriceHeads(orgId, ids),
    repo.listLatestPriceEvents(orgId, ids).catch(() => undefined),
  ]);
  const facts = latest === undefined ? undefined
    : new Map((await enrichPriceEvents(orgId, [...latest.values()])).map((f, i) => [[...latest.keys()][i], f]));

  for (const h of heads) {
    // Il limite di righe dello storico può escludere un ingrediente dalla lettura
    // degli eventi. La vista delle testate conserva comunque la fonte provvisoria.
    if (h.provisional && facts?.get(h.id)?.source !== 'ddt_provisional') {
      out.set(h.id, { kind: 'ddt_provisional', label: 'Prezzo provvisorio da DDT', href: null, note: 'Dettagli del DDT non disponibili.' });
      continue;
    }
    out.set(h.id, priceOrigin({
      unitPrice: h.unitPrice,
      productUnit: h.unit as UnitOfMeasure,
      lastEvent: facts === undefined ? undefined : facts.get(h.id) ?? null,
    }));
  }
  return out;
}

/** Testate prezzo (nome, unità, prezzo corrente) per più ingredienti dell'org. */
export async function getPriceHeads(rawIds: unknown): Promise<Map<string, repo.PriceHead>> {
  const orgId = await requireOrgId();
  const ids = [...new Set(z.array(z.string().uuid()).max(500).parse(rawIds))];
  return new Map((await repo.listPriceHeads(orgId, ids)).map((h) => [h.id, h]));
}

/** Righe di fattura già applicate al registro prezzi. */
export async function listAppliedInvoiceLines(rawLineIds: unknown): Promise<Set<string>> {
  const orgId = await requireOrgId();
  const ids = [...new Set(z.array(z.string().uuid()).max(500).parse(rawLineIds))];
  return repo.listAppliedInvoiceLineIds(orgId, ids);
}

/** Eventi del registro prezzi (069) per più ingredienti: prezzo, unità e data, senza arricchimenti. */
export async function getPriceTimeline(rawIds: unknown): Promise<{ ingredientProductId: string; unitPrice: number; unit: UnitOfMeasure; recordedAt: string }[]> {
  const orgId = await requireOrgId();
  const ids = [...new Set(z.array(z.string().uuid()).max(500).parse(rawIds))];
  const events = await repo.listPriceEventsFor(orgId, ids);
  return events.map((e) => ({ ingredientProductId: e.ingredientProductId, unitPrice: e.unitPrice, unit: e.unit, recordedAt: e.recordedAt }));
}

/** Storico prezzi di un ingrediente: SOLO dagli eventi registrati (069). */
export async function getPriceHistory(rawId: unknown, limit = 20): Promise<PriceHistoryRow[]> {
  const orgId = await requireOrgId();
  const id = z.string().uuid().parse(rawId);
  const ingredient = await repo.getIngredientById(id);
  const events = await repo.listPriceEvents(orgId, id, Math.min(Math.max(limit, 1), 100));
  return priceHistory(await enrichPriceEvents(orgId, events), ingredient.unit);
}
