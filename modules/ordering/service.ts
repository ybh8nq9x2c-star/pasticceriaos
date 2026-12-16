// =============================================================================
// modules/ordering/service.ts
// Business logic per purchase orders.
// =============================================================================

import { addDays, businessToday } from '@/lib/business-calendar';
import { z } from 'zod';
import { requireOrgId, requireSession } from '@/modules/identity/service';
import { createClient } from '@/lib/supabase/server';
import { BusinessRuleError, mapSupabaseError, NotFoundError } from '@/lib/errors';
import { getPreparationPlan } from '@/modules/production/preparation-service';
import { buildPortalOrderUrl, dispatchOrderToSupplier, shouldIncludePortalLink } from '@/lib/order-dispatch';
import { generateSupplierToken, isPortalConfigured } from '@/lib/supplier-token';
import { previewRows, previewKey } from './replenishment';
import * as repo from './repository';
import { CLOSED_ORDER_STATUSES, OPEN_ORDER_STATUSES, ORDER_LIST_STATES, type OrderListStateKey } from './list-views';
import { normalizeSearch, supplierSearchFilter } from '@/lib/supabase/paging';
import * as reportingRepo from '@/modules/reporting/repository';
import { aggregateShortage, incomingByIngredient } from './plan-shortage';
import { createOrderSchema, updateOrderSchema, changeStatusSchema, replenishmentIdsSchema } from './schemas';
import type {
  PendingDeliveryOrder,
  PurchaseOrder,
  PurchaseOrderListItem,
  OrderStatusEvent,
  OrderStatus,
  DispatchOutcome,
} from './types';
import type { CreateOrderInput, UpdateOrderInput, ChangeStatusInput } from './schemas';

// ---------------------------------------------------------------------------
// State machine: allowed transitions
// ---------------------------------------------------------------------------

// La ricezione NON è una transizione dell'ordering: la merce entra a magazzino
// solo dal goods receipt engine, che porta l'ordine a 'received' lato DB. Nessun
// path applicativo qui può scrivere 'received'.
const ALLOWED_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  draft:     ['sent', 'cancelled'],
  sent:      ['confirmed', 'cancelled'],
  confirmed: ['cancelled'],
  // 'partial' è scritto SOLO dal goods receipt engine; da qui nessuna transizione
  // (il resto si riceve dai receipts, che porteranno l'ordine a 'received').
  partial:   [],
  received:  [],
  cancelled: [],
};

function assertTransition(from: OrderStatus, to: OrderStatus): void {
  if (!ALLOWED_TRANSITIONS[from].includes(to)) {
    throw new BusinessRuleError(
      `Transizione non consentita: ${from} → ${to}.`,
    );
  }
}

