import { createClient } from '@/lib/supabase/server';
import { readAllPages, chunked } from '@/lib/supabase/paging';
import { mapSupabaseError, DatabaseError } from '@/lib/errors';
import type { Database } from '@/lib/database.generated';
import type { QuoteInput, DecisionInput, PaymentInput, PlanInput, PricesInput } from './quote-schemas';
import { toOrder } from './repository';

type Tables = Database['public']['Tables'];
export type QuoteRow = Tables['customer_quotes']['Row'];
type PaymentRow = Tables['customer_payments']['Row'];
const bucket = 'customer-quotes';

export async function quotes(org: string, id?: string) {
  const db = await createClient<Database>();
  const { data, error } = await readAllPages((start, end) => {
    let q = db.from('customer_quotes').select('*').eq('organization_id', org);
    if (id) q = q.eq('id', id);
    return q.order('number', { ascending: false }).range(start, end);
  });
  if (error) throw mapSupabaseError(error);
  return data;
}

export type AccountFilter = { date?: string; orderId?: string; scope?: 'all' | 'open' | 'closed' | 'due' | 'delivered' };

export async function accounts(org: string, filter: AccountFilter) {
  const db = await createClient<Database>();
  const { data, error } = await readAllPages((start, end) => {
    let q = db.from('customer_orders').select('*,customer_order_items(*,recipes(name))')
      .eq('organization_id', org);
    if (filter.scope === 'open') q = q.not('status', 'in', '(delivered,cancelled)');
    if (filter.scope === 'delivered') q = q.eq('status', 'delivered');
    if (filter.scope === 'closed') q = q.in('status', ['delivered', 'cancelled']);
    if (filter.scope === 'due') q = q.neq('status', 'cancelled').gt('total_amount', 0);
    if (filter.date) q = q.eq('pickup_date', filter.date);
    if (filter.orderId) q = q.eq('id', filter.orderId);
    return q.order('pickup_date').order('pickup_time', { nullsFirst: false }).order('id').range(start, end);
  });
  if (error) throw mapSupabaseError(error);
  const orders = data.map(toOrder);
  const payments: PaymentRow[] = [];
  const sources: QuoteRow[] = [];
  const sales: Array<{ order_id: string; sale_id: string; sales: { status: string } }> = [];
  for (const ids of chunked(orders.map(o => o.id))) {
    const [p, q, s] = await Promise.all([
      readAllPages((from, to) => db.from('customer_payments').select('*').eq('organization_id', org)
        .in('order_id', ids).order('created_at').order('id').range(from, to)),
      db.from('customer_quotes').select('*').eq('organization_id', org).in('order_id', ids),
      readAllPages((from, to) => db.from('customer_order_sales').select('order_id,sale_id,sales!inner(status)')
        .eq('organization_id', org).in('order_id', ids).order('created_at').order('sale_id').range(from, to)),
    ]);
    if (p.error) throw mapSupabaseError(p.error);
    if (q.error) throw mapSupabaseError(q.error);
    if (s.error) throw mapSupabaseError(s.error);
    payments.push(...p.data);
    sources.push(...q.data);
    sales.push(...s.data);
  }
  return { orders, payments, sources, sales };
}

export async function save(input: QuoteInput, photoPath: string | null) {
  const db = await createClient<Database>();
  const { data, error } = await db.rpc('save_customer_quote', {
    // Il generatore non distingue i parametri nullable delle RPC. La creazione richiede due NULL espliciti.
    p_id: (input.id ?? null) as string, p_revision: (input.revision ?? null) as number, p_request_key: input.requestKey,
    p_input: {
      customer_name: input.customerName, customer_phone: input.customerPhone, customer_email: input.customerEmail,
      pickup_date: input.pickupDate, pickup_time: input.pickupTime, notes: input.notes,
      items: input.items.map(i => ({
        recipe_id: i.recipeId, description: i.description, quantity: i.quantity, unit_price: i.unitPrice, notes: i.notes,
      })),
      deposit_requested: input.depositRequested, photo_path: photoPath,
    },
  });
  if (error) throw mapSupabaseError(error);
  return data;
}

export async function decide(input: DecisionInput) {
  const db = await createClient<Database>();
  const { data, error } = await db.rpc('decide_customer_quote', {
    p_id: input.id, p_revision: input.revision, p_accept: input.accept, p_request_key: input.requestKey,
  });
  if (error) throw mapSupabaseError(error);
  return data;
}

export async function completePrices(input: PricesInput) {
  const db = await createClient<Database>();
  const { data, error } = await db.rpc('complete_customer_prices', {
    p_order_id: input.orderId, p_request_key: input.requestKey,
    p_items: input.items.map(({ id, quantity, description, unitPrice }) => ({
      id, quantity, description, unit_price: unitPrice,
    })),
  });
  if (error) throw mapSupabaseError(error);
  return data;
}

export async function pay(input: PaymentInput) {
  const db = await createClient<Database>();
  const { data, error } = await db.rpc('record_customer_payment', {
    p_order_id: input.orderId, p_amount: input.amount, p_expected_paid: input.expectedPaid,
    p_kind: input.kind, p_request_key: input.requestKey,
  });
  if (error) throw mapSupabaseError(error);
  return data;
}

export async function plan(input: PlanInput) {
  const db = await createClient<Database>();
  const { data, error } = await db.rpc('plan_customer_order', {
    p_order_id: input.orderId, p_request_key: input.requestKey,
  });
  if (error) throw mapSupabaseError(error);
  return data;
}

export async function uploadPhoto(path: string, bytes: Uint8Array<ArrayBuffer>, contentType: string) {
  const db = await createClient<Database>();
  const { error } = await db.storage.from(bucket).upload(path, bytes, { contentType, upsert: false });
  if (error && ('statusCode' in error && String(error.statusCode) === '409' || error.message === 'The resource already exists')) {
    const result = await db.storage.from(bucket).download(path);
    if (result.data && Buffer.from(await result.data.arrayBuffer()).equals(bytes)) return;
  }
  if (error) throw new DatabaseError('Non ho potuto caricare la foto del preventivo. Riprova.');
}

export async function photoUrl(path: string) {
  const db = await createClient<Database>();
  const { data, error } = await db.storage.from(bucket).createSignedUrl(path, 300);
  if (error) throw new DatabaseError('La foto del preventivo non è disponibile.');
  return data.signedUrl;
}
