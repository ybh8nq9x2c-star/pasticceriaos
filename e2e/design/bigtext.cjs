// =============================================================================
// e2e/design/bigtext.cjs — residuo 3: testo del browser al 200 % su telefono, con PROVE che falliscono.
//   cd e2e && NODE_PATH=$PWD/node_modules node design/bigtext.cjs <storageState.json> <cartella di uscita>
// Stessa tecnica di zoom.cjs (preferenza reale webkit.webprefs.default_font_size in un profilo Chromium
// completo, viewport 375×812), ma qui ogni misura è un'asserzione e l'uscita è 1 se una fallisce.
// Lo zoom del browser NON è provato qui: resta in zoom.cjs (profilo «zoom 200%»), separato.
// Telefono col tocco (hasTouch): `pointer: coarse` vero, verificato in ogni pagina; i controlli si provano con tap di prova.
// Profili: «controllo 375» (16 px, l'aspetto di sempre), «caratteri 24px 375», «caratteri 32px 375»; poi solo la barra
// in basso a 16–20 px su 320–412 px (tra l'aspetto normale e la soglia di `bigtext:`).
// Pagine: /orders, /analytics, il primo ricevimento, poi di nuovo con le sezioni chiuse (<details>) aperte. Per ogni
// pagina e stato:
//   - nessun elemento fuori dal bordo destro o tagliato da quello in alto, nessun controllo col testo tagliato
//     (stessa misura di zoom.cjs);
//   - ogni controllo visibile in main, nell'intestazione e nella barra in basso è cliccabile davvero
//     (tap di prova di Playwright: fallisce se è coperto, fuori schermo o non raggiungibile);
//   - la barra in basso: etichette che crescono col testo (≥ 0,74 × radice: text-xs), intere, mai sopra
//     il contenuto (in fondo alla pagina l'ultimo elemento di main e le barre fisse finiscono sopra la barra);
//     a 16 px una riga alta 56 px.
// Stati interattivi (nessuna scrittura sul DB): ordini — selezione di una bozza (barra delle azioni) e foglio
// «Ricevuto» aperto e chiuso con «Annulla»; ricevimento — dialogo di annullamento aperto e chiuso senza
// confermare, e un errore vero (quantità «-5» rifiutata dal server) col suo messaggio e «Vai alla riga».
// =============================================================================
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { chromium } = require('playwright-core');

const [, , statePath, outDir] = process.argv;
const BASE = process.env.BAKERYOS_E2E_BASE_URL || 'http://localhost:3000';
if (!statePath || !outDir) { console.error('uso: node design/bigtext.cjs <storageState.json> <uscita>'); process.exit(2); }
fs.mkdirSync(outDir, { recursive: true });
const cookies = JSON.parse(fs.readFileSync(statePath, 'utf8')).cookies;

const BAR = 'nav[aria-label="Navigazione rapida"]';
// file nascosti: si aprono dal loro pulsante, che è provato
const CONTROLS = 'button, a[href], input:not([type="hidden"]):not([type="file"]), select, textarea, [role="button"]';

/** Misure geometriche dentro `rootSel` (fuori bordo, testo tagliato nei controlli). */
const geometry = (rootSel) => {
  const roots = [...document.querySelectorAll(rootSel)];
  const inRoot = (el) => roots.some((r) => r.contains(el));
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1 && el.checkVisibility({ visibilityProperty: true }); };
  const label = (el) => (el.innerText || el.getAttribute('aria-label') || el.tagName).replace(/\s+/g, ' ').trim().slice(0, 40);
  const off = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!inRoot(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || el.closest('.sr-only') || !el.checkVisibility()) continue;
    // tagliato in alto: a pagina non scorsa niente deve iniziare sopra il bordo (es. i contatori della barra in alto)
    if (scrollY === 0 && r.top < -1 && r.bottom > 0 && !el.closest('[aria-hidden="true"]')) { off.push(`${label(el)} (alto ${Math.round(r.top)} < 0)`); continue; }
    if (r.right <= innerWidth + 1 || el.closest('[aria-hidden="true"]')) continue;
    let ok = false;
    for (let a = el.parentElement; a && a !== document.body && a.tagName !== 'MAIN'; a = a.parentElement) {
      const ox = getComputedStyle(a).overflowX;
      if ((ox === 'auto' || ox === 'scroll') && a.getBoundingClientRect().right <= innerWidth + 1) { ok = true; break; }
    }
    if (!ok) off.push(`${label(el)} (destra ${Math.round(r.right)} > ${innerWidth})`);
  }
  const clipped = [];
  for (const ctl of document.querySelectorAll('button, a, [role="button"], label, [role="alert"]')) {
    if (!inRoot(ctl) || !vis(ctl) || ctl.closest('[aria-hidden="true"], .sr-only')) continue;
    const cr = ctl.getBoundingClientRect();
    const w = document.createTreeWalker(ctl, NodeFilter.SHOW_TEXT);
    let worst = 0;
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (!n.textContent.trim() || n.parentElement.closest('.sr-only, [aria-hidden="true"]')) continue;
      const rg = document.createRange(); rg.selectNodeContents(n); const tr = rg.getBoundingClientRect();
      if (tr.width >= 1) worst = Math.max(worst, cr.left - tr.left, tr.right - cr.right, cr.top - tr.top, tr.bottom - cr.bottom);
    }
    if (worst > 2) clipped.push(`${label(ctl)} (${Math.round(worst)} px)`);
  }
  return { off, clipped };
};

