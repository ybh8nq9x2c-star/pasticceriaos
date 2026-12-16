// =============================================================================
// modules/ordering/repository.ts
// Query database per il contesto ordering.
// =============================================================================

import { createClient } from '@/lib/supabase/server';
import { mapSupabaseError, NotFoundError } from '@/lib/errors';
import { formatQuantityFull } from '@/lib/units';
import type {
  PendingDeliveryOrder,
  PurchaseOrder,
  PurchaseOrderListItem,
  OrderLineItem,
  OrderStatusEvent,
  OrderStatus,
} from './types';
import type { CreateOrderInput, LineItemInput } from './schemas';
import type { SupplyLine } from './replenishment';
import { SUPPLY_COLUMNS, SUPPLY_STATUSES, toSupplyLine } from './supply-read';
import { chunked, exactCount, readAllPages } from '@/lib/supabase/paging';
import { ORDER_LIST_STATES, type OrderListStateKey } from './list-views';

// ---------------------------------------------------------------------------
// Purchase Orders
// ---------------------------------------------------------------------------

const LIST_SELECT = 'id, supplier_id, status, order_date, expected_date, sent_at, dispatch_outcome, marketplace_order_id, created_at, suppliers(name, is_active, supplier_org_id), order_line_items(quantity_ordered, unit_price_snapshot)';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toListItem(r: any): PurchaseOrderListItem {
  const items = r.order_line_items ?? [];
  const total = items.every(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (i: any) => i.unit_price_snapshot !== null,
  )
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ? items.reduce((sum: number, i: any) => sum + i.quantity_ordered * i.unit_price_snapshot, 0)
    : null;

  return {
    id:             r.id,
    supplierId:     r.supplier_id,
    supplierName:   r.suppliers?.name ?? '',
    status:         r.status,
    orderDate:      r.order_date,
    expectedDate:   r.expected_date,
    lineItemsCount: items.length,
    totalAmount:    total,
    sentAt:         r.sent_at,
    dispatchOutcome: r.dispatch_outcome,
    marketplaceOrderId: r.marketplace_order_id ?? null,
    createdAt:      r.created_at,
  };
}

/**
 * TUTTI gli ordini della pasticceria (documenti, canale): letti a pagine con ordinamento stabile
 * fino all'ultima, nessun troncamento silenzioso al max_rows. Per l'elenco a schermo usare
 * listOrdersPage (stato, ricerca e pagina nel DB). Le righe incorporate non contano nel max_rows.
 */
export async function listOrders(orgId: string): Promise<PurchaseOrderListItem[]> {
  const supabase = await createClient();
  const r = await readAllPages((from, to) => supabase
    .from('purchase_orders')
    .select(LIST_SELECT)
    .eq('organization_id', orgId)
    .order('order_date', { ascending: false })
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .range(from, to));
  if (r.error) throw mapSupabaseError(r.error);
  return r.data.map(toListItem);
}

/** Selettore dei documenti. Limite e fornitore si applicano nel DB prima
 * del trasferimento. Per l'etichetta serve il numero di righe, non i prezzi. */
export async function listDocumentOrders(orgId: string, limit: 30 | 50, supplierId?: string) {
  const db = await createClient();
  let query = db.from('purchase_orders')
    .select('id, supplier_id, order_date, suppliers(name), order_line_items(count)')
    .eq('organization_id', orgId).in('status', ['sent', 'confirmed', 'partial', 'received']);
  if (supplierId) query = query.eq('supplier_id', supplierId);
  const { data, error } = await query.order('order_date', { ascending: false })
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit);
  if (error) throw mapSupabaseError(error);
  return data.map(row => ({
    id: row.id, supplierId: row.supplier_id, supplierName: row.suppliers?.name ?? '',
    orderDate: row.order_date, lineItemsCount: row.order_line_items[0]?.count ?? 0,
  }));
}

export async function lastSentOrder(orgId: string) {
  const db = await createClient();
  const { data, error } = await db.from('purchase_orders')
    .select('id,order_date,suppliers!inner(name,is_active)')
    .eq('organization_id', orgId).eq('suppliers.is_active', true)
    .is('marketplace_order_id', null).not('sent_at', 'is', null)
    .in('status', ['sent', 'confirmed', 'partial', 'received'])
    .or('dispatch_outcome.is.null,dispatch_outcome.in.(manual,delivered)')
    .order('sent_at', { ascending: false }).order('id').limit(1).maybeSingle();
  if (error) throw mapSupabaseError(error);
  return data && { id: data.id, orderDate: data.order_date, supplierName: data.suppliers.name };
}

