import { chromium } from '@playwright/test';
const [base, email, password, p, sel] = process.argv.slice(2);
const b = await chromium.launch(); const page = await b.newPage();
await page.goto(`${base}/login`); await page.getByLabel('Email').fill(email); await page.getByLabel('Password').fill(password);
await page.getByRole('button', { name: 'Accedi' }).click(); await page.waitForURL((u) => !u.pathname.startsWith('/login'));
await page.goto(`${base}${p}`, { waitUntil: 'networkidle' });
console.log((await page.locator(sel).first().innerText().catch((e) => 'ERR ' + e.message)).slice(0, 1500));
await b.close();
