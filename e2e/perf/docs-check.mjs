// node e2e/perf/docs-check.mjs <base> <email> <pw> <path…> — per ogni indirizzo: righe, paginazione, filtri, errori.
import { chromium } from '@playwright/test';
const [base, email, password, ...paths] = process.argv.slice(2);
const b = await chromium.launch(); const page = await b.newPage();
await page.goto(`${base}/login`); await page.getByLabel('Email').fill(email); await page.getByLabel('Password').fill(password);
await page.getByRole('button', { name: 'Accedi' }).click(); await page.waitForURL((u) => !u.pathname.startsWith('/login'));
for (const p of paths) {
  const res = await page.goto(`${base}${p}`);
  const txt = async (sel) => (await page.locator(sel).first().textContent({ timeout: 2000 }).catch(() => null))?.replace(/\s+/g, ' ').trim() ?? null;
  await page.locator('[data-testid="documents-pages"], [data-testid="documents-empty"]').first().waitFor({ timeout: 15000 }).catch(() => undefined);
  const rows = await page.locator('main table tbody tr').count();
  const numbers = (await page.locator('main table tbody tr').allTextContents()).map((t) => t.match(/(PERF-[A-Z]-\d+|FT\S*)/)?.[0]).filter(Boolean).slice(0, 4);
  console.log(JSON.stringify({ p, status: res?.status(), rows, numbers, pages: await txt('[data-testid="documents-pages"]'), filter: await txt('[data-testid="documents-status-filter"]'), empty: await txt('[data-testid="documents-empty"]'), error: await txt('h1, h2') }));
}
await b.close();
