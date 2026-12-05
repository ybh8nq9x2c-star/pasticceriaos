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
import { execFileSync } from 'node:child_process';
import { test, type Locator, type Page } from '@playwright/test';

const RUNS = Number(process.env.PERF_RUNS ?? 10);
const DELAY = Number(process.env.PERF_DELAY_MS ?? 0);
const LABEL = process.env.PERF_LABEL ?? 'run';
const OUT = process.env.PERF_OUT ?? path.resolve(__dirname, '..', 'artifacts', 'perf');
const PROXY = 'http://127.0.0.1:57399';
const EMAIL = process.env.E2E_BAKERY_EMAIL ?? '';
const PASSWORD = process.env.E2E_BAKERY_PASSWORD ?? '';
const SEARCH = process.env.PERF_SEARCH || 'Ingrediente 0001';
const RECEIPT = process.env.PERF_RECEIPT ?? '';
const ORG = process.env.PERF_ORG ?? '';
const DB_CONTAINER = process.env.PERF_DB_CONTAINER ?? 'supabase_db_bakeryos-perf';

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

test('5 · ricevimento: apertura, modifica riga, salvataggio', async ({ page }) => {
  test.skip(!RECEIPT, 'PERF_RECEIPT non impostato');
  await login(page);
  for (let i = 0; i < RUNS; i++) {
    const steps: Step[] = [];
    await page.goto('/receipts');
    await step(page, 'receipt', i, steps, 'apri ricevimento', () => page.goto(`/receipts/${RECEIPT}`, { waitUntil: 'commit' }), { css: 'section[aria-label="Righe del ricevimento"] input[inputmode="decimal"]' });
    const qty = page.locator('section[aria-label="Righe del ricevimento"] input[inputmode="decimal"]').first();
    // Un valore sempre diverso da quello salvato: la riga deve risultare modificata.
    const current = Number((await qty.inputValue()).replace(',', '.')) || 0;
    await qty.fill(String((Math.round(current) % 20) + 1));
    // Conferma del server: «Salvato nella bozza» compare solo con l'esito della Server Action.
    await step(page, 'receipt', i, steps, 'salva riga all’uscita dal campo (conferma server)', () => qty.press('Tab'), { css: 'p', text: 'Salvato nella bozza' });
    record('5-receipt', steps);
  }
});

/**
 * Bozza nuova per ogni giro della conferma (la conferma la chiude): una riga abbinata a un
 * ingrediente, quantità ricevuta valorizzata, nessun ordine. Stack perf, dati sintetici.
 */
function freshDraftReceipt(): string {
  const sql = `with src as (select r.supplier_id, r.created_by, l.product_id, l.raw_product_name, l.unit from purchase_receipts r join purchase_receipt_lines l on l.receipt_id = r.id where r.id = '${RECEIPT}' limit 1),
    rec as (insert into purchase_receipts (organization_id, mode, status, supplier_id, created_by) select '${ORG}', 'bakery', 'draft', supplier_id, created_by from src returning id),
    lin as (insert into purchase_receipt_lines (receipt_id, product_id, raw_product_name, qty_received, unit, line_status) select rec.id, src.product_id, src.raw_product_name, 3, src.unit, 'matched' from rec, src returning receipt_id)
    select receipt_id from lin`;
  return execFileSync('docker', ['exec', DB_CONTAINER, 'psql', '-U', 'postgres', '-At', '-c', sql], { encoding: 'utf8' }).trim().split('\n')[0];
}

test('5b · ricevimento: conferma e aggiorna magazzino', async ({ page }) => {
  test.skip(!RECEIPT || !ORG, 'PERF_RECEIPT o PERF_ORG non impostati');
  await login(page);
  for (let i = 0; i < RUNS; i++) {
    const steps: Step[] = [];
    const id = freshDraftReceipt();
    await page.goto(`/receipts/${id}`);
    const confirm = page.getByRole('button', { name: 'Conferma e aggiorna magazzino' });
    await confirm.waitFor();
    // Esito del server (messaggio della Server Action), poi la pagina riletta mostra il ricevimento chiuso.
    await step(page, 'confirm', i, steps, 'conferma (esito server)', () => confirm.click(), { css: 'p.bg-success-light[role="status"]' });
    record('5b-confirm', steps);
  }
});

/**
 * Scrittura «dal canale» simulata sullo stack perf: crea o elimina il piano di oggi della
 * pasticceria sintetica direttamente nel DB locale (come farebbe l'agente), e restituisce lo
 * stato che la home deve mostrare dopo. Mai su altri stack: il container è quello perf.
 */
function channelWrite(): 'draft' | 'empty' {
  const sql = `with d as (delete from production_plans where organization_id = '${ORG}' and plan_date = (now() at time zone 'Europe/Rome')::date returning 1)
    insert into production_plans (organization_id, plan_date) select '${ORG}', (now() at time zone 'Europe/Rome')::date where not exists (select 1 from d) returning 'draft'`;
  const out = execFileSync('docker', ['exec', DB_CONTAINER, 'psql', '-U', 'postgres', '-At', '-c', sql], { encoding: 'utf8' });
  return out.includes('draft') ? 'draft' : 'empty';
}

test('6 · canale → home già aperta', async ({ page }) => {
  test.skip(!ORG, 'PERF_ORG non impostato');
  await login(page);
  await page.goto('/dashboard');
  await page.locator('[data-testid="home-plan"]').waitFor();
  for (let i = 0; i < RUNS; i++) {
    // Scarto casuale rispetto al giro di polling (8 s): la scrittura cade in un punto qualsiasi del ciclo.
    await page.waitForTimeout(500 + Math.floor(Math.random() * 8000));
    await mark(`channel/scrittura → home aggiornata#${i}`);
    const expected = channelWrite();
    const t0 = Date.now();
    await page.waitForFunction((state) => document.querySelector(`[data-testid="home-plan"][data-state="${state}"]`) !== null, expected, { polling: 'raf', timeout: 60_000 });
    const ms = Date.now() - t0;
    await mark('idle');
    record('6-channel', [{ label: 'scrittura → home aggiornata', visualMs: ms, usableMs: ms, longTaskMs: 0 }]);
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
    samples: runs.map((r) => r[k]?.usableMs ?? null),
  }))]));
  fs.writeFileSync(path.join(OUT, `${LABEL}.json`), JSON.stringify({ label: LABEL, delayMs: DELAY, runs: RUNS, summary }, null, 1));
});
