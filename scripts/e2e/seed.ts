// =============================================================================
// scripts/e2e/seed.ts — dati di partenza SINTETICI per la suite e2e locale.
// Eseguito da scripts/e2e/local.sh con `node --experimental-strip-types`.
//
// Crea (idempotente) contro lo stack Supabase LOCALE:
//   1. i due utenti e2e (API admin di GoTrue, email confermata, password da env);
//   2. le loro organizzazioni con la RPC reale create_organization
//      (pasticceria = customer, fornitore = supplier), come fa l'onboarding;
//   3. il collegamento marketplace: chiave del fornitore (stesso formato e hash di
//      modules/marketplace/keys.ts) + RPC connect_supplier_by_key_hash lato cliente;
//   4. il catalogo del fornitore (SUPPLIER_CATALOG di e2e/helpers/dataset.ts).
//
// Tutto passa da PostgREST/GoTrue con il JWT dell'utente (RLS reale), tranne la
// creazione degli utenti (service role locale). Rifiuta URL non locali.
// =============================================================================

import { createHash, randomBytes } from 'node:crypto';
import { SUPPLIER_CATALOG } from '../../e2e/helpers/dataset.ts';

function env(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`[seed] variabile ${name} mancante`);
  return v;
}

const URL_ = env('NEXT_PUBLIC_SUPABASE_URL').replace(/\/$/, '');
const ANON = env('NEXT_PUBLIC_SUPABASE_ANON_KEY');
const SERVICE = env('SUPABASE_SERVICE_ROLE_KEY');

const host = new URL(URL_).hostname;
if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) {
  throw new Error(`[seed] rifiuto: NEXT_PUBLIC_SUPABASE_URL non è locale (${host})`);
}

const BAKERY = {
  email: env('E2E_BAKERY_EMAIL'),
  password: env('E2E_BAKERY_PASSWORD'),
  org: env('E2E_BAKERY_ORG_NAME'),
  slug: 'e2e-pasticceria',
  type: 'customer',
};
const SUPPLIER = {
  email: env('E2E_SUPPLIER_EMAIL'),
  password: env('E2E_SUPPLIER_PASSWORD'),
  org: env('E2E_SUPPLIER_ORG_NAME'),
  slug: 'e2e-fornitore',
  type: 'supplier',
};

async function call(path: string, init: RequestInit & { token?: string; key?: string } = {}) {
  const key = init.key ?? ANON;
  const headers: Record<string, string> = {
    apikey: key,
    Authorization: `Bearer ${init.token ?? key}`,
    'Content-Type': 'application/json',
    ...(init.headers as Record<string, string> | undefined),
  };
  const res = await fetch(`${URL_}${path}`, { ...init, headers });
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  return { ok: res.ok, status: res.status, body };
}

function fail(step: string, r: { status: number; body: unknown }): never {
  throw new Error(`[seed] ${step}: HTTP ${r.status} ${JSON.stringify(r.body)}`);
}

async function ensureUser(u: typeof BAKERY): Promise<void> {
  const list = await call('/auth/v1/admin/users?per_page=1000', { key: SERVICE });
  if (!list.ok) fail('lista utenti', list);
  const found = (list.body.users as { id: string; email: string }[]).find(
    (x) => x.email.toLowerCase() === u.email.toLowerCase(),
  );
  if (found) {
    // Allinea la password a quella dell'env corrente (rigenerata a ogni setup).
    const r = await call(`/auth/v1/admin/users/${found.id}`, {
      key: SERVICE, method: 'PUT', body: JSON.stringify({ password: u.password, email_confirm: true }),
    });
    if (!r.ok) fail(`aggiorna utente ${u.email}`, r);
    return;
  }
  const r = await call('/auth/v1/admin/users', {
    key: SERVICE, method: 'POST',
    body: JSON.stringify({ email: u.email, password: u.password, email_confirm: true }),
  });
  if (!r.ok) fail(`crea utente ${u.email}`, r);
}

