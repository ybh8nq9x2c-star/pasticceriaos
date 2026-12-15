import 'server-only';

import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { chunked, readAllPages } from '@/lib/supabase/paging';
import { BusinessRuleError, mapSupabaseError, NotFoundError } from '@/lib/errors';
import { formatQuantityFull } from '@/lib/units';
import type { Database } from '@/lib/database.generated';
import type { UnitOfMeasure } from '@/lib/database.types';
import type { OrderStatus } from '@/modules/ordering/types';
import { requireCustomerSession } from '@/modules/identity/workspace';
import { fitsResidual, suggestProduct, type ProductMatch } from './receipt-matching';
import type { MarketplaceOrderStatus } from './types';

export interface SharedReceiptLine {
  id: string;
  name: string;
  sku: string | null;
  unit: UnitOfMeasure;
  quantity: number;
  received: number;
  productId: string | null;
  match: ProductMatch;
}

export interface SharedReceiptOrder {
  id: string;
  supplierId: string | null;
  supplierName: string;
  createdAt: string;
  status: MarketplaceOrderStatus;
  purchaseOrderId: string | null;
  purchaseStatus: OrderStatus | null;
  lines: SharedReceiptLine[];
  priorReceipts: { id: string; number: string | null; date: string; documentType?: string | null; items: string; canLink: boolean; version: string }[];
}

const uuid = z.string().uuid();
const assignments = z.record(uuid, uuid);
type Db = Awaited<ReturnType<typeof createClient<Database>>>;
type Page<T> = PromiseLike<{ data: T[] | null; error: { message: string; code?: string } | null }>;

async function pages<T>(read: (from: number, to: number) => Page<T>) {
  const { data, error } = await readAllPages(read);
  if (error) throw mapSupabaseError(error);
  return data;
}

async function batches<T>(ids: string[], read: (ids: string[], from: number, to: number) => Page<T>) {
  return (await Promise.all(chunked([...new Set(ids)]).map(group => pages((a, b) => read(group, a, b))))).flat();
}

// L'elenco mostra anche gli ordini privi di ordine di acquisto locale. La sola
// consultazione non prepara una bozza e non registra alcuna quantità.
async function orders(db: Db, org: string, id?: string): Promise<SharedReceiptOrder[]> {
  const all = await pages((a,b) => {
    let q = db.from('marketplace_orders').select('id, supplier_org_id, created_at, status')
      .eq('customer_org_id', org);
    q = id ? q.eq('id', id) : q.in('status', ['submitted','accepted','in_preparation','shipped','delivered']);
    return q.order('created_at', { ascending: false }).order('id').range(a,b);
  });
  if (!all.length) return [];
  const mirrors = await batches(all.map(m => m.id), (ids,a,b) => db.from('purchase_orders')
    .select('id, marketplace_order_id, supplier_id, status').eq('organization_id', org)
    .in('marketplace_order_id', ids).order('id').range(a,b));
  const local = new Map(mirrors.map(m => [m.marketplace_order_id, m]));
  const relevant = all.filter(m => id || !['received','cancelled'].includes(local.get(m.id)?.status ?? ''));
  if (!relevant.length) return [];
  const suppliers = await batches(relevant.map(m => m.supplier_org_id), (ids,a,b) => db.from('suppliers')
    .select('id, name, supplier_org_id').eq('organization_id',org).in('supplier_org_id',ids).order('id').range(a,b));
  const supplierIds = suppliers.map(s => s.id);
  const [lines, rows, ingredients, catalog, codes] = await Promise.all([
    batches(relevant.map(m => m.id), (ids,a,b) => db.from('marketplace_order_lines')
      .select('id,order_id,catalog_item_id,name_snapshot,sku_snapshot,quantity,unit')
      .in('order_id', ids).order('sort_order').order('id').range(a,b)),
    batches(relevant.flatMap(m => local.get(m.id)?.id ?? []), (ids,a,b) => db.from('order_line_items')
      .select('id, purchase_order_id, marketplace_order_line_id, ingredient_product_id, quantity_received, quantity_ordered, unit')
      .in('purchase_order_id', ids).order('id').range(a,b)),
    pages((a,b) => db.from('ingredient_products').select('id,name,sku,unit,supplier_id').eq('organization_id',org)
      .eq('is_active',true).order('id').range(a,b)),
    batches(supplierIds, (ids,a,b) => db.from('shared_item_links').select('supplier_id,catalog_item_id,ingredient_product_id')
      .eq('organization_id',org).in('supplier_id',ids).order('supplier_id').order('catalog_item_id').range(a,b)),
    batches(supplierIds, (ids,a,b) => db.from('supplier_item_links').select('supplier_id,item_key,ingredient_product_id')
      .eq('organization_id',org).in('supplier_id',ids).order('id').range(a,b)),
  ]);
  const byLine = new Map(rows.map(r => [r.marketplace_order_line_id,r]));
  const verified = new Map(catalog.map(v => [v.supplier_id + ':' + v.catalog_item_id,v.ingredient_product_id]));
  const byCode = new Map(codes.map(v => [v.supplier_id + ':' + v.item_key,v.ingredient_product_id]));
  return relevant.map(m => {
    const po = local.get(m.id);
    const supplier = suppliers.find(s => s.supplier_org_id === m.supplier_org_id);
    const supplierId = po?.supplier_id ?? supplier?.id ?? null;
    return {
      id: m.id, supplierId, supplierName: supplier?.name ?? 'Fornitore da verificare',
      status: m.status, createdAt: m.created_at,
      purchaseOrderId: po?.id ?? null, purchaseStatus: po?.status ?? null, priorReceipts: [],
      lines: lines.filter(l => l.order_id === m.id).map(l => {
        const row = byLine.get(l.id);
        const code = l.sku_snapshot?.toLowerCase().replace(/\s+/gu, '');
        const product = row ? { productId: row.ingredient_product_id, match: 'verified' as const }
          : suggestProduct(l, supplierId, ingredients, verified.get(supplierId + ':' + l.catalog_item_id),
            code ? byCode.get(supplierId + ':code:' + code) : undefined);
        return {
          id: l.id, name: l.name_snapshot, sku: l.sku_snapshot, unit: l.unit,
          quantity: Number(l.quantity), ...product,
          // Gli specchi storici erano creati solo al ricevimento integrale.
          received: row ? Number(row.quantity_received ?? 0) : po?.status === 'received' ? Number(l.quantity) : 0,
        };
      }),
    };
  });
}

