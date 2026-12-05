// node e2e/perf/peek.mjs <base> <email> <pw> <path> <regex>  — testo della pagina che corrisponde
import { chromium } from '@playwright/test';
const [base, email, password, p, re] = process.argv.slice(2);
const b = await chromium.launch(); const page = await b.newPage();
await page.goto(`${base}/login`); await page.getByLabel('Email').fill(email); await page.getByLabel('Password').fill(password);
await page.getByRole('button', { name: 'Accedi' }).click(); await page.waitForURL((u) => !u.pathname.startsWith('/login'));
await page.goto(`${base}${p}`, { waitUntil: 'networkidle' });
const text = await page.locator('body').innerText();
console.log([...new Set(text.split('\n').filter((l) => new RegExp(re, 'i').test(l)))].slice(0, 15).join('\n'));
await b.close();
