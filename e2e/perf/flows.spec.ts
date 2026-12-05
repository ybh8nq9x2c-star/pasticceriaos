// =============================================================================
// e2e/perf/flows.spec.ts — percorsi misurati della sessione prestazioni (non è la suite).
//
// Lanciato da `e2e/perf/run.sh test base|work -- perf/flows.spec.ts` con
// E2E_PW_CONFIG=./perf/playwright.config.ts. Ogni percorso gira RUNS volte con gli
// stessi dati e lo stesso ritardo per richiesta del proxy (PERF_DELAY_MS, impostato
// sul proxy prima di ogni giro). Per ogni passo:
//   - visualMs: primo cambiamento visibile dopo il tocco (URL o documento modificato);
//   - usableMs: l'elemento che serve al passo dopo è visibile E abilitato (rilevato a
//     ogni fotogramma con requestAnimationFrame, nella pagina);
//   - longTasks: somma dei task > 50 ms del browser durante il passo (stesso documento).
// Il proxy registra il marcatore `<percorso>/<passo>#<giro>`: richieste Supabase per passo.
// Uscita: $PERF_OUT/<etichetta>.json (mediana, minimo, massimo; nessun percentile sotto 40 campioni).
// =============================================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, type Locator, type Page } from '@playwright/test';

const RUNS = Number(process.env.PERF_RUNS ?? 10);
const DELAY = Number(process.env.PERF_DELAY_MS ?? 0);
const LABEL = process.env.PERF_LABEL ?? 'run';
const OUT = process.env.PERF_OUT ?? path.resolve(__dirname, '..', 'artifacts', 'perf');
const PROXY = 'http://127.0.0.1:57399';
const EMAIL = process.env.E2E_BAKERY_EMAIL ?? '';
const PASSWORD = process.env.E2E_BAKERY_PASSWORD ?? '';
const SEARCH = process.env.PERF_SEARCH || 'Ingrediente 0001';

interface Step { label: string; visualMs: number; usableMs: number; longTaskMs: number }
const results: Record<string, Step[][]> = {};

test.describe.configure({ mode: 'default' });
test.skip(!EMAIL, 'solo sullo stack perf (e2e/perf/run.sh)');

const mark = (label: string) => fetch(`${PROXY}/__perf/mark?label=${encodeURIComponent(label)}`, { method: 'POST' }).catch(() => undefined);

test.beforeAll(async () => {
  await fetch(`${PROXY}/__perf/delay?ms=${DELAY}`, { method: 'POST' });
});

async function armLongTasks(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __lt?: number; __ltObs?: PerformanceObserver };
    if (w.__ltObs) { w.__lt = 0; return; }
    w.__lt = 0;
    w.__ltObs = new PerformanceObserver((list) => { for (const e of list.getEntries()) w.__lt = (w.__lt ?? 0) + e.duration; });
    w.__ltObs.observe({ type: 'longtask', buffered: false });
  }).catch(() => undefined);
}

/**
 * Un passo: azione → primo cambiamento (URL o DOM) → bersaglio utilizzabile.
 * I tempi sono presi da Node attorno ad attese con polling a fotogramma: includono
 * il costo del protocollo (pochi ms), uguale prima e dopo.
 */
/** Bersaglio cercato nella pagina a ogni fotogramma: selettore CSS e, facoltativo, testo. */
interface Target { css: string; text?: string }

/**
 * Un passo: azione → primo cambiamento (URL o DOM) → bersaglio visibile e abilitato.
 * L'attesa è una sola funzione nella pagina con polling a fotogramma (le attese dei
 * locator di Playwright riprovano a gradini fino a 1 s e gonfierebbero i tempi).
 * Dopo una navigazione completa la funzione riparte sul documento nuovo.
 */
async function step(page: Page, flow: string, run: number, steps: Step[], label: string, act: () => Promise<unknown>, target: Target): Promise<void> {
  await armLongTasks(page);
  const urlBefore = page.url();
  await page.evaluate(() => {
    const w = window as unknown as { __mut?: boolean; __mo?: MutationObserver };
    w.__mut = false; w.__mo?.disconnect();
    w.__mo = new MutationObserver(() => { w.__mut = true; });
    w.__mo.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
  });
  await mark(`${flow}/${label}#${run}`);
  const t0 = Date.now();
  await act();
  const visual = page.waitForFunction((before) => location.href !== before || (window as unknown as { __mut?: boolean }).__mut === true, urlBefore, { polling: 'raf', timeout: 45_000 })
    .then(() => Date.now() - t0).catch(() => Date.now() - t0);
  await page.waitForFunction(({ css, text }) => {
    for (const el of Array.from(document.querySelectorAll(css))) {
      if (text && !(el.textContent ?? '').includes(text)) continue;
      const r = (el as HTMLElement).getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && !(el as HTMLButtonElement).disabled && getComputedStyle(el).visibility !== 'hidden') return true;
    }
    return false;
  }, target, { polling: 'raf', timeout: 45_000 }).catch((e: Error) => { throw new Error(`[${flow}/${label}] ${target.css} non trovato su ${page.url()}: ${e.message}`); });
  const usableMs = Date.now() - t0;
  const visualMs = Math.min(await visual, usableMs);
  const longTaskMs = Math.round(await page.evaluate(() => (window as unknown as { __lt?: number }).__lt ?? 0).catch(() => 0));
  steps.push({ label, visualMs, usableMs, longTaskMs });
  await mark('idle');
}