const deliveryStatuses = ['sent', 'confirmed', 'partial'] as const;

export const DELIVERY_PREVIEW_SIZE = 25;

/** Ricevi legge le prime quantità insieme alle testate, senza ripetere
 * il fornitore né scaricare tutte le righe per scoprire un solo residuo.
 * La copia locale resta accessibile se la lettura degli ordini condivisi fallisce. */
export async function listDeliveryCandidates(orgId: string) {
  const db = await createClient();
  const orders = await readAllPages((from, to) => db.from('purchase_orders')
    .select('id, status, dispatch_outcome, expected_date, marketplace_order_id, suppliers(name), order_line_items(quantity_ordered, quantity_received)')
    .eq('organization_id', orgId)
    .in('status', deliveryStatuses)
    .order('expected_date', { nullsFirst: false }).order('id')
    .limit(DELIVERY_PREVIEW_SIZE, { referencedTable: 'order_line_items' })
    .range(from, to));
  if (orders.error) throw mapSupabaseError(orders.error);
  return orders.data.map(order => ({
    preview: order.order_line_items,
    header: {
      orderId: order.id,
      ...(order.marketplace_order_id && { marketplaceOrderId: order.marketplace_order_id }),
      orderStatus: order.status as PendingDeliveryOrder['orderStatus'],
      dispatchOutcome: order.dispatch_outcome,
      expectedDate: order.expected_date,
      supplierName: order.suppliers?.name ?? null,
    } satisfies PendingDeliveryOrder,
  }));
}

/** Per gli ordini dubbi rileggi dall'inizio. Nessuna dipendenza dall'ordine
 * dell'anteprima, anche se la consegna supera le mille righe. */
export async function listDeliveryQuantities(orgId: string, ids: string[]) {
  const db = await createClient();
  const lines = [];
  for (const group of chunked(ids)) {
    const result = await readAllPages((from, to) => db.from('order_line_items')
      .select('purchase_order_id, quantity_ordered, quantity_received, purchase_orders!inner()')
      .eq('purchase_orders.organization_id', orgId)
      .in('purchase_orders.status', deliveryStatuses)
      .in('purchase_order_id', group)
      .order('id').range(from, to));
    if (result.error) throw mapSupabaseError(result.error);
    lines.push(...result.data);
  }
  return lines;
}

/** Anteprima dei primi tre arrivi. L'elenco completo resta in Ordini. */
export async function incomingOrders(orgId: string) {
  const db = await createClient();
  const { data, error } = await db.from('purchase_orders')
    .select('*, suppliers(name), order_line_items(id,quantity_ordered,quantity_received,unit,unit_price_snapshot,ingredient_products(name))')
    .eq('organization_id', orgId).is('marketplace_order_id', null)
    .in('status', ['sent', 'confirmed', 'partial'])
    .or('dispatch_outcome.is.null,dispatch_outcome.in.(manual,delivered)')
    .order('expected_date', { nullsFirst: false }).order('sent_at', { ascending: false }).order('id').limit(3);
  if (error) throw mapSupabaseError(error);
  return data.map(row => ({
    ...toListItem(row),
    contents: row.order_line_items.flatMap(i => {
      const remaining = i.quantity_ordered - (i.quantity_received ?? 0);
      return remaining > 0 ? [`${i.ingredient_products?.name ?? 'Ingrediente'} ${formatQuantityFull(remaining)} ${i.unit}`] : [];
    }).join(' · '),
  }));
}

export interface OrderPageFilter {
  /**
   * Gruppi di stati mostrati uno dopo l'altro (es. prima gli aperti, poi lo storico): la pagina
   * scorre la loro concatenazione. Dentro un gruppo: data ordine, creazione e id decrescenti.
   */
  segments: readonly (readonly OrderStatus[])[];
  /**
   * Fornitori della ricerca, risolti dal chiamante: `ids` (in) oppure, se più corto, i NON
   * corrispondenti (`negate`: not.in). null = nessuna ricerca per fornitore.
   */
  suppliers: { ids: string[]; negate: boolean } | null;
  page: number;
  pageSize: number;
}

