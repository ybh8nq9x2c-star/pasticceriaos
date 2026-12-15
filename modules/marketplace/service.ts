// =============================================================================
// modules/marketplace/service.ts
// Marketplace domain logic. Every function authorizes server-side via the
// workspace guards, validates with Zod, and relies on RLS as the DB boundary.
// =============================================================================

import 'server-only';
import { AppError, AuthError, BusinessRuleError, NotFoundError } from '@/lib/errors';
import { samePrice } from '@/lib/price-input';
import { chunked, readAllPages } from '@/lib/supabase/paging';
import { checkRepeatError } from '@/modules/goods-receipts/receipt-errors';
import { CatalogPriceConflictError, OrderPricesChangedError, OrderStatusMovedError } from './errors';
import { formatUnitPrice } from '@/lib/price-format';
import { requireCustomerSession, requireSupplierSession, getAccountType } from '@/modules/identity/workspace';
import { requireSession } from '@/modules/identity/service';
import {
  createMarketplaceClient,
  receiveDistinctMarketplaceOrder,
  generateConnectionKey as genKey,
  hashConnectionKey,
} from './db';
import {
  generateKeySchema, connectSupplierSchema, revokeKeySchema, revokeConnectionSchema,
  catalogItemSchema, createOrderSchema, changeStatusSchema, updateCatalogPriceSchema,
} from './schemas';
import { canTransition, ORDER_ACTION_LABELS, ORDER_STATUS_LABELS } from './types';
import type {
  ConnectionKeyView, ConnectedSupplier, ConnectedCustomer, CatalogItem,
  MarketplaceOrderSummary, MarketplaceOrderDetail, MarketplaceOrderStatus, AccountType,
} from './types';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/database.types';

type Db = SupabaseClient<Database>;

// ── audit helper ─────────────────────────────────────────────────────────────
async function audit(
  db: Db, orgId: string, actorUserId: string | null, action: string, entityType: string,
  entityId: string | null, metadata: Record<string, unknown> = {},
): Promise<void> {
  await db.from('audit_logs').insert({
    org_id: orgId, actor_user_id: actorUserId, action, entity_type: entityType,
    entity_id: entityId, metadata,
  } as never);
}

function mapPgError(code: string | undefined, fallback: string): never {
  const map: Record<string, string> = {
    P0300: 'Solo un account cliente può collegare un fornitore.',
    P0301: 'Organizzazione non trovata.',
    P0302: 'Chiave fornitore non valida o revocata.',
    P0303: 'Non puoi collegarti alla tua stessa organizzazione.',
    P0304: 'Connessione fornitore non valida o revocata.',
    P0305: 'Uno dei prodotti non appartiene al fornitore collegato o non è disponibile.',
    P0306: 'Aggiungi almeno un prodotto all\'ordine.',
    P0050: 'Il tuo ruolo permette solo di consultare: chiedi al titolare.',
    P0200: 'Transizione ordine non consentita.',
    P0201: 'Non sei autorizzato a eseguire questa transizione.',
    P0202: 'Non sei il cliente di questo ordine.',
    P0203: 'Non sei il fornitore di questo ordine.',
    P0212: 'Unità della riga non compatibile con il prodotto a magazzino: correggi l\'unità del prodotto o della riga prima di registrare il carico.',
    // 058 — guard di colonna (SECURITY_REPORT F-02/F-03)
    P0204: 'Cliente, fornitore e connessione di un ordine non sono modificabili.',
    P0310: 'Le parti di un collegamento non sono modificabili.',
    P0311: 'Per ricollegarti serve una nuova chiave del fornitore.',
    P0312: 'Questo collegamento è già stato revocato.',
  };
  throw new BusinessRuleError(code && map[code] ? map[code] : fallback);
}

// =============================================================================
// SUPPLIER · connection keys
// =============================================================================

export async function generateSupplierKey(raw: unknown): Promise<{ plaintext: string; prefix: string }> {
  const { orgId, userId } = await requireSupplierSession();
  const input = generateKeySchema.parse(raw);
  const db = await createMarketplaceClient();

  const key = genKey();
  const { data, error } = await db
    .from('supplier_connection_keys')
    .insert({
      supplier_org_id: orgId,
      label: input.label || null,
      key_prefix: key.prefix,
      key_hash: key.hash,
      created_by: null,
    } as never)
    .select('id')
    .single();
  if (error) throw new AppError(error.message);

  await audit(db, orgId, userId, 'connection_key.created', 'connection_key', (data as { id: string }).id, { prefix: key.prefix });
  // plaintext is returned ONCE; never persisted.
  return { plaintext: key.plaintext, prefix: key.prefix };
}

