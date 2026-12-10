// =============================================================================
// e2e/perf/nav.spec.ts — navigazione fra Oggi, Produzione, Banco, Magazzino e le
// loro schede, misurata dal clic alla pagina UTILIZZABILE (non è la suite).
//
// Lanciato da `PERF_STACK=nav e2e/perf/run.sh nav base|work <etichetta> <ritardo-server> <rtt-client> desktop|mobile`.
// Condizioni dichiarate nel file di uscita:
//   - ritardo per richiesta app → Supabase: il proxy di misura (PERF_DELAY_MS);
//   - rete browser ↔ app: emulazione Chromium (CDP) con latenza PERF_CLIENT_RTT_MS e, su
//     «mobile», banda 4G (9 Mbit/s giù, 1,5 su) e CPU rallentata ×4. È EMULAZIONE, non un
//     dispositivo reale.
//
// «Utilizzabile», deciso PRIMA della misura (per pagina, tabella TARGETS):
//   Oggi       piano del giorno (`home-plan`, qualunque stato) E attività (`today-focus`);
//   Produzione intestazione «Produzione» E comando «+ Nuovo piano» abilitato;
//   Banco      sezione vendita (`#vendita`) E comando della chiusura;
//   Magazzino  ricerca (`#stock-search-q`) E blocco delle scorte con il suo titolo;
//   schede     la scheda richiesta è quella attiva (`aria-current="page"`) nella pagina nuova.
// In tutti i casi lo scheletro di pagina (`role=status aria-busy=true`) deve essere sparito:
// uno scheletro o un indicatore NON sono «utilizzabile».
// Sezione secondaria: solo Oggi ha un confine interno (costi, `home-costs` non in attesa).
//
// Tempi presi NELLA pagina (Date.now() allo stesso orologio di Node), dall'istante del gesto registrato
// nella pagina in fase di cattura (click/keydown; per goto, indietro e avanti l'istante prima del comando):
//   feedbackMs   primo cambiamento VISIBILE dopo il gesto (nodo aggiunto o attributo di un elemento visibile
//                nel body), oppure, per un documento nuovo, il first-contentful-paint;
//   usableMs     il primo fotogramma (requestAnimationFrame) in cui la condizione è vera;
//   secondaryMs  idem per la sezione secondaria (solo Oggi).
// Richieste del browser per passo (CDP): documento, RSC di navigazione, prefetch RSC, statici, altro;
// byte codificati ricevuti; finestra dal clic al clic successivo (prefetch dopo l'arrivo compresi).
// Il proxy registra il marcatore `nav/<percorso>/<passo>#<giro>`: letture Supabase per passo.
// Uscita: $PERF_OUT/<etichetta>.jsonl (un campione per riga, scritto subito) e <etichetta>.meta.jsonl
// (condizioni, note sul dataset, fallimenti); sintesi con nav-report.mjs.
// =============================================================================
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test, type Browser, type BrowserContext, type CDPSession, type Page } from '@playwright/test';

const LABEL = process.env.PERF_LABEL ?? 'nav';
const OUT = process.env.PERF_OUT ?? path.resolve(__dirname, '..', 'artifacts', 'perf');
const PROXY = process.env.PERF_PROXY ?? 'http://127.0.0.1:58399';
const DELAY = Number(process.env.PERF_DELAY_MS ?? 0);
const CLIENT_RTT = Number(process.env.PERF_CLIENT_RTT_MS ?? 0);
const DEVICE = process.env.PERF_DEVICE === 'mobile' ? 'mobile' : 'desktop';
const RUNS = Number(process.env.PERF_RUNS ?? 12);
const ONLY = (process.env.PERF_ONLY ?? '').split(',').filter(Boolean);
const PAUSE_MS = Number(process.env.PERF_PAUSE_MS ?? 1000);
const EMAIL = process.env.E2E_BAKERY_EMAIL ?? '';
const PASSWORD = process.env.E2E_BAKERY_PASSWORD ?? '';
const SEARCH = process.env.PERF_SEARCH || 'PERF M Ingrediente 0001';

type Dest = 'oggi' | 'produzione' | 'banco' | 'magazzino';
const HREF: Record<Dest, string> = { oggi: '/dashboard', produzione: '/production', banco: '/banco', magazzino: '/inventory' };

/**
 * `path` (e, se serve, `has`/`not` sulla query) distingue la pagina NUOVA: un elemento uguale nella pagina di
 * partenza (es. la ricerca del magazzino fra le due sezioni) non deve far scattare «utilizzabile» in anticipo.
 */
