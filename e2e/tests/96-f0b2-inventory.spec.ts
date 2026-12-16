import { expect, test } from '@playwright/test';
import { BAKERY_STATE } from '../helpers/accounts';
import { hasHorizontalOverflow, snap } from '../helpers/audit';
import { openPage } from '../helpers/open-page';

test.use({ storageState: BAKERY_STATE });

const stateOrder = { to_verify: 0, to_do: 1, recorded: 2 } as const;
const actions = { to_verify: 'Conta adesso', to_do: 'Verifica riordino', recorded: 'Conta adesso' } as const;

test('F0b-2 · Materie: eccezioni visibili e scorte registrate in un dettaglio', async ({ page }) => {
  await openPage(page, '/inventory');
  const summary = page.getByTestId('inventory-block-quanto-ho');
  const list = page.getByTestId('inventory-block-scorte');
  const all = list.getByTestId('inventory-all-stock');
  const counts = list.getByTestId('today-counts');

  await expect(summary.getByRole('heading', { name: 'Quanto ho?' })).toBeVisible();
  await expect(list).toContainText(/\d+ ingredient[ei]/);
  await expect(list.getByRole('button', { name: /Sotto soglia/ })).toBeVisible();
  await expect(list.getByRole('button', { name: /Da verificare/ })).toBeVisible();
  await expect(list.getByRole('heading', { name: 'Le scorte' })).toBeVisible();
  await expect(list.getByTestId('source-stamp').and(page.locator('[data-section="scorte"]'))).toBeVisible();
  await expect(counts.getByTestId('source-stamp').and(page.locator('[data-section="contati-oggi"]'))).toBeVisible();
  await expect(counts.locator('details')).toHaveJSProperty('open', false);
  await expect(all).toHaveCount(0);
  await expect(list.locator('[data-state="recorded"][data-testid="inventory-row"]')).toHaveCount(0);

  const disclose = list.getByRole('link', { name: /Scorte regolari/ });
  await page.keyboard.press('Tab');
  await disclose.focus();
  await expect(disclose).toBeFocused();
  await expect(disclose).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/vista=regolari/);
  await expect(all).toHaveJSProperty('open', true);
  await expect(list.locator('[data-state="to_verify"][data-testid="inventory-row"]')).toHaveCount(0);
  await openPage(page, '/inventory?vista=tutti');

  const rows = list.getByTestId('inventory-row').filter({ visible: true });
  const states = await rows.evaluateAll((items) => items.map((row) => row.getAttribute('data-state')));
  expect(states).toContain('recorded');
  expect(states).toContain('to_verify');
  const priorities = states.map((state) => stateOrder[state as keyof typeof stateOrder]);
  expect(priorities.every(Number.isInteger)).toBe(true);
  expect(priorities).toEqual([...priorities].sort((a, b) => a - b));
  for (const [index, state] of states.entries()) {
    const row = rows.nth(index);
    const action = row.getByTestId('inventory-row-action');
    const expected = actions[state as keyof typeof actions];
    await expect(row.getByRole('link')).toHaveCount(1);
    await expect(action).toBeVisible();
    await expect(action).toHaveText(expected);
    await expect(row.getByRole('link')).toHaveAttribute('href', /^\/inventory\/scheda\/materia\//);
  }
  const first = rows.first().getByTestId('inventory-row-action');
  await first.click();
  const panel = page.getByRole('dialog');
  await expect(panel.getByLabel(/Totale contato/)).toBeFocused();
  await panel.getByLabel(/Totale contato/).fill('6');
  await expect(panel).toContainText('→ 6');
  await page.keyboard.press('Escape');
  await expect(first).toBeFocused();
  await expect(list.getByTestId('stock-bar')).toHaveCount(0);
  // I nomi di catalogo possono contenere «%», per esempio «Burro 82% m.g.».
  const rowData = list.getByTestId('inventory-row').locator(':scope > :not(:first-child)');
  expect((await rowData.allTextContents()).join(' ')).not.toContain('%');
  await expect(list.getByTestId('inventory-row-state').filter({ hasText: /^(Critico|Basso|OK|Esaurito)$/i })).toHaveCount(0);
  await expect(page.getByText('Su WhatsApp mi scrivi')).toHaveCount(0);

  await openPage(page, '/inventory?vista=tutti');
  await expect(all).toHaveJSProperty('open', true);
  await openPage(page, '/inventory?vista=critici');
  await expect(all).toHaveCount(0);

  const search = summary.getByRole('search');
  await search.getByRole('searchbox').fill('Burro');
  // L'invio è una navigazione interna (next/form): niente richiesta di documento. Conta l'indirizzo, che porta
  // il termine sia nell'elenco dei risultati sia nella scheda aperta dall'unico risultato.
  await search.getByRole('button', { name: 'Cerca' }).click();
  await expect(page).toHaveURL(/\/inventory\/(cerca|scheda\/[a-z]+\/[0-9a-f-]{36})\?q=Burro$/);
  const result = page.getByTestId('stock-search-results').getByRole('link', { name: /Burro/ }).first();
  const answer = page.getByTestId('stock-answer').filter({ hasText: 'Burro' });
  await expect(result.or(answer)).toBeVisible();
});