export async function listSupplierKeys(): Promise<ConnectionKeyView[]> {
  await requireSupplierSession();
  const db = await createMarketplaceClient();
  const { data, error } = await db
    .from('supplier_connection_keys')
    .select('id, label, key_prefix, is_active, created_at, revoked_at')
    .order('created_at', { ascending: false });
  if (error) throw new AppError(error.message);
  return (data ?? []).map((k) => ({
    id: k.id, label: k.label, keyPrefix: k.key_prefix,
    isActive: k.is_active, createdAt: k.created_at, revokedAt: k.revoked_at,
  }));
}

export async function revokeSupplierKey(raw: unknown): Promise<void> {
  const { orgId, userId } = await requireSupplierSession();
  const { keyId } = revokeKeySchema.parse(raw);
  const db = await createMarketplaceClient();
  const { error } = await db
    .from('supplier_connection_keys')
    .update({ is_active: false, revoked_at: new Date().toISOString() } as never)
    .eq('id', keyId);
  if (error) throw new AppError(error.message);
  await audit(db, orgId, userId, 'connection_key.revoked', 'connection_key', keyId);
}

// =============================================================================
// CUSTOMER · connect supplier by key
// =============================================================================

export async function connectSupplier(raw: unknown): Promise<string> {
  await requireCustomerSession();
  const { key } = connectSupplierSchema.parse(raw);
  const db = await createMarketplaceClient();

  const { data, error } = await db.rpc('connect_supplier_by_key_hash', {
    p_key_hash: hashConnectionKey(key),
  });
  if (error) mapPgError(error.code, error.message);
  return data as string;
}

export async function listConnectedSuppliers(): Promise<ConnectedSupplier[]> {
  await requireCustomerSession();
  const db = await createMarketplaceClient();
  const { data, error } = await db
    .from('supplier_customer_connections')
    .select('id, supplier_org_id, status, created_at, supplier:organizations!supplier_customer_connections_supplier_org_id_fkey(name)')
    .eq('status', 'active')
    .order('created_at', { ascending: false })
    .returns<{ id: string; supplier_org_id: string; status: 'active' | 'revoked'; created_at: string; supplier: { name: string } | null }[]>();
  if (error) throw new AppError(error.message);
  return (data ?? []).map((c) => ({
    connectionId: c.id, supplierOrgId: c.supplier_org_id,
    supplierName: c.supplier?.name ?? '—', status: c.status, connectedAt: c.created_at,
  }));
}

export async function listConnectedCustomers(): Promise<ConnectedCustomer[]> {
  await requireSupplierSession();
  const db = await createMarketplaceClient();
  const { data, error } = await db
    .from('supplier_customer_connections')
    .select('id, customer_org_id, status, created_at, customer:organizations!supplier_customer_connections_customer_org_id_fkey(name)')
    .eq('status', 'active')
    .order('created_at', { ascending: false })
    .returns<{ id: string; customer_org_id: string; status: 'active' | 'revoked'; created_at: string; customer: { name: string } | null }[]>();
  if (error) throw new AppError(error.message);
  return (data ?? []).map((c) => ({
    connectionId: c.id, customerOrgId: c.customer_org_id,
    customerName: c.customer?.name ?? '—', status: c.status, connectedAt: c.created_at,
  }));
}

export async function revokeConnection(raw: unknown): Promise<void> {
  const session = await requireSession();        // any authed org member
  const { connectionId } = revokeConnectionSchema.parse(raw);
  const db = await createMarketplaceClient();
  // RLS already restricts UPDATE to a party of the connection.
  const { error } = await db
    .from('supplier_customer_connections')
    .update({ status: 'revoked', revoked_at: new Date().toISOString() } as never)
    .eq('id', connectionId);
  if (error) throw new AppError(error.message);
  await audit(db, session.organizationId, session.userId, 'connection.revoked', 'connection', connectionId);
}

// =============================================================================
// SUPPLIER · catalog  /  CUSTOMER · read connected catalog
// =============================================================================

