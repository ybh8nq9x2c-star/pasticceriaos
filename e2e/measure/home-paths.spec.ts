// =============================================================================
// e2e/measure/home-paths.spec.ts — passaggi e attese dei tre percorsi del mattino.
//
//   1. comunico il piano in chat e lo ritrovo sul sito;
//   2. apro dalla home un'attività e la risolvo;
//   3. risalgo dal costo incompleto all'ingrediente che manca.
//
// Si lancia due volte con gli stessi dati (e2e/helpers/home-fixtures.ts), sullo
// stesso profilo: `scripts/e2e/local.sh measure before` sull'app di partenza e
// `measure after` sull'app nuova. Ogni percorso gira RUNS volte; il rapporto
// (reports/home-paths/<modo>-<profilo>.json) riporta mediana, minimo e massimo.
// Per ogni tocco si distinguono: la prima risposta visiva (prima modifica del
// documento dopo il tocco) e il momento in cui l'esito è sullo schermo — per le
// scritture, l'esito confermato dal server. «Sullo schermo» vuol dire che la
// cosa che serve al passo dopo è nel documento: l'istante lo segna la pagina
// stessa (MutationObserver), non le attese di Playwright, che riprovano a
// gradini (20/50/100/500 ms) e arrotonderebbero ogni attesa per eccesso.
// Non fa parte della suite: misura, non collauda.
// =============================================================================

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { HOME_OWNER, HOME_VIEWER, TELEGRAM_OWNER } from '../helpers/accounts';
import { login } from '../helpers/flows';
import { clearTodayPlan, countTodayPlans, freshHomeWorld, homeFixturesAvailable, telegramHomeWorld } from '../helpers/home-fixtures';
import { confirmOf, TelegramSim, telegramSimAvailable, textOf } from '../helpers/telegram-sim';

const MODE = process.env.HOME_PATHS_MODE === 'before' ? 'before' : 'after';
const OUT = process.env.HOME_PATHS_OUT ?? path.resolve(__dirname, '..', 'artifacts', 'home-paths');
const TG_ORG = process.env.E2E_TELEGRAM_ORG_ID ?? '';
const RUNS = 3;

interface Tap { label: string; visualMs: number | null; doneMs: number; server?: boolean }
interface Run { taps: Tap[]; typed: number; totalMs: number; notes: string[] }
const results: Record<string, Run[]> = {};

test.describe.configure({ mode: 'serial' });
test.skip(!homeFixturesAvailable || !HOME_OWNER || !TELEGRAM_OWNER || !telegramSimAvailable, 'misure solo sullo stack locale (scripts/e2e/local.sh measure)');

const median = (values: number[]) => { const s = [...values].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };

/** Dove si arriva con un tocco: (facoltativo) l'indirizzo, e la cosa che serve al passo dopo. */
interface Until { url?: RegExp; see: Locator }
interface TapState { t0: number; first: number; seen: WeakMap<Node, number>; observer: MutationObserver }

/**
 * Un tocco misurato con l'orologio della pagina: prima risposta visiva (prima
 * modifica del documento dopo il tocco) e momento in cui `until.see` è entrato
 * nel documento o è stato scoperto (ultima modifica che ha toccato lui o un suo
 * contenitore). Le attese di Playwright servono solo a sapere che è successo.
 */
async function tap(page: Page, run: Run, label: string, target: Locator, until: Until, server = false): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    const w = window as unknown as { __tap?: TapState };
    w.__tap?.observer.disconnect();
    const state: TapState = { t0: 0, first: 0, seen: new WeakMap(), observer: new MutationObserver((records) => {
      if (!state.t0) return;
      const now = performance.now();
      if (!state.first) state.first = now;
      for (const r of records) {
        if (r.type === 'childList') r.addedNodes.forEach((n) => state.seen.set(n, now));
        else state.seen.set(r.target, now);
      }
    }) };
    w.__tap = state;
    state.observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    const start = () => { if (!state.t0) state.t0 = performance.now(); };
    document.addEventListener('pointerdown', start, { capture: true, once: true });
    document.addEventListener('click', start, { capture: true, once: true });
  });
  const t0 = Date.now();
  await target.click();
  if (until.url) await page.waitForURL(until.url);
  await shown(until.see);
  const waited = Date.now() - t0;
  const element = await until.see.first().elementHandle();
  const timing = await page.evaluate((el) => {
    const s = (window as unknown as { __tap?: TapState }).__tap;
    if (!s || !s.t0) return null;
    s.observer.disconnect();
    let at = 0;
    for (let n: Node | null = el; n; n = n.parentNode) at = Math.max(at, s.seen.get(n) ?? 0);
    return { visual: s.first ? Math.round(s.first - s.t0) : null, done: at ? Math.round(at - s.t0) : null };
  }, element).catch(() => null);
  // Se la pagina non ha visto nulla (documento ricaricato) resta l'attesa di Playwright, che arrotonda per eccesso.
  run.taps.push({ label, visualMs: timing?.visual ?? null, doneMs: timing?.done ?? waited, server });
}