/** `num`: un elemento visibile il cui testo, letto come numero italiano, vale esattamente quel valore (saldo dopo una scrittura). */
interface Target { path: string | RegExp; has?: string; not?: string; all: string[]; text?: [string, string]; num?: [string, number]; secondary?: string }
const TARGETS: Record<Dest, Target> = {
  oggi: { path: '/dashboard', all: ['[data-testid="home-plan"]', '[data-testid="today-focus"]'], secondary: '[data-testid="home-costs"]' },
  produzione: { path: '/production', all: ['main a[href="/production/new"]'], text: ['main h1', 'Produzione'] },
  banco: { path: '/banco', all: ['#vendita', '[data-testid="banco-close-card"] a[href="/banco/chiusura"]'] },
  magazzino: { path: '/inventory', not: 'sezione=banco', all: ['#stock-search-q', '[data-testid="inventory-block-scorte"] #inventory-scorte'] },
};
const TAB_PATH: Record<string, string> = { scorte: '/inventory', ordini: '/orders', ricevimenti: '/receipts', documenti: '/documents', movimenti: '/inventory/movements' };
const tab = (key: string): Target => ({ path: TAB_PATH[key], all: [`[data-testid="warehouse-tab-${key}"][aria-current="page"]`] });

interface Net { doc: number; rsc: number; prefetch: number; static: number; other: number; bytes: number; prefetchBytes: number }
interface Sample { journey: string; step: string; run: number; feedbackMs: number; usableMs: number; secondaryMs: number | null; full: boolean; net: Net }
const failures: string[] = [];
const notes: string[] = [];
/** Ogni campione si aggiunge subito al file (un test fallito riavvia il worker: niente si perde). */
const samplesFile = () => path.join(OUT, `${LABEL}.jsonl`);
const save = (s: Sample) => fs.appendFileSync(samplesFile(), JSON.stringify(s) + '\n');

test.describe.configure({ mode: 'default' });
test.skip(!EMAIL, 'solo sullo stack di misura (e2e/perf/run.sh nav)');

const mark = (label: string) => fetch(`${PROXY}/__perf/mark?label=${encodeURIComponent(label)}`, { method: 'POST' }).catch(() => undefined);
const want = (j: string) => ONLY.length === 0 || ONLY.includes(j);

let storageState: string;

test.beforeAll(async ({ browser }) => {
  await fetch(`${PROXY}/__perf/delay?ms=${DELAY}`, { method: 'POST' });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 60_000 });
  storageState = path.join(OUT, `.state-${LABEL}.json`);
  fs.mkdirSync(OUT, { recursive: true });
  await ctx.storageState({ path: storageState });
  // Stato del dataset che cambia ciò che le pagine mostrano (dichiarato nel file di uscita).
  await page.goto('/dashboard');
  const plan = await page.locator('[data-testid="home-plan"]').first().getAttribute('data-state', { timeout: 60_000 }).catch(() => 'assente');
  await page.goto('/banco');
  await page.locator('#vendita').waitFor({ timeout: 60_000 }).catch(() => undefined);
  const regime = (await page.locator('[data-testid="banco-pos-sales"]').count()) ? 'pos' : 'manual';
  notes.push(`piano di oggi: ${plan}`, `regime delle vendite: ${regime}`);
  await ctx.close();
});

test.afterAll(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const out = {
    label: LABEL, device: DEVICE, emulation: DEVICE === 'mobile' ? 'Chromium: viewport e tocco mobile, CPU ×4, 9/1.5 Mbit/s' : 'Chromium desktop 1440×900, nessun rallentamento',
    serverDelayMs: DELAY, clientRttMs: CLIENT_RTT, pauseMs: PAUSE_MS, runs: RUNS, at: new Date().toISOString(),
    notes, failures, samplesFile: samplesFile(),
  };
  // Il file dei campioni (jsonl) resta quello del giro; qui solo condizioni, note e fallimenti di QUESTO worker.
  fs.appendFileSync(path.join(OUT, `${LABEL}.meta.jsonl`), JSON.stringify(out) + '\n');
  try { fs.unlinkSync(storageState); } catch { /* già tolto */ }
});

