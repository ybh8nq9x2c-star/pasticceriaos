// node e2e/perf/status.mjs <base> <email> <pw> <path…> — stato HTTP senza seguire i redirect, e URL finale nel browser.
import { chromium } from '@playwright/test';
const [base, email, password, ...paths] = process.argv.slice(2);
const b = await chromium.launch(); const ctx = await b.newContext(); const page = await ctx.newPage();
await page.goto(`${base}/login`); await page.getByLabel('Email').fill(email); await page.getByLabel('Password').fill(password);
await page.getByRole('button', { name: 'Accedi' }).click(); await page.waitForURL((u) => !u.pathname.startsWith('/login'));
for (const p of paths) {
  const r = await ctx.request.get(`${base}${p}`, { maxRedirects: 0 });
  await page.goto(`${base}${p}`); await page.waitForLoadState('networkidle').catch(() => undefined);
  const h1 = (await page.locator('h1').first().textContent({ timeout: 3000 }).catch(() => null))?.trim();
  console.log(JSON.stringify({ p, status: r.status(), location: r.headers().location ?? null, final: page.url().replace(base, ''), h1 }));
}
await b.close();