export interface OrderPage {
  items: (PurchaseOrderListItem & { supplierActive: boolean; supplierOrgId: string | null })[];
  /** Ordini che rispettano stato e ricerca (non della pagina). */
  total: number;
  /** Totali per gruppo di `segments`, nello stesso ordine. */
  segmentTotals: number[];
  /** Pagina mostrata (l'ultima, se quella chiesta era oltre la fine). */
  page: number;
  /** Ogni filtro mostra quanti ordini troverà per il fornitore cercato. */
  counts: Record<'all' | OrderListStateKey, number>;
}

/** Parte [from, to] (indici globali) che cade nel gruppo che inizia a `start` con `count` righe. */
export function segmentRange(from: number, to: number, start: number, count: number): [number, number] | null {
  const lo = Math.max(from - start, 0);
  const hi = Math.min(to - start, count - 1);
  return lo <= hi ? [lo, hi] : null;
}

/**
 * Una pagina dell'elenco ordini: stato, ricerca per fornitore, ordinamento stabile e pagina nel DB;
 * conteggi in HEAD count=exact (nessuna riga scaricata per contare). Prima fase in parallelo:
 * conteggi + righe del primo gruppo; la seconda solo se la pagina entra nel gruppo successivo o
 * era oltre la fine (si mostra l'ultima pagina, mai un falso vuoto).
 */
export async function listOrdersPage(orgId: string, f: OrderPageFilter): Promise<OrderPage> {
  const supabase = await createClient();
  const head = () => supabase.from('purchase_orders').select('id', { count: 'exact', head: true }).eq('organization_id', orgId);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const searched = <Q extends { in: any; not: any; eq: any }>(q: Q): Q => {
    if (!f.suppliers) return q;
    const { ids, negate } = f.suppliers;
    if (ids.length === 0) return negate ? q : q.eq('id', '00000000-0000-0000-0000-000000000000');
    return negate ? q.not('supplier_id', 'in', `(${ids.join(',')})`) : q.in('supplier_id', ids);
  };
  const segmentCount = (statuses: readonly OrderStatus[]) => searched(head().in('status', [...statuses]));
  const rows = (statuses: readonly OrderStatus[], lo: number, hi: number) => searched(
    supabase.from('purchase_orders').select(LIST_SELECT).eq('organization_id', orgId).in('status', [...statuses]),
  ).order('order_date', { ascending: false }).order('created_at', { ascending: false }).order('id', { ascending: false }).range(lo, hi);

  const rangeOf = (n: number) => [(n - 1) * f.pageSize, n * f.pageSize - 1] as const;
  const [from0, to0] = rangeOf(f.page);
  const [firstRows, groupRes] = await Promise.all([
    f.segments.length ? rows(f.segments[0], from0, to0) : Promise.resolve({ data: [], error: null }),
    Promise.all(ORDER_LIST_STATES.map(view => segmentCount(view.statuses))),
  ]);
  // Le viste sono disgiunte ed esaustive. Riusiamo le quattro letture anche
  // per il totale e per il confine tra ordini da gestire e storico.
  const counts = { all: 0 } as OrderPage['counts'];
  ORDER_LIST_STATES.forEach(({ key }, i) => {
    const r = groupRes[i];
    if (r.error) throw mapSupabaseError(r.error);
    counts[key] = exactCount(r, 'ordini');
    counts.all += counts[key];
  });
  const segmentTotals = f.segments.map(statuses => ORDER_LIST_STATES.reduce((sum, view) =>
    view.statuses.every(status => statuses.includes(status)) ? sum + counts[view.key] : sum, 0));
  const total = segmentTotals.reduce((a, b) => a + b, 0);
  const page = Math.min(f.page, Math.max(1, Math.ceil(total / f.pageSize)));
  const [from, to] = rangeOf(page);

  const parts = await Promise.all(f.segments.map(async (statuses, k) => {
    const start = segmentTotals.slice(0, k).reduce((a, b) => a + b, 0);
    const range = segmentRange(from, to, start, segmentTotals[k]);
    if (!range) return [];
    // Primo gruppo già letto con lo stesso intervallo: si riusa (PGRST103 = oltre la fine, si rilegge).
    const reuse = k === 0 && page === f.page && !firstRows.error;
    const r = reuse ? firstRows : await rows(statuses, range[0], range[1]);
    if (r.error) throw mapSupabaseError(r.error);
    return r.data ?? [];
  }));

  const items = parts.flat().map(row => ({
    ...toListItem(row),
    supplierActive: row.suppliers?.is_active === true,
    supplierOrgId: row.suppliers?.supplier_org_id ?? null,
  }));
  return { items, total, segmentTotals, page, counts };
}

