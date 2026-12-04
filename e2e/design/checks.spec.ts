// =============================================================================
// e2e/design/checks.spec.ts — verifiche mirate del redesign (non è la suite).
// Lanciato da `DESIGN_CHECKS=1 scripts/e2e/local.sh design after checks.spec.ts` sullo stack locale
// usa-e-getta, solo con dati sintetici del seed (@example.test). Scrive
// $DESIGN_SHOTS_OUT/<modo>/checks/checks.json e le schermate degli stati.
//
//   C1 tastiera e fuoco · C2 menu «Altro» e dialogo di conferma · C3 movimento ridotto
//   C4 zoom REALE del browser: in e2e/design/zoom.cjs (fuori dal runner)
//   C5 ricevimento 375/1024 e chiusura del banco · C6 area cliccabile delle caselle
//   C7 stati: caricamento, parziale, testo lungo, errore e recupero; invito valido,
//      accettazione, portale valido · C8 gerarchia dei pulsanti pieni
//   R1 meccanismo di H4h · R2 meccanismo di T8 · R3 richieste della home
//
// I test R* girano identici sulla copia a 9318c89 (`design before`) e su HEAD
// (`design after`): servono a confrontare, non a correggere i test della suite.
// Ogni guasto simulato (revoke) e ogni dato modificato è ripristinato nel finally.
// =============================================================================

import { execFileSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { BAKERY, HOME_OWNER, TEAM_OWNER, TELEGRAM_OWNER } from '../helpers/accounts';
import { TelegramSim, telegramSimAvailable, textOf } from '../helpers/telegram-sim';
import { freshChatWindow } from '../helpers/home-fixtures';

const MODE = process.env.DESIGN_SHOTS_MODE === 'before' ? 'before' : 'after';
const OUT = path.join(process.env.DESIGN_SHOTS_OUT ?? path.resolve(__dirname, '..', 'artifacts', 'design'), MODE, 'checks');
const CONTAINER = process.env.E2E_LOCAL_DB_CONTAINER ?? '';
const KONG = CONTAINER.replace('supabase_db_', 'supabase_kong_');
const BASE = process.env.BAKERYOS_E2E_BASE_URL ?? 'http://localhost:3000';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

test.skip(!/^supabase_db_bakeryos-e2e$/.test(CONTAINER), 'solo sullo stack locale usa-e-getta (scripts/e2e/local.sh)');
// Solo su richiesta: `design after` senza filtro resta la sola matrice (capture.spec.ts).
test.skip(process.env.DESIGN_CHECKS !== '1', 'verifiche mirate: DESIGN_CHECKS=1');

fs.mkdirSync(OUT, { recursive: true });
const RESULTS = path.join(OUT, 'checks.json');
function record(key: string, value: unknown) {
  const all = fs.existsSync(RESULTS) ? JSON.parse(fs.readFileSync(RESULTS, 'utf8')) : {};
  all[key] = value;
  all._meta = { mode: MODE, at: new Date().toISOString() };
  fs.writeFileSync(RESULTS, JSON.stringify(all, null, 1));
}
const shot = (page: Page, name: string) => page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: false });
const sql = (q: string) => execFileSync('docker', ['exec', CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-v', 'ON_ERROR_STOP=1', '-qAt', '-c', q], { encoding: 'utf8' }).trim();
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

type Cred = { email: string; password: string };
const CREDS: Record<string, Cred | null> = { bakery: BAKERY as Cred, home: HOME_OWNER, team: TEAM_OWNER, telegram: TELEGRAM_OWNER };

async function login(page: Page, cred: Cred) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(cred.email);
  await page.getByLabel('Password').fill(cred.password);
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 45_000 });
}
const stored = new Map<string, string>();
async function storage(browser: Browser, who: string): Promise<string> {
  if (stored.has(who)) return stored.get(who)!;
  const file = path.join(OUT, `.auth-${who}.json`);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await login(page, CREDS[who]!);
  await ctx.storageState({ path: file });
  await ctx.close();
  stored.set(who, file);
  return file;
}
type Vp = { width: number; height: number; touch?: boolean; theme?: 'light' | 'dark'; motion?: 'reduce' | 'no-preference' };
async function open(browser: Browser, who: string | null, vp: Vp): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    storageState: who ? await storage(browser, who) : undefined,
    viewport: { width: vp.width, height: vp.height }, hasTouch: !!vp.touch, isMobile: !!vp.touch && vp.width < 768,
    colorScheme: vp.theme ?? 'light', reducedMotion: vp.motion ?? 'reduce', locale: 'it-IT', timezoneId: 'Europe/Rome',
  });
  if (vp.theme) await ctx.addInitScript((t) => localStorage.setItem('bakeryos-theme', t), vp.theme);
  return { ctx, page: await ctx.newPage() };
}
async function firstDetail(page: Page, list: string, base: string): Promise<string> {
  await page.goto(list);
  const hrefs = await page.locator('a[href]').evaluateAll((as) => as.map((a) => a.getAttribute('href') ?? ''));
  const re = new RegExp(`^${base}/${UUID}$`);
  const h = hrefs.find((x) => re.test(x));
  if (!h) throw new Error(`nessun dettaglio in ${list}`);
  return h;
}

/** Controlli geometrici della pagina: scorrimento, elementi oltre il bordo, testo fuori dal controllo, bersagli. */
function audit(page: Page, touch: boolean) {
  return page.evaluate((touch) => {
    const vis = (el: Element) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none'; };
    const overflow = document.documentElement.scrollWidth - innerWidth;
    let offscreen = 0;
    const offs: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || r.right <= innerWidth + 1 || el.closest('[aria-hidden="true"], .sr-only')) continue;
      let ok = false;
      for (let a = el.parentElement; a && a !== document.body && a.tagName !== 'MAIN'; a = a.parentElement) {
        const ox = getComputedStyle(a).overflowX;
        if ((ox === 'auto' || ox === 'scroll') && a.getBoundingClientRect().right <= innerWidth + 1) { ok = true; break; }
      }
      if (!ok) { offscreen++; if (offs.length < 5) offs.push((el.innerText || el.tagName).trim().slice(0, 40)); }
    }
    const clipped: string[] = [];
    for (const ctl of Array.from(document.querySelectorAll<HTMLElement>('button, a, [role="button"], label'))) {
      if (!vis(ctl) || ctl.closest('[aria-hidden="true"], .sr-only')) continue;
      const cr = ctl.getBoundingClientRect();
      const w = document.createTreeWalker(ctl, NodeFilter.SHOW_TEXT);
      let worst = 0;
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        if (!n.textContent?.trim() || n.parentElement?.closest('.sr-only')) continue;
        const rg = document.createRange(); rg.selectNodeContents(n); const tr = rg.getBoundingClientRect();
        if (tr.width >= 1) worst = Math.max(worst, cr.left - tr.left, tr.right - cr.right);
      }
      if (worst > 2) clipped.push(`${(ctl.innerText || '').trim().slice(0, 40)} (${Math.round(worst)} px)`);
    }
    // testo troncato con ellissi o tagliato da overflow nascosto (informazione non leggibile)
    const truncated: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('main *'))) {
      if (!vis(el) || el.children.length > 0 || !el.textContent?.trim()) continue;
      const s = getComputedStyle(el);
      if ((s.textOverflow === 'ellipsis' || s.overflow === 'hidden' || s.overflowX === 'hidden') && el.scrollWidth > el.clientWidth + 1) truncated.push(el.textContent.trim().slice(0, 50));
    }
    // Stessa regola della matrice (capture.spec.ts): altezza < 44 o larghezza < 24 su touch; i link
    // `display:inline` sono esclusi come «in linea». Quelli in linea ma isolati (non dentro un testo)
    // si contano a parte, per dire quanto pesa l'eccezione.
    const small: string[] = [];
    const inlineAlone: string[] = [];
    if (touch) for (const el of Array.from(document.querySelectorAll<HTMLElement>('a[href], button, [role="button"], summary, input:not([type="hidden"]), select, textarea, label:has(input[type="checkbox"])'))) {
      if (!vis(el) || el.closest('[aria-hidden="true"]')) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 2 || r.height <= 2) continue;
      if (el.tagName === 'INPUT' && ['checkbox', 'radio'].includes((el as HTMLInputElement).type) && el.closest('label')) continue;
      const label = `${(el.innerText || el.getAttribute('aria-label') || el.tagName).trim().slice(0, 30)} ${Math.round(r.width)}x${Math.round(r.height)}`;
      if (el.tagName === 'A' && getComputedStyle(el).display === 'inline') {
        const parentText = (el.parentElement?.innerText ?? '').trim();
        if (r.height < 44 && parentText === (el.innerText || '').trim()) inlineAlone.push(label);
        continue;
      }
      if (r.height < 44 || r.width < 24) small.push(label);
    }
    return { overflowPx: overflow > 1 ? overflow : 0, offscreen, offs, clipped, truncated: truncated.slice(0, 8), truncatedCount: truncated.length, smallTargets: small.slice(0, 8), smallTargetsCount: small.length, linkInLineaIsolati: inlineAlone.slice(0, 6), linkInLineaIsolatiCount: inlineAlone.length };
  }, touch);
}