test('F0b-2 · Banco: rimanenze registrate, schede e chiusura', async ({ page }) => {
  await openPage(page, '/inventory');
  const toggle = page.getByTestId('inventory-section-toggle');
  await toggle.getByRole('link', { name: 'Banco' }).click();
  await expect(page).toHaveURL(/\/inventory\?sezione=banco$/);
  await expect(toggle.getByRole('link', { name: 'Banco' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('inventory-banco')).toContainText(/\d+ prodotti a banco · \d+ con rimanenza/);
  const list = page.getByTestId('inventory-block-scorte');
  await expect(list.getByRole('heading', { name: 'A banco oggi' })).toBeVisible();
  await expect(list.getByTestId('source-stamp').and(page.locator('[data-section="banco"]'))).toBeVisible();
  await expect(list.getByTestId('source-stamp').and(page.locator('[data-section="contati-oggi"]'))).toBeVisible();
  await expect(list.getByTestId('today-counts').locator('details')).toHaveJSProperty('open', false);
  await expect(page.getByRole('link', { name: /Chiudi il banco/ })).toHaveAttribute('href', '/banco/chiusura');
  const firstRow = list.getByTestId('inventory-row').first();
  await expect(firstRow.getByTestId('inventory-row-state')).toHaveText('Registrato');
  await expect(firstRow.getByRole('link')).toHaveCount(1);
  await expect(firstRow.getByRole('link', { name: 'Apri scheda' })).toHaveAttribute('href', /^\/inventory\/scheda\/finito\//);
  await toggle.getByRole('link', { name: 'Materie prime' }).click();
  await expect(page).toHaveURL(/\/inventory$/);
  await expect(list.getByRole('heading', { name: 'Le scorte' })).toBeVisible();
});

test('F0b-2 · entrambe le viste leggibili da 360 a 1440 px nei due temi', async ({ page }) => {
  test.setTimeout(120_000);
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    for (const width of [360, 375, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      for (const [section, url] of [['materie', '/inventory?vista=tutti'], ['banco', '/inventory?sezione=banco']] as const) {
        await openPage(page, url);
        await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
        const layout = page.locator('.f0b-page');
        await expect(layout.getByTestId('inventory-block-scorte')).toBeVisible();
        await expect(layout.getByTestId('inventory-row').first()).toBeVisible();
        const counts = layout.getByTestId('today-counts');
        await counts.locator('summary').click();
        expect(await hasHorizontalOverflow(page), `${section} · ${width}px · ${colorScheme}`).toBe(false);
        const undersized = await layout.locator('a, button:not(:disabled), input, summary').filter({ visible: true })
          .evaluateAll((targets) => targets
            .filter((el) => el.getBoundingClientRect().height < 44)
            .map((el) => el.textContent?.trim() || el.getAttribute('name')));
        expect(undersized, `${section} · ${width}px · ${colorScheme}`).toEqual([]);
        await expect(layout.getByRole('searchbox')).toHaveCSS('font-size', '17px');
        await expect(layout.getByTestId('inventory-row').first().locator('.text-3xl')).toHaveCSS('font-size', '30px');
        if (width === 375 || width === 768) await snap(page, `F0b2-${section}-${width}-${colorScheme}`);
      }
    }
  }
});
