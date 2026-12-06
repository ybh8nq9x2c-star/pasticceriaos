// peek-nav.mjs — cosa vede la persona subito dopo un clic: screenshot a +100/+400/+800 ms e stato della pagina.
//   node perf/peek-nav.mjs <base-url> <out-dir> [ritardo-server-ms]   (credenziali da E2E_BAKERY_EMAIL/PASSWORD)
//   PERF_PROXY: proxy di misura dello stack (default: quello dello stack nav)
import { chromium } from '@playwright/test';
const [base, out, delay = '150'] = process.argv.slice(2);
const proxy = process.env.PERF_PROXY ?? 'http://127.0.0.1:58399';
await fetch(`${proxy}/__perf/delay?ms=${delay}`, { method: 'POST' });
const browser = await chromium.launch();
for (const device of ['desktop', 'mobile']) {
  const ctx = await browser.newContext(device === 'mobile' ? { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`${base}/login`);
  await page.getByLabel('Email').fill(process.env.E2E_BAKERY_EMAIL); await page.getByLabel('Password').fill(process.env.E2E_BAKERY_PASSWORD);
  await page.getByRole('button', { name: 'Accedi' }).click(); await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  const cases = [
    ['menu-banco', '/dashboard', device === 'mobile' ? 'nav[aria-label="Navigazione rapida"] a[href="/banco"]' : 'aside nav a[href="/banco"]'],
    ['scheda-ordini', '/inventory', '[data-testid="warehouse-tab-ordini"]'],
    ['chiusura', '/banco', '[data-testid="banco-close-card"] a[href="/banco/chiusura"]'],
    ['piano', '/production', 'main a[href^="/production/"]:not([href="/production/new"]):not([href="/production/template"]):not([href*="registra"])'],
    ['sezione-banco', '/inventory', '[data-testid="inventory-section-toggle"] a[href*="sezione=banco"]'],
  ];
  for (const [name, from, sel] of cases) {
    await page.goto(`${base}${from}`); await page.waitForLoadState('networkidle'); await page.waitForTimeout(1500);
    await page.locator(sel).first().click({ noWaitAfter: true });
    for (const t of [100, 400, 800]) {
      await page.waitForTimeout(t === 100 ? 100 : t === 400 ? 300 : 400);
      const st = await page.evaluate(() => ({ url: location.pathname + location.search, skel: !!document.querySelector('[role=status][aria-busy=true]'), h1: document.querySelector('main h1, h1')?.textContent?.trim().slice(0, 40) ?? null, mainText: (document.querySelector('main')?.innerText ?? '').trim().length, pending: document.querySelectorAll('[data-nav-pending]').length }));
      await page.screenshot({ path: `${out}/${device}-${name}-${t}.png` });
      console.log(device, name, `+${t}`, JSON.stringify(st));
    }
    await page.waitForTimeout(1500);
  }
  await ctx.close();
}
await browser.close();