/** Contesto autenticato con la rete e la CPU dichiarate; contatore delle richieste del browser via CDP. */
async function open(browser: Browser, state: string | { cookies: []; origins: [] } = storageState): Promise<{ ctx: BrowserContext; page: Page; cdp: CDPSession; net: () => Net; reset: () => void }> {
  const ctx = await browser.newContext({ storageState: state });
  // Strumentazione nella pagina, anche dopo un caricamento completo.
  await ctx.addInitScript(() => {
    const w = window as unknown as { __mutAt?: number; __armed?: boolean; __gestureAt?: number };
    // Istante del gesto preso nella pagina (fase di cattura), non in Node prima dei controlli di Playwright.
    const gesture = () => { if (w.__armed && !w.__gestureAt) w.__gestureAt = Date.now(); };
    window.addEventListener('click', gesture, true);
    window.addEventListener('keydown', gesture, true);
    const visible = (n: Node | null): boolean => {
      const el = n instanceof Element ? n : n?.parentElement;
      if (!el || !el.isConnected || el.closest('head, next-route-announcer, script, style, template, link, meta')) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && getComputedStyle(el).visibility !== 'hidden';
    };
    const start = () => {
      new MutationObserver((list) => {
        if (!w.__armed || w.__mutAt) return;
        for (const m of list) {
          // Solo ciò che si vede: un nodo aggiunto visibile, un testo visibile, un attributo di un elemento visibile.
          const seen = m.type === 'childList'
            // Rimozioni: solo dentro un contenitore visibile della pagina. Quelle direttamente sotto body/html
            // (portali, nodi tecnici) non sono un riscontro: contate così davano un falso ~18 ms su ogni clic.
            ? Array.from(m.addedNodes).some(visible) ||
              (m.removedNodes.length > 0 && m.target !== document.body && m.target !== document.documentElement && visible(m.target))
            : visible(m.target);
          if (!seen) continue;
          w.__mutAt = Date.now();
          // Diagnostica (PERF_DEBUG_MUT): quale cambiamento ha contato come riscontro.
          const el = (m.target.nodeType === 1 ? m.target : m.target.parentElement) as Element | null;
          (w as unknown as { __mutWhat?: string }).__mutWhat = `${m.type}${m.attributeName ? ':' + m.attributeName : ''} su ${el?.tagName.toLowerCase()}${el?.id ? '#' + el.id : ''}.${String(el?.getAttribute('class') ?? '').slice(0, 60)} +${Array.from(m.addedNodes).map((n) => (n as Element).tagName ?? '#text').join(',')}`;
          return;
        }
      }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-current', 'aria-busy', 'data-pending', 'class', 'hidden', 'open'] });
    };
    if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
  });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  const mobile = DEVICE === 'mobile';
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: CLIENT_RTT,
    downloadThroughput: mobile ? (9_000_000 / 8) : -1, uploadThroughput: mobile ? (1_500_000 / 8) : -1,
  });
  if (mobile) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const kinds = new Map<string, keyof Net>();
  let acc: Net = { doc: 0, rsc: 0, prefetch: 0, static: 0, other: 0, bytes: 0, prefetchBytes: 0 };
  cdp.on('Network.requestWillBeSent', (e) => {
    const h = Object.fromEntries(Object.entries(e.request.headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
    const url = e.request.url;
    let k: keyof Net = 'other';
    if (e.type === 'Document') k = 'doc';
    else if (h['next-router-prefetch']) k = 'prefetch';
    else if (h['rsc'] || /[?&]_rsc=/.test(url)) k = 'rsc';
    else if (url.includes('/_next/static/')) k = 'static';
    kinds.set(e.requestId, k);
    acc[k]++;
  });
  cdp.on('Network.loadingFinished', (e) => {
    acc.bytes += e.encodedDataLength;
    if (kinds.get(e.requestId) === 'prefetch') acc.prefetchBytes += e.encodedDataLength;
  });
  return { ctx, page, cdp, net: () => ({ ...acc }), reset: () => { acc = { doc: 0, rsc: 0, prefetch: 0, static: 0, other: 0, bytes: 0, prefetchBytes: 0 }; } };
}

/** Attende nella pagina (a ogni fotogramma) la condizione; restituisce l'istante in cui è diventata vera. */
async function until(page: Page, t: Target, key: 'usable' | 'secondary'): Promise<number> {
  const handle = await page.waitForFunction(({ t, key }) => {
    const w = window as unknown as Record<string, number | undefined>;
    const prop = `__${key}At`;
    if (w[prop]) return w[prop];
    const wantPath = typeof t.path === 'string' ? location.pathname === t.path : new RegExp(t.path.source).test(location.pathname);
    if (!wantPath) return false;
    if (t.has && !location.search.includes(t.has)) return false;
    if (t.not && location.search.includes(t.not)) return false;
    const visible = (el: Element) => {
      const r = (el as HTMLElement).getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
    };
    // Lo scheletro di pagina presente e visibile: non è ancora la pagina.
    if (Array.from(document.querySelectorAll('[role="status"][aria-busy="true"]')).some(visible)) return false;
    const sels = key === 'secondary' ? [t.secondary as string] : t.all;
    for (const css of sels) {
      const ok = Array.from(document.querySelectorAll(css)).some((el) => visible(el) && !(el as HTMLButtonElement).disabled);
      if (!ok) return false;
    }
    if (key === 'usable' && t.text) {
      const [css, text] = t.text;
      if (!Array.from(document.querySelectorAll(css)).some((el) => (el.textContent ?? '').includes(text) && visible(el))) return false;
    }
    if (key === 'usable' && t.num) {
      const [css, n] = t.num;
      const value = (el: Element) => Number((el.textContent ?? '').trim().replace(/\./g, '').replace(',', '.'));
      if (!Array.from(document.querySelectorAll(css)).some((el) => visible(el) && value(el) === n)) return false;
    }
    w[prop] = Date.now();
    return w[prop];
  }, { t, key }, { polling: 'raf', timeout: 60_000 });
  return Number(await handle.jsonValue());
}

interface Ctx { page: Page; net: () => Net; reset: () => void }

/**
 * Un passo misurato. `act` è il gesto (clic, invio, indietro…). Dopo l'arrivo si resta fermi
 * PAUSE_MS (cadenza di una persona; lascia partire i prefetch della pagina nuova, che si contano qui).
 */
async function step(c: Ctx, journey: string, stepName: string, run: number, act: () => Promise<unknown>, target: Target): Promise<void> {
  const { page } = c;
  const docBefore = await page.evaluate(() => performance.timeOrigin).catch(() => 0);
  await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__mutAt = undefined; w.__usableAt = undefined; w.__secondaryAt = undefined; w.__gestureAt = undefined; w.__armed = true;
  });
  await mark(`nav/${journey}/${stepName}#${run}`);
  c.reset();
  const t0 = Date.now();
  let gestureAt: number | null = null;
  try {
    await act();
    // Per un documento nuovo la pagina di partenza non c'è più: l'istante del gesto si legge subito, se possibile.
    gestureAt = await page.evaluate(() => (window as unknown as { __gestureAt?: number }).__gestureAt ?? null).catch(() => null);
    const usableAt = await until(page, target, 'usable');
    const secondaryAt = target.secondary ? await until(page, target, 'secondary') : null;
    const info = await page.evaluate(() => {
      const w = window as unknown as { __mutAt?: number };
      const fcp = performance.getEntriesByName('first-contentful-paint')[0];
      return { origin: performance.timeOrigin, mutAt: w.__mutAt ?? null, fcpAt: fcp ? performance.timeOrigin + fcp.startTime : null, what: (w as { __mutWhat?: string }).__mutWhat ?? null };
    });
    if (process.env.PERF_DEBUG_MUT) console.log(`[riscontro] ${journey}/${stepName}#${run}: ${info.what}`);
    const full = Math.abs(info.origin - docBefore) > 1;
    // Il gesto registrato nella pagina di partenza vale se la pagina è la stessa; per un documento nuovo
    // (goto, form GET, indietro su un documento) l'istante è quello preso in Node prima del gesto.
    const start = full ? (gestureAt ?? t0) : (await page.evaluate(() => (window as unknown as { __gestureAt?: number }).__gestureAt ?? null)) ?? gestureAt ?? t0;
    const feedbackAt = full ? (info.fcpAt ?? usableAt) : (info.mutAt ?? usableAt);
    await page.waitForTimeout(PAUSE_MS);
    save({
      journey, step: stepName, run, full,
      feedbackMs: Math.max(0, Math.min(feedbackAt, usableAt) - start),
      usableMs: usableAt - start,
      secondaryMs: secondaryAt === null ? null : Math.max(usableAt, secondaryAt) - start,
      net: c.net(),
    });
  } catch (e) {
    failures.push(`${journey}/${stepName}#${run} su ${page.url()}: ${(e as Error).message.split('\n')[0]}`);
    throw e;
  } finally {
    await mark('idle');
  }
}

