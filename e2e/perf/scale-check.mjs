// SCALE_DB_CONTAINER=supabase_db_bakeryos-perf node e2e/perf/scale-check.mjs <base> <email> <pw>
// Testi chiave di /orders, /inventory, /analytics a livello L CONFRONTATI con SQL sullo stesso DB
// (PERFORMANCE_REVIEW.md, B4). Stampa una riga JSON per percorso e, in fondo, le differenze:
// esce con 1 se una sola asserzione fallisce. Solo stack locale, solo dati sintetici.
import { execFileSync } from 'node:child_process';
import { chromium } from '@playwright/test';

const [base, email, password] = process.argv.slice(2);
const container = process.env.SCALE_DB_CONTAINER ?? '';
if (!base || !email || !password || !container.startsWith('supabase_db_bakeryos')) {
  console.error('uso: SCALE_DB_CONTAINER=supabase_db_bakeryos-… node e2e/perf/scale-check.mjs <base> <email> <pw>');
  process.exit(2);
}
const psql = (sql) => execFileSync('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt'],
  { input: sql, encoding: 'utf8' }).trim();

// Verità SQL per la pasticceria dell'utente (la prima per adesione, come current_organization_id).
const truth = JSON.parse(psql(`
  with org as (select m.organization_id id from org_members m join auth.users u on u.id = m.user_id
               where u.email = '${email.replace(/'/g, "''")}' order by m.created_at limit 1)
  select json_build_object(
    'openCount',   (select count(*) from v_open_orders, org where organization_id = org.id),
    'openKnown',   (select coalesce(sum(total_amount), 0) from v_open_orders, org where organization_id = org.id),
    'openWithout', (select count(*) from v_open_orders, org where organization_id = org.id and total_amount is null),
    'stockTotal',  (select count(*) from v_inventory_stock_full, org where organization_id = org.id),
    'shown',       (select count(*) from v_inventory_stock_full, org where organization_id = org.id and (is_active or current_quantity <> 0)),
    'recordedActive', (select count(*) from v_inventory_stock_full, org where organization_id = org.id and is_active
                         and current_quantity >= 0 and (min_threshold <= 0 or stock_status = 'ok')),
    'ordersAll',   (select count(*) from purchase_orders, org where organization_id = org.id),
    'inArrivo',    (select count(*) from purchase_orders, org where organization_id = org.id and status in ('sent', 'confirmed', 'partial')));`));

const failures = [];
const check = (path, what, ok, detail) => { if (!ok) failures.push({ path, what, ...detail }); };
const digits = (s) => (s == null ? null : Number(String(s).replace(/[^\d]/g, '')));
/** «€10.010,00» (it-IT) → 10010. */
const euro = (s) => { const m = String(s ?? '').match(/€\s?([\d.]+(?:,\d+)?)/); return m ? Number(m[1].replace(/\./g, '').replace(',', '.')) : null; };
const pagesOf = (n) => Math.max(1, Math.ceil(n / 50));

