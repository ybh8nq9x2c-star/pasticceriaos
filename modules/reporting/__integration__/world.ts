// =============================================================================
// Mondo sintetico dei collaudi repository → DB (PERFORMANCE_REVIEW.md, B4).
//
// Ogni collaudo crea le SUE pasticcerie sullo stack Supabase LOCALE della sessione prestazioni
// (bakeryos-perf, lanciato con `e2e/perf/run.sh itest`): utenti @example.test con password
// casuale, dati scritti con psql nel container del database. Poi i repository e i service veri
// girano con il client di un utente che ha fatto l'accesso (runWithChannelClient: stessa RLS,
// stesse RPC del sito). Rifiuta di partire se Supabase o il container non sono locali.
// =============================================================================
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { runWithChannelClient } from '@/lib/supabase/channel-context';

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const CONTAINER = process.env.BAKERYOS_PERF_DB_CONTAINER ?? '';

export function assertLocalStack(): void {
  let host = '';
  try { host = new URL(URL_).hostname; } catch { /* sotto */ }
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host) || !ANON) {
    throw new Error('Collaudi repository→DB: Supabase non è locale. Lanciali con `e2e/perf/run.sh itest`.');
  }
  if (!CONTAINER.startsWith('supabase_db_bakeryos')) throw new Error('Collaudi repository→DB: container del DB locale mancante.');
}

/** SQL come postgres nel DB locale; righe separate da a capo, colonne da `|`. */
export function sql(query: string): string {
  return execFileSync('docker', ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt'],
    { input: query, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
}
export const sqlJson = <T,>(query: string): T => JSON.parse(sql(query) || 'null') as T;

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

export interface Person { id: string; email: string; password: string }
export interface Bakery { orgId: string; owner: Person; viewer: Person; supplierIds: string[] }

function person(tag: string): Person {
  return { id: randomUUID(), email: `perf-it-${tag.toLowerCase()}-${randomBytes(4).toString('hex')}@example.test`, password: `It-${randomBytes(12).toString('hex')}` };
}

/** Pasticceria sintetica: titolare, sola lettura, `suppliers` fornitori («<tag> Fornitore N»). */
export function createBakery(tag: string, suppliers = 1): Bakery {
  const orgId = randomUUID();
  const owner = person(`${tag}-owner`);
  const viewer = person(`${tag}-viewer`);
  const supplierIds = Array.from({ length: suppliers }, () => randomUUID());
  const users = [owner, viewer].map((p) => `('00000000-0000-0000-0000-000000000000', ${q(p.id)}, 'authenticated', 'authenticated', ${q(p.email)},
      extensions.crypt(${q(p.password)}, extensions.gen_salt('bf')), now(), now(), now(), '', '', '', '', '{"provider":"email","providers":["email"]}', '{}')`).join(',\n');
  sql(`
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at,
      confirmation_token, recovery_token, email_change_token_new, email_change, raw_app_meta_data, raw_user_meta_data)
    values ${users};
    insert into organizations (id, name, slug) values (${q(orgId)}, ${q(`Perf IT ${tag}`)}, ${q(`perf-it-${tag.toLowerCase()}-${orgId.slice(0, 8)}`)});
    insert into org_members (organization_id, user_id, role) values (${q(orgId)}, ${q(owner.id)}, 'owner'), (${q(orgId)}, ${q(viewer.id)}, 'viewer');
    ${supplierIds.length ? `insert into suppliers (id, organization_id, name, email) values ${supplierIds.map((id, i) => `(${q(id)}, ${q(orgId)}, ${q(`${tag} Fornitore ${i + 1}`)}, ${q(`perf-it-${tag.toLowerCase()}-f${i + 1}-${orgId.slice(0, 8)}@example.test`)})`).join(', ')};` : ''}
  `);
  return { orgId, owner, viewer, supplierIds };
}

/** Client di un utente che ha fatto l'accesso. `fetch` sostituibile per simulare un guasto. */
export async function signIn(p: Person, fetchImpl?: typeof fetch): Promise<SupabaseClient> {
  const client = createClient(URL_, ANON, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(fetchImpl ? { global: { fetch: fetchImpl } } : {}),
  });
  const { error } = await client.auth.signInWithPassword({ email: p.email, password: p.password });
  if (error) throw new Error(`accesso di ${p.email}: ${error.message}`);
  return client;
}

/** Esegue repository e service con il client dato al posto di quello a cookie. */
export const as = <T,>(client: SupabaseClient, fn: () => Promise<T>): Promise<T> =>
  runWithChannelClient({ client, channel: 'whatsapp' }, fn);

/**
 * fetch che fa fallire (HTTP 500, come un errore di PostgREST) le richieste per cui `fails` è vero.
 * Le altre passano. Serve a provare che un guasto di lettura o di conteggio non diventa zero.
 */
export function failingFetch(fails: (url: URL, init?: RequestInit) => boolean): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (fails(url, init)) {
      return new Response(JSON.stringify({ code: 'XX000', message: 'guasto simulato', details: null, hint: null }),
        { status: 500, headers: { 'content-type': 'application/json' } });
    }
    return fetch(input, init);
  }) as typeof fetch;
}

// Nessuna pulizia: le pasticcerie sintetiche hanno nomi e id unici per corsa e restano isolate (RLS)
// dagli account del seed; gli ingredienti con storico dei prezzi non si eliminano per regola del DB
// (fn_ingredient_price_history_delete_guard). Lo stack perf si riazzera a ogni `run.sh local all`.
