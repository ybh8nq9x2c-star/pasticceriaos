// node e2e/perf/pulse.mjs <base> <email> <pw> <runs> [path=/api/home/pulse] — tempi di una route autenticata (cookie della sessione).
import { chromium } from '@playwright/test';
const [base, email, password, runsArg, p = '/api/home/pulse'] = process.argv.slice(2);
const mark = (label) => fetch(`http://127.0.0.1:57399/__perf/mark?label=${encodeURIComponent(label)}`, { method: 'POST' });
const b = await chromium.launch(); const ctx = await b.newContext(); const page = await ctx.newPage();
await page.goto(`${base}/login`); await page.getByLabel('Email').fill(email); await page.getByLabel('Password').fill(password);
await page.getByRole('button', { name: 'Accedi' }).click(); await page.waitForURL((u) => !u.pathname.startsWith('/login'));
const ts = [];
for (let i = 0; i < Number(runsArg); i++) { await mark(`${p}#${i}`); const t0 = performance.now(); const r = await ctx.request.get(`${base}${p}`); await r.body(); ts.push(Math.round(performance.now() - t0)); }
await mark('idle'); ts.sort((a, b) => a - b);
console.log(JSON.stringify({ path: p, n: ts.length, med: ts[Math.floor(ts.length / 2)], min: ts[0], max: ts.at(-1) }));
await b.close();
