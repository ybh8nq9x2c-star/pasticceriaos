// =============================================================================
// modules/marketplace/customers.ts
// «Clienti bakery» del fornitore: elenco e scheda della pasticceria.
// Letture sotto RLS con la sessione del fornitore; filtri fornitore + cliente sul
// server, mai sul client. Lo storico resta leggibile dopo la revoca di un
// collegamento: è la regola già scritta nel dominio (022: le controparti di una
// connessione «anche revocata, per lo storico» si leggono; mo_select non guarda lo
// stato del collegamento). Cosa si possa ancora FARE dopo la revoca è una decisione
// commerciale aperta (SUPPLIER_RELEASE.md §3).
// =============================================================================

import 'server-only';
import { AppError, NotFoundError } from '@/lib/errors';
import { requireSupplierSession } from '@/modules/identity/workspace';
import { readAllPages } from '@/lib/supabase/paging';
import { createMarketplaceClient } from './db';
import { OPEN_ORDER_STATUSES, type ConnectionStatus, type MarketplaceOrderStatus } from './types';
import * as reportingRepo from '@/modules/reporting/repository';
import type { MarketplaceOrderFact } from '@/modules/reporting/types';

export const CUSTOMER_HISTORY_PAGE_SIZE = 20;
const OPEN_LIST_MAX = 50;

export interface SupplierCustomerRow {
  customerOrgId: string;
  customerName: string;
  /** Stato del collegamento più recente con questa pasticceria. */
  status: ConnectionStatus;
  connectedAt: string;
  revokedAt: string | null;
  openOrders: number;
}

interface ConnRow { id: string; customer_org_id: string; status: ConnectionStatus; created_at: string; revoked_at: string | null; customer: { name: string } | null }

/** Una riga per pasticceria (anche revocata), col collegamento più recente e gli ordini aperti. */
export async function listSupplierCustomers(): Promise<SupplierCustomerRow[]> {
  const { orgId } = await requireSupplierSession();
  const db = await createMarketplaceClient();
  const [conns, open] = await Promise.all([
    readAllPages<ConnRow>((from, to) => db
      .from('supplier_customer_connections')
      .select('id, customer_org_id, status, created_at, revoked_at, customer:organizations!supplier_customer_connections_customer_org_id_fkey(name)')
      .eq('supplier_org_id', orgId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, to)
      .returns<ConnRow[]>()),
    readAllPages<{ id: string; customer_org_id: string }>((from, to) => db
      .from('marketplace_orders')
      .select('id, customer_org_id')
      .eq('supplier_org_id', orgId)
      .in('status', [...OPEN_ORDER_STATUSES])
      .order('id')
      .range(from, to)),
  ]);
  if (conns.error) throw new AppError(conns.error.message);
  if (open.error) throw new AppError(open.error.message);
  const openBy = new Map<string, number>();
  for (const o of open.data) openBy.set(o.customer_org_id, (openBy.get(o.customer_org_id) ?? 0) + 1);

  const rows = new Map<string, SupplierCustomerRow>();
  for (const c of conns.data) {
    const prev = rows.get(c.customer_org_id);
    // Il collegamento attivo vince; altrimenti il più recente (ordine di lettura).
    if (prev && !(prev.status === 'revoked' && c.status === 'active')) continue;
    rows.set(c.customer_org_id, {
      customerOrgId: c.customer_org_id,
      customerName: c.customer?.name ?? '—',
      status: c.status,
      connectedAt: c.created_at,
      revokedAt: c.revoked_at,
      openOrders: openBy.get(c.customer_org_id) ?? 0,
    });
  }
  return [...rows.values()].sort((a, b) =>
    Number(b.status === 'active') - Number(a.status === 'active') || b.openOrders - a.openOrders || a.customerName.localeCompare(b.customerName, 'it'));
}

export interface CustomerCard {
  customer: SupplierCustomerRow;
  open: MarketplaceOrderFact[];
  openCount: number;
  lastOrder: MarketplaceOrderFact | null;
  history: MarketplaceOrderFact[];
  historyCount: number;
  page: number;
  pages: number;
}

/**
 * Scheda di una pasticceria. Esiste solo se c'è (o c'è stato) un collegamento fra le due:
 * un id qualsiasi nell'indirizzo dà «non trovato», anche se l'organizzazione esiste.
 */
export async function getSupplierCustomerCard(customerOrgId: string, rawPage: number): Promise<CustomerCard> {
  const { orgId } = await requireSupplierSession();
  if (!/^[0-9a-f-]{36}$/i.test(customerOrgId)) throw new NotFoundError('Cliente');
  const db = await createMarketplaceClient();
  const { data: conns, error } = await db
    .from('supplier_customer_connections')
    .select('id, customer_org_id, status, created_at, revoked_at, customer:organizations!supplier_customer_connections_customer_org_id_fkey(name)')
    .eq('supplier_org_id', orgId)
    .eq('customer_org_id', customerOrgId)
    .order('created_at', { ascending: false })
    .returns<ConnRow[]>();
  if (error) throw new AppError(error.message);
  if (!conns || conns.length === 0) throw new NotFoundError('Cliente');
  const conn = conns.find((c) => c.status === 'active') ?? conns[0];

  const wanted = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;
  const open = [...OPEN_ORDER_STATUSES] as MarketplaceOrderStatus[];
  const [openList, openCount, historyCount, last] = await Promise.all([
    reportingRepo.listSupplierOrderFactsPage(orgId, open, 0, OPEN_LIST_MAX, customerOrgId, true),
    reportingRepo.countSupplierOrders(orgId, open, customerOrgId),
    reportingRepo.countSupplierOrders(orgId, [], customerOrgId),
    reportingRepo.listSupplierOrderFactsPage(orgId, [], 0, 1, customerOrgId),
  ]);
  const pages = Math.max(1, Math.ceil(historyCount / CUSTOMER_HISTORY_PAGE_SIZE));
  const page = Math.min(wanted, pages);
  const history = await reportingRepo.listSupplierOrderFactsPage(orgId, [], (page - 1) * CUSTOMER_HISTORY_PAGE_SIZE, CUSTOMER_HISTORY_PAGE_SIZE, customerOrgId);

  return {
    customer: {
      customerOrgId,
      customerName: conn.customer?.name ?? '—',
      status: conn.status,
      connectedAt: conn.created_at,
      revokedAt: conn.revoked_at,
      openOrders: openCount,
    },
    open: openList,
    openCount,
    lastOrder: last[0] ?? null,
    history,
    historyCount,
    page,
    pages,
  };
}