export async function listOwnCatalog(): Promise<CatalogItem[]> {
  const { orgId } = await requireSupplierSession();
  const db = await createMarketplaceClient();
  const { data, error } = await db
    .from('supplier_catalog_items')
    .select('id, supplier_org_id, name, sku, unit, unit_price, is_active')
    .eq('supplier_org_id', orgId)
    .order('name');
  if (error) throw new AppError(error.message);
  return (data ?? []).map(toCatalogItem);
}

export async function upsertCatalogItem(raw: unknown, id?: string): Promise<void> {
  const { orgId } = await requireSupplierSession();
  const input = catalogItemSchema.parse(raw);
  const db = await createMarketplaceClient();
  const payload = {
    supplier_org_id: orgId, name: input.name, sku: input.sku || null,
    unit: input.unit, unit_price: input.unitPrice,
  };
  if (id) {
    const { error } = await db.from('supplier_catalog_items').update(payload as never).eq('id', id);
    if (error) throw new AppError(error.message);
  } else {
    const { error } = await db.from('supplier_catalog_items').insert(payload as never);
    if (error) throw new AppError(error.message);
  }
}

export interface CatalogPriceUpdate {
  /** Il prezzo in vigore dopo il salvataggio (null = non indicato). */
  unitPrice: number | null;
  unit: CatalogItem['unit'];
  name: string;
  /** true = era già quel prezzo (doppio salvataggio, rete che ha ripetuto la richiesta). */
  unchanged: boolean;
}

function describeCatalogPrice(price: number | null, unit: CatalogItem['unit']): string {
  return price === null ? 'non indicato' : formatUnitPrice(Number(price), unit);
}

/**
 * Cambia SOLO il prezzo di un articolo del proprio catalogo.
 * Scrittura condizionata: passa solo se il prezzo è ancora quello che il fornitore vedeva
 * (`seenPrice`). Così due salvataggi uguali danno lo stesso esito e la modifica di un
 * collega non viene sovrascritta in silenzio. Filtro sull'org del fornitore oltre alla RLS:
 * l'articolo di un altro fornitore non esiste per chi scrive (nessuna riga → «non trovato»).
 * Gli ordini già inviati non cambiano: hanno lo snapshot sulle righe (064).
 */
export async function updateCatalogItemPrice(raw: unknown): Promise<CatalogPriceUpdate> {
  const { orgId, userId, role } = await requireSupplierSession();
  if (role === 'viewer') throw new AuthError('Non hai i permessi per cambiare i prezzi del catalogo.');
  const input = updateCatalogPriceSchema.parse(raw);
  const db = await createMarketplaceClient();

  let write = db
    .from('supplier_catalog_items')
    .update({ unit_price: input.unitPrice } as never)
    .eq('id', input.id)
    .eq('supplier_org_id', orgId);
  write = input.seenPrice === null ? write.is('unit_price', null) : write.eq('unit_price', input.seenPrice);
  const { data: written, error } = await write.select('id, name, unit, unit_price');
  if (error) throw new AppError(error.message);

  const row = (written ?? [])[0] as { name: string; unit: CatalogItem['unit']; unit_price: number | null } | undefined;
  if (row) {
    if (!samePrice(input.seenPrice, input.unitPrice)) {
      await audit(db, orgId, userId, 'catalog_item.price_changed', 'supplier_catalog_item', input.id, {
        from: input.seenPrice, to: input.unitPrice,
      });
    }
    return { unitPrice: row.unit_price === null ? null : Number(row.unit_price), unit: row.unit, name: row.name, unchanged: samePrice(input.seenPrice, input.unitPrice) };
  }

  // Nessuna riga scritta: articolo non suo (o inesistente), oppure prezzo cambiato nel frattempo.
  const { data: current, error: readErr } = await db
    .from('supplier_catalog_items')
    .select('name, unit, unit_price')
    .eq('id', input.id)
    .eq('supplier_org_id', orgId)
    .maybeSingle();
  if (readErr) throw new AppError(readErr.message);
  if (!current) throw new NotFoundError('Articolo del catalogo');
  const now = current.unit_price === null ? null : Number(current.unit_price);
  if (samePrice(now, input.unitPrice)) {
    return { unitPrice: now, unit: current.unit, name: current.name, unchanged: true };
  }
  throw new CatalogPriceConflictError(
    `Nel frattempo il prezzo di ${current.name} è stato cambiato: ora è ${describeCatalogPrice(now, current.unit)}. Controlla e salva di nuovo se vuoi cambiarlo.`,
    now,
  );
}