function record(name: string, run: Run): void {
  run.totalMs = run.taps.reduce((sum, t) => sum + t.doneMs, 0);
  (results[name] ??= []).push(run);
}

/** Visibile, misurato per fotogramma. */
const shown = (target: Locator) => target.first().waitFor({ state: 'visible', timeout: 30_000 });

const newRun = (): Run => ({ taps: [], typed: 0, totalMs: 0, notes: [] });
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 1024;

/** Menu dell'app di partenza: dal telefono si apre il cassetto, la sezione «Operativo» è chiusa. */
async function openFromMenu(page: Page, run: Run, name: string, inOperations: boolean, arrived: Until): Promise<void> {
  const scope = isPhone(page) ? page.getByRole('navigation', { name: 'Menu di servizio' }) : page.getByRole('complementary', { name: 'Navigazione principale' });
  if (isPhone(page)) {
    await tap(page, run, 'apri il menu', page.getByRole('button', { name: 'Apri il menu di servizio' }), { see: scope });
  }
  if (inOperations) {
    const section = scope.locator('summary').filter({ hasText: 'Operativo' });
    await tap(page, run, 'apri «Operativo»', section, { see: scope.getByRole('link', { name, exact: true }) });
  }
  await tap(page, run, `menu → ${name}`, scope.getByRole('link', { name, exact: true }), arrived);
}

test.afterAll(async ({}, info) => {
  fs.mkdirSync(OUT, { recursive: true });
  const summary = Object.fromEntries(Object.entries(results).map(([name, runs]) => [name, {
    runs: runs.length,
    taps: runs[0]?.taps.length ?? 0,
    typedFields: runs[0]?.typed ?? 0,
    totalMs: { median: median(runs.map((r) => r.totalMs)), min: Math.min(...runs.map((r) => r.totalMs)), max: Math.max(...runs.map((r) => r.totalMs)) },
    steps: (runs[0]?.taps ?? []).map((t, i) => ({
      label: t.label, server: Boolean(t.server),
      visualMs: median(runs.map((r) => r.taps[i]?.visualMs).filter((v): v is number => typeof v === 'number')),
      doneMs: median(runs.map((r) => r.taps[i]?.doneMs ?? 0)),
    })),
    notes: [...new Set(runs.flatMap((r) => r.notes))],
  }]));
  fs.writeFileSync(path.join(OUT, `${MODE}-${info.project.name}.json`), JSON.stringify({ mode: MODE, profile: info.project.name, at: new Date().toISOString(), summary: { ...extra, ...summary } }, null, 2));
});

