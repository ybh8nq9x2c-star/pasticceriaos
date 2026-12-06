// =============================================================================
// e2e/helpers/stale-patch-scenarios.ts — ADR 018: gli stessi scenari su telefono (WebKit, spec 60-…) e su
// desktop (Chromium, spec 997-…). Ogni scenario trattiene la risposta di una navigazione (vedi stale-patch.ts)
// e controlla che URL e pagina mostrata coincidano SENZA un secondo tocco.
// Scenari 1–4: la risposta trattenuta è superata (con il reducer originale la pagina lasciata torna a schermo).
// Scenari 5–6: lo stato cambia ma la pagina della risposta è ancora quella giusta (la correzione non deve perderla).
// =============================================================================
import { expect, test, type Page } from '@playwright/test';
import {
  HOLD_MS, SETTLE_MS, countNavigationFetches, expectHeldRace, go, holdNavigationFetch, shown, trackPrefetches,
  waitPrefetched, type Nav,
} from './stale-patch';

const tabs = (page: Page) => page.getByTestId('warehouse-tabs');

export function defineStalePatchTests(nav: Nav) {
  test('ADR 018 · la risposta tardiva di Produzione non sostituisce Magazzino; indietro e avanti coerenti', async ({ page }) => {
    const prefetched = trackPrefetches(page);
    await page.goto('/dashboard');
    await nav.reveal(page, '/production');
    await waitPrefetched(prefetched, ['/production', '/inventory']);
    const hold = await holdNavigationFetch(page, '/production', HOLD_MS);

    await go(nav, page, '/production');
    await expect(page).toHaveURL(/\/production$/);
    await expectHeldRace(hold); // il lazy fetch di Produzione è partito ed è trattenuto
    await go(nav, page, '/inventory');
    await expect(page).toHaveURL(/\/inventory$/);
    await expect(tabs(page)).toBeVisible();

    await hold.finished();
    await page.waitForTimeout(SETTLE_MS);
    // Firma del fermo con il reducer originale: { path: '/inventory', h1: 'Produzione' }.
    expect(await shown(page)).toEqual({ path: '/inventory', h1: 'Magazzino' });
    await expect(tabs(page)).toBeVisible();

    // La risposta tardiva è finita in cache: tornando su Produzione la pagina c'è senza una nuova richiesta
    // (prova che la risposta è stata elaborata dal router, non persa), e avanti torna Magazzino.
    const refetched = countNavigationFetches(page, '/production');
    await page.goBack();
    await expect(page).toHaveURL(/\/production$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Produzione' })).toBeVisible();
    await page.waitForTimeout(SETTLE_MS);
    expect(refetched(), 'Produzione resa dalla cache riempita dalla risposta tardiva').toBe(0);
    await page.goForward();
    await expect(page).toHaveURL(/\/inventory$/);
    await expect(tabs(page)).toBeVisible();
    expect(await shown(page)).toEqual({ path: '/inventory', h1: 'Magazzino' });
  });

  test('ADR 018 · tre navigazioni rapide con risposte fuori ordine: resta l’ultima', async ({ page }) => {
    const prefetched = trackPrefetches(page);
    await page.goto('/dashboard');
    await nav.reveal(page, '/production');
    await waitPrefetched(prefetched, ['/production', '/banco', '/inventory']);
    const prod = await holdNavigationFetch(page, '/production', HOLD_MS + 1_000);
    const banco = await holdNavigationFetch(page, '/banco', HOLD_MS);

    await go(nav, page, '/production');
    await expect(page).toHaveURL(/\/production$/);
    await expectHeldRace(prod);
    await go(nav, page, '/banco');
    await expect(page).toHaveURL(/\/banco$/);
    await expectHeldRace(banco);
    await go(nav, page, '/inventory');
    await expect(page).toHaveURL(/\/inventory$/);
    await expect(tabs(page)).toBeVisible();

    await Promise.all([prod.finished(), banco.finished()]);
    await page.waitForTimeout(SETTLE_MS);
    expect(await shown(page)).toEqual({ path: '/inventory', h1: 'Magazzino' });
    await expect(tabs(page)).toBeVisible();
  });

  test('ADR 018 · indietro mentre Produzione è in arrivo: resta Oggi', async ({ page }) => {
    const prefetched = trackPrefetches(page);
    await page.goto('/dashboard');
    await nav.reveal(page, '/production');
    await waitPrefetched(prefetched, ['/production']);
    const hold = await holdNavigationFetch(page, '/production', HOLD_MS);

    await go(nav, page, '/production');
    await expect(page).toHaveURL(/\/production$/);
    await expectHeldRace(hold);
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);

    await hold.finished();
    await page.waitForTimeout(SETTLE_MS);
    // Firma del fermo con il reducer originale: { path: '/dashboard', h1: 'Produzione' }.
    const now = await shown(page);
    expect(now.path).toBe('/dashboard');
    expect(now.h1).toMatch(/^Oggi/);
  });

  test('ADR 018 · annidato: dal dettaglio del piano a Magazzino e indietro mentre Magazzino è in arrivo: resta il piano', async ({ page }) => {
    await page.goto('/production');
    const hrefs = await page
      .locator('a[href^="/production/"]')
      .evaluateAll((as) => as.map((a) => a.getAttribute('href') ?? ''));
    const plan = hrefs.find((h) => /^\/production\/[0-9a-f-]{36}$/.test(h));
    test.skip(!plan, 'nessun piano di produzione nel seed');

    const prefetched = trackPrefetches(page);
    await page.goto(plan!);
    await expect(page.getByTestId('plan-block-atto')).toBeVisible();
    await nav.reveal(page, '/inventory');
    await waitPrefetched(prefetched, ['/inventory']);
    const hold = await holdNavigationFetch(page, '/inventory', HOLD_MS);

    await go(nav, page, '/inventory');
    await expect(page).toHaveURL(/\/inventory$/);
    await expectHeldRace(hold);
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${plan}$`));

    await hold.finished();
    await page.waitForTimeout(SETTLE_MS);
    // Firma del fermo con il reducer originale: URL del piano, Magazzino a schermo.
    expect((await shown(page)).path).toBe(plan);
    await expect(page.getByTestId('plan-block-atto')).toBeVisible();
    await expect(tabs(page)).toBeHidden();
  });

  test('ADR 018 · stato cambiato senza lasciare la pagina (indietro e avanti a risposta trattenuta): Produzione arriva', async ({ page }) => {
    const prefetched = trackPrefetches(page);
    await page.goto('/dashboard');
    await nav.reveal(page, '/production');
    await waitPrefetched(prefetched, ['/production']);
    const hold = await holdNavigationFetch(page, '/production', HOLD_MS);

    await go(nav, page, '/production');
    await expect(page).toHaveURL(/\/production$/);
    await expectHeldRace(hold);
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goForward();
    await expect(page).toHaveURL(/\/production$/);

    // Qui la correzione scatta su una risposta NON superata (l'albero è un altro oggetto dopo indietro/avanti):
    // i dati vanno in cache e il segmento, che è nell'albero, deve rendersi da lì.
    await hold.finished();
    await expect(page.getByRole('heading', { level: 1, name: 'Produzione' })).toBeVisible();
    await page.waitForTimeout(SETTLE_MS);
    expect(await shown(page)).toEqual({ path: '/production', h1: 'Produzione' });
  });

  test('ADR 018 · aggiornamento della pagina mentre la sua risposta è trattenuta: Produzione resta coerente', async ({ page }) => {
    const prefetched = trackPrefetches(page);
    await page.goto('/dashboard');
    await nav.reveal(page, '/production');
    await waitPrefetched(prefetched, ['/production']);
    const hold = await holdNavigationFetch(page, '/production', HOLD_MS);

    await go(nav, page, '/production');
    await expect(page).toHaveURL(/\/production$/);
    await expectHeldRace(hold);
    // router.refresh() (lo stesso percorso di un esito che aggiorna la pagina): la sua richiesta non è trattenuta.
    await page.evaluate(() => (window as unknown as { next: { router: { refresh: () => void } } }).next.router.refresh());
    await expect(page.getByRole('heading', { level: 1, name: 'Produzione' })).toBeVisible();

    await hold.finished();
    await page.waitForTimeout(SETTLE_MS);
    expect(await shown(page)).toEqual({ path: '/production', h1: 'Produzione' });
  });

  test('ADR 018 · redirect: con la sessione scaduta Magazzino porta al login', async ({ page }) => {
    const prefetched = trackPrefetches(page);
    await page.goto('/dashboard');
    await nav.reveal(page, '/inventory');
    await waitPrefetched(prefetched, ['/inventory']);
    await page.context().clearCookies();

    await go(nav, page, '/inventory');
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByLabel('Email')).toBeVisible();
  });
}