// ── C1 · tastiera e fuoco ─────────────────────────────────────────────────────
test('C1 · tastiera: anello visibile, elemento a fuoco nello schermo e non coperto', async ({ browser }) => {
  const out: Record<string, unknown> = {};
  const probe = await open(browser, 'bakery', { width: 1440, height: 900 });
  const receipt = await firstDetail(probe.page, '/receipts', '/receipts');
  await probe.ctx.close();
  for (const vp of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }]) {
    for (const url of ['/dashboard', '/inventory', '/activity?coda=oggi', '/banco/chiusura', '/orders', '/ingredients', receipt]) {
      const { ctx, page } = await open(browser, 'bakery', vp);
      await page.goto(url, { waitUntil: 'load' });
      await page.waitForLoadState('networkidle').catch(() => {});
      const stops: { t: string; ring: boolean; inView: boolean; covered: string | null }[] = [];
      let first: string | null = null;
      for (let i = 0; i < 80; i++) {
        await page.keyboard.press('Tab');
        const r = await page.evaluate(() => {
          const e = document.activeElement as HTMLElement | null;
          if (!e || e === document.body) return null;
          if (!e.matches(':focus')) return { t: 'FINE', ring: true, inView: true, covered: null }; // il fuoco è uscito dal documento
          const s = getComputedStyle(e);
          const ring = (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2) || (!!s.boxShadow && s.boxShadow !== 'none');
          const b = e.getBoundingClientRect();
          const inView = b.bottom > 0 && b.top < innerHeight && b.right > 0 && b.left < innerWidth;
          const cx = Math.min(Math.max(b.left + b.width / 2, 0), innerWidth - 1); const cy = Math.min(Math.max(b.top + Math.min(b.height / 2, 10), 0), innerHeight - 1);
          const at = document.elementFromPoint(cx, cy);
          const covered = at && !(at === e || e.contains(at) || at.contains(e)) && !(e.tagName === 'INPUT' && at.closest('label') === e.closest('label'))
            ? `${(at as HTMLElement).tagName.toLowerCase()}${(at as HTMLElement).className ? '.' + String((at as HTMLElement).className).split(' ')[0] : ''}` : null;
          const id = `${e.tagName}|${(e.innerText || e.getAttribute('aria-label') || e.getAttribute('name') || '').trim().slice(0, 30)}|${Math.round(b.left)},${Math.round(b.top + scrollY)}`;
          return { t: id, ring, inView, covered };
        });
        if (!r) continue;
        if (r.t === 'FINE' || first === r.t) break; // fine del documento o giro completo
        first ??= r.t;
        stops.push(r);
      }
      out[`${vp.width} ${url.replace(new RegExp(UUID), '<id>')}`] = {
        fuochi: stops.length,
        senzaAnello: stops.filter((s) => !s.ring).map((s) => s.t),
        fuoriSchermo: stops.filter((s) => !s.inView).map((s) => s.t),
        coperti: stops.filter((s) => s.covered).map((s) => `${s.t} ← ${s.covered}`),
      };
      await ctx.close();
    }
  }
  record('C1 tastiera', out);
});

// ── C2 · menu «Altro» (drawer) e dialogo di conferma ─────────────────────────
async function dialogChecks(page: Page, trigger: ReturnType<Page['getByRole']>, container = '[role="dialog"]') {
  const dlg = page.locator(container).last();
  const inside = () => dlg.evaluate((d) => d.contains(document.activeElement)).catch(() => false);
  // 1) ritorno del fuoco: apri da tastiera, Esc SUBITO, poi dov'è il fuoco
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(dlg).toBeVisible();
  await page.waitForTimeout(300);
  const info = await dlg.evaluate((d) => {
    const close = d.querySelector('button[aria-label*="hiudi"]') as HTMLElement | null;
    const cr = close?.getBoundingClientRect();
    const dr = d.getBoundingClientRect();
    return {
      ruolo: d.getAttribute('role') ?? d.tagName.toLowerCase(), ariaModal: d.closest('[aria-modal]')?.getAttribute('aria-modal') ?? null, etichetta: !!(d.getAttribute('aria-labelledby') || d.getAttribute('aria-label')),
      fuocoDentro: d.contains(document.activeElement), chiudi: cr ? `${Math.round(cr.width)}x${Math.round(cr.height)}` : 'assente',
      dentroLoSchermo: dr.left >= -1 && dr.right <= innerWidth + 1,
    };
  });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  const chiusoConEsc = !(await dlg.isVisible().catch(() => false));
  const fuocoTornatoAlComando = await trigger.evaluate((t) => document.activeElement === t).catch(() => false);
  const fuocoDopoEsc = await page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return e ? `${e.tagName.toLowerCase()} ${(e.getAttribute('aria-label') || e.innerText || '').trim().slice(0, 30)}` : null; });
  // 2) trappola: riapri, 25 Tab e 6 Maiusc+Tab, conta i fuochi finiti fuori
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(dlg).toBeVisible();
  await page.waitForTimeout(300);
  let escapes = 0; let firstOut: string | null = null;
  for (const [key, n] of [['Tab', 25], ['Shift+Tab', 6]] as const) for (let i = 0; i < n; i++) {
    await page.keyboard.press(key);
    if (!(await inside())) { escapes++; firstOut ??= `${key} #${i + 1}`; }
  }
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  return { ...info, uscitePerTab: escapes, primaUscita: firstOut, chiusoConEsc, fuocoTornatoAlComando, fuocoDopoEsc };
}
test('C2 · menu «Altro» e conferma di annullo a 375: modale, fuoco intrappolato, Esc, ritorno del fuoco', async ({ browser }) => {
  const out: Record<string, unknown> = {};
  for (const theme of ['light', 'dark'] as const) {
    const { ctx, page } = await open(browser, 'bakery', { width: 375, height: 812, touch: true, theme });
    await page.goto('/dashboard');
    out[`menu Altro ${theme}`] = await dialogChecks(page, page.getByRole('button', { name: 'Apri il menu di servizio' }).first(), '#mobile-drawer');
    const receipt = await firstDetail(page, '/receipts', '/receipts');
    await page.goto(receipt);
    const ann = page.getByRole('button', { name: /^Annulla$/ }).first();
    out[`conferma annullo ${theme}`] = (await ann.count()) ? await dialogChecks(page, ann) : 'comando assente';
    if (theme === 'light' && (await ann.count())) { await ann.click(); await page.waitForTimeout(300); await shot(page, 'C2-conferma-annullo-375'); await page.keyboard.press('Escape'); }
    await ctx.close();
  }
  record('C2 dialoghi', out);
});

