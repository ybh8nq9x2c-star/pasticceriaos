// =============================================================================
// e2e/helpers/supplier-world.ts — mondo sintetico del workspace fornitore.
//
// Utenti NUOVI a ogni corsa (email @example.test, password casuale, mai stampata),
// organizzazioni e collegamenti scritti sul DB dello stack locale. Nessun account
// del seed viene spostato: le altre spec non se ne accorgono.
//   S  fornitore con due operatori (titolare + collega)
//   A  pasticceria collegata a S (titolare)      B  pasticceria collegata a S (titolare)
//   T  altro fornitore (titolare) con la sua pasticceria C (solo dati)
// Le scritture del mondo passano da psql come postgres (fixture); quelle del test
// dall'app o dall'API con i JWT veri degli utenti.
// =============================================================================

import { randomBytes, randomUUID } from 'node:crypto';
import { db } from './home-fixtures';

// Passate da scripts/e2e/local.sh solo per lo stack locale (URL verificato là e qui sotto).
const API = process.env.E2E_SUPABASE_URL ?? '';
const ANON = process.env.E2E_SUPABASE_ANON_KEY ?? '';
const SERVICE = process.env.E2E_SUPABASE_SERVICE_KEY ?? '';

export const worldAvailable = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(API) && !!SERVICE && !!ANON;

export interface WorldUser { id: string; email: string; password: string }
export interface SupplierWorld {
  tag: string;
  S: { orgId: string; name: string; owner: WorldUser; colleague: WorldUser };
  A: { orgId: string; name: string; owner: WorldUser; connectionId: string };
  B: { orgId: string; name: string; owner: WorldUser; connectionId: string };
  T: { orgId: string; name: string; owner: WorldUser; customerOrgId: string; connectionId: string; itemId: string };
  items: { farina: string; burro: string; zucchero: string };
}

export const q = (text: string) => `'${text.replace(/'/g, "''")}'`;

async function adminCreateUser(email: string): Promise<WorldUser> {
  const password = `E2e-${randomBytes(12).toString('base64url')}`;
  const res = await fetch(`${API}/auth/v1/admin/users`, {
    method: 'POST',
    headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`[world] utente ${email}: HTTP ${res.status} ${JSON.stringify(body)}`);
  return { id: body.id as string, email, password };
}

/** JWT vero dell'utente (login con password sull'Auth locale). */
export async function userToken(u: WorldUser): Promise<string> {
  const res = await fetch(`${API}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: ANON, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: u.email, password: u.password }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`[world] login ${u.email}: HTTP ${res.status}`);
  return body.access_token as string;
}

/** Chiamata PostgREST con il JWT dell'utente (RLS vera). */
export async function rest(token: string, path: string, init: RequestInit = {}): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${API}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: ANON, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Prefer: 'return=representation', ...(init.headers as Record<string, string> | undefined) },
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/** Oggetto dello storage letto con la chiave di servizio (verifica del contenuto archiviato). */
export async function storageObject(path: string): Promise<Buffer | null> {
  const res = await fetch(`${API}/storage/v1/object/commercial-documents/${path}`, {
    headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` },
  });
  return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
}

/** Scrive un oggetto nello storage con la chiave di servizio (per simulare «storage riuscito, database no»). */
export async function putStorageObject(path: string, body: Buffer, contentType: string): Promise<void> {
  const res = await fetch(`${API}/storage/v1/object/commercial-documents/${path}`, {
    method: 'POST',
    headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'Content-Type': contentType },
    body,
  });
  if (!res.ok) throw new Error(`[world] storage ${path}: HTTP ${res.status} ${await res.text()}`);
}

function org(id: string, name: string, type: 'customer' | 'supplier', user?: WorldUser): string {
  return `insert into public.organizations (id, name, slug, city, account_type) values ('${id}', ${q(name)}, 'e2e-${id.slice(0, 13)}', 'Torino', '${type}');` +
    (user ? `insert into public.org_members (organization_id, user_id, role) values ('${id}', '${user.id}', 'owner');` : '');
}

function connection(id: string, supplierOrg: string, customerOrg: string): string {
  return `insert into public.supplier_customer_connections (id, supplier_org_id, customer_org_id, status) values ('${id}', '${supplierOrg}', '${customerOrg}', 'active');`;
}

