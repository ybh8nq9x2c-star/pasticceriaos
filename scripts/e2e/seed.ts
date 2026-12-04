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
//   5. V7 — profili S3 sulla pasticceria: laboratorio (baker), banco (baker),
//      magazzino (viewer); una SECONDA pasticceria con il suo titolare (isolamento);
//      email di contatto della pasticceria (portale scaduto); un fornitore
//      occasionale (solo portale) con un ordine inviato e uno ricevuto in parte.
//      Membri e ordini via service role (solo stack locale): l'invito membri non
//      ha una UI, ed è il seed, non il flusso sotto test.
//
// Tutto passa da PostgREST/GoTrue con il JWT dell'utente (RLS reale), tranne la
// creazione degli utenti (service role locale). Rifiuta URL non locali.
// =============================================================================

import { createHash, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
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

// V7: profili aggiuntivi (password dall'env, rigenerate a ogni setup).
const PROFILES = [
  { email: env('E2E_LAB_EMAIL'), password: env('E2E_LAB_PASSWORD'), role: 'baker' },
  { email: env('E2E_BANCO_EMAIL'), password: env('E2E_BANCO_PASSWORD'), role: 'baker' },
  { email: env('E2E_VIEWER_EMAIL'), password: env('E2E_VIEWER_PASSWORD'), role: 'viewer' },
] as const;
const OWNER2 = {
  email: env('E2E_OWNER2_EMAIL'),
  password: env('E2E_OWNER2_PASSWORD'),
  org: 'Pasticceria Due E2E',
  slug: 'e2e-pasticceria-due',
  type: 'customer',
};
// Canale WhatsApp (ADR 014): una pasticceria a sé per la spec 85, così i suoi
// effetti non entrano nella giornata operativa delle altre spec.
const OWNER_WA = {
  email: env('E2E_WA_EMAIL'),
  password: env('E2E_WA_PASSWORD'),
  org: 'Pasticceria WhatsApp E2E',
  slug: 'e2e-pasticceria-whatsapp',
  type: 'customer',
};
// Telegram come banco di prova del motore (spec 86): pasticceria a sé con il minimo
// per la prima prova (fornitore, burro, ordine inviato di 10 kg) e la chat del titolare
// già collegata sul canale 'telegram' (preparazione dell'ambiente per la spec 86). Il
// collegamento vero, con codice dalla propria sessione, lo esercita la spec 88.
const OWNER_TG = {
  email: env('E2E_TG_EMAIL'),
  password: env('E2E_TG_PASSWORD'),
  org: 'Pasticceria Telegram E2E',
  slug: 'e2e-pasticceria-telegram',
  type: 'customer',
};
const TG_CHAT_ID = env('E2E_TG_CHAT_ID');
// Home del mattino (spec 87, misure dei percorsi): pasticceria a sé con il titolare e un
// profilo di sola lettura. Ricette, prezzi, piano e ricevimento li crea la fixture della
// spec (e2e/helpers/home-fixtures.ts), così ogni giro parte dagli stessi dati.
const OWNER_HOME = {
  email: env('E2E_HOME_EMAIL'),
  password: env('E2E_HOME_PASSWORD'),
  org: 'Pasticceria Home E2E',
  slug: 'e2e-pasticceria-home',
  type: 'customer',
};
const HOME_VIEWER = { email: env('E2E_HOME_VIEWER_EMAIL'), password: env('E2E_HOME_VIEWER_PASSWORD') };
// Persone e accessi (spec 88): pasticceria a sé con il solo titolare e il catalogo minimo, più una
// persona con il proprio account e NESSUNA organizzazione, che la spec invita, collega e rimuove.
const OWNER_TEAM = {
  email: env('E2E_TEAM_EMAIL'),
  password: env('E2E_TEAM_PASSWORD'),
  org: 'Pasticceria Squadra E2E',
  slug: 'e2e-pasticceria-squadra',
  type: 'customer',
};
const TEAM_NEW = { email: env('E2E_TEAM_NEW_EMAIL'), password: env('E2E_TEAM_NEW_PASSWORD') };
const BAKERY_CONTACT = 'ordini.e2e@example.test';
const EXTERNAL_SUPPLIER = { name: 'Molino Esterno E2E', email: 'molino.esterno@example.test' };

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

async function userId(email: string): Promise<string> {
  const list = await call('/auth/v1/admin/users?per_page=1000', { key: SERVICE });
  if (!list.ok) fail('lista utenti', list);
  const u = (list.body.users as { id: string; email: string }[]).find((x) => x.email.toLowerCase() === email.toLowerCase());
  if (!u) throw new Error(`[seed] utente ${email} assente`);
  return u.id;
}

async function ensureMember(orgId: string, email: string, role: string): Promise<void> {
  const uid = await userId(email);
  const cur = await call(`/rest/v1/org_members?select=id,role&user_id=eq.${uid}`, { key: SERVICE });
  if (!cur.ok) fail('org_members (service)', cur);
  if (cur.body.length) return;
  const r = await call('/rest/v1/org_members', {
    key: SERVICE, method: 'POST', headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ organization_id: orgId, user_id: uid, role }),
  });
  if (!r.ok) fail(`membro ${email}`, r);
}