// ── C3 · movimento ridotto ───────────────────────────────────────────────────
test('C3 · movimento ridotto: nessuna transizione; senza preferenza le transizioni ci sono (il controllo sa vederle)', async ({ browser }) => {
  const out: Record<string, unknown> = {};
  for (const motion of ['reduce', 'no-preference'] as const) {
    for (const url of ['/dashboard', '/inventory', '/banco/chiusura', '/ingredients', '/analytics']) {
      const { ctx, page } = await open(browser, 'bakery', { width: 1440, height: 900, motion });
      await page.goto(url);
      out[`${motion} ${url}`] = await page.evaluate(() => {
        const els = Array.from(document.querySelectorAll('body *'));
        const moving = els.filter((e) => { const s = getComputedStyle(e); return s.transitionDuration.split(',').some((d) => parseFloat(d) > 0.011) || (s.animationName !== 'none' && s.animationDuration.split(',').some((d) => parseFloat(d) > 0.011)); });
        return { elementi: els.length, conMovimento: moving.length };
      });
      await ctx.close();
    }
  }
  record('C3 movimento ridotto', out);
});

// ── C4 · zoom reale: NON qui. Il runner inietta le opzioni `use` del progetto anche in launchPersistentContext
// (deviceScaleFactor con viewport null → errore): vedi e2e/design/zoom.cjs, lanciato con node.

// ── C5 · ricevimento 375/1024 e chiusura del banco ───────────────────────────
test('C5 · ricevimento a 375 e 1024, chiusura del banco a 375: geometria e comandi', async ({ browser }) => {
  const out: Record<string, unknown> = {};
  for (const vp of [{ width: 375, height: 812, touch: true }, { width: 1024, height: 768 }, { width: 1024, height: 768, touch: true }, { width: 1440, height: 900 }]) {
    const { ctx, page } = await open(browser, 'bakery', vp);
    const receipt = await firstDetail(page, '/receipts', '/receipts');
    await page.goto(receipt);
    await page.waitForLoadState('networkidle').catch(() => {});
    const confirm = page.getByRole('button', { name: /Conferma e aggiorna magazzino/ });
    const bar = await confirm.count() ? await confirm.first().evaluate((b) => { const r = b.getBoundingClientRect(); const rg = document.createRange(); rg.selectNodeContents(b); const t = rg.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), testoDentro: t.left >= r.left - 1 && t.right <= r.right + 1, dentroLoSchermo: r.right <= innerWidth + 1 }; }) : 'assente';
    const queueVisible = await page.getByTestId('receipt-queue').isVisible().catch(() => false);
    out[`ricevimento ${vp.width}${vp.touch ? ' touch' : ''}`] = { pulsanteConferma: bar, codaLaterale: queueVisible, ...(await audit(page, !!vp.touch)) };
    await shot(page, `C5-ricevimento-${vp.width}${vp.touch ? 't' : ''}`);
    await ctx.close();
  }
  {
    const { ctx, page } = await open(browser, 'bakery', { width: 375, height: 812, touch: true });
    await page.goto('/banco/chiusura');
    const banner = page.getByTestId('draft-resume');
    await page.waitForLoadState('networkidle').catch(() => {});
    if (await banner.isVisible().catch(() => false)) { await banner.getByRole('button', { name: 'Scarta' }).click(); await page.getByRole('button', { name: 'Sì, scarta' }).click(); await expect(banner).toHaveCount(0, { timeout: 15_000 }); }
    const row = page.getByTestId('counter-row').first();
    const steps: Record<string, unknown> = {};
    if (await row.count()) {
      const include = row.getByRole('checkbox');
      const counted = row.getByLabel('Contati', { exact: true });
      await include.uncheck(); steps.contatiDisabilitatoSenzaSpunta = await counted.isDisabled();
      await include.check(); steps.contatiAbilitatoConSpunta = await counted.isEnabled();
      const all = page.getByLabel(/Seleziona tutti/);
      await all.uncheck(); steps.tuttiTolti = await page.getByTestId('counter-row').getByRole('checkbox').evaluateAll((cs) => cs.every((c) => !(c as HTMLInputElement).checked));
      await all.check(); steps.tuttiMessi = await page.getByTestId('counter-row').getByRole('checkbox').evaluateAll((cs) => cs.every((c) => (c as HTMLInputElement).checked));
      await counted.fill('5');
      await expect(row.getByTestId('counter-row-split')).toContainText('da scartare');
      steps.ripartizione = (await row.getByTestId('counter-row-split').innerText()).trim();
      steps.campiAllineati = await row.evaluate((li) => { const ins = Array.from(li.querySelectorAll('input:not([type="checkbox"])')).map((i) => Math.round(i.getBoundingClientRect().left)); return { sinistra: ins, allineati: new Set(ins).size === 1 }; });
    } else steps.righe = 0;
    out['chiusura banco 375'] = { ...steps, ...(await audit(page, true)) };
    await shot(page, 'C5-chiusura-banco-375');
    await ctx.close();
  }
  record('C5 ricevimento e chiusura', out);
});

// ── C6 · area cliccabile effettiva delle caselle ─────────────────────────────
test('C6 · caselle: disegno e area che risponde al tocco (angoli del quadrato da 44 px)', async ({ browser }) => {
  const out: Record<string, unknown> = {};
  const probe = await open(browser, 'bakery', { width: 1440, height: 900 });
  const receipt = await firstDetail(probe.page, '/receipts', '/receipts');
  await probe.ctx.close();
  for (const vp of [{ width: 375, height: 812, touch: true }, { width: 1440, height: 900, touch: false }]) {
    for (const url of ['/banco/chiusura', '/ingredients', '/orders', '/documents/new', receipt]) {
      const { ctx, page } = await open(browser, 'bakery', vp);
      await page.goto(url);
      await page.waitForLoadState('networkidle').catch(() => {});
      const banner = page.getByTestId('draft-resume');
      if (await banner.isVisible().catch(() => false)) { await banner.getByRole('button', { name: 'Scarta' }).click(); await page.getByRole('button', { name: 'Sì, scarta' }).click().catch(() => {}); await page.waitForTimeout(800); }
      const boxes = page.locator('input[type="checkbox"]:visible');
      const n = Math.min(await boxes.count(), 6);
      const list = [];
      for (let i = 0; i < n; i++) {
        const cb = boxes.nth(i);
        await cb.scrollIntoViewIfNeeded();
        const geo = await cb.evaluate((input) => {
          const el = input as HTMLInputElement;
          const label = el.closest('label') ?? (el.id ? document.querySelector(`label[for="${el.id}"]`) : null);
          const r = el.getBoundingClientRect();
          const name = el.getAttribute('aria-label') || label?.textContent?.trim().slice(0, 40) || '(senza nome)';
          const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
          const pts = [[-21, -21], [21, -21], [-21, 21], [21, 21]].map(([dx, dy]) => [cx + dx, cy + dy]);
          const miss: string[] = [];
          const hits = pts.map(([x, y]) => {
            const at = document.elementFromPoint(x, y);
            const ok = !!at && (at === el || (!!label && label.contains(at) && !at.closest('a, button, select, textarea, input:not([type="checkbox"])')));
            if (!ok) { const h = at as HTMLElement | null; const fixed = h?.closest('nav, header, footer, [class*="fixed"], [class*="sticky"]'); miss.push(`${h ? h.tagName.toLowerCase() : 'niente'}${fixed ? ' in ' + fixed.tagName.toLowerCase() + ' fissa/sticky' : ''} ${(h?.innerText || h?.getAttribute('aria-label') || '').trim().slice(0, 20)}`); }
            return ok;
          });
          const lr = label?.getBoundingClientRect();
          return { name, disegno: `${Math.round(r.width)}x${Math.round(r.height)}`, label: lr ? `${Math.round(lr.width)}x${Math.round(lr.height)}` : 'nessuna', angoliCheRispondono: hits.filter(Boolean).length, angoliMancati: miss, disabled: el.disabled, pts };
        });
        // prova reale: tocco/click sull'angolo in alto a sinistra del quadrato da 44, poi di nuovo per ripristinare
        let toggles: boolean | string = 'non provato';
        if (!geo.disabled) {
          const before = await cb.isChecked();
          const [x, y] = geo.pts[0];
          if (vp.touch) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y);
          await page.waitForTimeout(150);
          toggles = (await cb.isChecked()) !== before;
          if (toggles) { if (vp.touch) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y); await page.waitForTimeout(150); }
        }
        const { pts: _p, ...rest } = geo;
        list.push({ ...rest, angoloAltoSinistraCommuta: toggles });
      }
      out[`${vp.width} ${url.replace(new RegExp(UUID), '<id>')}`] = list.length ? list : 'nessuna casella visibile';
      await ctx.close();
    }
  }
  record('C6 caselle', out);
});

