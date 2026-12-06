// e2e/perf/stall-diag.mjs <baseUrl> <N> <out.jsonl> — percorso 60 F0 (iPhone 14, WebKit): menu di servizio →
// Produzione → tocco rapido su Magazzino. Registra console ([RSC]/[R] ping della build strumentata),
// risposte RSC e, per ogni corsa, se le schede del Magazzino compaiono entro 10 s.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const e2e = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pw = await import(pathToFileURL(path.join(e2e, 'node_modules/@playwright/test/index.js')).href);
const { webkit, devices } = pw.default ?? pw;
const [base, nArg, out] = process.argv.slice(2);
const N = Number(nArg || 10);
const browser = await webkit.launch();
fs.writeFileSync(out, '');
let stalls = 0;
for (let i = 0; i < N; i++) {
  const ctx = await browser.newContext({ ...devices['iPhone 14'], storageState: path.join(e2e, '.auth/bakery.json') });
  const page = await ctx.newPage();
  const log = [];
  const t0 = { v: 0 };
  const at = () => (t0.v ? Date.now() - t0.v : -1);
  page.on('console', (m) => { const t = m.text(); if (/^\[(RSC|R)\]/.test(t)) log.push([at(), t]); });
  page.on('response', (r) => { const u = new URL(r.url()); if (r.request().headers()['rsc'] === '1') log.push([at(), `resp ${r.status()} ${u.pathname}${u.search} prefetch=${r.request().headers()['next-router-prefetch'] ?? '-'}`]); });
  page.on('requestfinished', (r) => { const u = new URL(r.url()); if (r.headers()['rsc'] === '1') log.push([at(), `done ${u.pathname}`]); });
  await page.goto(base + '/dashboard');
  const quick = page.getByRole('navigation', { name: 'Navigazione rapida' });
  await quick.getByRole('link').first().waitFor();
  await quick.getByRole('button', { name: 'Apri il menu di servizio' }).click();
  const service = page.getByRole('navigation', { name: 'Menu di servizio' });
  const ops = service.locator('details');
  await ops.locator('summary').click();
  await ops.getByRole('link', { name: 'Produzione' }).waitFor();
  log.push([at(), '--- clic Produzione']);
  await ops.getByRole('link', { name: 'Produzione' }).click();
  await page.waitForURL(/\/production$/);
  await service.waitFor({ state: 'detached' });
  t0.v = Date.now();
  log.push([0, '--- tocco Magazzino']);
  await quick.getByRole('link', { name: /Magazzino/ }).click();
  let ok = true;
  try { await page.getByTestId('warehouse-tabs').waitFor({ timeout: 10_000 }); } catch { ok = false; stalls++; }
  const url = new URL(page.url()).pathname;
  const h1 = await page.locator('main h1').first().textContent().catch(() => null);
  fs.appendFileSync(out, JSON.stringify({ i, ok, url, h1, log }) + '\n');
  console.log(`${i} ${ok ? 'ok' : 'STALLO'} url=${url} h1=${h1}`);
  await ctx.close();
}
console.log(JSON.stringify({ N, stalls }));
await browser.close();
