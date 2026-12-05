// node e2e/perf/scale-check.mjs <base> <email> <pw> — testi chiave di /orders, /inventory, /analytics a livello L
import { chromium } from '@playwright/test';
const [base, email, password] = process.argv.slice(2);
const b = await chromium.launch(); const page = await b.newPage();
await page.goto(`${base}/login`); await page.getByLabel('Email').fill(email); await page.getByLabel('Password').fill(password);
await page.getByRole('button', { name: 'Accedi' }).click(); await page.waitForURL((u) => !u.pathname.startsWith('/login'));
const t = async (sel) => (await page.locator(sel).first().textContent({ timeout: 3000 }).catch(() => null))?.replace(/\s+/g, ' ').trim() ?? null;
const paths = [
  '/orders', '/orders?pagina=2', '/orders?pagina=34', '/orders?pagina=67', '/orders?pagina=999',
  '/orders?stato=in_arrivo', '/orders?stato=ricevuti&pagina=999', '/orders?q=Fornitore%201', '/orders?q=fornitore', '/orders?q=nessun-fornitore-cosi',
  '/inventory', '/inventory?vista=tutti&pagina=2', '/inventory?vista=tutti&pagina=999', '/analytics',
];
for (const p of paths) {
  const res = await page.goto(`${base}${p}`, { waitUntil: 'networkidle' });
  const out = { p, status: res?.status() };
  if (p.startsWith('/orders')) Object.assign(out, {
    subtitle: await t('main header p, main p.text-sm'),
    filter: await t('[data-testid="orders-status-filter"]'),
    pages: await t('[data-testid="orders-pages"]'),
    rows: await page.locator('main table tbody tr:visible').count(),
    storico: await t('main .hidden.md\\:block details summary'),
    empty: await t('[data-testid="orders-empty-filter"]'), broad: await t('[data-testid="orders-search-broad"]'),
    nothingToDo: await page.getByText('Nessun ordine da gestire').filter({ visible: true }).count(),
  });
  if (p.startsWith('/inventory')) Object.assign(out, {
    summary: await t('[data-testid="inventory-block-quanto-ho"] p.text-sm'),
    all: await t('[data-testid="inventory-all-stock"] summary'),
    pages: await t('[data-testid="inventory-stock-pages"]'),
    rows: await page.locator('[data-testid="inventory-row"]').count(),
    open: await page.locator('[data-testid="inventory-all-stock"]').evaluate((d) => d.open).catch(() => null),
  });
  if (p.startsWith('/analytics')) Object.assign(out, { ingredienti: (await page.locator('body').innerText()).split('\n').filter((l) => /ingredienti/.test(l)).slice(0, 4) });
  console.log(JSON.stringify(out));
}
await b.close();