// ── C7 · stati mancanti, invito, portale ─────────────────────────────────────
test('C7a · caricamento: navigazione lenta verso il magazzino mostra lo scheletro, mai uno zero', async ({ browser }) => {
  const out: Record<string, unknown> = {};
  for (const vp of [{ width: 375, height: 812, touch: true }, { width: 1440, height: 900 }]) {
    const { ctx, page } = await open(browser, 'bakery', vp);
    await page.goto('/dashboard');
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.route(/\/inventory(\?|$)/, async (route) => {
      if (route.request().headers()['rsc'] === '1') await new Promise((r) => setTimeout(r, 3_000));
      await route.continue();
    });
    await page.locator('a[href="/inventory"]:visible').first().click();
    await page.waitForTimeout(900);
    const st = await page.evaluate(() => {
      const main = document.querySelector('main');
      return {
        url: location.pathname,
        scheletri: document.querySelectorAll('.animate-pulse, [data-testid*="skeleton"]').length,
        ariaBusy: document.querySelectorAll('[aria-busy="true"]').length,
        statoAnnunciato: Array.from(document.querySelectorAll('[role="status"]')).map((e) => (e.textContent || '').trim().slice(0, 60)).filter(Boolean),
        zeriNelContenuto: (main?.innerText.match(/(^|\s)0(\s|$)/g) ?? []).length,
        testo: (main?.innerText ?? '').trim().slice(0, 120),
      };
    });
    await shot(page, `C7a-caricamento-${vp.width}`);
    await page.unroute(/\/inventory(\?|$)/);
    await expect(page).toHaveURL(/\/inventory/, { timeout: 15_000 });
    out[`${vp.width}`] = st;
    await ctx.close();
  }
  record('C7a caricamento', out);
});

test('C7b · dati parziali e recupero della lettura: storico prezzi e banco con una fonte illeggibile', async ({ browser }) => {
  const out: Record<string, unknown> = {};
  const { ctx, page } = await open(browser, 'bakery', { width: 375, height: 812, touch: true });
  const ing = await firstDetail(page, '/ingredients', '/ingredients');
  sql('revoke select on public.ingredient_price_events from authenticated');
  try {
    await page.goto(ing);
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.getByRole('heading', { level: 1 }).first().waitFor({ timeout: 15_000 }).catch(() => {});
    out['ingrediente con storico illeggibile'] = {
      nomeVisibile: await page.getByRole('heading', { level: 1 }).first().isVisible(),
      formModificabile: await page.getByRole('button', { name: /Salva/ }).first().isVisible(),
      storicoDichiarato: await page.getByText(/Storico non disponibile/).first().isVisible(),
      origineDichiarata: await page.getByText(/Origine del prezzo non disponibile/).first().isVisible(),
      ...(await audit(page, true)),
    };
    await page.getByText(/Storico non disponibile/).first().scrollIntoViewIfNeeded();
    await shot(page, 'C7b-parziale-ingrediente-375');
  } finally { sql('grant select on public.ingredient_price_events to authenticated'); }
  await page.reload();
  await page.waitForLoadState('networkidle').catch(() => {});
  out['ingrediente dopo il ripristino'] = { storicoAncoraNonDisponibile: await page.getByText(/Storico non disponibile/).count(), storicoPrezzi: await page.getByText('Storico prezzi').first().isVisible().catch(() => false) };

  sql('revoke select on public.finished_goods_movements from authenticated');
  try {
    await page.goto('/banco');
    const stamps = await page.locator('[data-testid="source-stamp"]').evaluateAll((s) => s.map((x) => `${x.getAttribute('data-section')}:${x.getAttribute('data-state')}`));
    const retry = page.getByRole('link', { name: 'Riprova' }).first();
    out['banco con movimenti illeggibili'] = { sezioni: stamps, riprova: await retry.isVisible().catch(() => false), nessunaRimanenzaFalsa: await page.getByText('Nessuna rimanenza registrata a banco.').count() === 0, ...(await audit(page, true)) };
    await shot(page, 'C7b-parziale-banco-375');
    sql('grant select on public.finished_goods_movements to authenticated');
    // «Riprova» c'è solo dove la sezione la prevede (per chi scrive, vendita rapida e chiusura non la hanno):
    // altrimenti il recupero è ricaricare la pagina.
    if (await retry.isVisible().catch(() => false)) await retry.click(); else await page.reload();
    await page.waitForLoadState('networkidle').catch(() => {});
    out['banco dopo il recupero'] = await page.locator('[data-testid="source-stamp"]').evaluateAll((s) => s.map((x) => `${x.getAttribute('data-section')}:${x.getAttribute('data-state')}`));
    await shot(page, 'C7b-banco-recuperato-375');
  } finally { sql('grant select on public.finished_goods_movements to authenticated'); }
  await ctx.close();
  record('C7b parziale e recupero lettura', out);
});

test('C7c · testo lungo: nome dell\'ingrediente e del fornitore da 140 caratteri, con una parola senza spazi', async ({ browser }) => {
  const email = (BAKERY as Cred).email;
  const org = sql(`select m.organization_id from public.org_members m join auth.users u on u.id = m.user_id where u.email = ${lit(email)} limit 1`);
  const ingId = sql(`select id from public.ingredient_products where organization_id = ${lit(org)} and name = 'Burro 82% m.g.' limit 1`);
  const supId = sql(`select id from public.suppliers where organization_id = ${lit(org)} and name = 'Molino Esterno E2E' limit 1`);
  expect(ingId, 'ingrediente del seed').not.toBe('');
  const LONG_ING = 'Burro di centrifuga extra fresco 82% materia grassa per sfogliatura laminata ProduttoreConUnNomeLunghissimoSenzaSpaziPerLaCesura';
  const LONG_SUP = 'Molino Esterno E2E — Società Cooperativa Agricola dei Mugnai della Valle con Sede Legale e Magazzino SeparatiSenzaSpaziFinoAllaFine';
  const out: Record<string, unknown> = {};
  sql(`update public.ingredient_products set name = ${lit(LONG_ING)} where id = ${lit(ingId)}`);
  if (supId) sql(`update public.suppliers set name = ${lit(LONG_SUP)} where id = ${lit(supId)}`);
  try {
    for (const vp of [{ width: 375, height: 812, touch: true }, { width: 1440, height: 900 }]) {
      const { ctx, page } = await open(browser, 'bakery', vp);
      const receipt = await firstDetail(page, '/receipts', '/receipts');
      for (const url of ['/ingredients', `/ingredients/${ingId}`, '/inventory?vista=tutti', '/orders', '/suppliers', '/receipts', receipt, '/activity?coda=oggi', '/orders/new']) {
        await page.goto(url);
        await page.waitForLoadState('networkidle').catch(() => {});
        const shown = await page.evaluate(([a, b]) => { const t = document.body.innerText; return { ingredienteIntero: t.includes(a), fornitoreIntero: t.includes(b), ingredienteParziale: !t.includes(a) && t.includes(a.slice(0, 20)), fornitoreParziale: !t.includes(b) && t.includes(b.slice(0, 20)) }; }, [LONG_ING, LONG_SUP]);
        out[`${vp.width} ${url.replace(new RegExp(UUID), '<id>')}`] = { ...shown, ...(await audit(page, !!vp.touch)) };
        if (['/ingredients', '/orders', '/suppliers'].includes(url) || url === `/ingredients/${ingId}`) await shot(page, `C7c-testo-lungo-${vp.width}${url.replace(/[/?=]+/g, '-').replace(new RegExp(UUID), 'id')}`);
      }
      await ctx.close();
    }
  } finally {
    sql(`update public.ingredient_products set name = 'Burro 82% m.g.' where id = ${lit(ingId)}`);
    if (supId) sql(`update public.suppliers set name = 'Molino Esterno E2E' where id = ${lit(supId)}`);
  }
  record('C7c testo lungo', out);
});