/** Collegamento di menu: barra laterale (desktop, «Operativo» si apre prima) o barra in basso (mobile). */
async function menuLink(page: Page, dest: Dest) {
  if (DEVICE === 'mobile') return page.locator(`nav[aria-label="Navigazione rapida"] a[href="${HREF[dest]}"]`);
  const side = page.locator('aside[aria-label="Navigazione principale"]');
  // Solo le voci dei menu (il logo in alto porta anch'esso a /dashboard); «Operativo» sta nel menu di servizio.
  const link = side.locator(`nav a[href="${HREF[dest]}"]`);
  if (!(await link.isVisible())) {
    await side.locator('summary[aria-label="Operativo"]').click();
    // Una persona apre il gruppo e poi va sulla voce: il collegamento diventa visibile (e prefetchabile) prima del clic.
    await page.waitForTimeout(400);
  }
  return link;
}

async function goMenu(c: Ctx, journey: string, run: number, from: Dest, to: Dest) {
  const link = await menuLink(c.page, to);
  await step(c, journey, `${from}→${to}`, run, () => link.click(), TARGETS[to]);
}

async function settleOn(c: Ctx, dest: Dest) {
  await c.page.goto(HREF[dest]);
  await until(c.page, TARGETS[dest], 'usable');
  await c.page.waitForTimeout(PAUSE_MS);
}