const b = await chromium.launch(); const page = await b.newPage();
await page.goto(`${base}/login`); await page.getByLabel('Email').fill(email); await page.getByLabel('Password').fill(password);
await page.getByRole('button', { name: 'Accedi' }).click(); await page.waitForURL((u) => !u.pathname.startsWith('/login'));
const t = async (sel) => (await page.locator(sel).first().textContent({ timeout: 3000 }).catch(() => null))?.replace(/\s+/g, ' ').trim() ?? null;
const paths = [
  '/orders', '/orders?pagina=2', '/orders?pagina=999',
  '/orders?stato=in_arrivo', '/orders?stato=in_arrivo&pagina=999', '/orders?q=nessun-fornitore-cosi',
  '/inventory', '/inventory?vista=tutti&pagina=2', '/inventory?vista=tutti&pagina=999', '/analytics',
];
for (const p of paths) {
  const res = await page.goto(`${base}${p}`, { waitUntil: 'networkidle' });
  const out = { p, status: res?.status() };
  check(p, 'HTTP 200', res?.status() === 200, { got: res?.status() });
  if (p.startsWith('/orders')) {
    Object.assign(out, {
      filter: await t('[data-testid="orders-status-filter"]'),
      pages: await t('[data-testid="orders-pages"]'),
      rows: await page.locator('main table tbody tr:visible').count(),
      empty: await t('[data-testid="orders-empty-filter"]'),
      nothingToDo: await page.getByText('Nessun ordine da gestire').filter({ visible: true }).count(),
    });
    if (p.includes('nessun-fornitore')) {
      check(p, 'ricerca senza risultati: elenco vuoto e avviso', out.rows === 0 && out.empty !== null, out);
    } else {
      check(p, 'righe presenti (anche oltre la fine: ultima pagina)', out.rows > 0, out);
      if (truth.openCount > 0) check(p, 'nessun falso «Nessun ordine da gestire»', out.nothingToDo === 0, out);
      const total = p.includes('in_arrivo') ? truth.inArrivo : truth.ordersAll;
      if (p.includes('999')) check(p, `ultima pagina = ${pagesOf(total)}`, (out.pages ?? '').includes(String(pagesOf(total))), { ...out, expected: pagesOf(total) });
      check(p, `conteggio «In arrivo» = ${truth.inArrivo}`, (out.filter ?? '').replace(/\./g, '').includes(String(truth.inArrivo)), { ...out, expected: truth.inArrivo });
    }
  }
  if (p.startsWith('/inventory')) {
    Object.assign(out, {
      summary: await t('[data-testid="inventory-block-quanto-ho"] p.text-sm'),
      all: await t('[data-testid="inventory-all-stock"] summary'),
      pages: await t('[data-testid="inventory-stock-pages"]'),
      rows: await page.locator('[data-testid="inventory-all-stock"] [data-testid="inventory-row"]').count(),
      open: await page.locator('[data-testid="inventory-all-stock"]').evaluate((d) => d.open).catch(() => null),
    });
    check(p, `riepilogo «${truth.shown} ingredienti»`, (out.summary ?? '').startsWith(`${truth.shown} ingredienti`), { ...out, expected: truth.shown });
    check(p, `«Mostra tutte le ${truth.recordedActive} scorte»`, out.all === `Mostra tutte le ${truth.recordedActive} scorte`, { ...out, expected: truth.recordedActive });
    if (p.includes('vista=tutti')) {
      const last = pagesOf(truth.recordedActive);
      const expectedRows = p.includes('999') ? truth.recordedActive - 50 * (last - 1) : Math.min(50, Math.max(0, truth.recordedActive - 50));
      check(p, `righe registrate della pagina = ${expectedRows}`, out.rows === expectedRows, { ...out, expected: expectedRows });
      check(p, 'dettaglio aperto', out.open === true, out);
      if (p.includes('999')) check(p, `ultima pagina = ${last}`, (out.pages ?? '').includes(String(last)), { ...out, expected: last });
    }
  }
  if (p.startsWith('/analytics')) {
    const metric = (label) => page.getByTestId('analytics-metric').filter({ hasText: label }).first();
    const ordersValue = await metric('Ordini in corso').getByTestId('analytics-metric-value').textContent().catch(() => null);
    const ordersNote = (await metric('Ordini in corso').textContent().catch(() => null))?.replace(/\s+/g, ' ') ?? null;
    const stockLine = (await page.locator('body').innerText()).split('\n').find((l) => /^\s*[\d.]+ ingredienti\s*$/.test(l)) ?? null;
    Object.assign(out, { ordersValue, ordersNote, stockLine });
    check(p, `ordini in corso = ${truth.openCount}`, digits(ordersValue) === truth.openCount, { ...out, expected: truth.openCount });
    check(p, `importi noti = €${truth.openKnown}`, Math.abs((euro(ordersNote) ?? NaN) - Number(truth.openKnown)) < 0.005, { ...out, expected: truth.openKnown });
    check(p, truth.openWithout > 0 ? '«di importi noti»' : '«totali»', (ordersNote ?? '').includes(truth.openWithout > 0 ? 'di importi noti' : 'totali'), out);
    check(p, `${truth.stockTotal} ingredienti`, digits(stockLine) === truth.stockTotal, { ...out, expected: truth.stockTotal });
  }
  console.log(JSON.stringify(out));
}
await b.close();
console.log(JSON.stringify({ truth }));
if (failures.length) {
  console.error(`scale-check: ${failures.length} asserzioni fallite`);
  for (const f of failures) console.error(JSON.stringify(f));
  process.exit(1);
}
console.log('scale-check: tutte le asserzioni superate');
