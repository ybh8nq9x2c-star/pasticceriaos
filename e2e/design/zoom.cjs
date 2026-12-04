// =============================================================================
// e2e/design/zoom.cjs — zoom REALE del browser (non viewport emulato) sullo stack locale.
//   cd e2e && NODE_PATH=$PWD/node_modules node design/zoom.cjs <storageState.json> <cartella di uscita>
// storageState: quello salvato da checks.spec.ts (.auth-bakery.json, utente sintetico del seed).
// Tre profili Chromium, stessa finestra 1440×900 e stessi argomenti:
//   controllo   nessuna preferenza                       → atteso inner 1440, DPR 1
//   zoom 200%   partition.default_zoom_level = log2/log1,2 (lo zoom Cmd/Ctrl + del browser)
//   caratteri   webkit.webprefs.default_font_size = 20, 24, 32 (Impostazioni → Dimensione carattere),
//               a 1440×900 e con viewport 375×812 (residuo 3: il testo deve seguire la preferenza)
// Per ogni pagina: dimensioni, DPR, visualViewport.scale, font radice e del corpo (atteso: preferenza × 17/16,
// prova che il profilo è applicato), i controlli geometrici, il testo che NON segue la preferenza (sotto
// 0,86 × radice, esclusi aria-hidden: 14 px a 16 è 0,875) e i campi più bassi del proprio testo.
// channel 'chromium' (Chrome completo in headless): la headless shell ignora le Preferences del profilo.
// Fuori dal runner perché @playwright/test inietta deviceScaleFactor in launchPersistentContext.
// =============================================================================
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { chromium } = require('playwright-core');

const [, , statePath, outDir] = process.argv;
const BASE = process.env.BAKERYOS_E2E_BASE_URL || 'http://localhost:3000';
if (!statePath || !outDir) { console.error('uso: node design/zoom.cjs <storageState.json> <uscita>'); process.exit(2); }
fs.mkdirSync(outDir, { recursive: true });
const cookies = JSON.parse(fs.readFileSync(statePath, 'utf8')).cookies;

const audit = () => {
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const overflow = document.documentElement.scrollWidth - innerWidth;
  const offs = [];
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.right <= innerWidth + 1 || el.closest('[aria-hidden="true"], .sr-only')) continue;
    let ok = false;
    for (let a = el.parentElement; a && a !== document.body && a.tagName !== 'MAIN'; a = a.parentElement) {
      const ox = getComputedStyle(a).overflowX;
      if ((ox === 'auto' || ox === 'scroll') && a.getBoundingClientRect().right <= innerWidth + 1) { ok = true; break; }
    }
    if (!ok) offs.push((el.innerText || el.tagName).trim().slice(0, 40));
  }
  const clipped = [];
  for (const ctl of document.querySelectorAll('button, a, [role="button"], label')) {
    if (!vis(ctl) || ctl.closest('[aria-hidden="true"], .sr-only')) continue;
    const cr = ctl.getBoundingClientRect();
    const w = document.createTreeWalker(ctl, NodeFilter.SHOW_TEXT);
    let worst = 0;
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (!n.textContent.trim() || n.parentElement.closest('.sr-only')) continue;
      const rg = document.createRange(); rg.selectNodeContents(n); const tr = rg.getBoundingClientRect();
      if (tr.width >= 1) worst = Math.max(worst, cr.left - tr.left, tr.right - cr.right);
    }
    if (worst > 2) clipped.push(`${(ctl.innerText || '').trim().slice(0, 40)} (${Math.round(worst)} px)`);
  }
  const truncated = [];
  for (const el of document.querySelectorAll('main *')) {
    if (!vis(el) || el.children.length > 0 || !el.textContent.trim()) continue;
    const s = getComputedStyle(el);
    if ((s.textOverflow === 'ellipsis' || s.overflow === 'hidden' || s.overflowX === 'hidden') && el.scrollWidth > el.clientWidth + 1) truncated.push(el.textContent.trim().slice(0, 50));
  }
  const root = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const fixed = [];
  const seen = new Set();
  const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = tw.nextNode(); n; n = tw.nextNode()) {
    const el = n.parentElement;
    if (!n.textContent.trim() || !el || seen.has(el)) continue;
    seen.add(el);
    if (!vis(el) || el.closest('[aria-hidden="true"], .sr-only, script, style')) continue;
    const fs = parseFloat(getComputedStyle(el).fontSize);
    if (fs < root * 0.86) fixed.push(`${n.textContent.trim().slice(0, 30)} (${fs}px)`);
  }
  const cramped = [];
  for (const c of document.querySelectorAll('input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), select, textarea')) {
    if (!vis(c)) continue;
    const fs = parseFloat(getComputedStyle(c).fontSize);
    if (c.getBoundingClientRect().height < fs * 1.5) cramped.push(`${c.getAttribute('aria-label') || c.name || c.id || c.tagName} ${Math.round(c.getBoundingClientRect().height)}px/${fs}px`);
  }
  return {
    testoNonScalato: fixed.length, testoNonScalatoEsempi: fixed.slice(0, 5), campiStretti: cramped.length, campiStrettiEsempi: cramped.slice(0, 5),
    innerWidth, outerWidth, dpr: devicePixelRatio, scale: visualViewport ? visualViewport.scale : null,
    rootFont: getComputedStyle(document.documentElement).fontSize, bodyFont: getComputedStyle(document.body).fontSize,
    overflowPx: overflow > 1 ? overflow : 0, offscreen: offs.length, offs: offs.slice(0, 5), clipped, truncated: truncated.slice(0, 8), truncatedCount: truncated.length,
  };
};