const CYCLE: Dest[] = ['oggi', 'produzione', 'banco', 'magazzino'];

test('A · prima apertura (contesto nuovo, cache fredda)', async ({ browser }) => {
  test.skip(!want('A'), 'escluso da PERF_ONLY');
  for (let i = 0; i < RUNS; i++) {
    for (const dest of CYCLE) {
      const c = await open(browser);
      await c.page.goto('about:blank');
      await step(c, 'A-prima', dest, i, () => c.page.goto(HREF[dest], { waitUntil: 'commit' }), TARGETS[dest]);
      await c.ctx.close();
    }
  }
});

test('B · navigazione interna dal menu (ciclo delle quattro)', async ({ browser }) => {
  test.skip(!want('B'), 'escluso da PERF_ONLY');
  const c = await open(browser);
  await settleOn(c, 'oggi');
  for (let i = 0; i < RUNS; i++) {
    for (let k = 0; k < CYCLE.length; k++) await goMenu(c, 'B-menu', i, CYCLE[k], CYCLE[(k + 1) % CYCLE.length]);
  }
  await c.ctx.close();
});

test('C · ritorno a una pagina appena visitata, indietro e avanti', async ({ browser }) => {
  test.skip(!want('C'), 'escluso da PERF_ONLY');
  const c = await open(browser);
  const pairs: [Dest, Dest][] = [['oggi', 'magazzino'], ['produzione', 'banco']];
  for (let i = 0; i < RUNS; i++) {
    for (const [a, b] of pairs) {
      await settleOn(c, a);
      await goMenu(c, 'C-andata', i, a, b);
      await goMenu(c, 'C-ritorno', i, b, a);
      await step(c, 'C-indietro', `${a}→${b}`, i, () => c.page.goBack({ waitUntil: 'commit' }), TARGETS[b]);
      await step(c, 'C-avanti', `${b}→${a}`, i, () => c.page.goForward({ waitUntil: 'commit' }), TARGETS[a]);
    }
  }
  await c.ctx.close();
});

test('D · filtri e ricerca del magazzino', async ({ browser }) => {
  test.skip(!want('D'), 'escluso da PERF_ONLY');
  const c = await open(browser);
  for (let i = 0; i < RUNS; i++) {
    await settleOn(c, 'magazzino');
    await c.page.locator('#stock-search-q').fill(SEARCH);
    await step(c, 'D-filtri', 'invio ricerca', i, () => c.page.locator('#stock-search-q').press('Enter'),
      { path: /^\/inventory\/(cerca|scheda)/, all: ['[data-testid="stock-search-results"], [data-testid="stock-answer"] h1'] });
    await settleOn(c, 'magazzino');
    await step(c, 'D-filtri', 'sezione banco', i, () => c.page.locator('[data-testid="inventory-section-toggle"] a[href*="sezione=banco"]').click(),
      { path: '/inventory', has: 'sezione=banco', all: ['[data-testid="inventory-banco"]'] });
    await step(c, 'D-filtri', 'sezione materie', i, () => c.page.locator('[data-testid="inventory-section-toggle"] a:not([href*="sezione=banco"])').first().click(),
      TARGETS.magazzino);
  }
  await c.ctx.close();
});

test('E · schede principali', async ({ browser }) => {
  test.skip(!want('E'), 'escluso da PERF_ONLY');
  const c = await open(browser);
  const tabs = ['ordini', 'ricevimenti', 'documenti', 'movimenti', 'scorte'];
  for (let i = 0; i < RUNS; i++) {
    await settleOn(c, 'magazzino');
    let prev = 'scorte';
    for (const key of tabs) {
      await step(c, 'E-magazzino', `${prev}→${key}`, i, () => c.page.locator(`[data-testid="warehouse-tab-${key}"]`).click(), tab(key));
      prev = key;
    }
    await settleOn(c, 'produzione');
    const plan = c.page.locator('main a[href^="/production/"]:not([href="/production/new"]):not([href="/production/template"]):not([href*="registra"])').first();
    if (await plan.count()) {
      await step(c, 'E-produzione', 'apri piano', i, () => plan.click(), { path: /^\/production\/[0-9a-f-]{36}$/, all: ['[data-testid="plan-block-atto"]'] });
    } else if (i === 0) {
      notes.push('E-produzione: nessun piano nella lista, passo «apri piano» non misurato');
    }
    await settleOn(c, 'banco');
    await step(c, 'E-banco', 'apri chiusura', i, () => c.page.locator('[data-testid="banco-close-card"] a[href="/banco/chiusura"]').click(),
      { path: '/banco/chiusura', all: ['main h1'], text: ['main h1', 'Chiudi il banco'] });
  }
  await c.ctx.close();
});