/** Barra in basso: righe, altezza della riga, etichette; in fondo alla pagina, cosa le finisce sotto. */
const barState = ([barSel]) => {
  const bar = document.querySelector(barSel);
  if (!bar || bar.getBoundingClientRect().height < 2) return null;
  const root = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const items = [...bar.querySelectorAll('a, button')];
  const tops = new Set(items.map((i) => Math.round(i.getBoundingClientRect().top)));
  const itemsTop = Math.min(...items.map((i) => i.getBoundingClientRect().top));
  const itemsBottom = Math.max(...items.map((i) => i.getBoundingClientRect().bottom));
  const labels = items.map((i) => {
    const spans = [...i.querySelectorAll('span')].filter((s) => s.children.length === 0 && s.textContent.trim() && !s.closest('[aria-hidden="true"]') && !s.getAttribute('aria-label'));
    const s = spans[spans.length - 1];
    if (!s) return null;
    const r = s.getBoundingClientRect(); const ir = i.getBoundingClientRect();
    return {
      text: s.textContent.trim(), font: parseFloat(getComputedStyle(s).fontSize),
      whole: s.scrollWidth <= s.clientWidth + 1 && r.left >= ir.left - 1 && r.right <= ir.right + 1 && r.left >= -1 && r.right <= innerWidth + 1,
    };
  }).filter(Boolean);
  const barTop = bar.getBoundingClientRect().top;
  // in fondo alla pagina: ultimo elemento di main (non fisso/appiccicato) e barre appiccicate sopra la barra
  const main = document.querySelector('main');
  let lastBottom = 0; let lastText = '';
  const stuck = [];
  if (main) {
    for (const el of main.querySelectorAll('*')) {
      if (el.closest(barSel) || el.closest('header, #mobile-drawer, [role="dialog"]')) continue;
      const s = getComputedStyle(el);
      if (s.position === 'sticky' || s.position === 'fixed') {
        const r = el.getBoundingClientRect();
        if (r.height > 1 && s.display !== 'none' && r.bottom > barTop + 1 && r.top < innerHeight) stuck.push(`${(el.innerText || el.tagName).replace(/\s+/g, ' ').slice(0, 40)} (fondo ${Math.round(r.bottom)} > barra ${Math.round(barTop)})`);
        continue;
      }
      if (el.closest('[style*="position: fixed"]')) continue;
      let anc = el.parentElement; let pinned = false;
      for (; anc && anc !== main; anc = anc.parentElement) { const p = getComputedStyle(anc).position; if (p === 'sticky' || p === 'fixed') { pinned = true; break; } }
      if (pinned || el.children.length > 0) continue;
      const r = el.getBoundingClientRect();
      // checkVisibility: esclude il contenuto dei <details> chiusi, che ha comunque una geometria
      if (r.height < 1 || r.width < 1 || !el.checkVisibility({ visibilityProperty: true }) || !el.textContent.trim() && el.tagName !== 'INPUT' && el.tagName !== 'BUTTON') continue;
      if (r.bottom > lastBottom) { lastBottom = r.bottom; lastText = el.textContent.trim().slice(0, 40); }
    }
  }
  return {
    root, rows: tops.size, rowHeight: Math.round(itemsBottom - itemsTop), barHeight: Math.round(bar.getBoundingClientRect().height),
    tabbarVar: getComputedStyle(document.documentElement).getPropertyValue('--tabbar-h').trim(),
    labels, barTop: Math.round(barTop), lastBottom: Math.round(lastBottom), lastText, stuck,
  };
};