test('C7d · errore e recupero di un\'azione: chiusura del banco con rete interrotta, con errore del database, poi riuscita', async ({ browser }) => {
  const out: Record<string, unknown> = {};
  const { ctx, page } = await open(browser, 'bakery', { width: 375, height: 812, touch: true });
  await page.goto('/banco/chiusura');
  await page.waitForLoadState('networkidle').catch(() => {});
  const banner = page.getByTestId('draft-resume');
  if (await banner.isVisible().catch(() => false)) { await banner.getByRole('button', { name: 'Scarta' }).click(); await page.getByRole('button', { name: 'Sì, scarta' }).click(); await expect(banner).toHaveCount(0, { timeout: 15_000 }); }
  const rows = page.getByTestId('counter-row');
  if (!(await rows.count())) { record('C7d errore e recupero', 'nessun prodotto a banco: non provato'); await ctx.close(); return; }
  const counted = rows.first().getByLabel('Contati', { exact: true });
  const value = await counted.inputValue();
  const confirm = page.getByRole('button', { name: /Conferma chiusura/ });
  const snapshot = async () => ({
    url: new URL(page.url()).pathname,
    form: await page.getByTestId('counter-close').isVisible().catch(() => false),
    contati: await counted.inputValue().catch(() => null),
    avvisi: await page.locator('[role="alert"]').evaluateAll((a) => a.map((x) => (x.textContent || '').trim().slice(0, 120)).filter(Boolean)),
    esiti: await page.getByTestId('counter-row-outcome').evaluateAll((o) => o.map((x) => `${x.getAttribute('data-status')}: ${(x.textContent || '').trim().slice(0, 80)}`)),
    paginaErrore: (await page.locator('main').innerText().catch(() => '')).slice(0, 160),
  });

  // 1) rete interrotta sulla richiesta dell'azione: niente arriva al server. Prima si scrive un conteggio
  //    diverso dal proposto, per vedere se sopravvive.
  const typed = String(Math.max(0, Number(value) - 1));
  await counted.fill(typed);
  await page.waitForTimeout(1_200); // la bozza del dispositivo ha il suo ritardo
  out['0 conteggio scritto'] = { proposto: value, scritto: typed };
  await page.route('**/banco/chiusura', (route) => (route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.continue()));
  await confirm.click();
  await page.waitForTimeout(2_500);
  out['1 rete interrotta'] = await snapshot();
  await shot(page, 'C7d-1-rete-interrotta-375');
  await page.unroute('**/banco/chiusura');
  if (!(await page.getByTestId('counter-close').isVisible().catch(() => false))) {
    // la pagina è stata sostituita: si riparte da capo (è il risultato da riportare)
    await page.goto('/banco/chiusura');
    await page.waitForLoadState('networkidle').catch(() => {});
    out['1b dopo il ricaricamento'] = { bannerRipresa: await banner.isVisible().catch(() => false), contati: await counted.inputValue().catch(() => null) };
    if (await banner.isVisible().catch(() => false)) await banner.getByRole('button', { name: /Riprendi|Riparti/ }).first().click().catch(() => {});
    out['1c dopo la ripresa'] = { contati: await counted.inputValue().catch(() => null) };
  }

  // 2) errore del database: la funzione della chiusura non è eseguibile per questo ruolo
  sql('revoke execute on function public.close_counter_batch(jsonb, text) from authenticated');
  try {
    await counted.fill(value);
    await confirm.click();
    await page.waitForTimeout(2_500);
    out['2 errore del database'] = await snapshot();
    await shot(page, 'C7d-2-errore-database-375');
  } finally { sql('grant execute on function public.close_counter_batch(jsonb, text) to authenticated'); }

  // 3) recupero: stesso gesto, ora riesce
  if (await confirm.isVisible().catch(() => false)) {
    await confirm.click();
    await expect(page.getByTestId('counter-row-outcome').first()).toBeVisible({ timeout: 20_000 }).catch(() => {});
  }
  out['3 riprova'] = await snapshot();
  await shot(page, 'C7d-3-riprova-375');
  await ctx.close();
  record('C7d errore e recupero', out);
});

test('C7e · invito valido e accettazione con un account sintetico nuovo; poi pulizia', async ({ browser }) => {
  test.skip(!TEAM_OWNER, 'titolare della pasticceria «Squadra» non configurato');
  const email = `design-invito-${Date.now()}@example.test`;
  const password = crypto.randomBytes(18).toString('base64url'); // solo per questo account usa-e-getta, mai stampata
  const out: Record<string, unknown> = {};
  try {
    const owner = await open(browser, 'team', { width: 1440, height: 900 });
    await owner.page.goto('/settings');
    const card = owner.page.getByTestId('team-card');
    await card.getByLabel('Email della persona').fill(email);
    await card.getByLabel('Ruolo', { exact: true }).selectOption('viewer');
    await card.getByRole('button', { name: 'Crea invito' }).click();
    const link = card.getByTestId('team-invite-link');
    await expect(link).toBeVisible();
    const invitePath = new URL((await link.innerText()).trim()).pathname;
    await shot(owner.page, 'C7e-0-invito-creato-1440');
    await owner.ctx.close();

    for (const vp of [{ width: 375, height: 812, touch: true }, { width: 1440, height: 900 }]) {
      const anon = await open(browser, null, vp);
      await anon.page.goto(invitePath);
      out[`anonimo ${vp.width}`] = { testo: (await anon.page.getByTestId('invite-page').innerText()).slice(0, 160), ...(await audit(anon.page, !!vp.touch)) };
      await shot(anon.page, `C7e-1-invito-valido-anonimo-${vp.width}`);
      await anon.ctx.close();
    }
    const m = await open(browser, null, { width: 375, height: 812, touch: true });
    await m.page.goto(invitePath);
    await m.page.getByTestId('invite-signup').click();
    await m.page.getByLabel('Email').fill(email);
    await m.page.getByLabel('Password').fill(password);
    await shot(m.page, 'C7e-2-registrazione-da-invito-375');
    await m.page.getByRole('button', { name: 'Crea account' }).click();
    await m.page.waitForURL((u) => u.pathname !== '/signup', { timeout: 45_000 });
    if (new URL(m.page.url()).pathname !== invitePath) await m.page.goto(invitePath);
    const accept = m.page.getByRole('button', { name: 'Accetta l\'invito' });
    await expect(accept).toBeVisible();
    out['da accettare 375'] = { testo: (await m.page.getByTestId('invite-page').innerText()).slice(0, 220), ...(await audit(m.page, true)) };
    await shot(m.page, 'C7e-3-invito-da-accettare-375');
    await accept.click();
    await m.page.waitForURL(/\/dashboard/, { timeout: 45_000 });
    out['dopo l\'accettazione 375'] = { url: new URL(m.page.url()).pathname, solaLettura: await m.page.getByText(/sola lettura/i).first().isVisible().catch(() => false), ...(await audit(m.page, true)) };
    await shot(m.page, 'C7e-4-dopo-accettazione-375');
    await m.ctx.close();
    record('C7e invito', out);
  } finally {
    // solo l'account sintetico usa-e-getta di questo test (e la riga di audit della sua accettazione)
    sql(`delete from public.audit_logs where actor_user_id = (select id from auth.users where email = ${lit(email)});
         delete from public.org_members where user_id = (select id from auth.users where email = ${lit(email)});
         delete from public.org_invites where email = ${lit(email)};
         delete from auth.users where email = ${lit(email)};`);
  }
});