(async () => {
  const font = (px) => ({ webkit: { webprefs: { default_font_size: px } } });
  const phone = { width: 375, height: 812 };
  const variants = [
    ['controllo', {}, null],
    ['zoom 200%', { partition: { default_zoom_level: { x: Math.log(2) / Math.log(1.2) } } }, null],
    ['caratteri 20px', font(20), null],
    ['caratteri 24px', font(24), null],
    ['caratteri 32px', font(32), null],
    ['controllo 375', {}, phone],
    ['caratteri 24px 375', font(24), phone],
    ['caratteri 32px 375', font(32), phone],
  ];
  const out = {};
  let receipt = null;
  for (const [label, prefs, vp] of variants) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-zoom-'));
    fs.mkdirSync(path.join(dir, 'Default'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Default', 'Preferences'), JSON.stringify(prefs));
    const ctx = await chromium.launchPersistentContext(dir, { channel: 'chromium', headless: true, viewport: vp, args: ['--window-size=1440,900'], locale: 'it-IT' });
    await ctx.addCookies(cookies);
    const page = ctx.pages()[0] || await ctx.newPage();
    if (!receipt) {
      await page.goto(BASE + '/receipts');
      const hrefs = await page.locator('a[href^="/receipts/"]').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
      receipt = hrefs.find((h) => /^\/receipts\/[0-9a-f-]{36}$/.test(h));
    }
    const pages = {};
    for (const url of ['/dashboard', '/inventory', '/banco/chiusura', '/orders', '/ingredients', '/analytics', receipt]) {
      await page.goto(BASE + url, { waitUntil: 'load' });
      await page.waitForLoadState('networkidle').catch(() => {});
      const key = url === receipt ? '/receipts/<id>' : url;
      pages[key] = await page.evaluate(audit);
      if (url === '/dashboard' || url === receipt || url === '/banco/chiusura' || url === '/ingredients') {
        await page.screenshot({ path: path.join(outDir, `C4-${label.replace(/\W+/g, '-')}-${key.replace(/\W+/g, '-')}.png`) });
      }
    }
    out[label] = pages;
    await ctx.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const file = path.join(outDir, 'zoom.json');
  fs.writeFileSync(file, JSON.stringify(out, null, 1));
  for (const [label, pages] of Object.entries(out)) for (const [u, r] of Object.entries(pages)) {
    console.log(label.padEnd(15), u.padEnd(16), `inner ${r.innerWidth} outer ${r.outerWidth} dpr ${r.dpr} scale ${r.scale} root ${r.rootFont} body ${r.bodyFont}`, `| ovf ${r.overflowPx} off ${r.offscreen} clip ${r.clipped.length} trunc ${r.truncatedCount} fisso ${r.testoNonScalato} campi ${r.campiStretti}`);
  }
})();