/** Fornitore occasionale (nessun account): ordine inviato + ordine ricevuto in parte (25 → 20). */
async function ensureExternalSupplier(orgId: string, ownerEmail: string): Promise<void> {
  const q = await call(`/rest/v1/suppliers?select=id&organization_id=eq.${orgId}&name=eq.${encodeURIComponent(EXTERNAL_SUPPLIER.name)}`, { key: SERVICE });
  if (!q.ok) fail('fornitore esterno', q);
  if (q.body.length) return;
  const sup = await call('/rest/v1/suppliers', {
    key: SERVICE, method: 'POST', headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ organization_id: orgId, name: EXTERNAL_SUPPLIER.name, email: EXTERNAL_SUPPLIER.email }),
  });
  if (!sup.ok) fail('crea fornitore esterno', sup);
  const supplierId = sup.body[0].id as string;
  const ing = await call('/rest/v1/ingredient_products', {
    key: SERVICE, method: 'POST', headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ organization_id: orgId, name: 'Farina portale E2E', unit: 'kg', supplier_id: supplierId }),
  });
  if (!ing.ok) fail('ingrediente portale', ing);
  const ingredientId = ing.body[0].id as string;
  const owner = await userId(ownerEmail);
  for (const o of [
    { status: 'sent', received: 0, notes: 'E2E portale · da confermare' },
    { status: 'partial', received: 20, notes: 'E2E portale · arrivato in parte' },
  ]) {
    const po = await call('/rest/v1/purchase_orders', {
      key: SERVICE, method: 'POST', headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ organization_id: orgId, supplier_id: supplierId, status: o.status, notes: o.notes, created_by: owner, sent_at: new Date().toISOString() }),
    });
    if (!po.ok) fail('ordine portale', po);
    const line = await call('/rest/v1/order_line_items', {
      key: SERVICE, method: 'POST', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        purchase_order_id: po.body[0].id, ingredient_product_id: ingredientId,
        quantity_ordered: 25, quantity_received: o.received, unit: 'kg', unit_price_snapshot: 0.9,
      }),
    });
    if (!line.ok) fail('riga ordine portale', line);
  }
}

