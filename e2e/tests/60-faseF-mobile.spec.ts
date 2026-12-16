// =============================================================================
// FASE F — Mobile (iPhone 14, 390×844 via project audit-mobile):
// overflow orizzontale, tap target, navigazione, pagine chiave.
// =============================================================================

import { test, expect } from '@playwright/test';
import { BAKERY_STATE, SUPPLIER_STATE } from '../helpers/accounts';
import { gotoTimed, hasHorizontalOverflow, logFinding, note, smallTapTargets, snap } from '../helpers/audit';

test.describe.configure({ mode: 'serial' });

const PAGINE_BAKERY = [
  ['/dashboard', 'dashboard'],
  ['/activity?coda=oggi', 'da confermare'],
  ['/activity', 'avvisi'],
  ['/marketplace/orders', 'lista ordini marketplace'],
  ['/orders', 'lista ordini interni'],
  ['/documents', 'documenti'],
  ['/ingredients/new', 'form nuovo ingrediente'],
  ['/inventory', 'magazzino'],
  ['/analytics', 'analisi'],
  ['/inventory/cerca?q=burro', 'quanto ho adesso'],
  ['/inventory/ritiri', 'ritiri per giorno'],
  ['/inventory/cerca?q=burro&pannello=movimenti&tipo=purchase_receipt', 'movimenti filtrati con fonte'],
] as const;