async function login(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 45_000 });
}

const nav = (page: Page) => page.getByRole('complementary', { name: 'Navigazione principale' });

/** Voce del menu laterale; «Operativo» è richiudibile: si apre prima (non misurato). */
async function menu(page: Page, name: string): Promise<Locator> {
  const link = nav(page).getByRole('link', { name, exact: true });
  if (!(await link.isVisible())) await nav(page).locator('summary[aria-label="Operativo"]').click();
  await link.waitFor({ state: 'visible' });
  return link;
}

function record(flow: string, steps: Step[]): void { (results[flow] ??= []).push(steps); }

test('1 · prima apertura e ritorno alla home', async ({ page }) => {
  await login(page);
  for (let i = 0; i < RUNS; i++) {
    const steps: Step[] = [];
    await page.goto('/help');
    await step(page, 'home', i, steps, 'apertura diretta /dashboard', () => page.goto('/dashboard', { waitUntil: 'commit' }), { css: 'h1', text: 'Oggi' });
    await step(page, 'home', i, steps, 'menu → Magazzino', async () => (await menu(page, 'Magazzino')).click(), { css: '#stock-search-q' });
    await step(page, 'home', i, steps, 'menu → Oggi (ritorno)', async () => (await menu(page, 'Oggi')).click(), { css: 'h1', text: 'Oggi' });
    record('1-home', steps);
  }
});

test('2 · home → magazzino → ricerca → scheda', async ({ page }) => {
  await login(page);
  for (let i = 0; i < RUNS; i++) {
    const steps: Step[] = [];
    await page.goto('/dashboard');
    await page.getByRole('heading', { level: 1, name: /Oggi/ }).waitFor();
    await step(page, 'stock', i, steps, 'menu → Magazzino', async () => (await menu(page, 'Magazzino')).click(), { css: '#stock-search-q' });
    await page.locator('#stock-search-q').fill(SEARCH);
    await step(page, 'stock', i, steps, 'invio ricerca', () => page.locator('#stock-search-q').press('Enter'), { css: '[data-testid="stock-search-results"] a' });
    await step(page, 'stock', i, steps, 'apri scheda', () => page.locator('[data-testid="stock-search-results"] a:visible').first().click(), { css: '[data-testid="stock-answer"] h1' });
    record('2-stock', steps);
  }
});

test('3 · documenti filtrati e dettaglio ordine', async ({ page }) => {
  await login(page);
  for (let i = 0; i < RUNS; i++) {
    const steps: Step[] = [];
    await page.goto('/dashboard');
    await page.getByRole('heading', { level: 1, name: /Oggi/ }).waitFor();
    await step(page, 'docs', i, steps, 'apri /documents', () => page.goto('/documents', { waitUntil: 'commit' }), { css: '[data-testid="documents-search"] button[type="submit"]' });
    await page.getByTestId('documents-search').locator('select[name="tipo"]').selectOption('invoice');
    await step(page, 'docs', i, steps, 'filtro tipo=fattura', () => page.getByTestId('documents-search').getByRole('button', { name: 'Cerca' }).click(), { css: '[data-testid="documents-search"] a', text: 'Azzera' });
    await step(page, 'docs', i, steps, 'apri /orders', () => page.goto('/orders', { waitUntil: 'commit' }), { css: 'main a[href^="/orders/"]:not([href="/orders/new"])' });
    await step(page, 'docs', i, steps, 'apri dettaglio ordine', () => page.locator('main a[href^="/orders/"]:not([href="/orders/new"]):visible').first().click(), { css: '[data-testid="order-block-atto"]' });
    record('3-docs', steps);
  }
});

test('4 · analytics iniziale e cambio periodo', async ({ page }) => {
  await login(page);
  for (let i = 0; i < RUNS; i++) {
    const steps: Step[] = [];
    await page.goto('/dashboard');
    await page.getByRole('heading', { level: 1, name: /Oggi/ }).waitFor();
    await step(page, 'analytics', i, steps, 'menu → Analisi', async () => (await menu(page, 'Analytics')).click(), { css: '[data-testid="sales-period-7g"]' });
    await step(page, 'analytics', i, steps, 'periodo → 7 giorni', () => page.locator('[data-testid="sales-period-7g"]').click(), { css: '[data-testid="sales-period-7g"][aria-current="true"]' });
    await step(page, 'analytics', i, steps, 'periodo → 30 giorni', () => page.locator('[data-testid="sales-period-30g"]').click(), { css: '[data-testid="sales-period-30g"][aria-current="true"]' });
    record('4-analytics', steps);
  }
});

test.afterAll(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const stat = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return { med: s[Math.floor(s.length / 2)], min: s[0], max: s[s.length - 1], n: s.length }; };
  const summary = Object.fromEntries(Object.entries(results).map(([flow, runs]) => [flow, runs[0].map((st, k) => ({
    step: st.label,
    visual: stat(runs.map((r) => r[k]?.visualMs ?? NaN).filter(Number.isFinite)),
    usable: stat(runs.map((r) => r[k]?.usableMs ?? NaN).filter(Number.isFinite)),
    longTaskMs: stat(runs.map((r) => r[k]?.longTaskMs ?? NaN).filter(Number.isFinite)),
  }))]));
  fs.writeFileSync(path.join(OUT, `${LABEL}.json`), JSON.stringify({ label: LABEL, delayMs: DELAY, runs: RUNS, summary }, null, 1));
});
