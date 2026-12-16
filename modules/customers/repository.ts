// =============================================================================
// modules/customers/repository.ts
// =============================================================================

import { createClient } from '@/lib/supabase/server';
import { readAllPages } from '@/lib/supabase/paging';
import { mapSupabaseError, NotFoundError } from '@/lib/errors';
import type { CustomerOrderStatus } from '@/lib/database.types';
import type { CustomerOrder, CustomerOrderListItem } from './types';
import type { CreateCustomerOrderInput, ReschedulePickupInput } from './schemas';

const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/**
 * Prenotazione: testata + righe in UNA transazione (RPC create_customer_order,
 * 063). Prima erano due insert separati: un errore sulle righe lasciava una
 * prenotazione senza prodotti. Il totale lo calcola la RPC (solo se tutte le
 * righe hanno prezzo, come prima).
 */
export async function insertOrder(
  _orgId: string,
  _userId: string,
  input: CreateCustomerOrderInput,
): Promise<{ id: string; replayed: boolean }> {
  const supabase = await createClient();
  // V5 / ADR 008 (067): con la chiave la RPC restituisce {id, replayed}.
  const keyed = !!input.requestKey;
  const { data, error } = await supabase.rpc('create_customer_order' as never, {
    p_customer_name:  input.customerName,
    p_customer_phone: input.customerPhone || null,
    p_customer_email: input.customerEmail || null,
    p_pickup_date:    input.pickupDate,
    p_pickup_time:    input.pickupTime || null,
    p_notes:          input.notes || null,
    p_deposit_paid:   input.depositPaid,
    p_items: input.items.map((i) => ({
      recipe_id:   i.recipeId || null,
      description: i.description,
      quantity:    i.quantity,
      unit_price:  i.unitPrice,
      notes:       i.notes || null,
    })),
    ...(keyed ? { p_request_key: input.requestKey } : {}),
  } as never);
  if (error) throw mapSupabaseError(error);
  if (keyed) {
    const res = data as unknown as { id: string; replayed: boolean };
    return { id: res.id, replayed: !!res.replayed };
  }
  return { id: data as unknown as string, replayed: false };
}

export async function listOrders(orgId: string, includeClosed = false): Promise<CustomerOrderListItem[]> {
  const supabase = await createClient();
  let query = supabase
    .from('customer_orders')
    .select('id, customer_name, pickup_date, pickup_time, status, total_amount')
    .eq('organization_id', orgId)
    .order('pickup_date')
    .order('pickup_time', { nullsFirst: false });

  if (!includeClosed) query = query.not('status', 'in', '(delivered,cancelled)');

  const { data: orders, error } = await query;
  if (error) throw mapSupabaseError(error);
  if (!orders || orders.length === 0) return [];

  // Item con query separata (relazione non dichiarata nei tipi: niente embed
  // forzato) e aggregazione in memoria per ordine.
  const orderIds = orders.map((o) => o.id);
  const { data: items, error: itemsErr } = await supabase
    .from('customer_order_items')
    .select('customer_order_id, quantity')
    .in('customer_order_id', orderIds);
  if (itemsErr) throw mapSupabaseError(itemsErr);

  const agg = new Map<string, { count: number; pieces: number }>();
  for (const item of items ?? []) {
    const a = agg.get(item.customer_order_id) ?? { count: 0, pieces: 0 };
    a.count += 1;
    a.pieces += item.quantity;
    agg.set(item.customer_order_id, a);
  }

  return orders.map((o) => {
    const a = agg.get(o.id) ?? { count: 0, pieces: 0 };
    return {
      id:           o.id,
      customerName: o.customer_name,
      pickupDate:   o.pickup_date,
      pickupTime:   o.pickup_time,
      status:       o.status,
      totalAmount:  numOrNull(o.total_amount),
      itemsCount:   a.count,
      piecesCount:  a.pieces,
    };
  });
}

/** Una descrizione scritta a mano può riferirsi a più clienti. La scelta resta all'operatore. */
export async function openOrdersByItem(orgId: string, description: string): Promise<CustomerOrder[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.from('customer_orders')
    .select('*, customer_order_items!inner(*, recipes(name))')
    .eq('organization_id', orgId)
    .not('status', 'in', '(delivered,cancelled)')
    .ilike('customer_order_items.description', description.replace(/[\\%_]/gu, '\\$&'))
    .order('pickup_date').order('id').limit(4);
  if (error) throw mapSupabaseError(error);
  return (data ?? []).map(toOrder);
}

export async function listOrdersForDate(orgId: string, pickupDate: string): Promise<CustomerOrder[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('customer_orders')
    .select('*, customer_order_items(*, recipes(name))')
    .eq('organization_id', orgId)
    .eq('pickup_date', pickupDate)
    .not('status', 'in', '(delivered,cancelled)')
    .order('pickup_time', { nullsFirst: false });
  if (error) throw mapSupabaseError(error);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (data ?? []).map((o: any) => toOrder(o));
}

/**
 * V3 «Quante torte per sabato?»: TUTTE le prenotazioni del giorno, comprese
 * ritirate e annullate (la scheda le mostra separate, non le nasconde).
 */
