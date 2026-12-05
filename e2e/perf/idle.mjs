// node e2e/perf/idle.mjs <base> <email> <pw> <secondi> — home aperta senza scritture: il proxy marca la finestra.
import { chromium } from '@playwright/test';
const [base, email, password, secs] = process.argv.slice(2);
const mark = (label) => fetch(`http://127.0.0.1:57399/__perf/mark?label=${encodeURIComponent(label)}`, { method: 'POST' });
const b = await chromium.launch(); const page = await b.newPage();
await page.goto(`${base}/login`); await page.getByLabel('Email').fill(email); await page.getByLabel('Password').fill(password);
await page.getByRole('button', { name: 'Accedi' }).click(); await page.waitForURL((u) => !u.pathname.startsWith('/login'));
await page.goto(`${base}/dashboard`); await page.locator('[data-testid="home-plan"]').waitFor(); await page.waitForTimeout(3000);
await mark('idle-home'); await page.waitForTimeout(Number(secs) * 1000); await mark('idle');
await b.close();