/** Catalogo minimo, ordine inviato (burro 10 kg) e, se indicata, collegamento Telegram della chat del titolare. */
async function ensureTelegramBench(orgId: string, ownerEmail: string, chatId: string | null = TG_CHAT_ID): Promise<void> {
  const owner = await userId(ownerEmail);
  const insert = async (table: string, row: Record<string, unknown>): Promise<string> => {
    const r = await call(`/rest/v1/${table}`, { key: SERVICE, method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify(row) });
    if (!r.ok) fail(`telegram · ${table}`, r);
    return r.body[0].id as string;
  };
  const existing = await call(`/rest/v1/suppliers?select=id&organization_id=eq.${orgId}`, { key: SERVICE });
  if (!existing.ok) fail('telegram · fornitori', existing);
  if (!existing.body.length) {
    const bianchi = await insert('suppliers', { organization_id: orgId, name: 'Bianchi Latticini', email: 'bianchi.telegram@example.test' });
    const molino = await insert('suppliers', { organization_id: orgId, name: 'Molino Verdi', email: 'molino.telegram@example.test' });
    const burro = await insert('ingredient_products', { organization_id: orgId, name: 'Burro', unit: 'kg', supplier_id: bianchi });
    await insert('ingredient_products', { organization_id: orgId, name: 'Latte intero', unit: 'l', supplier_id: bianchi });
    await insert('ingredient_products', { organization_id: orgId, name: 'Farina 00', unit: 'kg', supplier_id: molino });
    const po = await insert('purchase_orders', { organization_id: orgId, supplier_id: bianchi, status: 'sent', notes: 'E2E Telegram · burro in arrivo', created_by: owner, sent_at: new Date().toISOString() });
    await insert('order_line_items', { purchase_order_id: po, ingredient_product_id: burro, quantity_ordered: 10, quantity_received: 0, unit: 'kg', unit_price_snapshot: 8.5 });
  }
  if (!chatId) return;
  const link = await call(`/rest/v1/whatsapp_links?select=id&user_id=eq.${owner}&channel=eq.telegram&status=eq.active`, { key: SERVICE });
  if (!link.ok) fail('telegram · collegamento', link);
  if (!link.body.length) {
    await insert('whatsapp_links', {
      organization_id: orgId, user_id: owner, channel: 'telegram', status: 'active', wa_user_id: `telegram:${chatId}`,
      phone_number_id: 'telegram', display_hint: 'Telegram di prova', verified_at: new Date().toISOString(),
    });
  }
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
  // V7 — profili S3, seconda organizzazione, contatto, fornitore occasionale
  for (const p of PROFILES) await ensureUser({ ...BAKERY, email: p.email, password: p.password });
  for (const p of PROFILES) await ensureMember(bOrg, p.email, p.role);
  await ensureUser(OWNER2);
  const o2Org = await ensureOrg(OWNER2, await signIn(OWNER2));
  await ensureUser(OWNER_WA);
  await ensureOrg(OWNER_WA, await signIn(OWNER_WA));
  await ensureUser(OWNER_TG);
  const tgTok = await signIn(OWNER_TG);
  const tgOrg = await ensureOrg(OWNER_TG, tgTok);
  await ensureTelegramBench(tgOrg, OWNER_TG.email);
  // Dopo il banco: il fornitore collegato nasce in anagrafica per ultimo (057), così
  // i due fornitori «di carta» restano i primi. Serve all'ordine dal catalogo condiviso (86 · T7).
  await ensureConnection(sOrg, sTok, tgTok);
  await ensureUser(OWNER_HOME);
  const homeOrg = await ensureOrg(OWNER_HOME, await signIn(OWNER_HOME));
  await ensureUser({ ...OWNER_HOME, ...HOME_VIEWER });
  await ensureMember(homeOrg, HOME_VIEWER.email, 'viewer');
  await ensureUser(OWNER_TEAM);
  const teamOrg = await ensureOrg(OWNER_TEAM, await signIn(OWNER_TEAM));
  await ensureTelegramBench(teamOrg, OWNER_TEAM.email, null);
  await ensureUser({ ...OWNER_TEAM, ...TEAM_NEW });
  if (process.env.E2E_SEED_OUT) writeFileSync(process.env.E2E_SEED_OUT, `TELEGRAM_TEST_ORG_ID=${tgOrg}\n`);
  const contact = await call(`/rest/v1/organizations?id=eq.${bOrg}`, {
    key: SERVICE, method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ email: BAKERY_CONTACT }),
  });
  if (!contact.ok) fail('contatto pasticceria', contact);
  await ensureExternalSupplier(bOrg, BAKERY.email);
  console.log(`✓ seed V7: 3 profili sulla pasticceria, seconda pasticceria ${o2Org}, fornitore occasionale`);
  console.log(`✓ seed e2e: pasticceria ${bOrg}, fornitore ${sOrg}, collegamento attivo, catalogo +${added} voci`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