async function signIn(u: typeof BAKERY): Promise<string> {
  const r = await call('/auth/v1/token?grant_type=password', {
    method: 'POST', body: JSON.stringify({ email: u.email, password: u.password }),
  });
  if (!r.ok) fail(`login ${u.email}`, r);
  return r.body.access_token as string;
}

async function ensureOrg(u: typeof BAKERY, token: string): Promise<string> {
  const mine = await call('/rest/v1/org_members?select=organization_id', { token });
  if (!mine.ok) fail('org_members', mine);
  if (mine.body.length) return mine.body[0].organization_id as string;
  const r = await call('/rest/v1/rpc/create_organization', {
    token, method: 'POST',
    body: JSON.stringify({ p_name: u.org, p_slug: u.slug, p_city: 'Torino', p_account_type: u.type }),
  });
  if (!r.ok) fail(`create_organization ${u.org}`, r);
  return r.body[0].organization_id as string;
}

/** Stesso formato e stessa normalizzazione di modules/marketplace/keys.ts. */
function connectionKey(): { plaintext: string; prefix: string; hash: string } {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(12);
  const grp = (o: number) => Array.from(bytes.subarray(o, o + 4), (b) => alphabet[b % alphabet.length]).join('');
  const plaintext = `PSOS-${grp(0)}-${grp(4)}-${grp(8)}`;
  const hash = createHash('sha256').update(plaintext.toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('hex');
  return { plaintext, prefix: plaintext.slice(0, 9), hash };
}

async function ensureConnection(supplierOrg: string, supplierTok: string, bakeryTok: string): Promise<void> {
  const conn = await call(
    `/rest/v1/supplier_customer_connections?select=id,status&supplier_org_id=eq.${supplierOrg}`,
    { token: bakeryTok },
  );
  if (!conn.ok) fail('connessioni', conn);
  if (conn.body.some((c: { status: string }) => c.status === 'active')) return;
  const key = connectionKey();
  const ins = await call('/rest/v1/supplier_connection_keys', {
    token: supplierTok, method: 'POST', headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ supplier_org_id: supplierOrg, label: 'e2e locale', key_prefix: key.prefix, key_hash: key.hash }),
  });
  if (!ins.ok) fail('chiave fornitore', ins);
  const r = await call('/rest/v1/rpc/connect_supplier_by_key_hash', {
    token: bakeryTok, method: 'POST', body: JSON.stringify({ p_key_hash: key.hash }),
  });
  if (!r.ok) fail('connect_supplier_by_key_hash', r);
}

async function ensureCatalog(supplierOrg: string, supplierTok: string): Promise<number> {
  const cur = await call(`/rest/v1/supplier_catalog_items?select=name&supplier_org_id=eq.${supplierOrg}`, { token: supplierTok });
  if (!cur.ok) fail('catalogo', cur);
  const have = new Set((cur.body as { name: string }[]).map((x) => x.name.toLowerCase()));
  const rows = SUPPLIER_CATALOG.filter((c) => !have.has(c.name.toLowerCase())).map((c) => ({
    supplier_org_id: supplierOrg, name: c.name, sku: c.sku, unit: c.unit,
    unit_price: Number(c.price.replace(',', '.')), is_active: true,
  }));
  if (!rows.length) return 0;
  const r = await call('/rest/v1/supplier_catalog_items', {
    token: supplierTok, method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(rows),
  });
  if (!r.ok) fail('inserimento catalogo', r);
  return rows.length;
}

async function main(): Promise<void> {
  await ensureUser(BAKERY);
  await ensureUser(SUPPLIER);
  const bTok = await signIn(BAKERY);
  const sTok = await signIn(SUPPLIER);
  const bOrg = await ensureOrg(BAKERY, bTok);
  const sOrg = await ensureOrg(SUPPLIER, sTok);
  await ensureConnection(sOrg, sTok, bTok);
  const added = await ensureCatalog(sOrg, sTok);
  console.log(`✓ seed e2e: pasticceria ${bOrg}, fornitore ${sOrg}, collegamento attivo, catalogo +${added} voci`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
