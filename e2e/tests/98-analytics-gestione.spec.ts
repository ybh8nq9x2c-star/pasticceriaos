import { expect, test } from '@playwright/test';
import { BAKERY_STATE, S3_PROFILES } from '../helpers/accounts';
import { login } from '../helpers/flows';
import { hasHorizontalOverflow } from '../helpers/audit';

test('Analisi · sintesi, periodi e letture operative su telefono e desktop', async ({ browser }) => {
  const page = await browser.newPage({ storageState: BAKERY_STATE });
  for (const width of [320, 375, 768, 1280]) {
    await page.setViewportSize({ width, height: 820 });
    await page.goto('/analytics');
    const nav = page.getByRole('navigation', { name: 'Sezioni analisi' });
    await expect(nav.getByRole('link')).toHaveText(['Sintesi', 'Conti', 'Magazzino', 'Produzione']);
    await expect(page.getByTestId('analytics-conti')).toBeVisible();
    await expect(page.getByTestId('stock-summary')).toBeVisible();
    await expect(page.getByTestId('analytics-domanda')).toBeVisible();
    await expect(page.getByTestId('analytics-block-vendite')).toHaveCount(0);
    expect(await hasHorizontalOverflow(page)).toBe(false);
    await page.getByTestId('sales-period-label').click();
    await page.getByTestId('sales-period-7g').click();
    await expect(page).toHaveURL(/periodo=7g/);
    for (const [label, testId] of [
      ['Magazzino', 'stock-detail'],
      ['Produzione', 'analytics-domanda'],
      ['Conti', 'analytics-block-vendite'],
    ]) {
      await nav.getByRole('link', { name: label }).click();
      await expect(nav.getByRole('link', { name: label })).toHaveAttribute('aria-current', 'page');
      await expect(page.getByTestId(testId)).toBeVisible();
      await expect(page).toHaveURL(/periodo=7g/);
      expect(await hasHorizontalOverflow(page)).toBe(false);
    }
    await expect(page.getByTestId('sales-bar')).toHaveCount(7);
  }
  await page.goto('/analytics#vendite');
  await expect(page.getByTestId('analytics-block-vendite')).toBeVisible();
  await page.close();
});

test('Analisi · l’operatore legge le vendite, il conto e il registro sono riservati', async ({ page }) => {
  const viewer = S3_PROFILES.magazzino;
  test.skip(!viewer, 'Profilo operatore assente');
  await login(page, viewer!.email, viewer!.password);
  await page.goto('/analytics');
  await expect(page.getByTestId('analytics-scontrini')).toBeVisible();
  await expect(page.getByTestId('analytics-conti')).toHaveCount(0);
  await page.goto('/settings/costi');
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.locator('input[name=staff]')).toHaveCount(0);
});

test('Analisi · i filtri di produzione e periodo conservano la pagina aperta', async ({ browser }) => {
  const page = await browser.newPage({ storageState: BAKERY_STATE });
  await page.goto('/analytics?vista=produzione');
  const panel = page.getByTestId('analytics-domanda');
  await expect(panel).toBeVisible();
  const documents: string[] = [];
  page.on('request', (req) => { if (req.resourceType() === 'document') documents.push(req.url()); });
  await panel.getByRole('searchbox').fill('nessuna-ricetta-filtro');
  await panel.getByRole('button', { name: 'Mostra' }).click();
  await expect(page).toHaveURL(/cerca=nessuna-ricetta-filtro/);
  await expect(panel.getByText('Nessuna ricetta trovata.')).toBeVisible();
  await page.getByTestId('sales-period-label').click();
  const form = page.getByTestId('sales-period-form');
  const last = await form.locator('input[name=al]').inputValue();
  await form.locator('input[name=dal]').fill(last);
  await form.getByRole('button', { name: 'Mostra' }).click();
  await expect(page).toHaveURL(new RegExp('dal=' + last + '&al=' + last));
  await expect(panel).toBeVisible();
  expect(documents).toEqual([]);
  await page.close();
});