test('F · clic rapidi fra destinazioni diverse', async ({ browser }) => {
  test.skip(!want('F'), 'escluso da PERF_ONLY');
  const c = await open(browser);
  for (let i = 0; i < RUNS; i++) {
    await settleOn(c, 'oggi');
    // Mobile: le quattro voci sono sempre visibili. Desktop: «Operativo» si richiude quando la pagina attiva
    // esce dal gruppo, quindi l'ultima voce è una sempre visibile (Banco), come farebbe una persona.
    const [first, second, last]: Dest[] = DEVICE === 'mobile' ? ['produzione', 'banco', 'magazzino'] : ['produzione', 'magazzino', 'banco'];
    const a = await menuLink(c.page, first);
    const b = await menuLink(c.page, second);
    const z = await menuLink(c.page, last);
    await step(c, 'F-rapidi', `${first}+${second}→${last} (dal primo clic)`, i, async () => {
      await a.click(); await c.page.waitForTimeout(80);
      await b.click(); await c.page.waitForTimeout(80);
      await z.click();
    }, TARGETS[last]);
    // Nessuna navigazione tardiva verso una destinazione abbandonata.
    await c.page.waitForTimeout(1500);
    const where = new URL(c.page.url()).pathname;
    if (where !== HREF[last]) {
      failures.push(`F-rapidi#${i}: dopo i clic rapidi la pagina è finita su ${where}`);
      throw new Error(`clic rapidi: finito su ${where}`);
    }
  }
  await c.ctx.close();
});

// ── T · il turno: i gesti di chi lavora, fino al punto in cui si può proseguire davvero ─────────────────────────
// T-banco (PERF_ONLY=T-banco; SCRIVE: una vendita rapida da 1 pezzo per giro, sui prodotti «PERF Banco» di
// turno-fixture.sql): Oggi → Banco dal menu fino alla tessera della vendita toccabile; tocco sulla tessera fino
// al comando «Registra vendita» abilitato; tocco sul comando fino all'esito del server E al saldo «A banco»
// sceso di un pezzo sullo schermo (uno spinner non basta).
const numOf = async (page: Page, css: string) => Number((await page.locator(css).first().innerText()).trim().replace(/\./g, '').replace(',', '.'));

test('T-banco · Oggi → Banco → pezzo → vendita registrata', async ({ browser }) => {
  test.skip(!want('T-banco') || ONLY.length === 0, 'solo su richiesta esplicita (PERF_ONLY=T-banco): scrive nel dataset');
  const c = await open(browser);
  for (let i = 0; i < RUNS; i++) {
    await settleOn(c, 'oggi');
    const link = await menuLink(c.page, 'banco');
    await step(c, 'T-banco', 'oggi→banco (tessera toccabile)', i, () => link.click(), { path: '/banco', all: ['[data-testid="quick-sale-tile"]'] });
    // Sempre lo stesso prodotto della fixture: altri collaudi possono lasciare prodotti con pochi pezzi.
    await c.page.getByLabel('Prodotto').selectOption({ label: process.env.PERF_BANCO_PRODUCT || 'PERF Banco Bigné' });
    const before = await numOf(c.page, '[data-testid="quick-sale-on-hand-value"]');
    await step(c, 'T-banco', 'tocco tessera (+1 pezzo)', i, () => c.page.locator('[data-testid="quick-sale-tile"]').first().click(), { path: '/banco', all: ['[data-testid="quick-sale-submit"]'] });
    await step(c, 'T-banco', 'registra vendita (esito e saldo)', i, () => c.page.locator('[data-testid="quick-sale-submit"]').click(),
      { path: '/banco', all: ['[data-testid="quick-sale-outcome"]'], num: ['[data-testid="quick-sale-on-hand-value"]', before - 1] });
  }
  await c.ctx.close();
});