test.describe('mobile bakery', () => {
  test.use({ storageState: BAKERY_STATE });

  for (const [path, label] of PAGINE_BAKERY) {
    test(`F · ${label} senza overflow, tap target ≥40px`, async ({ page }) => {
      await gotoTimed(page, path, `mobile ${label}`);
      if (label === 'movimenti filtrati con fonte') {
        const results = page.getByTestId('stock-search-results');
        const filters = page.getByTestId('movements-filter');
        await expect(results.or(filters).first()).toBeVisible();
        if (await results.isVisible()) await results.getByRole('link', { name: /burro/i }).first().click();
        await expect(filters.locator('select[name=tipo]')).toHaveValue('purchase_receipt');
        await expect(page.getByTestId('movements-export')).toBeVisible();
      }
      await snap(page, `F-mobile-${label.replace(/\s+/g, '-')}`);
      const overflow = await hasHorizontalOverflow(page);
      expect.soft(overflow, `overflow orizzontale su ${path}`).toBe(false);
      const small = await smallTapTargets(page);
      if (small.length) {
        note(`Tap target <40px su ${path}: ${small.join(' · ')}`);
        logFinding({
          id: `MOB-${label.slice(0, 8)}`, severity: 'Low', role: 'Bakery', area: 'Mobile', type: 'mobile',
          title: `Tap target sotto i 40px su ${path}`,
          observed: small.join(' · '),
          expected: 'Controlli interattivi ≥40-44px',
          fix: 'min-h-[44px] sui controlli elencati',
        });
      }
    });
  }

  test('F · dettaglio ordine marketplace mobile (card, niente data in lista)', async ({ page }) => {
    await page.goto('/marketplace/orders');
    const hasDate = await page.locator('a, li').filter({ hasText: /\d{1,2}[\/ ](giu|gen|feb|mar|apr|mag|lug|ago|set|ott|nov|dic)/ }).count();
    if (!hasDate) {
      logFinding({
        id: 'MOB-ORD-DATA', severity: 'Low', role: 'Bakery', area: 'Mobile/Marketplace', type: 'mobile',
        title: 'Card ordini marketplace mobile senza data',
        observed: 'Solo fornitore, stato e totale: ordini indistinguibili',
        expected: 'Data (e n. ordine) sulla card',
        fix: 'Aggiungere data alla card mobile',
      });
    }
    // La lista ha anche la CTA «nuovo ordine» (/marketplace/orders/new): si apre una card d'ordine.
    await page.locator('a[href*="/marketplace/orders/"]:not([href$="/new"])').first().click();
    await page.waitForURL(/\/marketplace\/orders\/[0-9a-f-]{36}/);
    expect.soft(await hasHorizontalOverflow(page)).toBe(false);
    await snap(page, 'F-mobile-dettaglio-ordine');
  });

  test('F0 · navigazione rapida e percorsi operativi dal menu di servizio', async ({ page }) => {
    await page.goto('/dashboard');
    const quick = page.getByRole('navigation', { name: 'Navigazione rapida' });
    // Le consegne si gestiscono da Ordini. Nella barra resta Produzione.
    await expect(quick.getByRole('link')).toHaveText(['Oggi', 'Produzione', 'Banco', /Magazzino/]);
    await quick.getByRole('button', { name: 'Apri il menu di servizio' }).click();
    const service = page.getByRole('navigation', { name: 'Menu di servizio' });
    await expect(service.getByRole('link', { name: 'Guida' })).toHaveAttribute('href', '/help');
    await expect(service.getByRole('link', { name: 'Ricette e anagrafiche' })).toHaveAttribute('href', '/recipes');
    await expect(service.getByRole('link', { name: 'Analytics' })).toHaveAttribute('href', '/analytics');
    await expect(service.getByRole('link', { name: 'Impostazioni' })).toHaveAttribute('href', '/settings');
    const operations = service.locator('details');
    await expect(operations).toHaveJSProperty('open', false);
    await operations.locator('summary').click();
    // R3: una voce sola per scorte, ordini e documenti («Da confermare» è nella barra in alto).
    await expect(operations.getByRole('link')).toHaveText(['Produzione', /Magazzino/, 'Ingredienti', 'Fornitori']);
    await expect(operations.getByRole('link', { name: /Magazzino/ })).toHaveAttribute('href', '/inventory');
    // ADR 015: nessuna voce «Vendite» né «Scarica per ricetta», in nessun punto del menu.
    await expect(service.getByRole('link', { name: 'Vendite', exact: true })).toHaveCount(0);
    await expect(service.getByRole('link', { name: 'Scarica per ricetta' })).toHaveCount(0);
    await operations.getByRole('link', { name: 'Produzione' }).click();
    await expect(page).toHaveURL(/\/production$/);
    await expect(service).toHaveCount(0);
    // I movimenti (e ordini, ricevimenti, documenti) si raggiungono dalle schede di Magazzino.
    await quick.getByRole('link', { name: /Magazzino/ }).click();
    await expect(page).toHaveURL(/\/inventory$/);
    const tabs = page.getByTestId('warehouse-tabs');
    await expect(tabs.getByRole('link')).toHaveText([/Scorte/, /Ordini/, /Documenti/]);
    await expect(page.getByTestId('warehouse-tab-movimenti')).toHaveCount(0);
    await expect(page.getByTestId('warehouse-tab-ordini')).toHaveAttribute('href', '/orders');
    await expect(page.getByTestId('warehouse-tab-ricevimenti')).toHaveCount(0);
    await expect(page.getByTestId('warehouse-tab-documenti')).toHaveAttribute('href', '/documents');
    // Il collegamento della barra porta alla coda, anche senza proposte.
    const queue = page.getByTestId('mobile-decisions-link');
    await expect(queue).toHaveAccessibleName(/^Da confermare/);
    await expect(queue).toHaveAttribute('href', '/activity?coda=oggi');
    await expect(queue).toBeInViewport({ ratio: 1 });
    await queue.click();
    await expect(page).toHaveURL(/\/activity\?coda=oggi$/);
    await expect(page.getByRole('heading', { name: 'Da confermare', level: 1 })).toBeVisible();
    await expect(queue).toHaveAttribute('aria-current', 'page');

    // Rimanendo sullo stesso pathname, cambia solo la query. Selezione e
    // contenuto devono cambiare insieme e Altro deve potersi riaprire.
    const more = quick.getByRole('button', { name: 'Apri il menu di servizio' });
    await more.click();
    const notices = service.getByRole('link', { name: /^Avvisi/ });
    await expect(notices).toHaveAttribute('href', '/activity');
    await notices.click();
    await expect(page).toHaveURL(/\/activity$/);
    await expect(page.getByRole('heading', { name: 'Avvisi', level: 1 })).toBeVisible();
    await expect(queue).not.toHaveAttribute('aria-current', 'page');
    await expect(service).toHaveCount(0);
    await more.click();
    await expect(notices).toHaveAttribute('aria-current', 'page');
    await service.getByRole('button', { name: 'Chiudi il menu' }).click();
    await queue.click();
    await expect(page).toHaveURL(/\/activity\?coda=oggi$/);
    await expect(queue).toHaveAttribute('aria-current', 'page');
  });
});

test.describe('mobile supplier', () => {
  test.use({ storageState: SUPPLIER_STATE });

  test('F · ordini fornitore + catalogo mobile', async ({ page }) => {
    await gotoTimed(page, '/supplier/orders', 'mobile ordini fornitore');
    expect.soft(await hasHorizontalOverflow(page)).toBe(false);
    await snap(page, 'F-mobile-supplier-ordini');
    await gotoTimed(page, '/supplier/catalog', 'mobile catalogo');
    expect.soft(await hasHorizontalOverflow(page)).toBe(false);
    await snap(page, 'F-mobile-supplier-catalogo');
  });
});

test('F · portale: pagina token non valido leggibile su mobile', async ({ page }) => {
  await page.goto('/portal/token-non-valido/orders');
  await expect(page.getByTestId('portal-access-problem')).toHaveAttribute('data-problem', 'invalid');
  await expect(page.getByRole('heading', { name: 'Link non valido' })).toBeVisible();
  expect.soft(await hasHorizontalOverflow(page)).toBe(false);
  await snap(page, 'F-mobile-portale-expired');
});