export async function listSharedReceiptOrders() {
  const { orgId } = await requireCustomerSession();
  return orders(await createClient<Database>(), orgId);
}

const priorItems = z.array(z.object({
  product_id: uuid.nullable(), qty_posted: z.number(), unit: z.string().nullable(), name: z.string(), finished: z.boolean(), document_type: z.string().nullable(),
}));

export async function sharedReceiptOrder(id: string, links: Record<string,string> = {}): Promise<SharedReceiptOrder> {
  const { orgId } = await requireCustomerSession();
  const db = await createClient<Database>();
  const [order] = await orders(db, orgId, uuid.parse(id));
  if (!order) throw new NotFoundError('Ordine condiviso');
  if (order.status === 'cancelled' || order.purchaseStatus === 'received' || !order.supplierId) return order;
  const picked = assignments.parse(links);
  const lines = order.lines.map(l => ({ ...l, productId: order.purchaseOrderId ? l.productId : (picked[l.id] ?? l.productId) }));
  const prior = await pages((a,b) => db.rpc('shared_receipt_candidates', {p_order_id:id})
    .order('receipt_day', { ascending: false }).order('receipt_id').range(a,b));
  order.priorReceipts = prior.map(r => {
    const items = priorItems.parse(r.posted_items);
    const posted = items.map(i => ({ ...i, unit: i.unit as UnitOfMeasure | null }));
    return {
      id: r.receipt_id, number: r.doc_number || null, date: r.receipt_day, version: r.receipt_version, documentType: items[0]?.document_type,
      items: items.map(p => p.name + ' ' + formatQuantityFull(p.qty_posted) + ' ' + (p.unit ?? '')).join(' · '),
      canLink: items.every(i => i.finished) && fitsResidual(lines, posted),
    };
  });
  return order;
}

export async function prepareSharedReceipt(id: string, links: Record<string,string>, options: {
  distinctReceiptIds?: string[]; linkReceiptId?: string; versions?: Record<string, string>;
} = {}): Promise<string> {
  const picked = assignments.parse(links);
  const current = await sharedReceiptOrder(id, picked);
  if (!current.supplierId || ['draft','cancelled'].includes(current.status) || current.purchaseStatus === 'cancelled') {
    throw new BusinessRuleError('Verifica il fornitore e lo stato dell’ordine condiviso.');
  }
  if (current.purchaseStatus === 'received' && current.purchaseOrderId && !options.linkReceiptId) return current.purchaseOrderId;
  if (!current.purchaseOrderId && (Object.keys(picked).length !== current.lines.length || current.lines.some(l => !picked[l.id]))) {
    throw new BusinessRuleError('Scegli un ingrediente per ogni riga prima di preparare il ricevimento.');
  }
  const link = options.linkReceiptId && uuid.parse(options.linkReceiptId);
  const prior = current.priorReceipts;
  const reviewed = new Set(z.array(uuid).parse(options.distinctReceiptIds ?? []));
  if (link && current.purchaseOrderId && !prior.some(r => r.id === link)) {
    const db = await createClient<Database>();
    const existing = await db.from('purchase_receipts').select('id').eq('id',link)
      .eq('purchase_order_id',current.purchaseOrderId).eq('status','completed').maybeSingle();
    if (existing.error) throw mapSupabaseError(existing.error);
    if (existing.data) return current.purchaseOrderId;
  }
  if (link && (reviewed.size > 0 || !prior.some(r => r.id === link && r.canLink))) {
    throw new BusinessRuleError('Verifica i prodotti e le quantità del carico da collegare. Non può superare il residuo.');
  }
  if (!link && (reviewed.size !== prior.length || prior.some(r => !reviewed.has(r.id)))) {
    throw new BusinessRuleError('Ci sono carichi da verificare. Controlla se appartengono a questo ordine.');
  }
  const checked = prior.filter(r => !link || r.id === link);
  if (checked.some(r => options.versions?.[r.id] !== r.version)) {
    throw new BusinessRuleError('Il carico è cambiato. Controlla il riepilogo aggiornato prima di continuare.');
  }
  const db = await createClient<Database>();
  const { data, error } = await db.rpc('review_shared_arrival', {
    p_order_id: id, p_links: current.purchaseOrderId && !Object.keys(picked).length
      ? Object.fromEntries(current.lines.map(l => [l.id, l.productId]))
      : picked,
    p_receipt_id: link || undefined,
    p_review: Object.fromEntries(checked.map(r => [r.id, r.version])),
  });
  if (error) throw mapSupabaseError(error);
  if (!data) throw new BusinessRuleError('Non ho potuto verificare il ricevimento. Riapri l’ordine.');
  return data;
}