// T-ricerca: Magazzino → ricerca con più risultati → scheda → indietro ai risultati. Non scrive.
test('T-ricerca · ingrediente: risultati, scheda, ritorno', async ({ browser }) => {
  test.skip(!want('T-ricerca'), 'escluso da PERF_ONLY');
  const c = await open(browser);
  const term = process.env.PERF_SEARCH_MANY || 'PERF M Ingrediente 0004';
  for (let i = 0; i < RUNS; i++) {
    await settleOn(c, 'magazzino');
    await c.page.locator('#stock-search-q').fill(term);
    await step(c, 'T-ricerca', 'invio ricerca (risultati del termine)', i, () => c.page.locator('#stock-search-q').press('Enter'),
      { path: '/inventory/cerca', all: ['[data-testid="stock-search-results"] a'], text: ['[data-testid="stock-search-results"]', term] });
    await step(c, 'T-ricerca', 'apri scheda', i, () => c.page.locator('[data-testid="stock-search-results"] a:visible').first().click(),
      { path: /^\/inventory\/scheda/, all: ['[data-testid="stock-answer"] h1'] });
    await step(c, 'T-ricerca', 'indietro ai risultati', i, () => c.page.goBack({ waitUntil: 'commit' }),
      { path: '/inventory/cerca', all: ['[data-testid="stock-search-results"] a'], text: ['[data-testid="stock-search-results"]', term] });
  }
  await c.ctx.close();
});

// T-ricevimento (SCRIVE, solo su richiesta): DDT sintetico da PERF_DDT_LINES righe creato nel DB locale a ogni
// giro; apertura, salvataggio di una riga all'uscita dal campo («Salvato nella bozza» = risposta del server),
// conferma finale (esito del server). Dopo ogni conferma si contano i movimenti del ricevimento: una volta sola.
test('T-ricevimento · apri, salva riga, conferma', async ({ browser }) => {
  test.skip(!want('T-ricevimento') || ONLY.length === 0, 'solo su richiesta esplicita (PERF_ONLY=T-ricevimento): scrive nel dataset');
  const container = process.env.PERF_DB_CONTAINER ?? '';
  test.skip(!container.startsWith('supabase_db_bakeryos-nav'), 'solo sullo stack locale nav');
  const sql = (q: string) => execFileSync('docker', ['exec', container, 'psql', '-U', 'postgres', '-At', '-c', q], { encoding: 'utf8' }).trim();
  const lines = Number(process.env.PERF_DDT_LINES || 14);
  const org = sql(`select m.organization_id from org_members m join auth.users u on u.id = m.user_id where lower(u.email) = lower('${EMAIL}') limit 1`);
  const draft = () => sql(`with rec as (insert into purchase_receipts (organization_id, mode, status, supplier_id, created_by)
      select '${org}', 'bakery', 'draft', (select id from suppliers where organization_id = '${org}' and name like 'PERF M %' order by name limit 1), (select user_id from org_members where organization_id = '${org}' and role = 'owner' limit 1) returning id),
    lin as (insert into purchase_receipt_lines (receipt_id, product_id, raw_product_name, qty_received, unit, line_status)
      select rec.id, p.id, p.name, 3, p.unit, 'matched' from rec, lateral (select id, name, unit from ingredient_products where organization_id = '${org}' and name like 'PERF M %' order by name limit ${lines}) p returning receipt_id)
    select distinct receipt_id from lin`).split('\n')[0];
  const c = await open(browser);
  const tag = `T-ricevimento-${lines}`;
  for (let i = 0; i < RUNS; i++) {
    const id = draft();
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    await settleOn(c, 'magazzino');
    const qtyCss = 'section[aria-label="Righe del ricevimento"] input[inputmode="decimal"]';
    await step(c, tag, 'apri ricevimento (riga modificabile)', i, () => c.page.goto(`/receipts/${id}`, { waitUntil: 'commit' }), { path: `/receipts/${id}`, all: [qtyCss] });
    const qty = c.page.locator(qtyCss).first();
    await qty.fill(String(5 + (i % 7)));
    await step(c, tag, 'salva riga (risposta del server)', i, () => qty.press('Tab'), { path: `/receipts/${id}`, all: [qtyCss], text: ['p', 'Salvato nella bozza'] });
    const confirm = c.page.getByRole('button', { name: 'Conferma e aggiorna magazzino' });
    await confirm.waitFor();
    await step(c, tag, 'conferma (esito del server)', i, () => confirm.click(), { path: `/receipts/${id}`, all: ['p.bg-success-light[role="status"]'] });
    const moved = Number(sql(`select count(*) from inventory_movements where reference_id = '${id}'`));
    if (moved !== lines) { failures.push(`${tag}#${i}: ${moved} movimenti per ${lines} righe`); throw new Error(`ricevimento ${id}: ${moved} movimenti, attesi ${lines}`); }
  }
  await c.ctx.close();
});

