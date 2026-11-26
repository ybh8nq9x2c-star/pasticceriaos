// =============================================================================
// modules/ordering/repository.ts
// Query database per il contesto ordering.
// =============================================================================

import { createClient } from '@/lib/supabase/server';
import { mapSupabaseError, NotFoundError } from '@/lib/errors';
import type {
  PurchaseOrder,
  PurchaseOrderListItem,
  OrderLineItem,
  OrderStatusEvent,
  OrderStatus,
} from './types';
import type { CreateOrderInput, UpdateOrderInput, LineItemInput } from './schemas';
import type { OpenOrderLine } from '@/lib/fact-state';

// ---------------------------------------------------------------------------
// Purchase Orders
// ---------------------------------------------------------------------------

export async function listOrders(orgId: string): Promise<PurchaseOrderListItem[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('purchase_orders')
    .select('*, suppliers(name), order_line_items(id, quantity_ordered, unit_price_snapshot)')
    .eq('organization_id', orgId)
    .order('order_date', { ascending: false });

  if (error) throw mapSupabaseError(error);

  return (data ?? []).map((r) => {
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
  });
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
  ingredientProductId?: string,
): Promise<Array<OpenOrderLine & { ingredientProductId: string }>> {
  const supabase = await createClient();
  let q = supabase
    .from('order_line_items')
    .select(
      'ingredient_product_id, quantity_ordered, quantity_received, unit, purchase_order_id, purchase_orders!inner(organization_id, status, dispatch_outcome)',
    )
    .eq('purchase_orders.organization_id', orgId)
    .in('purchase_orders.status', ['sent', 'confirmed', 'partial']);
  if (ingredientProductId) q = q.eq('ingredient_product_id', ingredientProductId);
  const { data, error } = await q;

  if (error) throw mapSupabaseError(error);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (data ?? []).map((r: any) => {
    const po = Array.isArray(r.purchase_orders) ? r.purchase_orders[0] : r.purchase_orders;
    return {
      ingredientProductId: r.ingredient_product_id,
      orderId:          r.purchase_order_id,
      orderStatus:      po?.status ?? '',
      dispatchOutcome:  po?.dispatch_outcome ?? null,
      quantityOrdered:  Number(r.quantity_ordered),
      quantityReceived: r.quantity_received === null ? null : Number(r.quantity_received),
      unit:             r.unit,
    };
  });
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