/**
 * Visibilità ai clienti di un articolo del catalogo (UX-26): `is_active=false`
 * = nascosto (non ordinabile, storico intatto); true = di nuovo visibile.
 * Filtro sull'org del fornitore oltre alla RLS.
 */
export async function setCatalogItemVisibility(id: string, visible: boolean): Promise<void> {
  const { orgId } = await requireSupplierSession();
  const db = await createMarketplaceClient();
  const { error } = await db
    .from('supplier_catalog_items')
    .update({ is_active: visible } as never)
    .eq('id', id)
    .eq('supplier_org_id', orgId);
  if (error) throw new AppError(error.message);
}

export async function deactivateCatalogItem(id: string): Promise<void> {
  await setCatalogItemVisibility(id, false);
}

/** Customer reads a connected supplier's active catalog (RLS permits via connection). */
export async function listCatalogForConnection(connectionId: string): Promise<CatalogItem[]> {
  await requireCustomerSession();
  const db = await createMarketplaceClient();
  const conn = await loadMyConnection(db, connectionId);
  const { data, error } = await db
    .from('supplier_catalog_items')
    .select('id, supplier_org_id, name, sku, unit, unit_price, is_active')
    .eq('supplier_org_id', conn.supplier_org_id)
    .eq('is_active', true)
    .order('name');
  if (error) throw new AppError(error.message);
  return (data ?? []).map(toCatalogItem);
}

// =============================================================================
// ORDERS · canonical cross-org
// =============================================================================

/**
 * Create + submit in one step (the common "place order" UX).
 *
 * ATOMICO e IDEMPOTENTE end-to-end via RPC place_marketplace_order (051):
 * header + righe + submit vivono in UNA transazione DB (niente draft fantasma
 * con idempotency key consumata), e un retry benigno con la stessa key — es.
 * risposta HTTP persa dopo il commit — restituisce l'ordine già piazzato come
 * SUCCESSO invece di un errore fuorviante che induce duplicati manuali.
 * La RPC è SECURITY INVOKER: RLS e trigger restano il confine reale.
 */
function describeChangedPrices(details: string | null | undefined): string {
  let rows: { name: string; unit: CatalogItem['unit']; seen: number | null; current: number | null }[] = [];
  try { rows = JSON.parse(details ?? '[]'); } catch { rows = []; }
  const list = rows
    .map((r) => `${r.name} da ${describeCatalogPrice(r.seen, r.unit)} a ${describeCatalogPrice(r.current, r.unit)}`)
    .join('; ');
  return `Il fornitore ha appena cambiato ${rows.length === 1 ? 'un prezzo' : 'dei prezzi'}${list ? `: ${list}` : ''}. ` +
    'L\'ordine non è partito. Il carrello mostra i prezzi nuovi: controlla il totale e invia di nuovo.';
}

export async function placeOrder(raw: unknown): Promise<string> {
  const { orgId, userId } = await requireCustomerSession();
  const input = createOrderSchema.parse(raw);
  const db = await createMarketplaceClient();

  const { data, error } = await db.rpc('place_marketplace_order', {
    p_connection_id: input.connectionId,
    // 102: il prezzo visto viaggia con la riga; l'RPC rifiuta (P0307) se lo snapshot è diverso.
    p_lines: input.lines.map((l) => ({
      catalog_item_id: l.catalogItemId,
      quantity: l.quantity,
      ...(l.expectedUnitPrice !== undefined ? { expected_unit_price: l.expectedUnitPrice } : {}),
    })),
    p_notes: input.notes || null,
    p_idempotency_key: input.idempotencyKey || null,
  });
  if (error) {
    if (error.code === 'P0307') throw new OrderPricesChangedError(describeChangedPrices(error.details));
    mapPgError(error.code, error.message);
  }

  const orderId = data as string;
  await audit(db, orgId, userId, 'order.placed', 'marketplace_order', orderId, {
    connection_id: input.connectionId, line_count: input.lines.length,
  });
  return orderId;
}

/** Esito di un cambio di stato: `alreadyDone` se l'ordine era già nello stato chiesto (doppio tocco, collega più svelto). */
export interface OrderStatusChange {
  orderId: string;
  customerOrgId: string;
  supplierOrgId: string;
  status: MarketplaceOrderStatus;
  alreadyDone: boolean;
}