/** Fornitori della pasticceria (anche disattivati: restano negli ordini), a pagine: la ricerca per nome si risolve in id. */
export async function listSupplierNames(orgId: string): Promise<{ id: string; name: string }[]> {
  const supabase = await createClient();
  const r = await readAllPages<{ id: string; name: string }>((from, to) =>
    supabase.from('suppliers').select('id, name').eq('organization_id', orgId).order('id').range(from, to));
  if (r.error) throw mapSupabaseError(r.error);
  return r.data;
}

export async function getOrderById(id: string): Promise<PurchaseOrder> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('purchase_orders')
    .select(`
      *,
      suppliers ( name, email ),
      order_line_items (
        id,
        ingredient_product_id,
        quantity_ordered,
        quantity_received,
        unit,
        unit_price_snapshot,
        ingredient_products ( name )
      )
    `)
    .eq('id', id)
    .single();

  if (error) throw mapSupabaseError(error);
  if (!data) throw new NotFoundError('Ordine d\'acquisto');
  return toOrder(data);
}

/**
 * Crea un ordine in modo ATOMICO via RPC `create_purchase_order`: header + righe +
 * history iniziale (null->draft) in una transazione. Niente più ordine senza history.
 * `historyNote` permette di tracciare l'origine (es. bozza da shortage).
 */
export async function insertOrder(
  orgId: string,
  input: CreateOrderInput,
  historyNote?: string,
): Promise<PurchaseOrder> {
  const supabase = await createClient();

  const { data, error } = await supabase.rpc('create_purchase_order', {
    p_organization_id: orgId,
    p_supplier_id:     input.supplierId,
    p_order_date:      input.orderDate,
    p_expected_date:   input.expectedDate || null,
    p_notes:           input.notes || null,
    p_lines: input.lineItems.map((item) => ({
      ingredient_product_id: item.ingredientProductId,
      quantity_ordered:      item.quantity,
      unit:                  item.unitSnapshot,
      unit_price_snapshot:   item.unitPriceSnapshot,
    })),
    ...(historyNote ? { p_history_note: historyNote } : {}),
  });

  if (error) throw mapSupabaseError(error);
  return getOrderById(data as string);
}

export async function patchOrder(
  id: string,
  fields: {
    supplierId?: string;
    orderDate?: string;
    expectedDate?: string | null;
    notes?: string | null;
    status?: OrderStatus;
    emailMessageId?: string | null;
    sentAt?: string | null;
  },
): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase
    .from('purchase_orders')
    .update({
      supplier_id:      fields.supplierId,
      order_date:       fields.orderDate,
      expected_date:    fields.expectedDate,
      notes:            fields.notes,
      status:           fields.status,
      email_message_id: fields.emailMessageId,
      sent_at:          fields.sentAt,
    })
    .eq('id', id);

  if (error) throw mapSupabaseError(error);
}

export async function deleteOrderLineItems(orderId: string): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase
    .from('order_line_items')
    .delete()
    .eq('purchase_order_id', orderId);
  if (error) throw mapSupabaseError(error);
}

export async function insertOrderLineItems(
  orderId: string,
  items: LineItemInput[],
): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase
    .from('order_line_items')
    .insert(
      items.map((item) => ({
        purchase_order_id:     orderId,
        ingredient_product_id: item.ingredientProductId,
        quantity_ordered:      item.quantity,
        unit:                  item.unitSnapshot,
        unit_price_snapshot:   item.unitPriceSnapshot,
      })),
    );
  if (error) throw mapSupabaseError(error);
}

// ---------------------------------------------------------------------------
// Order Status History (append-only)
// Le SCRITTURE passano dalle RPC atomiche (create_purchase_order, mark_order_sent,
// set_order_status, complete_purchase_receipt): qui solo lettura.
// ---------------------------------------------------------------------------

/**
 * V1 — righe con residuo degli ordini aperti (inviati, confermati, parziali),
 * per l'etichetta «Atteso» del magazzino. Sola lettura, filtrata per org (RLS).
 * Il residuo (ordinato − ricevuto) e le regole di onestà stanno in
 * `lib/fact-state.ts#expectedStock`.
 */