test('C7f · portale valido del fornitore occasionale: elenco e ordine, telefono e desktop', async ({ browser }) => {
  const out: Record<string, unknown> = {};
  const { ctx, page } = await open(browser, 'bakery', { width: 1440, height: 900 });
  await page.goto('/suppliers');
  const row = page.locator('tr', { hasText: 'Molino Esterno E2E' }).first();
  await row.getByRole('link', { name: /Scheda/ }).click();
  await page.waitForURL(/\/suppliers\/[0-9a-f-]+$/);
  await page.getByRole('button', { name: /Genera link portale/ }).click();
  const openLink = page.getByRole('link', { name: /Apri/ }).filter({ hasText: '↗' });
  await expect(openLink).toBeVisible({ timeout: 30_000 });
  const portal = new URL((await openLink.getAttribute('href')) ?? '', BASE).pathname;
  await ctx.close();
  for (const vp of [{ width: 375, height: 812, touch: true }, { width: 1440, height: 900 }]) {
    const anon = await open(browser, null, vp);
    await anon.page.goto(portal);
    await anon.page.waitForLoadState('networkidle').catch(() => {});
    out[`elenco ${vp.width}`] = { titolo: (await anon.page.locator('h1').first().innerText().catch(() => '')).slice(0, 80), ...(await audit(anon.page, !!vp.touch)) };
    await shot(anon.page, `C7f-portale-elenco-${vp.width}`);
    const hrefs = await anon.page.locator('a[href]').evaluateAll((as) => as.map((a) => a.getAttribute('href') ?? ''));
    const orderHref = hrefs.find((h) => new RegExp(`/orders/${UUID}$`).test(h));
    if (orderHref) {
      await anon.page.goto(orderHref);
      await anon.page.waitForLoadState('networkidle').catch(() => {});
      out[`ordine ${vp.width}`] = { url: new URL(anon.page.url()).pathname.replace(/\/portal\/[^/]+/, '/portal/<token>').replace(new RegExp(UUID), '<id>'), ...(await audit(anon.page, !!vp.touch)) };
      await shot(anon.page, `C7f-portale-ordine-${vp.width}`);
    } else out[`ordine ${vp.width}`] = 'nessun ordine nel portale';
    await anon.ctx.close();
  }
  record('C7f portale', out);
});

// ── C8 · gerarchia dei pulsanti pieni ────────────────────────────────────────
test('C8 · pulsanti pieni visibili per pagina, con posizione', async ({ browser }) => {
  const out: Record<string, unknown> = {};
  const probe = await open(browser, 'bakery', { width: 1440, height: 900 });
  const details = {
    receipt: await firstDetail(probe.page, '/receipts', '/receipts'),
    doc: await firstDetail(probe.page, '/documents', '/documents'),
    order: await firstDetail(probe.page, '/orders', '/orders'),
    ing: await firstDetail(probe.page, '/ingredients', '/ingredients'),
    recipe: await firstDetail(probe.page, '/recipes', '/recipes'),
  };
  await probe.ctx.close();
  const urls = ['/dashboard', '/activity?coda=oggi', '/inventory', '/receipts', details.receipt, '/documents', details.doc, '/orders', details.order, '/orders/new', '/banco', '/banco/chiusura', '/production', '/production/new', '/customers', '/recipes', details.recipe, '/ingredients', details.ing, '/suppliers', '/settings', '/analytics'];
  for (const vp of [{ width: 1440, height: 900 }, { width: 375, height: 812, touch: true }]) {
    const { ctx, page } = await open(browser, 'bakery', vp);
    for (const url of urls) {
      await page.goto(url);
      await page.waitForLoadState('networkidle').catch(() => {});
      out[`${vp.width} ${url.replace(new RegExp(UUID), '<id>')}`] = await page.evaluate(() => {
        const primary = getComputedStyle(document.documentElement).getPropertyValue('--color-primary').trim();
        const probe = document.createElement('span'); probe.style.color = primary; document.body.appendChild(probe);
        const rgb = getComputedStyle(probe).color; probe.remove();
        const filled = Array.from(document.querySelectorAll<HTMLElement>('main button, main a, main [role="button"]')).filter((el) => {
          const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
          return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.backgroundColor === rgb;
        });
        return filled.map((el) => {
          const r = el.getBoundingClientRect();
          const box = el.closest('form, section, [data-testid], li, article');
          return `${(el.innerText || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 40)} @${Math.round(r.top + scrollY)}${r.top < innerHeight ? ' (primo schermo)' : ''}${(el as HTMLButtonElement).disabled ? ' [disabilitato]' : ''} in ${box?.getAttribute('data-testid') ?? box?.tagName.toLowerCase() ?? 'main'}`;
        });
      });
    }
    await ctx.close();
  }
  record('C8 pulsanti pieni', out);
});

// ── C9 · troncature con i dati del seed (nomi normali), stesse pagine di C8 ─────
test('C9 · testo troncato con ellissi o tagliato, con i nomi del seed, a 375 e 1440', async ({ browser }) => {
  const out: Record<string, unknown> = {};
  const probe = await open(browser, 'bakery', { width: 1440, height: 900 });
  const details = [
    await firstDetail(probe.page, '/receipts', '/receipts'), await firstDetail(probe.page, '/documents', '/documents'),
    await firstDetail(probe.page, '/orders', '/orders'), await firstDetail(probe.page, '/ingredients', '/ingredients'),
    await firstDetail(probe.page, '/recipes', '/recipes'),
  ];
  await probe.ctx.close();
  const urls = ['/dashboard', '/activity?coda=oggi', '/inventory', '/inventory?vista=tutti', '/receipts', '/documents', '/orders', '/orders/new', '/banco', '/banco/chiusura', '/production', '/production/new', '/customers', '/recipes', '/ingredients', '/suppliers', '/settings', '/analytics', ...details];
  for (const vp of [{ width: 375, height: 812, touch: true }, { width: 1440, height: 900 }]) {
    const { ctx, page } = await open(browser, 'bakery', vp);
    for (const url of urls) {
      await page.goto(url);
      await page.waitForLoadState('networkidle').catch(() => {});
      const a = await audit(page, !!vp.touch);
      if (a.truncatedCount || a.clipped.length || a.offscreen || a.overflowPx) out[`${vp.width} ${url.replace(new RegExp(UUID), '<id>')}`] = { troncati: a.truncated, tagliatiNelControllo: a.clipped, fuoriBordo: a.offs, scorrimento: a.overflowPx };
    }
    await ctx.close();
  }
  record('C9 troncature', { pagine: urls.length * 2, conTroncatureOTagli: out });
});