const failures = [];
const notTried = [];
const fail = (where, what, detail) => failures.push(`${where} · ${what}${detail ? `: ${detail}` : ''}`);

/** Tap di prova su ogni controllo visibile in `rootSel`: coperto, fuori schermo o irraggiungibile = errore. */
async function tappable(page, rootSel, where) {
  const ctl = page.locator(rootSel).locator(CONTROLS);
  const n = await ctl.count();
  const bad = [];
  let tried = 0;
  for (let i = 0; i < n; i++) {
    const c = ctl.nth(i);
    if (!(await c.isVisible().catch(() => false))) continue;
    if (await c.isDisabled().catch(() => false)) continue;
    tried++;
    try { await c.tap({ trial: true, timeout: 2_000 }); }
    catch (e) {
      const name = await c.evaluate((el) => `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''} «${(el.innerText || el.getAttribute('aria-label') || el.getAttribute('name') || el.getAttribute('placeholder') || el.closest('label')?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 40)}»`).catch(() => '?');
      bad.push(`${name} — ${String(e.message).split('\n').find((l) => /intercept|outside|not visible|not stable|Timeout/.test(l))?.trim().slice(0, 90) || 'non cliccabile'}`);
    }
  }
  if (bad.length) fail(where, `${bad.length}/${tried} controlli non cliccabili`, bad.slice(0, 6).join(' | '));
  return { tried, bad };
}

async function checkGeometry(page, rootSel, where) {
  const g = await page.evaluate(geometry, rootSel);
  if (g.off.length) fail(where, `${g.off.length} elementi fuori schermo`, g.off.slice(0, 5).join(' | '));
  if (g.clipped.length) fail(where, `${g.clipped.length} controlli col testo tagliato`, g.clipped.slice(0, 5).join(' | '));
  return g;
}

/** In fondo alla pagina: la finestra e ogni contenitore che scorre in verticale. */
const scrollAll = (page, toBottom) => page.evaluate((bottom) => {
  for (const el of [document.scrollingElement, ...document.querySelectorAll('body *')]) {
    if (!el) continue;
    const oy = el === document.scrollingElement ? 'auto' : getComputedStyle(el).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 1) el.scrollTo({ top: bottom ? el.scrollHeight : 0, behavior: 'instant' });
  }
}, toBottom);

async function checkBar(page, where, profile) {
  await scrollAll(page, true);
  await page.waitForTimeout(300);
  const b = await page.evaluate(barState, [BAR]);
  if (!b) { fail(where, 'barra in basso assente'); return null; }
  if (profile.px === 16 && (profile.width || 375) >= 360) {
    if (b.rows !== 1) fail(where, `a 16 px la barra deve stare su una riga (righe ${b.rows})`);
    if (Math.abs(b.rowHeight - 56) > 1) fail(where, `a 16 px la riga della barra deve essere 56 px (${b.rowHeight})`);
    if (b.tabbarVar && b.tabbarVar !== '56px') fail(where, `--tabbar-h a 16 px deve essere 56px (${b.tabbarVar})`);
  }
  // a 16 px le etichette restano 14 px (text-xs): l'aspetto di base della barra non cambia
  if (profile.px === 16) {
    const off = b.labels.filter((l) => Math.abs(l.font - 14) > 0.1);
    if (off.length) fail(where, 'a 16 px le etichette della barra devono essere 14 px', off.map((l) => `${l.text} ${l.font}px`).join(', '));
  }
  const small = b.labels.filter((l) => l.font < b.root * 0.74);
  if (small.length) fail(where, `etichette della barra che non crescono col testo (radice ${b.root} px)`, small.map((l) => `${l.text} ${l.font}px`).join(', '));
  const cut = b.labels.filter((l) => !l.whole);
  if (cut.length) fail(where, 'etichette della barra tagliate o fuori schermo', cut.map((l) => l.text).join(', '));
  if (b.lastBottom > b.barTop + 1) fail(where, `la barra copre la fine della pagina («${b.lastText}» finisce a ${b.lastBottom}, barra da ${b.barTop})`);
  if (b.stuck.length) fail(where, 'barre fisse della pagina sotto la barra in basso', b.stuck.join(' | '));
  await scrollAll(page, false);
  return b;
}