/** Difesa in profondità (oltre alla RLS): l'ordine deve essere dell'org corrente. */
async function assertOrderInOrg(order: PurchaseOrder): Promise<void> {
  const orgId = await requireOrgId();
  if (order.organizationId !== orgId) throw new NotFoundError('Ordine d\'acquisto');
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export async function listOrders(): Promise<PurchaseOrderListItem[]> {
  const orgId = await requireOrgId();
  return repo.listOrders(orgId);
}

const documentOrdersSchema = z.object({
  supplierId: z.string().uuid().optional(),
  limit: z.union([z.literal(30), z.literal(50)]),
});

export async function listDocumentOrders(raw: z.input<typeof documentOrdersSchema>) {
  const orgId = await requireOrgId();
  const { supplierId, limit } = documentOrdersSchema.parse(raw);
  return repo.listDocumentOrders(orgId, limit, supplierId);
}

const ORDER_PAGE_SIZE = 50;
const orderPageSchema = z.object({
  state: z.enum(ORDER_LIST_STATES.map((s) => s.key) as [OrderListStateKey, ...OrderListStateKey[]]).nullable().catch(null),
  q: z.string().transform((v) => v.trim().slice(0, 80)),
  page: z.coerce.number().int().min(1).max(10_000).catch(1),
});

/**
 * Pagina dell'elenco ordini (/orders): stato, ricerca per fornitore (senza accenti né maiuscole,
 * nomi risolti qui in id) e pagina nel DB. Senza filtro di stato prima gli ordini da gestire, poi
 * lo storico. I conteggi per stato seguono la ricerca anche oltre la pagina visibile.
 */
export async function listOrdersPage(raw: { state: string | null; q: string; page: number | string }): Promise<
  repo.OrderPage & { pageSize: number; supplierSearchTooBroad: boolean; segments: 'open-closed' | 'state' }
> {
  const orgId = await requireOrgId();
  const { state, q, page } = orderPageSchema.parse(raw);
  const view = ORDER_LIST_STATES.find((s) => s.key === state) ?? null;
  const suppliers = q ? supplierSearchFilter(await repo.listSupplierNames(orgId), normalizeSearch(q)) : null;
  const supplierSearchTooBroad = q !== '' && suppliers === null;
  if (supplierSearchTooBroad) {
    // La ricerca non si può esprimere sotto il limite dell'URL: nessun elenco (né falso vuoto, né
    // tutto l'archivio spacciato per risultato); la pagina chiede di affinare. Conteggi sì.
    const empty = await repo.listOrdersPage(orgId, { segments: [], suppliers: null, page: 1, pageSize: ORDER_PAGE_SIZE });
    return { ...empty, pageSize: ORDER_PAGE_SIZE, supplierSearchTooBroad, segments: view ? 'state' : 'open-closed' };
  }
  const result = await repo.listOrdersPage(orgId, {
    segments: view ? [view.statuses] : [OPEN_ORDER_STATUSES, CLOSED_ORDER_STATUSES],
    suppliers,
    page,
    pageSize: ORDER_PAGE_SIZE,
  });
  return { ...result, pageSize: ORDER_PAGE_SIZE, supplierSearchTooBroad, segments: view ? 'state' : 'open-closed' };
}

export async function lastSentOrder() {
  return repo.lastSentOrder(await requireOrgId());
}

export async function incomingOrders() {
  return repo.incomingOrders(await requireOrgId());
}

/** Una sola voce per ordine locale che ha ancora merce da ricevere. */
export async function listPendingDeliveryOrders(): Promise<PendingDeliveryOrder[]> {
  const orgId = await requireOrgId();
  const candidates = await repo.listDeliveryCandidates(orgId);
  const pending = new Set<string>();
  const check: string[] = [];
  const outstanding = (line: { quantity_ordered: number; quantity_received: number | null }) =>
    line.quantity_ordered > (line.quantity_received ?? 0);
  for (const { header, preview } of candidates) {
    if (preview.some(outstanding)) pending.add(header.orderId);
    else if (preview.length === repo.DELIVERY_PREVIEW_SIZE) check.push(header.orderId);
  }
  if (check.length) {
    for (const line of await repo.listDeliveryQuantities(orgId, check)) {
      if (outstanding(line)) pending.add(line.purchase_order_id);
    }
  }
  return candidates.filter(({ header }) => pending.has(header.orderId)).map(({ header }) => header);
}

export async function getOrder(id: string): Promise<PurchaseOrder> {
  const order = await repo.getOrderById(id);
  await assertOrderInOrg(order);
  return order;
}

/** V1 — residui degli ordini aperti (per «Atteso» in magazzino e scheda ingrediente). */
export async function listOpenOrderLines(ingredientProductId?: string) {
  const orgId = await requireOrgId();
  return repo.listOpenOrderLines(orgId, ingredientProductId);
}

export async function getOrderHistory(id: string): Promise<OrderStatusEvent[]> {
  return repo.listStatusHistory(id);
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

export async function createOrder(raw: unknown): Promise<PurchaseOrder> {
  const orgId = await requireOrgId();
  const input: CreateOrderInput = createOrderSchema.parse(raw);

  // Guard "niente doppia verità": un fornitore COLLEGATO a BakeryOS non deve mai
  // produrre un ordine standard email/manuale. Il canale corretto è l'ordine
  // condiviso dal catalogo (marketplace). La UI già instrada lì; questo è il
  // confine lato write-path. NB: vale solo per la creazione interattiva — le
  // bozze da auto-riordino chiamano repo.insertOrder direttamente.
  await assertSupplierNotConnected(orgId, input.supplierId);

  // Header + righe + history iniziale (null -> draft) in UNA transazione (RPC).
  // Nessun ordine può più nascere senza la sua riga di history.
  return repo.insertOrder(orgId, input);
}

/** True se il fornitore locale è collegato a BakeryOS con connessione ATTIVA. */
async function isSupplierConnected(orgId: string, supplierId: string): Promise<boolean> {
  const supabase = await createClient();
  const { data: sup } = await supabase
    .from('suppliers')
    .select('supplier_org_id')
    .eq('id', supplierId)
    .maybeSingle();
  const supplierOrgId = (sup as { supplier_org_id: string | null } | null)?.supplier_org_id ?? null;
  if (!supplierOrgId) return false; // solo-email: PO standard corretto

  const { data: conn } = await supabase
    .from('supplier_customer_connections')
    .select('id')
    .eq('customer_org_id', orgId)
    .eq('supplier_org_id', supplierOrgId)
    .eq('status', 'active')
    .maybeSingle();
  return conn !== null;
}

async function assertSupplierNotConnected(orgId: string, supplierId: string): Promise<void> {
  if (await isSupplierConnected(orgId, supplierId)) {
    throw new BusinessRuleError(
      'Questo fornitore è collegato a BakeryOS: crea un ordine condiviso dal suo catalogo, non un ordine email/manuale.',
    );
  }
}

export async function updateOrder(id: string, raw: unknown): Promise<PurchaseOrder> {
  const input: UpdateOrderInput = updateOrderSchema.parse(raw);

  const existing = await repo.getOrderById(id);
  await assertOrderInOrg(existing);

  if (existing.status !== 'draft') {
    throw new BusinessRuleError(
      'Solo gli ordini in bozza possono essere modificati.',
    );
  }

  await repo.patchOrder(id, {
    supplierId:   input.supplierId,
    orderDate:    input.orderDate,
    expectedDate: input.expectedDate || null,
    notes:        input.notes,
  });

  if (input.lineItems && input.lineItems.length > 0) {
    await repo.deleteOrderLineItems(id);
    await repo.insertOrderLineItems(id, input.lineItems);
  }

  return repo.getOrderById(id);
}

/**
 * Email al fornitore con il dispatch_id dato, poi esito onesto via
 * record_order_dispatch (063: chiude solo l'invio ancora pendente con quell'id).
 * Condiviso da primo invio (begin_order_dispatch) e «Riprova» (retry_order_dispatch).
 */
/**
 * V5 — link al singolo ordine del portale per l'email (null se non va incluso).
 * Firma con la versione CORRENTE (nessuna rotazione, nessuna revoca). Un errore
 * qui non blocca mai l'invio: l'email parte senza link.
 */
async function portalOrderUrlFor(order: PurchaseOrder): Promise<string | null> {
  try {
    const appUrl = process.env.NEXT_PUBLIC_APP_URL;
    const version = await repo.getSupplierPortalVersion(order.organizationId, order.supplierId);
    if (!shouldIncludePortalLink({ portalConfigured: isPortalConfigured(), appUrl, tokenVersion: version })) return null;
    const token = await generateSupplierToken(order.supplierId, order.organizationId, version as number);
    return buildPortalOrderUrl(appUrl as string, token, order.id);
  } catch {
    return null;
  }
}

async function sendAndRecordDispatch(
  order: PurchaseOrder,
  dispatchId: string,
): Promise<DispatchOutcome> {
  const supabase = await createClient();
  const portalOrderUrl = await portalOrderUrlFor(order);
  const dispatch = await dispatchOrderToSupplier({
    portalOrderUrl,
    orderId:       order.id,
    dispatchId,
    supplierName:  order.supplierName,
    supplierEmail: order.supplierEmail,
    orderDate:     order.orderDate,
    expectedDate:  order.expectedDate,
    notes:         order.notes,
    lines: order.lineItems.map((li) => ({
      name:      li.ingredientName,
      quantity:  li.quantity,
      unit:      li.unitSnapshot,
      unitPrice: li.unitPriceSnapshot,
    })),
  });
  const outcome: DispatchOutcome = dispatch.delivered
    ? 'delivered'
    : dispatch.channel === 'manual'
    ? 'manual'
    : 'failed';

  const { error } = await supabase.rpc('record_order_dispatch' as never, {
    p_order_id:    order.id,
    p_dispatch_id: dispatchId,
    p_outcome:     outcome,
    p_note:        dispatch.detail,
  } as never);
  if (error) throw mapSupabaseError(error);
  return outcome;
}

/**
 * ADR 004 — «Riprova invio» su un ordine con invio fallito: retry_order_dispatch
 * (065) assegna un nuovo dispatch_id e rimette l'esito a pending; poi stesso
 * percorso del primo invio. Se un invio è già in corso non rispedisce.
 */
export async function retryOrderDispatch(id: string): Promise<{ order: PurchaseOrder; resent: boolean }> {
  const existing = await repo.getOrderById(id);
  await assertOrderInOrg(existing);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('retry_order_dispatch' as never, { p_order_id: id } as never);
  if (error) throw mapSupabaseError(error);
  const row = (Array.isArray(data) ? data[0] : data) as { dispatch_id: string; should_dispatch: boolean } | null;
  if (!row?.should_dispatch) return { order: await repo.getOrderById(id), resent: false };
  await sendAndRecordDispatch(existing, row.dispatch_id);
  return { order: await repo.getOrderById(id), resent: true };
}

export async function changeOrderStatus(
  id: string,
  raw: unknown,
): Promise<PurchaseOrder> {
  const input: ChangeStatusInput = changeStatusSchema.parse(raw);

  // A) La ricezione NON passa più dagli ordini: è confinata al goods receipt
  // engine, che porta l'ordine a 'received'. Guard esplicito con messaggio chiaro
  // (oltre alla state machine, che comunque non consente più → received).
  if (input.status === 'received') {
    throw new BusinessRuleError(
      'La merce ricevuta si registra dal modulo Ricevimenti: gli ordini non si portano più manualmente a “ricevuto”.',
    );
  }

  const existing = await repo.getOrderById(id);
  await assertOrderInOrg(existing);

  assertTransition(existing.status, input.status);

  // Guard "niente doppia verità" ANCHE all'invio: una bozza verso un fornitore
  // COLLEGATO (es. generata dall'auto-riordino, che bypassa createOrder) non deve
  // partire via email/manuale. Il canale giusto è l'ordine condiviso: la UI del
  // dettaglio bozza offre la conversione con righe precompilate dal catalogo.
  // Vale solo per gli ordini NON specchio (i mirror non transitano mai per 'sent').
  if (input.status === 'sent' && !existing.marketplaceOrderId) {
    if (await isSupplierConnected(existing.organizationId, existing.supplierId)) {
      throw new BusinessRuleError(
        `${existing.supplierName} è collegato a BakeryOS: questa bozza non si invia via email. ` +
          'Aprila e usa "Crea ordine condiviso" per convertirla (righe precompilate dal catalogo).',
      );
    }
  }

  const supabase = await createClient();

  // Invio al fornitore (063): PRIMA il commit, POI l'email.
  //  1) begin_order_dispatch: draft → sent + history + dispatch_id stabile, esito
  //     'pending', in UNA transazione. Se l'ordine è già sent (doppio submit,
  //     retry) → should_dispatch=false: NESSUNA seconda email.
  //  2) email con il dispatch_id nel payload/Idempotency-Key.
  //  3) record_order_dispatch: esito onesto (delivered/manual/failed) solo se
  //     l'invio è ancora quello pendente.
  if (input.status === 'sent') {
    const { data: begun, error: beginErr } = await supabase.rpc('begin_order_dispatch' as never, {
      p_order_id: id,
      p_note: input.notes || null,
    } as never);
    if (beginErr) throw mapSupabaseError(beginErr);
    const row = (Array.isArray(begun) ? begun[0] : begun) as { dispatch_id: string; should_dispatch: boolean } | null;
    if (!row?.should_dispatch) return repo.getOrderById(id);

    await sendAndRecordDispatch(existing, row.dispatch_id);
    return repo.getOrderById(id);
  }

  // Altre transizioni (es. 'confirmed', opzionale): stato + history ATOMICI via
  // RPC `set_order_status` (rifiuta received/sent/draft). Nessun effetto magazzino.
  const { error } = await supabase.rpc('set_order_status', {
    p_order_id:  id,
    p_to_status: input.status,
    p_note:      input.notes || null,
  });
  if (error) throw mapSupabaseError(error);

  return repo.getOrderById(id);
}

export async function cancelOrder(id: string, notes?: string): Promise<void> {
  const existing = await repo.getOrderById(id);
  await assertOrderInOrg(existing);
  assertTransition(existing.status, 'cancelled');

  // Stato + history ATOMICI (RPC). Niente annullamento senza riga di audit.
  const supabase = await createClient();
  const { error } = await supabase.rpc('set_order_status', {
    p_order_id:  id,
    p_to_status: 'cancelled',
    p_note:      notes || null,
  });
  if (error) throw mapSupabaseError(error);
}

// ---------------------------------------------------------------------------
// A1 — Auto-draft ordini dal fabbisogno reale di un piano
// ---------------------------------------------------------------------------

export interface DraftFromShortageResult {
  createdOrderIds: string[];
  /** Ingredienti in shortage senza fornitore in anagrafica: da ordinare a mano. */
  skippedIngredients: string[];
  /** Bozze verso fornitori CONNESSI a BakeryOS: non si inviano via email, si
      convertono in ordini condivisi dal dettaglio. L'esito deve dirlo subito. */
  connectedDrafts: number;
}

/** Quanti dei supplierIds hanno una connessione BakeryOS ATTIVA (batch). */
async function countConnectedSuppliers(orgId: string, supplierIds: string[]): Promise<number> {
  if (supplierIds.length === 0) return 0;
  const supabase = await createClient();
  const { data: sups } = await supabase
    .from('suppliers')
    .select('id, supplier_org_id')
    .in('id', supplierIds)
    .not('supplier_org_id', 'is', null);
  const orgIds = [...new Set((sups ?? []).map((s) => s.supplier_org_id as string))];
  if (orgIds.length === 0) return 0;
  const { data: conns } = await supabase
    .from('supplier_customer_connections')
    .select('supplier_org_id')
    .eq('customer_org_id', orgId)
    .eq('status', 'active')
    .in('supplier_org_id', orgIds);
  const connected = new Set((conns ?? []).map((c) => c.supplier_org_id));
  return (sups ?? []).filter((s) => connected.has(s.supplier_org_id as string)).length;
}

export async function listReplenishmentLines(ingredientIds?: string[]) {
  const orgId = await requireOrgId();
  const ids = replenishmentIdsSchema.parse(ingredientIds);
  if (ids?.length === 0) return [];
  return repo.listOpenOrderLines(orgId, ids, true);
}

const drafting = new Set<string>();

export async function createDraftOrdersFromLowStock(raw: unknown) {
  const { organizationId: orgId, role } = await requireSession();
  if (role === 'viewer') throw new BusinessRuleError('Accesso in sola lettura.');
  const input = z.object({
    today: z.string().date(), need: z.string().date(), ingredient: z.string().uuid().nullable(),
    preview: z.string().min(1).max(900000),
  }).parse(raw);
  const today = businessToday();
  if (today !== input.today || input.need < today || input.need > addDays(today, 365)) {
    throw new BusinessRuleError('Ricontrolla la data del fabbisogno e aggiorna la pagina.');
  }
  // Nessuna attesa tra due richieste concorrenti sullo stesso processo.
  if (drafting.has(orgId)) throw new BusinessRuleError('Bozze in preparazione. Ricontrolla gli ordini tra poco.');
  drafting.add(orgId);
  try {
    const [overview, lines] = await Promise.all([
      reportingRepo.getInventoryStockOverview(orgId, { page: 1, pageSize: 1, mode: 'tasks' }),
      repo.listOpenOrderLines(orgId, input.ingredient ?? undefined, true),
    ]);
    const stocks = overview.exceptions.filter(s => !input.ingredient || s.ingredientProductId === input.ingredient);
    const rows = previewRows(stocks, lines, today, input.need);
    if (previewKey(rows) !== input.preview) {
      throw new BusinessRuleError('Scorte, arrivi o bozze sono cambiati. Rivedi le quantità prima di confermare.');
    }
    const groups = new Map<string, CreateOrderInput['lineItems']>();
    for (const { stock, plan } of rows) {
      if (plan.reason || !stock.supplierId || plan.quantity <= 0) continue;
      const group = groups.get(stock.supplierId) ?? [];
      group.push({
        ingredientProductId: stock.ingredientProductId, quantity: plan.quantity,
        unitSnapshot: stock.unit, unitPriceSnapshot: stock.unitPrice,
      });
      groups.set(stock.supplierId, group);
    }
    if (!groups.size) throw new BusinessRuleError('Nessuna nuova bozza necessaria.');
    const created: string[] = [];
    const failed: string[] = [];
    for (const [supplierId, lineItems] of groups) {
      try {
        await repo.insertOrder(orgId, {
          supplierId, orderDate: today, expectedDate: '', lineItems,
          notes: `Riordino per il ${input.need.split('-').reverse().join('/')}. Obiettivo doppia soglia, al netto degli arrivi confermati entro la data.`,
        } as CreateOrderInput, 'Bozza da Magazzino');
        created.push(supplierId);
      } catch {
        // Anche la rilettura dopo il commit può fallire. Alla riprova rileggiamo le bozze.
        failed.push(rows.find(r => r.stock.supplierId === supplierId)?.stock.supplierName ?? 'Fornitore');
      }
    }
    return { created: created.length, failed, connected: await countConnectedSuppliers(orgId, created) };
  } finally {
    drafting.delete(orgId);
  }
}

/**
 * Genera UNA bozza d'ordine reale PER FORNITORE partendo dalle shortage del
 * piano. Quantità = shortage reale; prezzo = prezzo corrente ingrediente.
 * L'operatore rivede le bozze in /orders (sono draft: modificabili).
 */
/**
 * Bozze dai mancanti dei piani ancora da fare fra due date (incluse): un ordine per fornitore con Σ fabbisogno −
 * giacenza. È l'ordine «della settimana»; con from = to è quello di un giorno.
 */
export async function planShortage(from: string, to: string): Promise<ReturnType<typeof aggregateShortage>> {
  const orgId = await requireOrgId();
  const { purchasing: rows } = await getPreparationPlan(await reportingRepo.listOpenPlanRequirements(orgId, from, to));
  if (rows.length === 0) return { short: [], coming: [] };
  const units = new Map(rows.map((r) => [r.ingredientProductId, r.unit]));
  const open = (await repo.listOpenOrderLines(orgId)).filter((l) => units.has(l.ingredientProductId));
  return aggregateShortage(rows, incomingByIngredient(open, units));
}

export async function createDraftOrdersFromPlans(from: string, to: string): Promise<DraftFromShortageResult> {
  const orgId = await requireOrgId();
  const shortages = (await planShortage(from, to)).short;
  if (shortages.length === 0) throw new BusinessRuleError('Per questi piani non manca niente: nessun ordine da generare.');
  const bySupplier = new Map<string, typeof shortages>();
  const skipped: string[] = [];
  for (const s of shortages) {
    if (!s.supplierId) { skipped.push(s.ingredientName); continue; }
    bySupplier.set(s.supplierId, [...(bySupplier.get(s.supplierId) ?? []), s]);
  }
  const createdOrderIds: string[] = [];
  const createdSupplierIds: string[] = [];
  for (const [supplierId, lines] of bySupplier) {
    const order = await repo.insertOrder(
      orgId,
      {
        supplierId,
        orderDate: businessToday(),
        expectedDate: '',
        notes: from === to ? `Bozza generata dal fabbisogno del piano ${from}.` : `Bozza generata dal fabbisogno dei piani dal ${from} al ${to}.`,
        lineItems: lines.map((l) => ({ ingredientProductId: l.ingredientProductId, quantity: l.shortage, unitSnapshot: l.unit, unitPriceSnapshot: l.currentUnitPrice })),
      } as CreateOrderInput,
      'Generato automaticamente da shortage piano',
    );
    createdOrderIds.push(order.id);
    createdSupplierIds.push(supplierId);
  }
  const connectedDrafts = await countConnectedSuppliers(orgId, createdSupplierIds);
  return { createdOrderIds, skippedIngredients: skipped, connectedDrafts };
}

export async function createDraftOrdersFromShortage(planId: string): Promise<DraftFromShortageResult> {
  const orgId = await requireOrgId();
  const { purchasing: requirements } = await getPreparationPlan(await reportingRepo.listIngredientRequirements(orgId, planId));
  const shortages = requirements.filter((r) => r.estimatedShortage > 0);

  if (shortages.length === 0) {
    throw new BusinessRuleError('Il piano non ha shortage: nessun ordine da generare.');
  }

  // Raggruppa per fornitore (ingredienti senza fornitore -> skipped, espliciti).
  const bySupplier = new Map<string, typeof shortages>();
  const skipped: string[] = [];
  for (const s of shortages) {
    if (!s.supplierId) {
      skipped.push(s.ingredientName);
      continue;
    }
    const arr = bySupplier.get(s.supplierId) ?? [];
    arr.push(s);
    bySupplier.set(s.supplierId, arr);
  }

  const createdOrderIds: string[] = [];
  const createdSupplierIds: string[] = [];
  for (const [supplierId, lines] of bySupplier) {
    // Arrotonda a 3 decimali (precisione DB) e SCARTA le righe che si azzerano:
    // uno shortage trascurabile non deve generare quantity_ordered = 0 (CHECK DB)
    // né un errore sporco. Le righe valide procedono normalmente.
    const lineItems = lines
      .map((l) => ({
        ingredientProductId: l.ingredientProductId,
        quantity: Math.round(l.estimatedShortage * 1000) / 1000,
        unitSnapshot: l.unit,
        unitPriceSnapshot: l.currentUnitPrice,
      }))
      .filter((li) => li.quantity > 0);

    if (lineItems.length === 0) continue; // shortage trascurabile dopo arrotondamento

    const order = await repo.insertOrder(
      orgId,
      {
        supplierId,
        orderDate: businessToday(),
        expectedDate: '',
        notes: `Bozza generata dal fabbisogno del piano ${lines[0].planDate}.`,
        lineItems,
      } as CreateOrderInput,
      'Generato automaticamente da shortage piano',
    );
    createdOrderIds.push(order.id);
    createdSupplierIds.push(supplierId);
  }

  const connectedDrafts = await countConnectedSuppliers(orgId, createdSupplierIds);
  return { createdOrderIds, skippedIngredients: skipped, connectedDrafts };
}
