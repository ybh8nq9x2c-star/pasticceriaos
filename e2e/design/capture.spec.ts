// =============================================================================
// e2e/design/capture.spec.ts — schermate prima/dopo del redesign e controlli
// automatici per ogni schermata (non collauda il comportamento: quello resta
// alla suite). Per ogni pagina, viewport e tema:
//   - schermata intera (PNG) in $DESIGN_SHOTS_OUT/<modo>/<id>--<vp>-<tema>.png;
//   - testo informativo sotto 4,5:1 (3:1 per testo grande), con colori e campione;
//   - scorrimento orizzontale della pagina (overflow);
//   - al telefono e al tablet, bersagli interattivi visibili sotto 44 px;
//   - testo sotto 14 px che non sia decorativo.
// Il rapporto è $DESIGN_SHOTS_OUT/<modo>/report.json. Stessi dati prima e dopo:
// si lancia su uno stack appena ricostruito (`local.sh all` o `seed`).
// =============================================================================

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { BAKERY, HOME_OWNER, HOME_VIEWER, S3_PROFILES, SUPPLIER } from '../helpers/accounts';
import { freshHomeWorld, homeFixturesAvailable } from '../helpers/home-fixtures';

const MODE = process.env.DESIGN_SHOTS_MODE === 'before' ? 'before' : 'after';
const OUT = path.join(process.env.DESIGN_SHOTS_OUT ?? path.resolve(__dirname, '..', 'artifacts', 'design'), MODE);
const ONLY = (process.env.DESIGN_ONLY ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const CONTAINER = process.env.E2E_LOCAL_DB_CONTAINER ?? '';

type Theme = 'light' | 'dark';
interface Viewport { id: string; width: number; height: number; touch: boolean }
const VP: Record<string, Viewport> = {
  '375': { id: '375', width: 375, height: 812, touch: true },
  '768': { id: '768', width: 768, height: 1024, touch: true },
  '1024': { id: '1024', width: 1024, height: 768, touch: false },
  '1440': { id: '1440', width: 1440, height: 900, touch: false },
  // Tablet orizzontale con il dito: solo nella matrice completa (DESIGN_MATRIX=full).
  '1024t': { id: '1024t', width: 1024, height: 768, touch: true },
};
/** Matrice completa: quattro viewport nei due temi. Ridotta: quattro viewport in chiaro, 375 e 1440 in scuro. */
const FULL: [string, Theme][] = ['375', '768', '1024', '1440'].flatMap((v) => [[v, 'light'], [v, 'dark']] as [string, Theme][]);
const REDUCED: [string, Theme][] = [['375', 'light'], ['768', 'light'], ['1024', 'light'], ['1440', 'light'], ['375', 'dark'], ['1440', 'dark']];
const SMALL: [string, Theme][] = [['375', 'light'], ['1440', 'light'], ['1440', 'dark']];

type Account = 'bakery' | 'supplier' | 'home' | 'homeViewer' | 'owner2' | 'anon';
interface Shot {
  id: string;
  account: Account;
  /** Indirizzo, oppure la lista da cui prendere il primo dettaglio. */
  url: string;
  detailFrom?: { list: string; pattern: RegExp };
  matrix: [string, Theme][];
  /** Relazione da rendere illeggibile per la durata della schermata (fonte non disponibile). */
  revoke?: string;
  family: string;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const detail = (list: string, base: string) => ({ list, pattern: new RegExp(`^${base}/${UUID}$`) });

const SHOTS: Shot[] = [
  // A · struttura comune e B · pilota
  { id: 'oggi', family: 'B1 Oggi', account: 'home', url: '/dashboard', matrix: FULL },
  { id: 'oggi-ricca', family: 'B1 Oggi', account: 'bakery', url: '/dashboard', matrix: REDUCED },
  { id: 'magazzino', family: 'B2 Magazzino', account: 'bakery', url: '/inventory', matrix: FULL },
  { id: 'magazzino-banco', family: 'B2 Magazzino', account: 'bakery', url: '/inventory?sezione=banco', matrix: SMALL },
  { id: 'ricevimenti', family: 'B2 Magazzino', account: 'bakery', url: '/receipts', matrix: REDUCED },
  { id: 'ricevimento', family: 'B2 Magazzino', account: 'bakery', url: '', detailFrom: detail('/receipts', '/receipts'), matrix: FULL },
  { id: 'documenti', family: 'B2 Magazzino', account: 'bakery', url: '/documents', matrix: REDUCED },
  { id: 'documento', family: 'B2 Magazzino', account: 'bakery', url: '', detailFrom: detail('/documents', '/documents'), matrix: FULL },
  { id: 'ordini', family: 'B2 Magazzino', account: 'bakery', url: '/orders', matrix: REDUCED },
  { id: 'ordine', family: 'B2 Magazzino', account: 'bakery', url: '', detailFrom: detail('/orders', '/orders'), matrix: SMALL },
  { id: 'movimento', family: 'B2 Magazzino', account: 'bakery', url: '/inventory/movement', matrix: SMALL },
  { id: 'analytics', family: 'B3 Analytics', account: 'bakery', url: '/analytics', matrix: FULL },
  // C · estensione
  { id: 'da-confermare', family: 'C Da confermare', account: 'bakery', url: '/activity?coda=oggi', matrix: REDUCED },
  { id: 'attivita', family: 'C Da confermare', account: 'bakery', url: '/activity', matrix: SMALL },
  { id: 'banco', family: 'C Banco', account: 'bakery', url: '/banco', matrix: REDUCED },
  { id: 'banco-chiusura', family: 'C Banco', account: 'bakery', url: '/banco/chiusura', matrix: SMALL },
  { id: 'produzione', family: 'C Produzione', account: 'bakery', url: '/production', matrix: REDUCED },
  { id: 'prenotazioni', family: 'C Ordini clienti', account: 'bakery', url: '/customers', matrix: SMALL },
  { id: 'nuovo-ordine', family: 'C Ordini', account: 'bakery', url: '/orders/new', matrix: SMALL },
  { id: 'ricette', family: 'C Ricette', account: 'bakery', url: '/recipes', matrix: REDUCED },
  { id: 'ricetta', family: 'C Ricette', account: 'bakery', url: '', detailFrom: detail('/recipes', '/recipes'), matrix: SMALL },
  { id: 'ingredienti', family: 'C Ingredienti', account: 'bakery', url: '/ingredients', matrix: REDUCED },
  { id: 'ingrediente', family: 'C Ingredienti', account: 'bakery', url: '', detailFrom: detail('/ingredients', '/ingredients'), matrix: SMALL },
  { id: 'fornitori', family: 'C Fornitori', account: 'bakery', url: '/suppliers', matrix: SMALL },
  { id: 'impostazioni', family: 'C Impostazioni', account: 'bakery', url: '/settings', matrix: REDUCED },
  { id: 'vendite', family: 'C Analytics', account: 'bakery', url: '/sales', matrix: SMALL },
  { id: 'guida', family: 'C Guida', account: 'bakery', url: '/help', matrix: SMALL },
  { id: 'login', family: 'C Autenticazione', account: 'anon', url: '/login', matrix: REDUCED },
  { id: 'registrazione', family: 'C Autenticazione', account: 'anon', url: '/signup', matrix: REDUCED },
  { id: 'invito-non-valido', family: 'C Invito', account: 'anon', url: '/invite/token-non-valido', matrix: SMALL },
  { id: 'portale-non-valido', family: 'Portale', account: 'anon', url: '/portal/token-non-valido', matrix: SMALL },
  { id: 'fornitore-home', family: 'Fornitore', account: 'supplier', url: '/supplier', matrix: SMALL },
  { id: 'fornitore-ordini', family: 'Fornitore', account: 'supplier', url: '/supplier/orders', matrix: SMALL },
  // Stati: sola lettura, vuoto reale, fonte non disponibile
  { id: 'oggi-sola-lettura', family: 'Stato sola lettura', account: 'homeViewer', url: '/dashboard', matrix: SMALL },
  { id: 'magazzino-sola-lettura', family: 'Stato sola lettura', account: 'homeViewer', url: '/inventory', matrix: SMALL },
  { id: 'oggi-altra-org', family: 'Stato vuoto', account: 'owner2', url: '/dashboard', matrix: SMALL },
  { id: 'analytics-altra-org', family: 'Stato vuoto', account: 'owner2', url: '/analytics', matrix: SMALL },
  { id: 'magazzino-fonte-giu', family: 'Stato fonte non disponibile', account: 'bakery', url: '/inventory', revoke: 'v_inventory_stock_full', matrix: SMALL },
  { id: 'analytics-fonte-giu', family: 'Stato fonte non disponibile', account: 'bakery', url: '/analytics', revoke: 'v_monthly_purchase_spend', matrix: SMALL },
  { id: 'oggi-fonte-giu', family: 'Stato fonte non disponibile', account: 'home', url: '/dashboard', revoke: 'v_inventory_stock_full', matrix: SMALL },
];

const credentials: Record<Exclude<Account, 'anon'>, { email: string; password: string } | null> = {
  bakery: BAKERY,
  supplier: SUPPLIER,
  home: HOME_OWNER,
  homeViewer: HOME_VIEWER,
  owner2: S3_PROFILES.titolare2,
};

function db(verb: 'revoke' | 'grant', relation: string) {
  execFileSync('docker', ['exec', CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-c',
    `${verb} select on public.${relation} ${verb === 'revoke' ? 'from' : 'to'} authenticated`]);
}

async function storageFor(browser: Browser, account: Account): Promise<string | undefined> {
  if (account === 'anon') return undefined;
  const file = path.join(OUT, '..', `.auth-${account}.json`);
  const cred = credentials[account];
  if (!cred) return undefined;
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(cred.email);
  await page.getByLabel('Password').fill(cred.password);
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 45_000 });
  await ctx.storageState({ path: file });
  await ctx.close();
  return file;
}