// ── R1 · H4h: bozza del piano già sul server e primo autosalvataggio ─────────
// Sequenza ESATTA di H4h (freshPlan: goto e subito count(), poi route, fill, poll 5 s), senza nulla in mezzo.
// Bracci: A bozza sul server prima del goto · B nessuna bozza · C bozza scartata dall'interfaccia come fa
// la pulizia di H4g, contesto chiuso subito dopo · D nessuna bozza, script della pagina rallentati di 1,5 s
// (idratazione lenta, come sotto carico). Dopo il poll si guarda se il banner c'era (mancato da count()).
// Sequenza «nuova» (bracci A2, D2): freshPlan aspetta `form[data-draft-state]` diverso da «checking»
// (il hook ha controllato la bozza, quindi la pagina è idratata). Sulla build senza l'attributo si registra.
// Giri ridotti con R1_GIRI (es. 4).
test('R1 · H4h: la sequenza esatta del test, con e senza una bozza del piano sul server', async ({ browser }) => {
  test.setTimeout(1_200_000);
  const runs: Record<string, unknown>[] = [];
  const discardIfAny = async (page: Page) => {
    const b = page.getByTestId('draft-resume');
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.waitForTimeout(500);
    if (await b.isVisible().catch(() => false)) {
      await b.getByRole('button', { name: 'Scarta' }).click();
      await page.getByRole('button', { name: 'Sì, scarta' }).click();
      await expect(b).toHaveCount(0, { timeout: 15_000 });
    }
  };
  const draftExists = () => Number(sql(`select count(*) from public.work_drafts where kind = 'plan' and owner_id = (select id from auth.users where email = ${lit((BAKERY as Cred).email)})`));
  const g = Number(process.env.R1_GIRI ?? 0);
  const arms = [['A', 12, 'vecchia'], ['B', 12, 'vecchia'], ['C', 6, 'vecchia'], ['D', 6, 'vecchia'], ['A2', 6, 'nuova'], ['D2', 6, 'nuova']] as const;
  for (const [arm, n0, seq] of arms) {
    const n = g > 0 ? Math.min(g, n0) : n0;
    for (let i = 0; i < n; i++) {
      const prep = await open(browser, 'bakery', { width: 1280, height: 720 });
      await prep.page.goto('/production/new');
      await discardIfAny(prep.page);
      if (arm === 'A' || arm === 'C' || arm === 'A2') {
        await prep.page.locator('#plan-new-notes').fill(`R1 bozza precedente ${arm}${i}`);
        await expect(prep.page.getByTestId('draft-saved-note')).toBeVisible({ timeout: 15_000 });
      }
      if (arm === 'C') {
        await prep.page.reload();
        const b = prep.page.getByTestId('draft-resume');
        await b.getByRole('button', { name: 'Scarta' }).click();
        await prep.page.getByRole('button', { name: 'Sì, scarta' }).click();
        await expect(b).toHaveCount(0);
      }
      await prep.ctx.close();
      const bozzeSulServer = draftExists();

      const { ctx, page } = await open(browser, 'bakery', { width: 1280, height: 720 });
      if (arm.startsWith('D')) await page.route('**/_next/static/chunks/**', async (route) => { await new Promise((r) => setTimeout(r, 1_500)); await route.continue(); });
      await page.goto('/production/new');
      const server = page.getByTestId('draft-resume');
      let attributo: string | null = null;
      if (seq === 'nuova') {
        const form = page.locator('form[data-draft-state]');
        try { await expect(form).not.toHaveAttribute('data-draft-state', 'checking', { timeout: 30_000 }); attributo = await form.getAttribute('data-draft-state'); }
        catch { attributo = 'assente'; }
      }
      const seen = await server.count();
      if (seen) {
        await server.getByRole('button', { name: 'Scarta' }).click();
        await page.getByRole('button', { name: 'Sì, scarta' }).click();
        await expect(server).toHaveCount(0, { timeout: 15_000 });
      }
      let posts = 0;
      await page.route('**/api/work-drafts', async (route) => { if (route.request().method() === 'POST') posts++; await route.continue(); });
      // dal residuo 1 il campo resta bloccato finché la bozza proposta non è risolta: lo si registra (6 s, poi avanti)
      let campoBloccato = false;
      try { await page.locator('#plan-new-notes').fill('H4h prima versione', { timeout: 6_000 }); } catch { campoBloccato = true; }
      let pass = true;
      try { await expect.poll(() => posts, { timeout: 5_000 }).toBe(1); } catch { pass = false; }
      const bannerDopo = await server.count();
      runs.push({ braccio: arm, sequenza: seq, attributo, bozzeSulServer, countDiFreshPlan: seen, bannerDopoIlPoll: bannerDopo, campoBloccato, post: posts, primoPostEntro5s: pass });
      await page.unroute('**/api/work-drafts');
      if (arm.startsWith('D')) await page.unroute('**/_next/static/chunks/**');
      await discardIfAny(page);
      await ctx.close();
    }
  }
  const summary = (arm: string) => {
    const r = runs.filter((x) => x.braccio === arm);
    return { giri: r.length, falliti: r.filter((x) => !x.primoPostEntro5s).length, bannerMancatoDaCount: r.filter((x) => x.countDiFreshPlan === 0 && (x.bannerDopoIlPoll as number) > 0).length, falliticonBannerMancato: r.filter((x) => !x.primoPostEntro5s && x.countDiFreshPlan === 0 && (x.bannerDopoIlPoll as number) > 0).length };
  };
  record('R1 H4h', { A_bozzaSulServer: summary('A'), B_nessunaBozza: summary('B'), C_scartataComeH4g: summary('C'), D_idratazioneLenta: summary('D'),
    A2_bozzaSulServer_attesaNuova: summary('A2'), D2_idratazioneLenta_attesaNuova: summary('D2'), giri: runs });
});

// ── R2 · T8: l'esito della conferma dal sito resta leggibile? ────────────────
test('R2 · T8: esito «conteggio salvato» osservato con un MutationObserver', async ({ browser, request }) => {
  test.setTimeout(600_000);
  test.skip(!telegramSimAvailable || !TELEGRAM_OWNER, 'Telegram simulato non disponibile');
  const TG_ORG = process.env.E2E_TELEGRAM_ORG_ID ?? '';
  const sim = new TelegramSim();
  await sim.start();
  const runs: unknown[] = [];
  try {
    const { ctx, page } = await open(browser, 'telegram', { width: 1280, height: 720 });
    for (let k = 0; k < 6; k++) {
      const qty = 31 + k;
      if (TG_ORG) freshChatWindow(TG_ORG);
      const out = await sim.say(request, `ho contato ${qty} kg di farina 00`);
      if (!textOf(out).includes('Conteggio di Farina 00')) { runs.push({ qty, proposta: textOf(out).slice(0, 80) }); continue; }
      await page.goto('/activity?coda=oggi');
      const card = page.getByTestId('channel-proposal').filter({ hasText: 'Conteggio di Farina 00' });
      await expect(card).toHaveCount(1);
      await page.evaluate(() => {
        const w = window as unknown as { __t8: Record<string, number | string | null> };
        w.__t8 = { t0: performance.now(), shownAt: null, hiddenAt: null, cardGoneAt: null, text: null };
        new MutationObserver(() => {
          const now = performance.now();
          const o = document.querySelector('[data-testid="channel-proposal-outcome"]');
          if (o && w.__t8.shownAt === null) { w.__t8.shownAt = now; w.__t8.text = (o.textContent || '').slice(0, 60); }
          if (!o && w.__t8.shownAt !== null && w.__t8.hiddenAt === null) w.__t8.hiddenAt = now;
          const c = Array.from(document.querySelectorAll('[data-testid="channel-proposal"]')).find((x) => (x.textContent || '').includes('Conteggio di Farina 00'));
          if (!c && w.__t8.cardGoneAt === null) w.__t8.cardGoneAt = now;
        }).observe(document.body, { subtree: true, childList: true, characterData: true });
        w.__t8.t0 = performance.now();
      });
      await card.getByRole('button', { name: `Registra ${qty} kg` }).click();
      let pass = true;
      try { await expect(card.getByTestId('channel-proposal-outcome').first()).toContainText('conteggio salvato', { timeout: 15_000 }); } catch { pass = false; }
      await page.waitForTimeout(1_500);
      const t = await page.evaluate(() => (window as unknown as { __t8: Record<string, number | string | null> }).__t8);
      const n = (v: unknown) => (typeof v === 'number' ? Math.round(v - (t.t0 as number)) : null);
      runs.push({
        qty, asserzioneDiT8: pass, esitoComparsoMs: n(t.shownAt), esitoSparitoMs: n(t.hiddenAt), schedaSparitaMs: n(t.cardGoneAt),
        esitoVisibileMs: typeof t.shownAt === 'number' ? Math.round(((t.hiddenAt as number | null) ?? performance.now()) - t.shownAt) : null, testo: t.text,
      });
    }
    await ctx.close();
  } finally { await sim.stop(); }
  record('R2 T8', runs);
});

