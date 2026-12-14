import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { BAKERY_STATE } from '../helpers/accounts';
import { hasHorizontalOverflow, snap } from '../helpers/audit';

test.use({ storageState: BAKERY_STATE });

const title = {
  stock: 'Scorte a listino oggi',
  orders: 'Ordini in corso',
  spend: 'Spesa dell’ultimo mese',
};
const number = /^\d[\d.]*,\d{2}$/;
const metrics = (page: Page) => page.getByTestId('analytics-block-come-va').getByTestId('analytics-metric');
const metric = (page: Page, label: string) => metrics(page).filter({ has: page.getByText(label, { exact: true }) });
const stamp = (page: Page, section: string) => page.locator(`[data-testid="source-stamp"][data-section="${section}"]`);
const detail = (page: Page) => page.getByTestId('analytics-block-dettaglio');
const detailIds = ['analytics-recipe-detail', 'analytics-ingredient-detail', 'analytics-orders-detail'] as const;

async function openDetails(page: Page) {
  await detail(page).locator(':scope > summary').click();
  for (const id of detailIds) await page.getByTestId(id).locator(':scope > summary').click();
}

test('F0b-4 · riepilogo, tendenze e dettaglio consultabili', async ({ page }) => {
  await page.goto('/analytics?vista=conti');
  await expect(page.getByTestId('analytics-block-come-va')).toBeVisible();
  const trends = page.getByTestId('analytics-block-tendenze');
  await expect(trends).toBeVisible();
  await expect(detail(page)).toBeVisible();
  await expect(detail(page)).toHaveJSProperty('open', false);
  await expect(metrics(page)).toHaveCount(3);
  await expect(metric(page, title.stock).getByTestId('analytics-metric-value')).toHaveText(number);
  await expect(metric(page, title.orders).getByTestId('analytics-metric-value')).toHaveText(/^\d+$/);
  await expect(metric(page, title.spend).getByTestId('analytics-metric-value')).toHaveText(number);
  for (const value of await page.getByTestId('analytics-metric-value').all()) await expect(value).toHaveCSS('font-size', '30px');

  await expect(trends.getByRole('heading', { name: 'Spesa mensile' })).toBeVisible();
  const months = trends.getByTestId('analytics-monthly-spend');
  await expect(months.getByRole('listitem').first()).toContainText(/€\d[\d.]*,\d{2}/);
  await expect(months.getByRole('listitem').first()).toContainText(/\d+ ordin/);
  const stock = trends.getByTestId('analytics-stock-distribution');
  await expect(stock.locator('dt')).toHaveText(['Esauriti', 'Critici', 'Bassi', 'In norma']);
  await expect(stock.locator('dd')).toHaveText([/^\d+$/, /^\d+$/, /^\d+$/, /^\d+$/]);
  const orders = trends.getByTestId('analytics-order-distribution');
  await expect(orders.locator('dt')).toHaveText(['Bozza', 'Inviato', 'Confermato', 'Parziale']);
  await expect(orders.locator('dd')).toHaveText([/^\d+$/, /^\d+$/, /^\d+$/, /^\d+$/]);
  await expect(stock.locator('[style]')).toHaveCount(0);
  await expect(orders.locator('[style]')).toHaveCount(0);
  await expect(stamp(page, 'come-va')).toHaveText(/^Dati letti alle \d{2}:\d{2}$/);
  await expect(stamp(page, 'tendenze')).toBeVisible();

  const summary = detail(page).locator(':scope > summary');
  await page.keyboard.press('Tab');
  await summary.focus();
  await expect(summary).toBeFocused();
  await expect(summary).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Enter');
  await expect(detail(page)).toHaveJSProperty('open', true);
  for (const id of detailIds) {
    await expect(page.getByTestId(id)).toHaveJSProperty('open', false);
    await page.getByTestId(id).locator(':scope > summary').click();
  }
  const recipes = page.getByTestId('analytics-recipe-detail');
  await expect(recipes.getByRole('link', { name: /€\d[\d.]*,\d{2}\/porz\./ }).first()).toBeVisible();
  await expect(recipes.getByText('margine stimato', { exact: false }).first()).toBeVisible();
  const ingredients = page.getByTestId('analytics-ingredient-detail');
  await expect(ingredients.getByTestId('analytics-spend-basis')).toContainText('senza limite di data');
  for (const heading of ['Top ingredienti per spesa', 'Top ingredienti per valore in scorta']) {
    await expect(ingredients.getByRole('region', { name: heading, exact: true })
      .locator('a[href^="/ingredients/"][href$="#prezzo"]').first()).toBeVisible();
  }
  await expect(page.getByTestId('analytics-orders-detail').getByText('Ordini aperti recenti', { exact: true })).toBeVisible();
  await expect(page.getByTestId('analytics-orders-detail').locator('a[href^="/orders/"]').first()).toBeVisible();
  // L'unica tabella della pagina è quella equivalente al grafico delle vendite (ADR 015); il resto resta a righe.
  await expect(page.locator('.f0b-page table')).toHaveCount(1);
  await expect(page.locator('.f0b-page table')).toHaveAttribute('data-testid', 'sales-days-table');
  for (const block of ['analytics-block-come-va', 'analytics-block-tendenze', 'analytics-block-dettaglio']) await expect(page.getByTestId(block).locator('table')).toHaveCount(0);
  await expect(page.locator('.f0b-page')).not.toContainText(/[📖📊▲▼✓]|Su WhatsApp mi scrivi/u);
});