async function contextFor(browser: Browser, storage: string | undefined, vp: Viewport, theme: Theme): Promise<BrowserContext> {
  const ctx = await browser.newContext({
    storageState: storage,
    viewport: { width: vp.width, height: vp.height },
    hasTouch: vp.touch,
    isMobile: vp.width < 768,
    colorScheme: theme,
    reducedMotion: 'reduce',
  });
  await ctx.addInitScript((t) => { try { localStorage.setItem('bakeryos-theme', t); } catch { /* */ } }, theme);
  return ctx;
}

/** Controlli calcolati nella pagina: contrasto, overflow, bersagli, testo piccolo. */
async function audit(page: Page, touch: boolean) {
  return page.evaluate((isTouch) => {
    const parse = (c: string): [number, number, number, number] | null => {
      const m = c.match(/rgba?\(([^)]+)\)/);
      if (!m) return null;
      const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
    };
    const lum = ([r, g, b]: number[]) => {
      const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const blend = (top: number[], bottom: number[]) => {
      const a = top[3];
      return [top[0] * a + bottom[0] * (1 - a), top[1] * a + bottom[1] * (1 - a), top[2] * a + bottom[2] * (1 - a), 1];
    };
    const bgOf = (el: Element | null): number[] => {
      const stack: number[][] = [];
      for (let n = el; n; n = n.parentElement) {
        const c = parse(getComputedStyle(n).backgroundColor);
        if (c && c[3] > 0) { stack.push(c); if (c[3] >= 1) break; }
      }
      let bg = [255, 255, 255, 1];
      const root = parse(getComputedStyle(document.documentElement).backgroundColor);
      if (root && root[3] > 0) bg = root;
      for (let i = stack.length - 1; i >= 0; i--) bg = blend(stack[i], bg);
      return bg;
    };
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05;
    };
    const lowContrast: { text: string; ratio: number; size: number; color: string; bg: string }[] = [];
    let evaluated = 0;
    const skippedColors: string[] = [];
    // Campione di prova: #B0B0B0 su bianco (2,2:1) deve risultare sotto soglia, altrimenti il controllo non prova nulla.
    const probe = document.createElement('span');
    probe.textContent = 'campione-contrasto';
    probe.style.cssText = 'position:absolute;left:0;top:0;color:#B0B0B0;background:#FFFFFF;font-size:16px';
    document.body.appendChild(probe);
    const smallText: { text: string; size: number }[] = [];
    const seen = new Set<Element>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent?.trim();
      const el = node.parentElement;
      if (!text || !el || seen.has(el)) continue;
      seen.add(el);
      if (!visible(el) || el.closest('[aria-hidden="true"], script, style, noscript, .sr-only')) continue;
      if (el.closest('button:disabled, [aria-disabled="true"], input:disabled')) continue;
      const s = getComputedStyle(el);
      const fg = parse(s.color);
      if (!fg) { skippedColors.push(s.color); continue; }
      evaluated++;
      const bg = bgOf(el);
      const fgc = blend(fg, bg);
      const l1 = lum(fgc), l2 = lum(bg);
      const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      const size = parseFloat(s.fontSize);
      const bold = Number(s.fontWeight) >= 700;
      const large = size >= 24 || (bold && size >= 18.66);
      if (ratio < (large ? 3 : 4.5)) {
        lowContrast.push({ text: text.slice(0, 50), ratio: Math.round(ratio * 100) / 100, size, color: s.color, bg: `rgb(${bg.slice(0, 3).map(Math.round).join(',')})` });
      }
      if (size < 14) smallText.push({ text: text.slice(0, 50), size });
    }
    probe.remove();
    const probeIndex = lowContrast.findIndex((c) => c.text === 'campione-contrasto');
    const probeCaught = probeIndex >= 0;
    if (probeCaught) lowContrast.splice(probeIndex, 1);
    const smallTargets: { text: string; w: number; h: number }[] = [];
    // Eccezione WCAG 2.5.8 «in linea»: vale per un link DENTRO una frase, non per un link `display:inline`
    // che sta da solo nella sua cella o riga. Prima bastava `display:inline` (così 17 «Modifica» di
    // /ingredients a 375 non venivano contati). Ora: il blocco che contiene il link deve avere altro testo.
    const inSentence = (a: Element) => {
      let box: Element | null = a.parentElement;
      while (box && ['inline', 'contents'].includes(getComputedStyle(box).display)) box = box.parentElement;
      const all = ((box as HTMLElement | null)?.innerText ?? '').replace(/\s+/g, ' ');
      const own = ((a as HTMLElement).innerText ?? '').replace(/\s+/g, ' ').trim();
      return /[\p{L}\p{N}]{2,}/u.test(all.replace(own, ''));
    };
    // Sonda: un link isolato deve risultare piccolo, uno dentro una frase no; altrimenti la regola non prova nulla.
    const targetProbe = { isolatedCaught: false, sentenceExempt: false };
    const probeBox = document.createElement('div');
    probeBox.style.cssText = 'position:absolute;left:0;top:0;width:300px;font-size:16px;line-height:20px';
    probeBox.innerHTML = '<div><a href="#sonda-isolato">sonda-isolato</a></div><p>Una frase con <a href="#sonda-frase">sonda-frase</a> dentro.</p>';
    if (isTouch) document.body.appendChild(probeBox);
    if (isTouch) {
      document.querySelectorAll('a[href], button, [role="button"], summary, input:not([type="hidden"]), select, textarea, label:has(input[type="checkbox"])').forEach((el) => {
        if (!visible(el) || el.closest('[aria-hidden="true"]')) return;
        const r = el.getBoundingClientRect();
        // Campi visivamente nascosti (input file dietro un'etichetta): non sono bersagli.
        if (r.width <= 2 || r.height <= 2) return;
        // Link dentro una frase: eccezione WCAG 2.5.8 per i bersagli in linea (vedi `inSentence`).
        if (el.tagName === 'A' && getComputedStyle(el).display === 'inline' && inSentence(el)) return;
        if (el.tagName === 'INPUT' && ['checkbox', 'radio'].includes((el as HTMLInputElement).type) && el.closest('label')) return;
        if (r.height < 44 || r.width < 24) {
          smallTargets.push({ text: ((el as HTMLElement).innerText || el.getAttribute('aria-label') || el.tagName).trim().slice(0, 40), w: Math.round(r.width), h: Math.round(r.height) });
        }
      });
      const iso = smallTargets.findIndex((t) => t.text === 'sonda-isolato');
      targetProbe.isolatedCaught = iso >= 0;
      if (iso >= 0) smallTargets.splice(iso, 1);
      targetProbe.sentenceExempt = !smallTargets.some((t) => t.text === 'sonda-frase');
      probeBox.remove();
    }
    const overflow = document.documentElement.scrollWidth - window.innerWidth;
    // Fuori bordo anche quando il documento non scorre: <main> ha overflow-y-auto, quindi un
    // elemento che esce a destra viene tagliato senza allargare la pagina. Si segnala ogni
    // elemento visibile oltre il bordo, salvo dentro uno scorritore voluto (non main/body).
    const offscreen: { text: string; right: number }[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || r.right <= window.innerWidth + 1) continue;
      const st = getComputedStyle(el);
      if (st.visibility === 'hidden' || st.position === 'fixed' && r.left >= window.innerWidth) continue;
      let contained = false;
      for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
        if (a.tagName === 'MAIN') break;
        const ox = getComputedStyle(a).overflowX;
        if ((ox === 'auto' || ox === 'scroll') && a.getBoundingClientRect().right <= window.innerWidth + 1) { contained = true; break; }
        // overflow hidden/clip NON conta come contenuto: un elemento tagliato è un difetto.
      }
      if (contained) continue;
      if (el.closest('[aria-hidden="true"], .sr-only')) continue;
      offscreen.push({ text: (el.innerText || el.tagName).trim().slice(0, 40), right: Math.round(r.right - window.innerWidth) });
    }
    // Testo che esce dal proprio controllo (pulsante, link, etichetta): il controllo resta dentro il
    // bordo ma l'etichetta senza a capo deborda (es. `whitespace-nowrap` di Button). Si misurano i
    // nodi di testo con un Range, perché il testo non è un elemento.
    const clipped: { text: string; by: number }[] = [];
    for (const ctl of Array.from(document.querySelectorAll<HTMLElement>('button, a, [role="button"], label'))) {
      const cr = ctl.getBoundingClientRect();
      if (cr.width < 2 || cr.height < 2 || ctl.closest('[aria-hidden="true"], .sr-only')) continue;
      const walker = document.createTreeWalker(ctl, NodeFilter.SHOW_TEXT);
      let worst = 0;
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!n.textContent?.trim() || n.parentElement?.closest('.sr-only')) continue; // testo per lettori di schermo
        const range = document.createRange(); range.selectNodeContents(n);
        const tr = range.getBoundingClientRect();
        if (tr.width < 1) continue;
        worst = Math.max(worst, cr.left - tr.left, tr.right - cr.right);
      }
      if (worst > 2) clipped.push({ text: (ctl.innerText || '').trim().slice(0, 40), by: Math.round(worst) });
    }
    return { contrastCheck: { evaluated, skipped: skippedColors.length, skippedSample: [...new Set(skippedColors)].slice(0, 3), probeCaught }, targetProbe: isTouch ? targetProbe : null, lowContrast, smallText, smallTargets, overflowPx: overflow > 1 ? overflow : 0, offscreen: offscreen.slice(0, 12), offscreenCount: offscreen.length, clipped: clipped.slice(0, 12), clippedCount: clipped.length, height: document.documentElement.scrollHeight };
  }, touch);
}