// ── R3 · richieste della home (stesso metodo della misura: log del gateway locale) ──
test('R3 · richieste verso Supabase all\'apertura di /dashboard e /inventory, con le letture dello stato del canale', async ({ browser }) => {
  test.skip(!HOME_OWNER, 'titolare della home non configurato');
  const out: Record<string, unknown> = {};
  const { ctx, page } = await open(browser, 'home', { width: 1280, height: 720 });
  await page.goto('/dashboard');
  await page.waitForLoadState('networkidle');
  for (const url of ['/dashboard', '/inventory']) {
    const runs: { total: number; auth: number; rest: number; canale: number }[] = [];
    for (let i = 0; i < 5; i++) {
      await page.waitForTimeout(1_200);
      const since = new Date();
      await page.goto(url);
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(600);
      const log = execFileSync('docker', ['logs', '--since', since.toISOString(), KONG], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      const lines = log.split('\n').filter((l) => /"(GET|POST|HEAD|PATCH|DELETE) \/(auth|rest)\/v1\//.test(l) && l.includes('"node"'));
      const auth = lines.filter((l) => l.includes(' /auth/v1/')).length;
      runs.push({ total: lines.length, auth, rest: lines.length - auth, canale: lines.filter((l) => l.includes('/rest/v1/rpc/channel_link_status')).length });
    }
    const med = (k: keyof (typeof runs)[number]) => runs.map((r) => r[k]).sort((a, b) => a - b)[2];
    out[url] = { giri: runs, mediana: { total: med('total'), auth: med('auth'), rest: med('rest'), canale: med('canale') } };
  }
  await ctx.close();
  record('R3 richieste', out);
});

// ── C10 · bozza del piano già salvata (residuo 1, H4h) ────────────────────────
// Stessa sequenza sulla build prima e dopo la correzione; registra, non asserisce. Per ogni caso:
// richieste POST della bozza, cosa dice la pagina, cosa c'è nel campo e cosa c'è sul server.
// Pasticceria della home (HOME_OWNER), separata da quella della suite; le bozze di prova hanno note «C10 …»
// e il finally toglie solo quelle.
test('C10 · bozza già salvata: apertura, modifica prima di scegliere, «Riparti», «Scarta», ripresa e modifica', async ({ browser }) => {
  test.setTimeout(240_000);
  const cred = CREDS.home;
  test.skip(!cred, 'utente della home non configurato');
  const ownerId = sql(`select id from auth.users where email = ${lit(cred!.email)}`);
  const dbNotes = () => sql(`select coalesce((select payload->>'notes' from work_drafts where owner_id = '${ownerId}' and kind = 'plan'), '(nessuna bozza)')`);
  const out: Record<string, unknown> = {};
  const { ctx, page } = await open(browser, 'home', { width: 1440, height: 900 });
  let posts = 0;
  page.on('request', (r) => { if (r.url().includes('/api/work-drafts') && r.method() === 'POST') posts++; });
  const notes = page.locator('#plan-new-notes');
  const banner = page.getByTestId('draft-resume');
  // Dopo l'idratazione: con l'attributo nuovo si aspetta quello, sulla build di prima un tempo fisso.
  const settle = async () => {
    await page.waitForLoadState('networkidle');
    if (await page.locator('form[data-draft-state]').count()) await expect(page.locator('form[data-draft-state]')).not.toHaveAttribute('data-draft-state', 'checking');
    else await page.waitForTimeout(1_500);
  };
  const open_ = async () => { await page.goto('/production/new'); await settle(); };
  const reload = async () => { await page.reload(); await settle(); };
  const waitSave = () => page.waitForTimeout(2_500); // debounce 800 ms + rete
  /** Bozza salvata dal flusso reale: nuovo piano, una nota, «Bozza salvata». */
  async function seed(text: string) {
    await open_();
    if (await banner.count()) { await banner.getByRole('button', { name: 'Scarta' }).click(); await page.getByRole('button', { name: 'Sì, scarta' }).click(); await expect(banner).toHaveCount(0, { timeout: 15_000 }); }
    await notes.fill(text);
    await expect(page.getByTestId('draft-saved-note')).toContainText('Bozza salvata', { timeout: 15_000 });
    await reload();
  }
  /** Con la bozza in sospeso il campo può essere bloccato (residuo 1): si prova 3 s e si registra se ha scritto. */
  const tryFill = async (text: string) => { try { await notes.fill(text, { timeout: 3_000 }); return true; } catch { return false; } };
  const view = async () => ({
    banner: await banner.count() > 0,
    avvisoNonSalvato: await page.getByTestId('draft-edited-held').count() > 0,
    campoBloccato: await notes.isDisabled(),
    sceltaSpiegata: await page.getByTestId('draft-choice-first').count() > 0,
    campo: await notes.inputValue(),
    server: dbNotes(),
  });
  try {
    // A · apertura con una bozza salvata, modifica senza scegliere, ricarica
    await seed('C10 salvata A');
    const aOpen = await view();
    posts = 0;
    const typedA = await tryFill('C10 scritta A');
    await waitSave();
    const aEdited = { ...(await view()), scritto: typedA, post: posts };
    await shot(page, 'C10-A-modifica-senza-scelta');
    await reload();
    out['A apertura, modifica senza scegliere, ricarica'] = { apertura: aOpen, dopoLaModifica: aEdited, dopoRicarica: await view() };

    // B · modifica, poi «Riparti dalla bozza»
    posts = 0;
    const typedB = await tryFill('C10 scritta B');
    await waitSave();
    await banner.getByRole('button', { name: 'Riparti dalla bozza' }).click();
    const askedB = await page.getByText('Sostituire quello che hai scritto con la bozza salvata?').count() > 0;
    const fieldAfterClick = await notes.inputValue();
    if (askedB) {
      await shot(page, 'C10-B-conferma-ripresa');
      await page.getByRole('button', { name: 'Sì, riprendi la bozza' }).click();
    }
    await waitSave();
    out['B modifica, poi «Riparti dalla bozza»'] = { scritto: typedB, chiedeConferma: askedB, campoSubitoDopoIlClic: fieldAfterClick, dopo: { ...(await view()), post: posts } };

    // C · modifica, poi «Scarta», poi si esce e si rientra
    await seed('C10 salvata C');
    posts = 0;
    const typedC = await tryFill('C10 scritta C');
    await waitSave();
    await banner.getByRole('button', { name: 'Scarta' }).click();
    await page.getByRole('button', { name: 'Sì, scarta' }).click();
    await waitSave();
    const cAfter = { ...(await view()), scritto: typedC, post: posts };
    await page.goto('/dashboard');
    await open_();
    out['C modifica, poi «Scarta», uscita e rientro'] = { dopoLoScarto: cAfter, rientro: await view() };

    // D · ripresa senza modifiche, poi modifica: si salva la modifica
    await seed('C10 salvata D');
    await banner.getByRole('button', { name: 'Riparti dalla bozza' }).click();
    const dResumed = await view();
    posts = 0;
    await notes.fill('C10 modificata D');
    await waitSave();
    out['D ripresa, poi modifica'] = { ripresa: dResumed, dopoLaModifica: { ...(await view()), post: posts } };
  } finally {
    sql(`delete from work_drafts where owner_id = '${ownerId}' and kind = 'plan' and payload->>'notes' like 'C10 %'`);
    await ctx.close();
  }
  record('C10 bozza già salvata', out);
});
