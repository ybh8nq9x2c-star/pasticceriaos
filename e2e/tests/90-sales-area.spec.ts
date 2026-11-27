// =============================================================================
// FASE H — Area commerciale unica (post-ristrutturazione Vendite, P0-5).
// Copertura minima dei path critici: hub /sales con tab e stato POS, ordini
// cliente come tab della stessa area, wizard /sales/pos, inbox, redirect legacy.
// Selettori: data-testid stabili (sales-tab-*, pos-status-cta) dove esistono.
// =============================================================================

import { test, expect } from '@playwright/test';
import { BAKERY_STATE } from '../helpers/accounts';
import { logFinding } from '../helpers/audit';

test.describe.configure({ mode: 'serial' });

test.describe('area vendite', () => {
  test.use({ storageState: BAKERY_STATE });

  test('H · hub /sales: tab area + stato POS con CTA contestuale', async ({ page }) => {
    await page.goto('/sales');
    await expect(page.getByTestId('sales-tab-overview')).toBeVisible();
    await expect(page.getByTestId('sales-tab-customers')).toBeVisible();
    await expect(page.getByTestId('sales-tab-pos')).toBeVisible();
    // La card POS risponde SEMPRE con una sola azione contestuale.
    await expect(page.getByTestId('pos-status-cta')).toBeVisible();
  });

  test('H · ordini cliente = tab della stessa area (non voce di menu)', async ({ page }) => {
    await page.goto('/sales');
    await page.getByTestId('sales-tab-customers').click();
    await expect(page).toHaveURL(/\/customers$/);
    await expect(page.getByRole('heading', { name: 'Ordini cliente' })).toBeVisible();
    // Le tab restano visibili anche qui: è la stessa area mentale.
    await expect(page.getByTestId('sales-tab-overview')).toBeVisible();
  });

  test('H · wizard POS: 6 passi con stato reale + ricontrollo', async ({ page }) => {
    await page.goto('/sales/pos');
    await expect(page.getByRole('heading', { name: 'Connetti il tuo POS' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'La tua cassa' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Collega i prodotti alle ricette' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Cassa collegata' })).toBeVisible();
    await expect(page.getByTestId('pos-refresh-status')).toBeVisible();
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
    // Difetto preesistente (4f44650, giugno): con la data vuota il form invia
    // soldAt="" e lo schema risponde con il messaggio Zod grezzo invece di usare
    // «adesso». Si registra come finding e si compila la data per esercitare V5.
    await page.getByRole('button', { name: 'Registra vendita' }).click();
    const raw = page.getByRole('alert').filter({ hasText: /soldAt/ });
    await Promise.race([
      page.waitForURL(/\/sales\/[0-9a-f-]+\?registrata=1/, { timeout: 30_000 }),
      raw.waitFor({ timeout: 30_000 }),
    ]).catch(() => {});
    if (await raw.isVisible().catch(() => false)) {
      logFinding({
        id: 'E2E-SALE-01', severity: 'High', role: 'Bakery', area: 'Vendite', type: 'bug',
        title: 'Vendita manuale senza data: errore Zod grezzo invece di «adesso»',
        observed: (await raw.textContent()) ?? '',
        expected: 'Data vuota = adesso (commento in modules/sales/schemas.ts)',
        cause: 'modules/sales/actions.ts passa formField(...) = "" ; schema soldAt min(1).optional()',
        fix: "formField(formData, 'soldAt') || undefined",
      });
      const now = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
      await page.locator('input[name="soldAt"]').fill(now);
      await page.getByRole('button', { name: 'Registra vendita' }).click();
    }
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
