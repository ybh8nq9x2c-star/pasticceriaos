// =============================================================================
// scripts/staging/b1b2-throttled.mjs — B1/B2 su BUILD DI PRODUZIONE con rete e CPU
// rallentate (Chiusura P0, verifica di chiusura 4). Ripete N volte:
//   B1  click lista ricette → dettaglio ricetta (navigazione client);
//   B2  salvataggio di una bozza del piano e lettura dell'esito in pagina.
// Rifiuta di partire su un host che non sia locale o di staging dichiarato.
// Credenziali SOLO da variabili d'ambiente (mai su file):
//   STAGING_URL=https://staging.… STAGING_EMAIL=… STAGING_PASSWORD=… \
//     node scripts/staging/b1b2-throttled.mjs [N=20] [profilo=slow|fast3g]
// =============================================================================
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pw = await import(pathToFileURL(path.join(here, '../../e2e/node_modules/@playwright/test/index.js')).href);
const { chromium } = pw.default ?? pw;

const base = process.env.STAGING_URL ?? '';
const host = (() => { try { return new URL(base).hostname; } catch { return ''; } })();
const allowed = /^(localhost|127\.0\.0\.1)$/.test(host) || /(^|[.-])(staging|preview|qa|test)([.-]|$)/.test(host) || host.endsWith('.test');
if (!allowed) {
  console.error(`✗ host non ammesso: «${host || base}». Solo locale o staging (es. staging.<dominio>). Mai produzione.`);
  process.exit(2);
}
if (!process.env.STAGING_EMAIL || !process.env.STAGING_PASSWORD) {
  console.error('✗ servono STAGING_EMAIL e STAGING_PASSWORD (account di test di staging)');
  process.exit(2);
}
const N = Number(process.argv[2] || 20);
const PROFILES = {
  slow: { offline: false, latency: 400, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (200 * 1024) / 8, cpu: 4 },
  fast3g: { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8, cpu: 2 },
};
const prof = PROFILES[process.argv[3] ?? 'slow'] ?? PROFILES.slow;

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'it-IT' });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
await page.goto(new URL('/login', base).href);
await page.getByLabel('Email').fill(process.env.STAGING_EMAIL);
await page.getByLabel('Password').fill(process.env.STAGING_PASSWORD);
await page.getByRole('button', { name: 'Accedi' }).click();
await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 60_000 });
await cdp.send('Network.enable');
await cdp.send('Network.emulateNetworkConditions', prof);
await cdp.send('Emulation.setCPUThrottlingRate', { rate: prof.cpu });

const out = { profile: process.argv[3] ?? 'slow', N, b1: { ok: 0, stall: 0 }, b2: { ok: 0, stall: 0 } };
await page.goto(new URL('/recipes', base).href);
const hrefs = await page.locator('main a[href^="/recipes/"]').evaluateAll((as) =>
  as.map((a) => a.getAttribute('href')).filter((h) => /^\/recipes\/[0-9a-f-]{36}$/.test(h)));
if (hrefs.length === 0) console.warn('! nessuna ricetta in lista: B1 non misurabile su questo ambiente');
for (let i = 0; i < N; i++) {
  if (hrefs.length) {
    const href = hrefs[i % hrefs.length];
    await page.goto(new URL('/recipes', base).href);
    await page.locator(`main a[href="${href}"]`).first().click();
    try { await page.waitForURL((u) => u.pathname === href, { timeout: 30_000 }); out.b1.ok++; } catch { out.b1.stall++; }
  }
  await page.goto(new URL('/production/new', base).href);
  // Idratazione completata prima di scrivere: il banner di ripresa compare solo dopo
  // (finché non si decide «Riparti/Scarta» la bozza non si sovrascrive, per progetto V5).
  await page.waitForLoadState('networkidle', { timeout: 90_000 });
  const banner = page.getByTestId('draft-resume');
  if (await banner.count()) await banner.getByRole('button', { name: 'Riparti dalla bozza' }).click();
  await page.getByLabel(/^Note/).fill(`B2 staging ${Date.now()}`);
  try {
    await page.getByTestId('draft-saved-note').filter({ hasText: /Bozza salvata|Bozza non salvata/ }).waitFor({ timeout: 40_000 });
    out.b2.ok++;
  } catch { out.b2.stall++; }
}
console.log(JSON.stringify(out));
await browser.close();
process.exit(out.b1.stall + out.b2.stall > 0 ? 1 : 0);
