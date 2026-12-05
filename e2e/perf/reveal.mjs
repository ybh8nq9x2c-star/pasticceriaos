// node e2e/perf/reveal.mjs <base> <email> <pw> <path> <css> <runs> — caricamento completo: quando il contenuto
// ARRIVA nel documento (anche nascosto, in streaming) e quando diventa VISIBILE. Tempi dall’inizio della navigazione.
import { chromium } from '@playwright/test';
const [base, email, password, p, css, runs] = process.argv.slice(2);
const b = await chromium.launch(); const ctx = await b.newContext(); const page = await ctx.newPage();
await page.goto(`${base}/login`); await page.getByLabel('Email').fill(email); await page.getByLabel('Password').fill(password);
await page.getByRole('button', { name: 'Accedi' }).click(); await page.waitForURL((u) => !u.pathname.startsWith('/login'));
await ctx.addInitScript((sel) => {
  const t0 = 0; const w = window; // tempi dall’inizio della navigazione (performance.timeOrigin), confrontabili tra build w.__r = {};
  const tick = () => {
    const el = document.querySelector(sel);
    if (el && w.__r.arrived === undefined) w.__r.arrived = Math.round(performance.now() - t0);
    if (el && w.__r.visible === undefined) { const r = el.getBoundingClientRect(); if (r.width > 0 && r.height > 0) w.__r.visible = Math.round(performance.now() - t0); }
    if (w.__r.fallback === undefined && document.querySelector('[aria-busy="true"]')) w.__r.fallback = Math.round(performance.now() - t0);
    if (w.__r.visible === undefined) requestAnimationFrame(tick);
  };
  new MutationObserver(tick).observe(document, { subtree: true, childList: true }); requestAnimationFrame(tick);
}, css);
const out = [];
for (let i = 0; i < Number(runs); i++) { await page.goto(`${base}${p}`, { waitUntil: 'commit' }); await page.waitForFunction(() => window.__r?.visible !== undefined, null, { timeout: 30000 }); out.push(await page.evaluate(() => window.__r)); }
console.log(p, JSON.stringify(out));
await b.close();