export async function changeOrderStatus(raw: unknown): Promise<OrderStatusChange> {
  const session = await requireSession();
  const { orderId, toStatus, note } = changeStatusSchema.parse(raw);
  const accountType = (await getAccountType()) as AccountType | null;
  if (!accountType) throw new BusinessRuleError('Account non valido.');
  const db = await createMarketplaceClient();

  const readOrder = async () => {
    const { data, error } = await db
      .from('marketplace_orders')
      .select('id, status, customer_org_id, supplier_org_id')
      .eq('id', orderId).maybeSingle();
    if (error) throw new AppError(error.message);
    if (!data) throw new NotFoundError('Ordine');
    return data;
  };
  const order = await readOrder();
  const result = (status: MarketplaceOrderStatus, alreadyDone: boolean): OrderStatusChange => ({
    orderId, customerOrgId: order.customer_org_id, supplierOrgId: order.supplier_org_id, status, alreadyDone,
  });

  const from = order.status as MarketplaceOrderStatus;
  // Lo stesso comando ripetuto (doppio tocco, secondo operatore) non è un errore: l'ordine è dove doveva andare.
  if (from === toStatus) return result(toStatus, true);
  // Comando che non vale più dallo stato di adesso: quasi sempre l'ordine si è mosso dopo che la
  // pagina era stata aperta (la pasticceria l'ha annullato, un collega è andato avanti).
  const movedAway = (now: MarketplaceOrderStatus) => new OrderStatusMovedError(
    `L'ordine adesso è «${ORDER_STATUS_LABELS[now].toLowerCase()}», quindi «${ORDER_ACTION_LABELS[toStatus].toLowerCase()}» non vale più. La pagina mostra lo stato aggiornato.`,
    now,
  );
  if (!canTransition(from, toStatus, accountType)) throw movedAway(from);

  // Aggiornamento condizionato allo stato letto: se nel frattempo qualcuno l'ha mosso, nessuna
  // riga cambia e si rilegge. Il trigger 014 rivalida transizione e lato, timbra e scrive lo storico.
  const { data: moved, error: upErr } = await db
    .from('marketplace_orders').update({ status: toStatus } as never)
    .eq('id', orderId).eq('status', from)
    .select('id');
  if (upErr) mapPgError(upErr.code, upErr.message);
  if (!moved || moved.length === 0) {
    const now = (await readOrder()).status as MarketplaceOrderStatus;
    if (now === toStatus) return result(toStatus, true);
    throw movedAway(now);
  }

  if (note) {
    await db.from('marketplace_order_status_history')
      .update({ note } as never)
      .eq('order_id', orderId).eq('to_status', toStatus);
  }
  await audit(db, session.organizationId, session.userId, 'order.status_changed', 'marketplace_order', orderId, { from, to: toStatus });
  return result(toStatus, false);
}

export async function listOrders(): Promise<MarketplaceOrderSummary[]> {
  const session = await requireSession();
  const myOrg = session.organizationId;
  const db = await createMarketplaceClient();

  // Difesa in profondità: il filtro org è ridondante rispetto a mo_select, ma
  // una regressione di policy non deve trasformarsi in un leak cross-tenant.
  const { data: orders, error } = await db
    .from('marketplace_orders')
    .select('id, customer_org_id, supplier_org_id, status, created_at, submitted_at')
    .or(`customer_org_id.eq.${myOrg},supplier_org_id.eq.${myOrg}`)
    .order('created_at', { ascending: false })
    .returns<{ id: string; customer_org_id: string; supplier_org_id: string; status: MarketplaceOrderStatus; created_at: string; submitted_at: string | null }[]>();
  if (error) throw new AppError(error.message);
  if (!orders || orders.length === 0) return [];

  const orderIds = orders.map((o) => o.id);
  const counterpartyIds = orders.map((o) => (o.customer_org_id === myOrg ? o.supplier_org_id : o.customer_org_id));
  const [{ data: lines }, { data: orgs }] = await Promise.all([
    db.from('marketplace_order_lines').select('order_id, quantity, unit_price_snapshot').in('order_id', orderIds),
    db.from('organizations').select('id, name').in('id', counterpartyIds),
  ]);
  const orgName = new Map((orgs ?? []).map((o) => [o.id, o.name]));
  const agg = new Map<string, { total: number; count: number }>();
  for (const l of lines ?? []) {
    const a = agg.get(l.order_id) ?? { total: 0, count: 0 };
    a.total += Number(l.quantity) * Number(l.unit_price_snapshot ?? 0);
    a.count += 1;
    agg.set(l.order_id, a);
  }

  return orders.map((o) => {
    const cpId = o.customer_org_id === myOrg ? o.supplier_org_id : o.customer_org_id;
    const a = agg.get(o.id) ?? { total: 0, count: 0 };
    return {
      id: o.id, customerOrgId: o.customer_org_id, supplierOrgId: o.supplier_org_id,
      counterpartyName: orgName.get(cpId) ?? '—', status: o.status,
      total: a.total, lineCount: a.count, createdAt: o.created_at, submittedAt: o.submitted_at,
    };
  });
}