export async function createSupplierWorld(): Promise<SupplierWorld> {
  const tag = randomUUID().slice(0, 8);
  const mail = (who: string) => `fornitore-${who}-${tag}@example.test`;
  const [sOwner, sColleague, aOwner, bOwner, tOwner] = await Promise.all(
    ['s-titolare', 's-collega', 'a-titolare', 'b-titolare', 't-titolare'].map((w) => adminCreateUser(mail(w))),
  );
  const w: SupplierWorld = {
    tag,
    S: { orgId: randomUUID(), name: `Molino Rilascio ${tag}`, owner: sOwner, colleague: sColleague },
    A: { orgId: randomUUID(), name: `Pasticceria Aurora ${tag}`, owner: aOwner, connectionId: randomUUID() },
    B: { orgId: randomUUID(), name: `Pasticceria Borgo ${tag}`, owner: bOwner, connectionId: randomUUID() },
    T: { orgId: randomUUID(), name: `Caseificio Terzo ${tag}`, owner: tOwner, customerOrgId: randomUUID(), connectionId: randomUUID(), itemId: randomUUID() },
    items: { farina: randomUUID(), burro: randomUUID(), zucchero: randomUUID() },
  };
  db(org(w.S.orgId, w.S.name, 'supplier', sOwner) +
     `insert into public.org_members (organization_id, user_id, role) values ('${w.S.orgId}', '${sColleague.id}', 'owner');` +
     org(w.A.orgId, w.A.name, 'customer', aOwner) +
     org(w.B.orgId, w.B.name, 'customer', bOwner) +
     org(w.T.orgId, w.T.name, 'supplier', tOwner) +
     org(w.T.customerOrgId, `Pasticceria Cliente Terzo ${tag}`, 'customer') +
     connection(w.A.connectionId, w.S.orgId, w.A.orgId) +
     connection(w.B.connectionId, w.S.orgId, w.B.orgId) +
     connection(w.T.connectionId, w.T.orgId, w.T.customerOrgId) +
     `insert into public.supplier_catalog_items (id, supplier_org_id, name, sku, unit, unit_price, is_active) values
        ('${w.items.farina}', '${w.S.orgId}', 'Farina 00 Rilascio', 'FAR-${tag}', 'kg', 1.20, true),
        ('${w.items.burro}', '${w.S.orgId}', 'Burro Rilascio', 'BUR-${tag}', 'kg', 8.50, true),
        ('${w.items.zucchero}', '${w.S.orgId}', 'Zucchero Rilascio', 'ZUC-${tag}', 'kg', null, true),
        ('${w.T.itemId}', '${w.T.orgId}', 'Mascarpone Terzo', 'MAS-${tag}', 'kg', 6.00, true);`);
  return w;
}

/** Fatti persistiti di un ordine condiviso: righe (prezzo snapshot) e totale. */
export function orderLines(orderId: string): { name: string; qty: number; price: number | null }[] {
  const out = db(`select name_snapshot, trim_scale(quantity), coalesce(trim_scale(unit_price_snapshot)::text, 'null')
                  from public.marketplace_order_lines where order_id = '${orderId}' order by sort_order`);
  return out ? out.split('\n').map((r) => {
    const [name, qty, price] = r.split('|');
    return { name, qty: Number(qty), price: price === 'null' ? null : Number(price) };
  }) : [];
}

export function movementsOf(orgId: string): number {
  return Number(db(`select count(*) from public.inventory_movements where organization_id = '${orgId}'`));
}

/** PDF sintetico minimale, riconoscibile dal marcatore nel contenuto. */
export function syntheticPdf(marker: string, padBytes = 0): Buffer {
  const head = `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\n% ${marker}\n`;
  const tail = 'trailer << /Root 1 0 R >>\n%%EOF\n';
  if (padBytes <= 0) return Buffer.from(head + tail, 'latin1');
  // Peso di una scansione vera: uno stream di byte casuali (non comprimibile), come le immagini di un DDT.
  return Buffer.concat([
    Buffer.from(`${head}3 0 obj << /Length ${padBytes} >> stream\n`, 'latin1'),
    randomBytes(padBytes),
    Buffer.from(`\nendstream endobj\n${tail}`, 'latin1'),
  ]);
}