// T-fornitore: il fornitore apre gli ordini dal menu, filtra «In attesa», apre il primo. Non scrive.
// Dati: e2e/perf/supplier-orders.sql (1.200 ordini). Accesso con l'account fornitore del seed.
test('T-fornitore · ordini, filtro In attesa, dettaglio', async ({ browser }) => {
  test.skip(!want('T-fornitore'), 'escluso da PERF_ONLY');
  const email = process.env.E2E_SUPPLIER_EMAIL ?? '', password = process.env.E2E_SUPPLIER_PASSWORD ?? '';
  test.skip(!email, 'account fornitore non passato (E2E_SUPPLIER_EMAIL)');
  const c = await open(browser, { cookies: [], origins: [] });
  await c.page.goto('/login');
  await c.page.getByLabel('Email').fill(email);
  await c.page.getByLabel('Password').fill(password);
  await c.page.getByRole('button', { name: 'Accedi' }).click();
  await c.page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 60_000 });
  const list: Target = { path: '/supplier/orders', all: ['a[href="/supplier/orders?stato=in_attesa"]', 'main a[href^="/supplier/orders/"]'] };
  for (let i = 0; i < RUNS; i++) {
    await c.page.goto('/supplier');
    await c.page.locator('main h1').first().waitFor();
    await c.page.waitForTimeout(PAUSE_MS);
    await step(c, 'T-fornitore', 'home→ordini (elenco e filtri)', i, () => c.page.locator('a[href="/supplier/orders"]:visible').first().click(), list);
    await step(c, 'T-fornitore', 'filtro In attesa (selezionato)', i, () => c.page.locator('a[href="/supplier/orders?stato=in_attesa"]').click(),
      { path: '/supplier/orders', has: 'stato=in_attesa', all: ['a[href="/supplier/orders?stato=in_attesa"].bg-primary-light', 'main a[href^="/supplier/orders/"]'] });
    await step(c, 'T-fornitore', 'apri dettaglio', i, () => c.page.locator('main a[href^="/supplier/orders/"]:visible').first().click(),
      { path: /^\/supplier\/orders\/[0-9a-f-]{36}$/, all: ['main h1'] });
  }
  await c.ctx.close();
});

// G — navigazione dopo una modifica (solo dopo le serie: scrive). Rettifica per conteggio di un ingrediente
// sintetico del volume M, poi clic dal menu verso Magazzino: tempo fino a «utilizzabile» e controllo che il
// saldo nuovo si veda (nessun dato vecchio dopo la scrittura). Solo stack locale nav (PERF_DB_CONTAINER).
test('G · navigazione dopo una modifica', async ({ browser }) => {
  test.skip(!want('G') || ONLY.length === 0, 'solo su richiesta esplicita (PERF_ONLY=G): scrive nel dataset');
  const container = process.env.PERF_DB_CONTAINER ?? '';
  test.skip(!container.startsWith('supabase_db_bakeryos-nav'), 'solo sullo stack locale nav');
  const name = 'PERF M Ingrediente 00007';
  const id = execFileSync('docker', ['exec', container, 'psql', '-U', 'postgres', '-At', '-c',
    `select id from ingredient_products where name = '${name}' limit 1`], { encoding: 'utf8' }).trim();
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  const c = await open(browser);
  for (let i = 0; i < RUNS; i++) {
    const n = 300 + i + (DEVICE === 'mobile' ? 100 : 0);
    await c.page.goto(`/ingredients/${id}#rettifica`);
    await c.page.locator('#rettifica').getByRole('button', { name: 'Conteggio', exact: true }).click();
    await c.page.getByLabel('Conteggio reale').fill(String(n));
    await c.page.locator('#rettifica').getByRole('button', { name: 'Allinea', exact: true }).click();
    await c.page.getByRole('button', { name: 'Allinea stock' }).click();
    await expect(c.page.getByRole('status').filter({ hasText: /aggiornat|allineat|registrat/i }).first()).toBeVisible({ timeout: 30_000 });
    const link = await menuLink(c.page, 'magazzino');
    await step(c, 'G-dopo-modifica', 'rettifica→magazzino (menu)', i, () => link.click(), TARGETS.magazzino);
    // Il saldo appena scritto deve comparire (ricerca, non cronometrata).
    await c.page.locator('#stock-search-q').fill(name);
    await c.page.locator('#stock-search-q').press('Enter');
    await expect(c.page.locator('main')).toContainText(String(n), { timeout: 30_000 });
  }
  await c.ctx.close();
});