export async function listOpenOrderLines(
  orgId: string,
  ingredientProductId?: string | string[],
  includeDrafts = false,
): Promise<SupplyLine[]> {
  // Ogni ingrediente appartiene a un solo gruppo. Così le sue righe mantengono
  // l’ordine per id anche con pagine e gruppi diversi.
  const scopes: (string | string[] | undefined)[] = Array.isArray(ingredientProductId)
    ? chunked([...new Set(ingredientProductId.map(id => id.toLowerCase()))])
    : [ingredientProductId];
  if (!scopes.length) return [];
  const supabase = await createClient();
  const read = async (scope: string | string[] | undefined) => {
    const { data, error } = await readAllPages((from, to) => {
      let q = supabase
        .from('order_line_items')
        .select(SUPPLY_COLUMNS)
        .eq('purchase_orders.organization_id', orgId)
        .in('purchase_orders.status', includeDrafts ? SUPPLY_STATUSES : ['sent', 'confirmed', 'partial']);
      if (Array.isArray(scope)) q = q.in('ingredient_product_id', scope);
      else if (scope) q = q.eq('ingredient_product_id', scope);
      return q.order('id').range(from, to);
    });
    if (error) throw mapSupabaseError(error);
    return data;
  };
  const groups: Awaited<ReturnType<typeof read>>[] = [];
  for (const batch of chunked(scopes, 4)) {
    groups.push(...await Promise.all(batch.map(read)));
  }

  return groups.flat().map(toSupplyLine);
}

export async function listStatusHistory(orderId: string): Promise<OrderStatusEvent[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('order_status_history')
    .select('*')
    .eq('purchase_order_id', orderId)
    .order('changed_at', { ascending: true });

  if (error) throw mapSupabaseError(error);

  return (data ?? []).map((r) => ({
    id:          r.id,
    orderId:     r.purchase_order_id,
    fromStatus:  r.from_status,
    toStatus:    r.to_status,
    notes:       r.notes,
    changedBy:   r.changed_by,
    createdAt:   r.changed_at,
  }));
}

// ---------------------------------------------------------------------------
// Mappers
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toOrder(row: any): PurchaseOrder {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const lineItems: OrderLineItem[] = (row.order_line_items ?? []).map((li: any) => {
    const lineTotal =
      li.unit_price_snapshot !== null
        ? li.quantity_ordered * li.unit_price_snapshot
        : null;
    return {
      id:                  li.id,
      orderId:             row.id,
      ingredientProductId: li.ingredient_product_id,
      ingredientName:      li.ingredient_products?.name ?? '',
      quantity:            li.quantity_ordered,
      quantityReceived:    li.quantity_received ?? 0,
      unitSnapshot:        li.unit,
      unitPriceSnapshot:   li.unit_price_snapshot,
      lineTotal,
    };
  });

  const totalAmount = lineItems.every((li) => li.lineTotal !== null)
    ? lineItems.reduce((sum, li) => sum + (li.lineTotal ?? 0), 0)
    : null;

  return {
    id:             row.id,
    organizationId: row.organization_id,
    supplierId:     row.supplier_id,
    supplierName:   row.suppliers?.name ?? '',
    supplierEmail:  row.suppliers?.email ?? '',
    status:         row.status,
    orderDate:      row.order_date,
    expectedDate:   row.expected_date,
    notes:          row.notes,
    emailMessageId: row.email_message_id,
    dispatchOutcome: row.dispatch_outcome ?? null,
    marketplaceOrderId: row.marketplace_order_id ?? null,
    sentAt:         row.sent_at,
    createdAt:      row.created_at,
    updatedAt:      row.updated_at,
    lineItems,
    totalAmount,
  };
}

/**
 * V5 — versione corrente del link portale del fornitore (032/063). Serve a
 * firmare il link al singolo ordine nell'email SENZA ruotarla (nessuna revoca).
 */
export async function getSupplierPortalVersion(orgId: string, supplierId: string): Promise<number | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('suppliers')
    .select('portal_token_version')
    .eq('organization_id', orgId)
    .eq('id', supplierId)
    .maybeSingle();
  if (error) throw mapSupabaseError(error);
  return data ? Number(data.portal_token_version ?? 1) : null;
}