(async () => {
  const phone = { width: 375, height: 812 };
  const profiles = [
    { label: 'controllo 375', px: 16, prefs: {} },
    { label: 'caratteri 24px 375', px: 24, prefs: { webkit: { webprefs: { default_font_size: 24 } } } },
    { label: 'caratteri 32px 375', px: 32, prefs: { webkit: { webprefs: { default_font_size: 32 } } } },
    // solo la barra in basso, tra 16 px e la soglia di `bigtext:` (colonne uguali o a capo con `tabwrap:`)
    ...[[16, 320], [16, 360], [17, 375], [18, 360], [18, 375], [19, 375], [19, 390], [20, 412]].map(([px, width]) => (
      { label: `barra ${px}px ${width}`, px, width, barOnly: true, prefs: px === 16 ? {} : { webkit: { webprefs: { default_font_size: px } } } })),
  ];
  const out = {};
  let receipt = null;
  for (const profile of profiles) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-bigtext-'));
    fs.mkdirSync(path.join(dir, 'Default'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Default', 'Preferences'), JSON.stringify(profile.prefs));
    // hasTouch: telefono vero per le media query (`pointer: coarse` → regole `coarse:` attive) e click di prova col tocco
    const ctx = await chromium.launchPersistentContext(dir, { channel: 'chromium', headless: true, viewport: { ...phone, width: profile.width || phone.width }, hasTouch: true, locale: 'it-IT' });
    await ctx.addCookies(cookies);
    const page = ctx.pages()[0] || await ctx.newPage();
    const P = profile.label;
    const res = {};
    const shot = (name) => page.screenshot({ path: path.join(outDir, `bigtext-${P.replace(/\W+/g, '-')}-${name}.png`) });
    if (!receipt) {
      await page.goto(BASE + '/receipts');
      const hrefs = await page.locator('a[href^="/receipts/"]').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
      receipt = hrefs.find((h) => /^\/receipts\/[0-9a-f-]{36}$/.test(h));
    }
    const open = async (url) => {
      await page.goto(BASE + url, { waitUntil: 'load' });
      await page.waitForLoadState('networkidle').catch(() => {});
      const body = parseFloat(await page.evaluate(() => getComputedStyle(document.body).fontSize));
      if (!(await page.evaluate(() => matchMedia('(pointer: coarse)').matches))) fail(`${P} ${url}`, 'tocco non emulato: (pointer: coarse) falso');
      if (Math.abs(body - profile.px * 17 / 16) > 0.5) fail(`${P} ${url}`, `profilo non applicato (corpo ${body} px, atteso ${profile.px * 17 / 16})`);
    };
    const pageCheck = async (url, key) => {
      await open(url);
      const where = `${P} ${key}`;
      const g = await checkGeometry(page, 'body', where);
      const t = await tappable(page, `main, header, ${BAR}`, where);
      const b = await checkBar(page, where, profile);
      await shot(key.replace(/\W+/g, '-'));
      res[key] = { off: g.off, clipped: g.clipped, tried: t.tried, notTappable: t.bad, bar: b };
      // le sezioni chiuse (<details>) aperte come farebbe chi usa la pagina: il loro contenuto è misurato solo così
      const closed = page.locator('main details:not([open]) > summary').locator('visible=true');
      let n = 0;
      while (n < 30 && await closed.count() > 0) { await closed.first().click(); n++; }
      if (n > 0) {
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        const w2 = `${where} con ${n} sezioni aperte`;
        const g2 = await checkGeometry(page, 'body', w2);
        const t2 = await tappable(page, 'main', w2);
        res[`${key} sezioni aperte`] = { opened: n, off: g2.off, clipped: g2.clipped, tried: t2.tried, notTappable: t2.bad };
      }
    };

    if (profile.barOnly) {
      await open('/orders');
      const where = `${P} /orders`;
      await tappable(page, BAR, where);
      res['/orders barra'] = await checkBar(page, where, profile);
      await shot('barra');
      out[P] = res;
      await ctx.close();
      fs.rmSync(dir, { recursive: true, force: true });
      continue;
    }
    // ── Ordini ────────────────────────────────────────────────────────────────
    await pageCheck('/orders', '/orders');
    const pick = page.getByRole('checkbox', { name: /^Seleziona bozza/ }).first();
    if (await pick.isVisible().catch(() => false)) {
      await pick.check();
      const bulk = page.locator('[role="region"], [role="toolbar"], div').filter({ has: page.getByRole('button', { name: /Invia|Annulla selezione|Deseleziona/ }) }).last();
      await page.waitForTimeout(300);
      const where = `${P} /orders bozza selezionata`;
      await checkGeometry(page, 'body', where);
      await tappable(page, 'main', where);
      await checkBar(page, where, profile);
      await shot('orders-selezione');
      res['/orders selezione'] = { bulk: await bulk.count() };
      await pick.uncheck();
    } else notTried.push(`${P} /orders: nessuna bozza selezionabile nel seed`);
    const receive = page.getByRole('button', { name: /^(Ricevuto|Ricevi il resto)$/ }).first();
    if (await receive.isVisible().catch(() => false)) {
      await receive.click();
      const dlg = page.getByRole('dialog');
      await dlg.waitFor({ timeout: 10_000 });
      await page.waitForTimeout(400);
      const where = `${P} /orders foglio «Ricevuto»`;
      await checkGeometry(page, '[role="dialog"]', where);
      const t = await tappable(page, '[role="dialog"]', where);
      await shot('orders-foglio');
      res['/orders foglio'] = { tried: t.tried, notTappable: t.bad };
      const cancel = dlg.getByRole('button', { name: /^(Annulla|Chiudi)$/ }).first();
      if (await cancel.count()) await cancel.click(); else await page.keyboard.press('Escape');
      await dlg.waitFor({ state: 'detached', timeout: 10_000 }).catch(() => fail(where, 'il foglio non si chiude con «Annulla»'));
    } else notTried.push(`${P} /orders: nessun ordine da ricevere nel seed`);

    // ── Analytics ─────────────────────────────────────────────────────────────
    await pageCheck('/analytics', '/analytics');

    // ── Ricevimento ───────────────────────────────────────────────────────────
    if (!receipt) { fail(P, 'nessun ricevimento nel seed'); }
    else {
      await pageCheck(receipt, '/receipts/<id>');
      const annulla = page.locator('#conferma').getByRole('button', { name: /Annulla/ });
      if (await annulla.isVisible().catch(() => false)) {
        await annulla.click();
        const dlg = page.getByRole('dialog').or(page.getByRole('alertdialog')).first();
        await dlg.waitFor({ timeout: 10_000 });
        await page.waitForTimeout(400);
        const where = `${P} ricevimento, conferma dell'annullamento`;
        await checkGeometry(page, '[role="dialog"], [role="alertdialog"]', where);
        await tappable(page, '[role="dialog"], [role="alertdialog"]', where);
        await shot('ricevimento-annulla');
        // chiusura SENZA confermare: il pulsante che non annulla il ricevimento
        const keep = dlg.getByRole('button', { name: 'Annulla', exact: true });
        await keep.click();
        await dlg.waitFor({ state: 'detached', timeout: 10_000 }).catch(() => fail(where, 'il dialogo non si chiude senza confermare'));
      } else notTried.push(`${P} ricevimento: «Annulla» non disponibile`);
      // errore vero: quantità negativa rifiutata dal server, niente scritto
      const qty = page.getByLabel(/^Ricevuto \(/).first();
      if (await qty.isVisible().catch(() => false)) {
        await qty.fill('-5');
        await qty.blur();
        const confirm = page.locator('#conferma').getByRole('button', { name: /Conferma/ });
        if (await confirm.isEnabled().catch(() => false)) await confirm.click();
        const alert = page.locator('main [role="alert"]').first();
        try {
          await alert.waitFor({ timeout: 15_000 });
          await page.waitForTimeout(400);
          const where = `${P} ricevimento, errore`;
          await checkGeometry(page, 'main [role="alert"]', where);
          await tappable(page, 'main [role="alert"]', where);
          await alert.scrollIntoViewIfNeeded();
          await shot('ricevimento-errore');
          res['ricevimento errore'] = { text: (await alert.innerText()).slice(0, 120) };
        } catch { fail(`${P} ricevimento`, 'il messaggio d\'errore della quantità «-5» non è comparso'); }
        await page.reload(); // il valore non salvato resta solo nel browser: ricaricando sparisce
      } else notTried.push(`${P} ricevimento: nessuna quantità modificabile`);
    }
    out[P] = res;
    await ctx.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(outDir, 'bigtext.json'), JSON.stringify({ failures, notTried, out }, null, 1));
  for (const n of notTried) console.log('NON PROVATO ', n);
  for (const f of failures) console.log('FALLITO     ', f);
  console.log(`bigtext: ${failures.length} asserzioni fallite, ${notTried.length} stati non provati`);
  process.exit(failures.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