export async function getOrder(orderId: string): Promise<MarketplaceOrderDetail> {
  const session = await requireSession();
  const myOrg = session.organizationId;
  const db = await createMarketplaceClient();

  // Difesa in profondità: stesso filtro esplicito di listOrders (vedi sopra).
  const { data: o, error } = await db
    .from('marketplace_orders')
    .select('id, customer_org_id, supplier_org_id, connection_id, status, notes, created_at, submitted_at')
    .eq('id', orderId)
    .or(`customer_org_id.eq.${myOrg},supplier_org_id.eq.${myOrg}`)
    .maybeSingle()
    .returns<{ id: string; customer_org_id: string; supplier_org_id: string; connection_id: string; status: MarketplaceOrderStatus; notes: string | null; created_at: string; submitted_at: string | null } | null>();
  if (error) throw new AppError(error.message);
  if (!o) throw new NotFoundError('Ordine');

  const cpId = o.customer_org_id === myOrg ? o.supplier_org_id : o.customer_org_id;
  const [{ data: lines }, { data: history }, { data: org }] = await Promise.all([
    db.from('marketplace_order_lines').select('*').eq('order_id', orderId).order('sort_order'),
    db.from('marketplace_order_status_history').select('*').eq('order_id', orderId).order('created_at'),
    db.from('organizations').select('name').eq('id', cpId).maybeSingle(),
  ]);

  const mappedLines = (lines ?? []).map((l) => ({
    id: l.id, catalogItemId: l.catalog_item_id, name: l.name_snapshot, sku: l.sku_snapshot,
    unit: l.unit, quantity: Number(l.quantity), unitPrice: l.unit_price_snapshot, sortOrder: l.sort_order,
  }));
  const total = mappedLines.reduce((s, l) => s + l.quantity * Number(l.unitPrice ?? 0), 0);

  return {
    id: o.id, customerOrgId: o.customer_org_id, supplierOrgId: o.supplier_org_id,
    connectionId: o.connection_id, counterpartyName: (org as { name: string } | null)?.name ?? '—',
    status: o.status, total, lineCount: mappedLines.length, createdAt: o.created_at, submittedAt: o.submitted_at,
    notes: o.notes, lines: mappedLines,
    history: (history ?? []).map((h) => ({
      id: h.id, fromStatus: h.from_status, toStatus: h.to_status, note: h.note,
      createdAt: h.created_at, changedByOrgId: h.changed_by_org_id,
    })),
  };
}

// =============================================================================
// CUSTOMER · receive delivered order into inventory
// =============================================================================

/**
 * Registra il carico a magazzino di un ordine marketplace CONSEGNATO.
 * Tutto-o-niente lato DB (RPC transazionale): crea il purchase_order specchio,
 * le righe, i movimenti purchase_receipt e la history. Idempotente:
 * richiamarla restituisce il purchase_order già creato, senza doppi movimenti.
 * Ritorna l'id del purchase_order locale.
 */