// ── 0. apertura della home: attese e richieste verso Supabase ────────────────
const extra: Record<string, unknown> = {};
const KONG = (process.env.E2E_LOCAL_DB_CONTAINER ?? '').replace('supabase_db_', 'supabase_kong_');
/** Richieste arrivate al gateway locale dopo `since`, divise per servizio. Ogni chiamata dell'app passa da lì. */
function upstream(since: Date): { auth: number; rest: number; total: number } {
  const log = execFileSync('docker', ['logs', '--since', since.toISOString(), KONG], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = log.split('\n').filter((l) => /"(GET|POST|HEAD|PATCH|DELETE) \/(auth|rest)\/v1\//.test(l) && l.includes('"node"'));
  const auth = lines.filter((l) => l.includes(' /auth/v1/')).length;
  return { auth, rest: lines.length - auth, total: lines.length };
}

test('apertura della home · attese e richieste', async ({ page }) => {
  freshHomeWorld(HOME_OWNER!.email, HOME_VIEWER?.email ?? null);
  await login(page, HOME_OWNER!.email, HOME_OWNER!.password);
  await page.goto('/dashboard');
  await page.waitForLoadState('networkidle');
  await page.addInitScript(() => {
    const w = window as unknown as { __h2?: number };
    const look = () => { if (w.__h2 === undefined && document.querySelector('main h2, h2')) { w.__h2 = performance.now(); observer.disconnect(); } };
    const observer = new MutationObserver(look);
    observer.observe(document, { subtree: true, childList: true });
  });
  const loads: { ttfb: number; content: number; requests: { auth: number; rest: number; total: number } }[] = [];
  for (let i = 0; i < 5; i++) {
    await page.waitForTimeout(1200);
    const since = new Date();
    await page.goto('/dashboard');
    // «Contenuto»: il titolo della sezione principale della home è sullo schermo.
    await shown(page.getByRole('heading', { level: 2 }));
    const timing = await page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
      return { ttfb: Math.round(nav.responseStart), content: Math.round((window as unknown as { __h2?: number }).__h2 ?? performance.now()) };
    });
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(600);
    loads.push({ ...timing, requests: upstream(since) });
  }
  extra['0 · apertura della home'] = {
    runs: loads.length,
    ttfbMs: median(loads.map((l) => l.ttfb)),
    contentMs: median(loads.map((l) => l.content)),
    supabaseRequests: { auth: median(loads.map((l) => l.requests.auth)), rest: median(loads.map((l) => l.requests.rest)), total: median(loads.map((l) => l.requests.total)) },
  };
});

// ── 1. dal piano in chat al piano sul sito ───────────────────────────────────
test('percorso 1 · comunico il piano in chat e lo ritrovo sul sito', async ({ page, request }, info) => {
  const sim = new TelegramSim();
  await sim.start();
  try {
    telegramHomeWorld(TG_ORG, TELEGRAM_OWNER!.email);
    await login(page, TELEGRAM_OWNER!.email, TELEGRAM_OWNER!.password);
    for (let i = 0; i < RUNS; i++) {
      clearTodayPlan(TG_ORG);
      const run = newRun();
      await page.goto('/dashboard');
      await page.waitForLoadState('networkidle');

      const proposal = await sim.say(request, 'Oggi facciamo 3 infornate di crostata di frutta e 2 infornate di croissant');
      const confirm = confirmOf(proposal);
      expect(confirm, textOf(proposal)).toBeTruthy();
      const confirmedAt = Date.now();
      const receipt = await sim.tap(request, confirm!.callback_data);
      expect(textOf(receipt)).toContain('Piano creato');
      expect(countTodayPlans(TG_ORG)).toBe(1);
      run.notes.push(`conferma in chat → risposta del bot: ${Date.now() - confirmedAt} ms (server)`);

      if (MODE === 'after') {
        // La home è già aperta: il piano deve comparire da solo, senza tocchi.
        const row = page.getByTestId('home-plan-row').filter({ hasText: 'Crostata di frutta' });
        await row.first().waitFor({ state: 'visible', timeout: 45_000 });
        run.totalMs = Date.now() - confirmedAt;
        await expect(row).toContainText('3 infornate');
        run.taps = [];
        run.notes.push('home già aperta: nessun tocco, nessuna ricarica');
        (results['1 · piano dalla chat al sito'] ??= []).push(run);
      } else {
        // Di partenza la home aperta non mostra il piano: si aspetta quanto il sondaggio nuovo (20 s) per dirlo.
        await page.waitForTimeout(20_000);
        const visible = await page.getByText('Crostata di frutta').count();
        run.notes.push(visible ? 'la home aperta mostra il piano senza ricarica' : 'dopo 20 s la home aperta non mostra il piano: servono ricarica o navigazione');
        await openFromMenu(page, run, 'Produzione', true, { url: /\/production$/, see: page.getByRole('link', { name: /BOZZA/i }) });
        await tap(page, run, 'apri il piano di oggi', page.getByRole('link', { name: /BOZZA/i }).first(), { url: /\/production\/[0-9a-f-]{36}/, see: page.getByText('Crostata di frutta') });
        record('1 · piano dalla chat al sito', run);
      }
      if (i === 0) await page.screenshot({ path: path.join(OUT, `${MODE}-${info.project.name}-1-piano.png`) });
    }
  } finally {
    await sim.stop();
  }
});

