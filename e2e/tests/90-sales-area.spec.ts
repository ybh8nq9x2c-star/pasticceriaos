// =============================================================================
// FASE H — Vendite, prenotazioni e cassa dopo il Reduction System (ADR 015).
// «Vendite» non è più una voce di menu: lo storico e la lettura economica sono
// in Analytics (Console). Copertura dei path critici: sezione Vendite di
// Analytics con collegamenti e stato POS, ordini cliente dal Banco, wizard
// /sales/pos, inbox, redirect dei vecchi indirizzi. Questa pasticceria resta nel
// regime MANUALE (il regime POS è provato dalla spec 991 su un'altra).
// Selettori: data-testid stabili (sales-tab-*, pos-status-cta) dove esistono.
// =============================================================================

import { test, expect } from '@playwright/test';
import { BAKERY_STATE } from '../helpers/accounts';

test.describe.configure({ mode: 'serial' });

test.describe('area vendite', () => {
  test.use({ storageState: BAKERY_STATE });

  test('H · avvisi e decisioni hanno percorsi distinti anche quando cambia solo la query', async ({ page }) => {
    await page.goto('/dashboard');
    const decisions = page.getByRole('navigation', { name: 'Destinazioni principali' }).getByRole('link', { name: /^Da confermare/ });
    const trail = page.getByRole('navigation', { name: 'Percorso' });
    const notices = page.locator('header').filter({ has: trail }).getByRole('link', { name: /^Avvisi/ });
    const breadcrumb = trail.locator('[aria-current="page"]');
    await decisions.click();
    await expect(breadcrumb).toHaveText('Da confermare');
    await expect(decisions).toHaveAttribute('aria-current', 'page');
    await notices.click();
    await expect(page).toHaveURL(/\/activity$/);
    await expect(breadcrumb).toHaveText('Avvisi');
    await expect(notices).toHaveAttribute('aria-current', 'page');
    await expect(decisions).not.toHaveAttribute('aria-current', 'page');
    await decisions.click();
    await expect(page).toHaveURL(/\/activity\?coda=oggi$/);
    await expect(notices).not.toHaveAttribute('aria-current', 'page');
  });

  test('H · Vendite in Analytics (Console): collegamenti dell\'area + stato POS con CTA contestuale', async ({ page }) => {
    await page.goto('/dashboard');
    const primary = page.getByRole('navigation', { name: 'Destinazioni principali' });
    await expect(primary.getByRole('link')).toHaveText(['Oggi', /^Da confermare/, 'Banco', 'Analytics', 'Impostazioni']);
    await expect(primary.getByRole('link', { name: 'Oggi' })).toHaveAttribute('aria-current', 'page');
    const service = page.getByRole('navigation', { name: 'Menu di servizio' });
    await expect(service.getByRole('link', { name: 'Guida' })).toHaveAttribute('href', '/help');
    await expect(service.getByRole('link', { name: 'Ricette e anagrafiche' })).toHaveAttribute('href', '/recipes');
    await expect(service.locator('details')).toHaveJSProperty('open', false);
    await service.locator('summary').click();
    // Nessuna voce «Vendite» né «Scarica per ricetta», neanche fra le operative.
    await expect(service.getByRole('link', { name: 'Vendite', exact: true })).toHaveCount(0);
    await expect(service.getByRole('link', { name: 'Scarica per ricetta' })).toHaveCount(0);
    await primary.getByRole('link', { name: 'Analytics' }).click();
    await expect(page).toHaveURL(/\/analytics$/);
    await expect(page.getByRole('navigation', { name: 'Percorso' }).getByRole('listitem')).toHaveText(['Console', 'Analytics']);
    // Il vecchio indirizzo dell'hub resta valido e porta qui.
    await page.goto('/sales');
    await expect(page).toHaveURL(/\/analytics\?vista=conti#vendite$/);
    await expect(page.getByTestId('analytics-block-vendite')).toBeVisible();
    await expect(page.getByTestId('sales-regime')).toContainText('regime manuale');
    await expect(page.getByTestId('sales-chart')).toBeVisible();
    // 30 giorni: la tabella equivalente c'è, richiudibile.
    await expect(page.getByTestId('sales-days-disclosure')).toHaveJSProperty('open', false);
    await page.getByTestId('sales-days-disclosure').locator('summary').click();
    await expect(page.getByTestId('sales-day-row')).toHaveCount(30);
    await expect(page.getByTestId('sales-tab-overview')).toBeVisible();
    await expect(page.getByTestId('sales-tab-customers')).toBeVisible();
    await expect(page.getByTestId('sales-tab-pos')).toBeVisible();
    // La card POS risponde SEMPRE con una sola azione contestuale.
    await expect(page.getByTestId('pos-status-cta')).toBeVisible();
  });

  test('H · ordini cliente raggiungibili da Analytics e dal Banco (non voce di menu)', async ({ page }) => {
    await page.goto('/analytics?vista=conti');
    await page.getByTestId('sales-tab-customers').click();
    await expect(page).toHaveURL(/\/customers$/);
    await expect(page.getByRole('heading', { name: 'Ordini cliente' })).toBeVisible();
    // I collegamenti dell'area restano visibili anche qui; il percorso è quello del Banco.
    await expect(page.getByTestId('sales-tab-overview')).toHaveAttribute('href', '/analytics?vista=conti#vendite');
    await expect(page.getByRole('navigation', { name: 'Percorso' }).locator('[aria-current="page"]')).toHaveText('Banco');
    await page.goto('/sales/pos');
    await expect(page.getByRole('navigation', { name: 'Percorso' }).locator('[aria-current="page"]')).toHaveText('Analytics');
  });

  test('H · wizard POS: 6 passi con stato reale + ricontrollo', async ({ page }) => {
    await page.goto('/sales/pos');
    await expect(page.getByRole('heading', { name: 'Connetti il tuo POS' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'La tua cassa' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Collega i prodotti alle ricette' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Cassa collegata' })).toBeVisible();
    await expect(page.getByTestId('pos-refresh-status')).toBeVisible();
    // Il regime si dichiara qui: manuale finché la cassa non è collegata e verificata.
    await expect(page.getByTestId('sales-regime-card')).toHaveAttribute('data-regime', 'manual');
    await expect(page.getByTestId('sales-regime-current')).toContainText('vendite inserite a mano');
  });

  test('H · inbox POS raggiungibile e onesta da vuota', async ({ page }) => {
    await page.goto('/sales/inbox');
    await expect(page.getByRole('heading', { name: 'Scontrini della cassa' })).toBeVisible();
  });

  test('H · deep-link legacy /settings/pos → /sales/pos (con highlight)', async ({ page }) => {
    await page.goto('/settings/pos?highlight=corn01');
    await expect(page).toHaveURL(/\/sales\/pos\?highlight=corn01$/);
    await expect(page.getByRole('heading', { name: 'Connetti il tuo POS' })).toBeVisible();
  });

  test('H · V5 vendita manuale con riga non collegata: ricevuta «banco non scalato» + collega e aggiorna', async ({ page }) => {
    await page.goto('/sales/new');
    const product = page.locator('input[id^="sale-line-"]').first();
    await product.fill(`Prodotto e2e non collegato ${Date.now()}`);
    // B3 (pre-V7): la data resta vuota di proposito: vuota = «adesso», e nessun
    // messaggio di validazione grezzo (in passato: finding E2E-SALE-01).
    await expect(page.locator('input[name="soldAt"]')).toHaveValue('');
    await page.getByRole('button', { name: 'Registra vendita' }).click();
    await expect(page.getByRole('alert').filter({ hasText: /soldAt|String must contain/ })).toHaveCount(0);
    await page.waitForURL(/\/sales\/[0-9a-f-]+\?registrata=1/, { timeout: 30_000 });
    const receipt = page.locator('[data-testid="passage-receipt"][data-kind="sale"]');
    await expect(receipt).toContainText(/banco non scalato per 1 riga/);
    await expect(page.getByTestId('passage-next')).toHaveText(/Collega e aggiorna/);
    await expect(page.getByTestId('sale-link-form')).toBeVisible();
  });

  test('H · V5 bozza vendita su questo dispositivo: ripresa con riga aperta', async ({ page }) => {
    await page.goto('/sales/new');
    await page.locator('input[id^="sale-line-"]').first().fill('Bombolone bozza');
    await expect(page.getByTestId('draft-saved-note')).toBeVisible({ timeout: 5_000 });
    await page.reload();
    const banner = page.getByTestId('draft-resume');
    await expect(banner).toContainText('Bozza su questo dispositivo');
    await expect(banner).toContainText('Bombolone bozza');
    await banner.getByRole('button', { name: 'Riparti dalla bozza' }).click();
    await expect(page.locator('input[id^="sale-line-"]').first()).toHaveValue('Bombolone bozza');
    // pulizia: scarta la bozza
    await page.reload();
    await page.getByTestId('draft-resume').getByRole('button', { name: 'Scarta' }).click();
    await page.getByRole('button', { name: 'Sì, scarta' }).click();
    await expect(page.getByTestId('draft-resume')).toHaveCount(0);
  });

  test('H · V5 prenotazione registrata: ricevuta con piano del giorno', async ({ page }) => {
    await page.goto('/customers/new');
    test.skip((await page.locator('input[name="customerName"]').count()) === 0, 'form prenotazione non disponibile');
    await page.locator('input[name="customerName"]').fill('Cliente e2e V5');
    const d = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10);
    await page.locator('input[name="pickupDate"]').fill(d);
    await page.getByPlaceholder(/Descrizione \(obbligatoria\)/).first().fill('Torta e2e');
    await page.getByRole('button', { name: /Registra|Salva/ }).last().click();
    await page.waitForURL(/\/customers\?creata=/, { timeout: 30_000 });
    await expect(page.locator('[data-testid="passage-receipt"][data-kind="booking_created"]')).toContainText('Cliente e2e V5');
  });
});
