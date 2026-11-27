// B1: N click reali dalla lista ricette verso le ricette, contro l'app locale
// (scripts/e2e/local.sh). Stampa quante navigazioni si completano. Uso: node repeat-nav.mjs [N]
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const e2e = path.join(here, '../../../e2e');
const pw = await import(pathToFileURL(path.join(e2e, 'node_modules/@playwright/test/index.js')).href);
const { chromium } = pw.default ?? pw;

const N = Number(process.argv[2] || 20);
const browser = await chromium.launch();
const ctx = await browser.newContext({ storageState: path.join(e2e, '.auth/bakery.json') });
const page = await ctx.newPage();
let ok = 0;
let stall = 0;
await page.goto('http://localhost:3000/recipes');
const hrefs = await page
  .locator('main a[href^="/recipes/"]')
  .evaluateAll((as) => as.map((a) => a.getAttribute('href')).filter((h) => /^\/recipes\/[0-9a-f-]{36}$/.test(h)));
for (let i = 0; i < N; i++) {
  const href = hrefs[i % hrefs.length];
  await page.goto('http://localhost:3000/recipes');
  await page.waitForLoadState('networkidle');
  await page.locator(`main a[href="${href}"]`).first().click();
  try {
    await page.waitForURL((u) => u.pathname === href, { timeout: 8000 });
    await page.getByTestId('recipe-cost-card').waitFor({ timeout: 8000 });
    ok++;
  } catch {
    stall++;
  }
}
console.log(JSON.stringify({ N, ok, stall, recipes: hrefs.length }));
await browser.close();