test('schermate del redesign', async ({ browser }) => {
  test.skip(!CONTAINER, 'solo sullo stack E2E locale (scripts/e2e/local.sh design)');
  fs.mkdirSync(OUT, { recursive: true });
  // DESIGN_MATRIX=full: ogni pagina su tutti i viewport e i due temi (più lento, per la verifica finale).
  const picked = ONLY.length ? SHOTS.filter((s) => ONLY.includes(s.id)) : SHOTS;
  const shots = process.env.DESIGN_MATRIX === 'full' ? picked.map((s) => ({ ...s, matrix: [...FULL, ['1024t', 'light']] as [string, Theme][] })) : picked;

  // Pasticceria «Home» nuova, con piano, ricevimento e scorte: la home ha qualcosa da dire.
  if (homeFixturesAvailable && HOME_OWNER && shots.some((s) => s.account === 'home' || s.account === 'homeViewer')) {
    freshHomeWorld(HOME_OWNER.email, HOME_VIEWER?.email ?? null);
  }

  const storages = new Map<Account, string | undefined>();
  const report: Record<string, unknown>[] = [];
  for (const shot of shots) {
    if (!storages.has(shot.account)) storages.set(shot.account, await storageFor(browser, shot.account));
    const storage = storages.get(shot.account);
    if (shot.account !== 'anon' && !storage) { report.push({ id: shot.id, skipped: 'account assente nel seed' }); continue; }

    let url = shot.url;
    if (shot.detailFrom) {
      const ctx = await contextFor(browser, storage, VP['1440'], 'light');
      const page = await ctx.newPage();
      await page.goto(shot.detailFrom.list);
      const hrefs = await page.locator('a[href]').evaluateAll((as) => as.map((a) => a.getAttribute('href') ?? ''));
      url = hrefs.find((h) => shot.detailFrom!.pattern.test(h.split('?')[0])) ?? '';
      await ctx.close();
      if (!url) { report.push({ id: shot.id, skipped: `nessun dettaglio in ${shot.detailFrom.list}` }); continue; }
    }

    if (shot.revoke) db('revoke', shot.revoke);
    try {
      for (const [vpId, theme] of shot.matrix) {
        const vp = VP[vpId];
        const ctx = await contextFor(browser, storage, vp, theme);
        const page = await ctx.newPage();
        const t0 = Date.now();
        // Non `networkidle`: la home si rilegge da sola (HomeLive) e la rete non resta mai ferma.
        const res = await page.goto(url, { waitUntil: 'load' }).catch(() => null);
        await page.evaluate(() => document.fonts.ready).catch(() => undefined);
        await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => undefined);
        const file = `${shot.id}--${vp.id}-${theme}.png`;
        // Controlli PRIMA della schermata, e schermata senza `fullPage`: in Chromium `fullPage`
        // azzera l'emulazione touch (pointer: coarse → fine) e le misure dei bersagli mentirebbero.
        // Si allunga invece il viewport all'altezza della pagina, che conserva l'emulazione.
        const checks = await audit(page, vp.touch);
        const fullHeight = await page.evaluate(() => document.documentElement.scrollHeight);
        await page.setViewportSize({ width: vp.width, height: Math.max(vp.height, Math.min(fullHeight, 16_000)) });
        await page.screenshot({ path: path.join(OUT, file) });
        report.push({
          id: shot.id, family: shot.family, url: page.url().replace(/^https?:\/\/[^/]+/, ''), viewport: vp.id, theme, file,
          status: res?.status() ?? null, loadMs: Date.now() - t0, ...checks,
        });
        await ctx.close();
        fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
      }
    } finally {
      if (shot.revoke) db('grant', shot.revoke);
    }
  }
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
});