// ── 2. dall'attività in home all'attività risolta ────────────────────────────
test('percorso 2 · apro dalla home il ricevimento da completare e lo chiudo', async ({ page }, info) => {
  await login(page, HOME_OWNER!.email, HOME_OWNER!.password);
  for (let i = 0; i < RUNS; i++) {
    const world = freshHomeWorld(HOME_OWNER!.email, HOME_VIEWER?.email ?? null);
    const run = newRun();
    await page.goto('/dashboard');
    await page.waitForLoadState('networkidle');
    if (i === 0) await page.screenshot({ path: path.join(OUT, `${MODE}-${info.project.name}-home.png`) });
    if (i === 0) await page.screenshot({ path: path.join(OUT, `${MODE}-${info.project.name}-home-intera.png`), fullPage: true });
    const receiptUrl = new RegExp(`/receipts/${world.receiptId}`);
    const confirm = page.getByRole('button', { name: 'Conferma e aggiorna magazzino' });
    const opened: Until = { url: receiptUrl, see: confirm };

    if (MODE === 'after') {
      await tap(page, run, 'home → «Completa il ricevimento di Molino Rossi»', page.getByTestId('home-task').filter({ hasText: 'Molino Rossi' }).getByRole('link'), opened);
    } else {
      const queued = page.locator('#da-riprendere').getByRole('link', { name: 'Riprendi' }).first();
      await tap(page, run, 'home → «Vedi le bozze»', page.getByRole('link', { name: 'Vedi le bozze' }), { url: /\/dashboard\/dettaglio/, see: queued });
      await tap(page, run, 'coda → «Riprendi»', queued, opened);
    }
    await expect(confirm).toBeEnabled();
    await tap(page, run, '«Conferma e aggiorna magazzino»', confirm, { see: page.getByTestId('passage-receipt').or(page.getByText(/Magazzino aggiornato|Ricevimento completato|COMPLETATO/i)) }, true);
    if (i === 0 && MODE === 'after') {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(OUT, `${MODE}-${info.project.name}-2-ricevimento-chiuso.png`) });
    }

    // L'attività risolta non resta in home.
    await page.goto('/dashboard');
    await expect(page.getByText(/Molino Rossi|bozza da riprendere/i)).toHaveCount(0);
    record('2 · attività dalla home alla soluzione', run);
  }
});

// ── 3. dal costo incompleto all'ingrediente ──────────────────────────────────
test('percorso 3 · dal costo incompleto al prezzo che manca', async ({ page }, info) => {
  await login(page, HOME_OWNER!.email, HOME_OWNER!.password);
  for (let i = 0; i < RUNS; i++) {
    freshHomeWorld(HOME_OWNER!.email, HOME_VIEWER?.email ?? null);
    const run = newRun();
    await page.goto('/dashboard');
    await page.waitForLoadState('networkidle');
    const field = page.getByLabel(/Burro — € al kg/);

    if (MODE === 'after') {
      await tap(page, run, 'home → «Manca il prezzo del burro»', page.getByTestId('home-cost-row').filter({ hasText: /burro/i }).getByTestId('home-cost-missing'), { see: field });
    } else {
      run.notes.push('la home di partenza non mostra né i costi né quale prezzo manca: si passa dalle ricette');
      await openFromMenu(page, run, 'Setup', false, { url: /\/recipes$/, see: page.getByRole('link', { name: /Croissant/ }) });
      await tap(page, run, 'ricette → «Croissant»', page.getByRole('link', { name: /Croissant/ }).first(), { url: /\/recipes\/[0-9a-f-]{36}$/, see: page.getByRole('link', { name: /Completa il costo/ }) });
      await tap(page, run, '«Completa il costo →»', page.getByRole('link', { name: /Completa il costo/ }).first(), { see: field });
    }
    if (i === 0) await page.screenshot({ path: path.join(OUT, `${MODE}-${info.project.name}-3-prezzo.png`) });
    await field.fill('8.50');
    run.typed = 1;
    await tap(page, run, '«Calcola il costo»', page.getByRole('button', { name: 'Calcola il costo' }), { see: page.getByTestId('cost-sell-step').or(page.getByTestId('cost-result')) }, true);
    record('3 · dal costo incompleto all’ingrediente', run);
  }
});