export async function receiveMarketplaceOrderIntoInventory(orderId: string, review?: string): Promise<string> {
  const { orgId, userId } = await requireCustomerSession();
  const db = await createMarketplaceClient();

  const { data, error } = review
    ? await receiveDistinctMarketplaceOrder(orderId, review)
    : await db.rpc('receive_marketplace_order', { p_order_id: orderId });
  checkRepeatError(error);
  if (error) mapPgError(error.code, error.message);

  await audit(db, orgId, userId, 'order.received_into_inventory', 'marketplace_order', orderId, {
    purchase_order_id: data,
  });
  // I DDT e le fatture che il fornitore ha inviato PRIMA del carico restano legati anche al
  // ricevimento: la pratica li mostra senza ricaricarli. Solo il collegamento (nessun movimento);
  // idempotente (solo i documenti ancora senza ordine). Se fallisce, il carico è comunque fatto
  // e il documento resta sull'ordine condiviso.
  const { error: linkErr } = await db
    .from('commercial_documents')
    .update({ purchase_order_id: data } as never)
    .eq('organization_id', orgId)
    .eq('marketplace_order_id', orderId)
    .is('purchase_order_id', null);
  if (linkErr) console.error('[marketplace] documenti del fornitore non collegati al ricevimento', { orderId, error: linkErr.message });
  return data as string;
}

export interface DeliveredNotReceived {
  orderId: string;
  supplierName: string;
  deliveredAt: string | null;
}

/**
 * Le consegne dichiarate dal fornitore restano in evidenza finché c'è
 * merce da ricevere. Anche lo storico oltre la prima pagina conta.
 */
export async function listDeliveredNotReceived(): Promise<DeliveredNotReceived[]> {
  const { orgId } = await requireCustomerSession();
  const db = await createMarketplaceClient();

  const { data: orders, error } = await readAllPages((from, to) => db
    .from('marketplace_orders')
    .select('id, supplier_org_id, delivered_at')
    .eq('customer_org_id', orgId)
    .eq('status', 'delivered')
    .order('delivered_at', { ascending: true }).order('id').range(from, to)
    .returns<{ id: string; supplier_org_id: string; delivered_at: string | null }[]>());
  if (error) throw new AppError(error.message);
  if (!orders.length) return [];

  const received = new Set<string>();
  const orgName = new Map<string, string>();
  await Promise.all([
    ...chunked(orders.map(o => o.id)).map(async ids => {
      const mirrors = await db.from('purchase_orders').select('marketplace_order_id').eq('organization_id', orgId)
        .in('status', ['received','cancelled']).in('marketplace_order_id', ids);
      if (mirrors.error) throw new AppError(mirrors.error.message);
      for (const row of mirrors.data) if (row.marketplace_order_id) received.add(row.marketplace_order_id);
    }),
    ...chunked([...new Set(orders.map(o => o.supplier_org_id))]).map(async ids => {
      const suppliers = await db.from('organizations').select('id, name').in('id', ids);
      if (suppliers.error) throw new AppError(suppliers.error.message);
      for (const row of suppliers.data) orgName.set(row.id, row.name);
    }),
  ]);

  return orders
    .filter((o) => !received.has(o.id))
    .map((o) => ({
      orderId: o.id,
      supplierName: orgName.get(o.supplier_org_id) ?? '—',
      deliveredAt: o.delivered_at,
    }));
}

/**
 * Se l'ordine marketplace è già stato registrato a magazzino, ritorna l'id del
 * purchase_order locale; altrimenti null. Usato dalla UI per la CTA.
 */
export async function getLinkedPurchaseOrderId(orderId: string): Promise<string | null> {
  await requireCustomerSession();
  const db = await createMarketplaceClient();
  const { data, error } = await db
    .from('purchase_orders')
    .select('id')
    .eq('marketplace_order_id', orderId)
    .maybeSingle();
  if (error) throw new AppError(error.message);
  return data?.id ?? null;
}

// ── helpers ──────────────────────────────────────────────────────────────────
async function loadMyConnection(db: Db, connectionId: string) {
  const { data, error } = await db
    .from('supplier_customer_connections')
    .select('id, supplier_org_id, customer_org_id, status')
    .eq('id', connectionId).maybeSingle();
  if (error) throw new AppError(error.message);
  if (!data || data.status !== 'active') throw new BusinessRuleError('Connessione fornitore non valida o revocata.');
  return data;
}

function toCatalogItem(i: { id: string; supplier_org_id: string; name: string; sku: string | null; unit: CatalogItem['unit']; unit_price: number | null; is_active: boolean }): CatalogItem {
  return { id: i.id, supplierOrgId: i.supplier_org_id, name: i.name, sku: i.sku, unit: i.unit, unitPrice: i.unit_price, isActive: i.is_active };
}
