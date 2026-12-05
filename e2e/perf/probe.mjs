// Sonda rapida: login, poi per ogni percorso N aperture a freddo (navigazione completa) con marcatore nel proxy.
// node e2e/perf/probe.mjs <baseURL> <email> <password> <runs> <path...>
import { chromium } from '@playwright/test';
const [base, email, password, runsArg, ...paths] = process.argv.slice(2);
const runs = Number(runsArg);
const mark = (label) => fetch(`http://127.0.0.1:57399/__perf/mark?label=${encodeURIComponent(label)}`, { method: 'POST' });
const browser = await chromium.launch();
const page = await browser.newPage({ javaScriptEnabled: process.env.PROBE_NOJS !== "1", locale: 'it-IT', timezoneId: 'Europe/Rome' });
await page.goto(`${base}/login`);
await page.getByLabel('Email').fill(email);
await page.getByLabel('Password').fill(password);
await page.getByRole('button', { name: 'Accedi' }).click();
await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 45000 });
for (const p of paths) {
  const times = [];
  for (let i = 0; i < runs; i++) {
    await mark(`${p}#${i}`);
    const t0 = Date.now();
    const resp = await page.goto(`${base}${p}`, { waitUntil: 'load' });
    const ttfb = await page.evaluate(() => { const n = performance.getEntriesByType('navigation')[0]; return { ttfb: Math.round(n.responseStart - n.requestStart), done: Math.round(n.responseEnd - n.requestStart), load: Math.round(n.loadEventEnd - n.startTime), size: n.transferSize }; });
    times.push({ status: resp?.status(), wall: Date.now() - t0, ...ttfb });
  }
  await mark('idle');
  const s = (k) => times.map((t) => t[k]).sort((a, b) => a - b);
  const med = (k) => s(k)[Math.floor(runs / 2)];
  console.log(JSON.stringify({ path: p, runs, status: times[0].status, ttfb_med: med('ttfb'), ttfb_min: s('ttfb')[0], ttfb_max: s('ttfb').at(-1), html_done_med: med('done'), load_med: med('load'), bytes: times[0].size }));
}
await browser.close();