export async function listOrdersForDateAllStatuses(orgId: string, pickupDate: string): Promise<CustomerOrder[]> {
  const supabase = await createClient();
  // Lo stesso insieme del Banco, anche oltre la prima pagina e con più ritiri alla stessa ora.
  const { data, error } = await readAllPages((start, end) => supabase
    .from('customer_orders')
    .select('*, customer_order_items(*, recipes(name))')
    .eq('organization_id', orgId)
    .eq('pickup_date', pickupDate)
    .order('pickup_time', { nullsFirst: false })
    .order('id')
    .range(start, end));
  if (error) throw mapSupabaseError(error);
  return data.map(toOrder);
}

export async function getOrderById(id: string): Promise<CustomerOrder> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('customer_orders')
    .select('*, customer_order_items(*, recipes(name))')
    .eq('id', id)
    .single();
  if (error) throw mapSupabaseError(error);
  if (!data) throw new NotFoundError('Ordine cliente');
  return toOrder(data);
}

// Confronto e modifica nella stessa istruzione. Un altro operatore potrebbe aver
// già spostato o consegnato il ritiro dopo la rilettura della proposta.
export async function patchPickupTime(orgId: string, input: ReschedulePickupInput): Promise<boolean> {
  const supabase = await createClient();
  const patch = supabase.from('customer_orders').update({ pickup_time: input.time })
    .eq('organization_id', orgId).eq('id', input.orderId).eq('customer_name', input.customerName)
    .eq('pickup_date', input.date).eq('status', input.status);
  const { data, error } = await (input.previousTime === null
    ? patch.is('pickup_time', null)
    : patch.eq('pickup_time', input.previousTime)).select('id');
  if (error) throw mapSupabaseError(error);
  return data?.length === 1;
}

export async function patchStatus(id: string, status: CustomerOrderStatus, previous: CustomerOrderStatus): Promise<void> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('customer_orders')
    .update({ status })
    .eq('id', id).eq('status', previous).select('id');
  if (error) throw mapSupabaseError(error);
  if (!data?.length) throw mapSupabaseError({ code: 'P0290', message: 'La prenotazione è cambiata. Controlla lo stato prima di proseguire.' });
}

/**
 * Collega UNA voce scritta a mano a una ricetta della stessa organizzazione. Solo una voce ancora senza ricetta:
 * quantità, descrizione, cliente e orario non cambiano. La ricetta si verifica qui (la policy della voce
 * controlla l'ordine, non la ricetta); la voce è dell'organizzazione per la RLS e per il filtro esplicito.
 * Restituisce false se la voce non c'è più o è già collegata.
 */
/**
 * Collega UNA voce senza ricetta alla ricetta indicata (stessa organizzazione per entrambe).
 * 'set' = collegata ora; 'same' = lo era già a questa ricetta (un secondo tentativo non cambia nulla);
 * 'other' = è collegata a un'altra ricetta e resta com'è.
 */
export async function setItemRecipe(orgId: string, itemId: string, recipeId: string): Promise<'set' | 'same' | 'other'> {
  const supabase = await createClient();
  const { data: recipe, error: recipeErr } = await supabase
    .from('recipes').select('id').eq('id', recipeId).eq('organization_id', orgId).maybeSingle();
  if (recipeErr) throw mapSupabaseError(recipeErr);
  if (!recipe) throw new NotFoundError('Ricetta');
  const current = async (): Promise<string | null> => {
    const { data: item, error } = await supabase
      .from('customer_order_items').select('id, recipe_id, customer_orders!inner(organization_id)')
      .eq('id', itemId).eq('customer_orders.organization_id', orgId).maybeSingle();
    if (error) throw mapSupabaseError(error);
    if (!item) throw new NotFoundError('Voce della prenotazione');
    return item.recipe_id;
  };
  const before = await current();
  if (before !== null) return before === recipeId ? 'same' : 'other';
  const { data, error } = await supabase
    .from('customer_order_items').update({ recipe_id: recipeId }).eq('id', itemId).is('recipe_id', null).select('id');
  if (error) throw mapSupabaseError(error);
  if ((data ?? []).length === 1) return 'set';
  // Nessuna riga cambiata: qualcun altro l'ha collegata nel frattempo.
  return (await current()) === recipeId ? 'same' : 'other';
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function toOrder(row: any): CustomerOrder {
  return {
    id:            row.id,
    customerName:  row.customer_name,
    customerPhone: row.customer_phone,
    customerEmail: row.customer_email,
    pickupDate:    row.pickup_date,
    pickupTime:    row.pickup_time,
    notes:         row.notes,
    status:        row.status,
    totalAmount:   numOrNull(row.total_amount),
    depositPaid:   numOrNull(row.deposit_paid),
    createdAt:     row.created_at,
    createdBy:     row.created_by ?? null,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    items: (row.customer_order_items ?? []).sort((a: any, b: any) => a.sort_order - b.sort_order || a.id.localeCompare(b.id)).map((i: any) => ({
      id:          i.id,
      recipeId:    i.recipe_id,
      recipeName:  i.recipes?.name ?? null,
      description: i.description,
      quantity:    i.quantity,
      unitPrice:   numOrNull(i.unit_price),
      notes:       i.notes,
    })),
  };
}
