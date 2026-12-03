import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { BAKERY_STATE } from '../helpers/accounts';
import { hasHorizontalOverflow, snap } from '../helpers/audit';

test.use({ storageState: BAKERY_STATE });
const container = process.env.E2E_LOCAL_DB_CONTAINER;
const db = (sql: string) => execFileSync(
  'docker', ['exec', container!, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt', '-c', sql],
  { encoding: 'utf8' },
).trim();

async function openCompleteRecipe(page: Page) {
  await page.goto('/recipes');
  await page.getByRole('link', { name: /Croissant classico/ }).first().click();
  await page.waitForURL(/\/recipes\/[0-9a-f-]{36}$/);
  return new URL(page.url()).pathname;
}

const cost = (page: Page) => page.getByTestId('recipe-cost-card');
const composition = (page: Page) => page.getByTestId('recipe-block-composizione');
const detail = (page: Page) => page.getByTestId('recipe-block-dettaglio');
const stamp = (page: Page, section: string) => page.locator(`[data-testid="source-stamp"][data-section="${section}"]`);

test('F0b-5 · costo prima, composizione e dettaglio da tastiera', async ({ page }) => {
  const recipe = await openCompleteRecipe(page);
  await expect(page.locator('.f0b-page').getByTestId(/^recipe-block-/)).toHaveCount(3);
  await expect(page.getByTestId('recipe-block-costo').getByRole('heading', { name: 'Il costo' })).toBeVisible();
  await expect(cost(page)).toHaveAttribute('data-cost-state', 'complete');
  await expect(cost(page).getByTestId('recipe-cost-per-portion')).toHaveCSS('font-size', '30px');
  await expect(cost(page).getByTestId('recipe-cost-per-portion')).toContainText(/€\d/);
  await expect(cost(page).getByText('Totale batch', { exact: true })).toBeVisible();
  await expect(cost(page).getByTestId('recipe-batch-total')).toHaveCSS('font-size', '30px');
  await expect(cost(page).getByTestId('recipe-margin')).toContainText('Margine stimato sugli ingredienti');
  await expect(cost(page).getByTestId('recipe-cost-exclusions')).toContainText('manodopera, energia e altri costi non sono inclusi');
  await expect(page.getByRole('link', { name: 'Modifica ricetta' })).toHaveAttribute('href', `${recipe}/edit`);
  await expect(page.getByRole('link', { name: 'Segna prodotto (scarica magazzino)' }))
    // R4 (ADR 015): la produzione fatta si registra dentro Produzione, con la ricetta già scelta.
    .toHaveAttribute('href', `/production?registra=1&recipe=${recipe.split('/').at(-1)}#registra`);
  await expect(composition(page).getByTestId('recipe-cost-basis')).toContainText('prezzo corrente in anagrafica');
  await expect(composition(page).getByTestId('recipe-composition-row').first()).toBeVisible();
  await expect(composition(page).locator('a[href^="/ingredients/"][href$="#prezzo"]').first()).toBeVisible();
  await expect(composition(page).getByTestId('price-origin').first()).toBeVisible();
  await expect(stamp(page, 'costo-ricetta')).toHaveText(/^Dati letti alle \d{2}:\d{2}$/);
  await expect(stamp(page, 'composizione-ricetta')).toHaveText(/^Dati letti alle \d{2}:\d{2}$/);
  await expect(page.locator('.f0b-page table')).toHaveCount(0);
  await expect(page.locator('.f0b-page')).not.toContainText(/[📖🍰✓▲▼]|Su WhatsApp mi scrivi/u);

  const box = detail(page);
  await expect(box).toHaveJSProperty('open', false);
  const summary = box.locator(':scope > summary');
  await page.keyboard.press('Tab');
  await summary.focus();
  await expect(summary).toBeFocused();
  await expect(summary).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Enter');
  await expect(box).toHaveJSProperty('open', true);
  await box.getByText('Info ricetta', { exact: true }).click();
  await expect(box.getByText('Porzioni base', { exact: true })).toBeVisible();
  await expect(stamp(page, 'dettaglio-ricetta')).toBeVisible();
});

test('F0b-5 · costo incompleto e subtotale dichiarato', async ({ page }) => {
  test.skip(container !== 'supabase_db_bakeryos-e2e', 'fixture sintetica nello stack E2E locale');
  const recipe = await openCompleteRecipe(page);
  const id = recipe.split('/').at(-1);
  if (!id || !/^[a-f0-9-]{36}$/.test(id)) throw new Error('Ricetta di partenza assente');
  const fixture = db(`
    with src as (select organization_id from recipes where id = '${id}'),
    own_recipe as (
      insert into recipes (organization_id, name, base_portions, notes)
      select organization_id, 'Ricetta costo parziale E2E', 12, 'Nota da leggere nel dettaglio' from src
      returning id
    ), unpriced as (
      insert into ingredient_products (organization_id, name, unit)
      select organization_id, 'Semola senza prezzo E2E', 'kg' from src
      returning id
    ), priced as (
      select l.ingredient_product_id, l.quantity, l.unit
      from v_recipe_cost_breakdown l
      where l.recipe_id = '${id}' and l.line_cost > 0
      order by l.sort_order
      limit 1
    )
    insert into recipe_ingredients (recipe_id, ingredient_product_id, quantity, unit, sort_order)
    select r.id, p.ingredient_product_id, p.quantity, p.unit, 1 from own_recipe r cross join priced p
    union all
    select r.id, m.id, 1, 'kg'::unit_of_measure, 2 from own_recipe r cross join unpriced m
    returning recipe_id
  `).split('\n')[0];
  expect(fixture).toMatch(/^[a-f0-9-]{36}$/);

  await page.goto(`/recipes/${fixture}`);
  await expect(cost(page)).toHaveAttribute('data-cost-state', 'incomplete');
  await expect(cost(page).getByTestId('recipe-cost-incomplete')).toHaveText(/Costo incompleto: 1 ingrediente senza prezzo/);
  await expect(cost(page).getByTestId('recipe-cost-per-portion')).toHaveCount(0);
  await expect(cost(page).getByText('Totale batch (parziale)')).toBeVisible();
  await expect(cost(page)).toContainText('Somma dei soli ingredienti con prezzo (1 di 2 righe)');
  await expect(cost(page).getByTestId('recipe-batch-total')).toHaveText(/^€\d/);
  await expect(composition(page).getByTestId('recipe-composition-row')).toHaveCount(2);
  const missing = composition(page).getByTestId('recipe-line-missing-price');
  await expect(missing).toContainText('Prezzo da inserire');
  await expect(missing).toHaveAttribute('href', `/recipes/${fixture}/costo`);
  const costLink = page.getByTestId('recipe-complete-cost');
  await expect(costLink).toBeVisible();
  await costLink.click();
  await expect(page.getByTestId('cost-flow')).toHaveAttribute('data-step', 'prices');
});

test('F0b-5 · breakdown e registro prezzi degradano separatamente', async ({ page }) => {
  test.skip(container !== 'supabase_db_bakeryos-e2e', 'revoche temporanee solo sullo stack E2E locale');
  const recipe = await openCompleteRecipe(page);
  const price = await cost(page).getByTestId('recipe-cost-per-portion').textContent();
  db('revoke select on public.v_recipe_cost_breakdown from authenticated');
  try {
    await page.goto(recipe);
    await expect(page.getByRole('heading', { name: 'Croissant classico' })).toBeVisible();
    await expect(cost(page)).toHaveAttribute('data-cost-state', 'unavailable');
    await expect(cost(page)).toContainText('Non posso dire quanto costa.');
    await expect(cost(page).getByTestId('recipe-cost-per-portion')).toHaveCount(0);
    await expect(cost(page).getByTestId('recipe-batch-total')).toHaveCount(0);
    await expect(composition(page)).toContainText('La composizione dei costi non è disponibile.');
    await expect(composition(page).getByText('Nessun ingrediente aggiunto.')).toHaveCount(0);
    await expect(stamp(page, 'costo-ricetta')).toHaveAttribute('data-state', 'partial');
    await expect(stamp(page, 'composizione-ricetta')).toHaveAttribute('data-state', 'unavailable');
    await expect(stamp(page, 'costo-ricetta').getByRole('link', { name: 'Riprova' })).toBeVisible();
    await expect(stamp(page, 'composizione-ricetta').getByRole('link', { name: 'Riprova' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Modifica ricetta' })).toBeVisible();
  } finally {
    db('grant select on public.v_recipe_cost_breakdown to authenticated');
  }

  db('revoke select on public.ingredient_price_events from authenticated');
  try {
    await page.goto(recipe);
    await expect(cost(page).getByTestId('recipe-cost-per-portion')).toHaveText(price!);
    await expect(stamp(page, 'costo-ricetta')).toHaveAttribute('data-state', 'ok');
    await expect(stamp(page, 'composizione-ricetta')).toHaveAttribute('data-state', 'partial');
    await expect(stamp(page, 'composizione-ricetta').getByRole('link', { name: 'Riprova' })).toBeVisible();
    const rows = composition(page).getByTestId('recipe-composition-row');
    expect(await rows.count()).toBeGreaterThan(0);
    for (const row of await rows.all()) {
      await expect(row.getByTestId('price-origin')).toHaveAttribute('data-kind', 'unavailable');
      await expect(row.getByText(/origine del prezzo non disponibile/i)).toBeVisible();
    }
  } finally {
    db('grant select on public.ingredient_price_events to authenticated');
  }
});

test('F0b-5 · composizione responsive, tocchi e caratteri nei due temi', async ({ page }) => {
  const recipe = await openCompleteRecipe(page);
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    for (const width of [360, 375, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(recipe);
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
      await detail(page).locator(':scope > summary').click();
      await detail(page).getByText('Info ricetta', { exact: true }).click();
      await expect(cost(page).getByText('per porzione', { exact: true })).toHaveCSS('font-size', '17px');
      await expect(cost(page).getByTestId('recipe-cost-per-portion')).toHaveCSS('font-size', '30px');
      expect(await hasHorizontalOverflow(page), `${width}px · ${colorScheme}`).toBe(false);
      const smallTargets = await page.locator('.f0b-page :is(a, summary)').filter({ visible: true }).evaluateAll((targets) =>
        targets.filter((el) => el.getBoundingClientRect().height < 44).map((el) => el.textContent?.trim()),
      );
      expect(smallTargets, `${width}px · ${colorScheme}`).toEqual([]);
      if (width === 375 || width === 768) await snap(page, `F0b5-ricetta-${width}-${colorScheme}`);
    }
  }
});