test('F0b-4 · i cinque guasti lasciano disponibili le altre fonti', async ({ page }) => {
  const container = process.env.E2E_LOCAL_DB_CONTAINER;
  test.skip(container !== 'supabase_db_bakeryos-e2e', 'revoche temporanee solo sullo stack E2E locale');
  const db = (verb: 'revoke' | 'grant', relation: string) => execFileSync(
    'docker', ['exec', container!, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-c',
      `${verb} select on public.${relation} ${verb === 'revoke' ? 'from' : 'to'} authenticated`],
  );
  const faults = [
    { relation: 'v_inventory_stock_full', summary: title.stock, section: 'valore-ingredienti',
      warning: 'Non posso dire come sono distribuite le scorte.', hidden: 'Nessun ingrediente tracciato.' },
    { relation: 'v_open_orders', summary: title.orders, section: 'ordini-recenti',
      warning: 'Non posso dire come sono distribuiti gli ordini.', hidden: 'Nessun ordine aperto.' },
    { relation: 'v_monthly_purchase_spend', summary: title.spend, section: 'tendenze',
      warning: 'Non posso dire quanto spendi.', hidden: 'Nessun ordine ricevuto finora.' },
    { relation: 'v_ingredient_purchase_stats', summary: null, section: 'spesa-ingredienti',
      warning: 'Non posso dire quanto spendi per ingrediente.', hidden: 'Nessuna spesa per ingrediente registrata.' },
    { relation: 'v_recipe_costs', summary: null, section: 'costi-ricette',
      warning: 'Non posso dire quanto costano le ricette.', hidden: 'Nessuna ricetta attiva.' },
  ];

  for (const fault of faults) {
    db('revoke', fault.relation);
    try {
      await page.goto('/analytics?vista=conti');
      await expect(page.getByTestId('analytics-block-come-va')).toBeVisible();
      await expect(page.getByTestId('analytics-block-tendenze')).toBeVisible();
      await expect(detail(page)).toBeVisible();
      await openDetails(page);

      const failedStamp = stamp(page, fault.section);
      await expect(failedStamp).toHaveAttribute('data-state', fault.section === 'tendenze' ? 'partial' : 'unavailable');
      await expect(failedStamp.getByRole('link', { name: 'Riprova' })).toBeVisible();
      await expect(page.getByText(fault.warning, { exact: true })).toBeVisible();
      await expect(page.getByText(fault.hidden, { exact: true })).toHaveCount(0);
      await expect(page.getByText('Non ci sono ancora scorte, ordini o ricette da analizzare.')).toHaveCount(0);

      if (fault.summary) {
        await expect(metric(page, fault.summary).getByTestId('analytics-metric-value')).toHaveText('—');
        await expect(metric(page, fault.summary)).toContainText('Dato non disponibile');
        await expect(stamp(page, 'come-va')).toHaveAttribute('data-state', 'partial');
        await expect(stamp(page, 'tendenze')).toHaveAttribute('data-state', 'partial');
      }
      await expect(stamp(page, 'come-va')).toHaveAttribute('data-state', fault.summary ? 'partial' : 'ok');
      for (const label of Object.values(title).filter((label) => label !== fault.summary)) {
        await expect(metric(page, label).getByTestId('analytics-metric-value')).toHaveText(/\d/);
      }
      if (fault.relation === 'v_inventory_stock_full') await expect(stamp(page, 'spesa-ingredienti')).toHaveAttribute('data-state', 'ok');
      if (fault.relation === 'v_ingredient_purchase_stats') await expect(stamp(page, 'valore-ingredienti')).toHaveAttribute('data-state', 'ok');
    } finally {
      db('grant', fault.relation);
    }
  }
});

test('F0b-4 · righe responsive e comandi da 44 px nei due temi', async ({ page }) => {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    for (const width of [360, 375, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/analytics?vista=conti');
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
      await openDetails(page);
      const layout = page.locator('.f0b-page');
      await expect(layout.getByText(/^\d+ ingredienti/).first()).toHaveCSS('font-size', '17px');
      expect(await hasHorizontalOverflow(page), `${width}px · ${colorScheme}`).toBe(false);
      const smallTargets = await layout.locator('a, summary').filter({ visible: true }).evaluateAll((targets) =>
        targets.filter((el) => el.getBoundingClientRect().height < 44).map((el) => el.textContent?.trim()),
      );
      expect(smallTargets, `${width}px · ${colorScheme}`).toEqual([]);
      if (width === 375 || width === 768) await snap(page, `F0b4-analisi-${width}-${colorScheme}`);
    }
  }
});
