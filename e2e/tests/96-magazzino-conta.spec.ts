import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { login } from '../helpers/flows';
import { openPage } from '../helpers/open-page';
import { db, homeFixturesAvailable } from '../helpers/home-fixtures';
import { createSupplierWorld, worldAvailable } from '../helpers/supplier-world';

test('Magazzino · soglia reversibile e 52 ingredienti contati una volta anche dopo una rettifica', async ({ page }) => {
  test.skip(!worldAvailable || !homeFixturesAvailable, 'Solo sullo stack E2E locale');
  const { A: { owner, orgId } } = await createSupplierWorld();
  const supplierId = randomUUID();
  const first = db(`
    insert into suppliers (id, organization_id, name, email)
      values ('${supplierId}', '${orgId}', 'Molino', '${supplierId}@example.test');
    insert into ingredient_products (organization_id, supplier_id, name, unit)
      select '${orgId}', '${supplierId}', 'Materia ' || lpad(g::text, 2, '0'), 'kg' from generate_series(1, 52) g;
    select id from ingredient_products where organization_id = '${orgId}' and name = 'Materia 01';`);
  const stock = () => db(`select trim_scale(current_quantity), trim_scale(min_threshold),
    (select count(*) from inventory_movements where ingredient_product_id = '${first}')
    from inventory_levels where ingredient_product_id = '${first}'`);
  await login(page, owner.email, owner.password);
  await openPage(page, `/ingredients/${first}`);
  const field = page.getByLabel('Soglia minima (kg)');
  await expect(field).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Registra la giacenza iniziale' })).toBeVisible();
  db(`insert into inventory_movements (organization_id, ingredient_product_id, movement_type, quantity_delta, unit, performed_by)
      select '${orgId}', id, 'initial_stock', 10, 'kg', '${owner.id}' from ingredient_products where organization_id = '${orgId}'`);
  await openPage(page, `/ingredients/${first}`);
  const save = page.getByRole('button', { name: 'Salva soglia' });
  await expect(field).toHaveValue('0');
  await field.fill('5');
  await save.click();
  await expect(page.getByText('Soglia minima aggiornata.')).toBeVisible();
  await expect(field).toHaveValue('5');
  expect(stock()).toBe('10|5|1');

  await openPage(page, '/inventory?vista=conta');
  const rows = page.getByRole('list', { name: 'Conteggio delle scorte' }).getByTestId('inventory-row');
  const dialog = page.getByRole('dialog');
  for (let i = 1; i <= 52; i++) {
    if (i === 51) await page.getByRole('link', { name: /Successive/u }).click();
    if (i === 1 || i === 51) {
      await expect(rows).toHaveCount(i === 1 ? 50 : 2);
      await rows.first().getByRole('button', { name: 'Conta adesso' }).click();
    }
    await expect(dialog).toHaveAccessibleName('Materia ' + String(i).padStart(2, '0'));
    await dialog.getByLabel(/Totale contato/u).fill(i === 1 ? '1' : '10');
    const name = i === 1 ? 'Salva e passa al prossimo' : i === 50 || i === 52 ? 'Fine' : 'Passa al prossimo';
    if (i === 2) await dialog.getByLabel(/Totale contato/u).press('Enter');
    else await dialog.getByRole('button', { name, exact: true }).click();
  }
  await expect(dialog).toHaveCount(0);
  expect(stock()).toBe('1|5|2');
  await expect(page.getByTestId('today-counts').locator('summary')).toHaveText('Rettifiche di oggi · 1');
  await openPage(page, '/inventory');
  const filters = page.getByRole('group', { name: 'Filtra le scorte' });
  const low = filters.getByRole('button', { name: /Sotto soglia/u });
  await low.click();
  await expect(low).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('inventory-row')).toHaveCount(1);
  await page.getByRole('button', { name: 'Verifica riordino' }).click();
  await expect(dialog).toHaveAccessibleName('Verifica riordino');
  await dialog.getByRole('button', { name: 'Domani' }).click();
  await expect(dialog.getByRole('button', { name: 'Domani' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('inventory-all-stock')).toHaveCount(0);
  await filters.getByRole('link', { name: 'Scorte regolari (51)' }).click();
  await expect(page.getByTestId('inventory-all-stock').getByTestId('inventory-row')).toHaveCount(50);
  expect(stock()).toBe('1|5|2');
  await openPage(page, '/inventory?vista=riordino');
  await expect(page.getByTestId('inventory-row')).toContainText('Materia 01');
  await openPage(page, `/ingredients/${first}`);
  await field.fill('0');
  await save.click();
  await expect(page.getByText('Soglia minima aggiornata.')).toBeVisible();
  await expect(field).toHaveValue('0');
  expect(stock()).toBe('1|0|2');
  await openPage(page, '/inventory?vista=riordino');
  await expect(page.getByText('Nessuna scorta da riordinare.')).toBeVisible();
});

test('Magazzino · riordino con 17 arrivi e collegamento all’ordine nello storico', async ({ page }) => {
  test.skip(!worldAvailable || !homeFixturesAvailable, 'Solo sullo stack E2E locale');
  const { A: { owner, orgId } } = await createSupplierWorld();
  const supplier = randomUUID();
  const ingredient = randomUUID();
  const order = db(`
    insert into suppliers (id, organization_id, name, email)
      values ('${supplier}', '${orgId}', 'Molino', '${supplier}@example.test');
    insert into ingredient_products (id, organization_id, supplier_id, name, unit)
      values ('${ingredient}', '${orgId}', '${supplier}', 'Farina', 'kg');
    with orders as (
      insert into purchase_orders (organization_id, supplier_id, status, order_date, expected_date, created_by, sent_at)
        select '${orgId}', '${supplier}', 'confirmed', current_date, current_date, '${owner.id}', now()
        from generate_series(1,17) returning id
    )
    insert into order_line_items (purchase_order_id, ingredient_product_id, quantity_ordered, unit, unit_price_snapshot)
      select id, '${ingredient}', 1, 'kg', 1.5 from orders;
    select id from purchase_orders where organization_id='${orgId}' order by id limit 1;`);
  db(`insert into inventory_movements (organization_id, ingredient_product_id, movement_type,
      quantity_delta, unit, performed_by, reference_type, reference_id)
      values ('${orgId}', '${ingredient}', 'purchase_receipt', 1, 'kg', '${owner.id}', 'purchase_order', '${order}');
    update inventory_levels set min_threshold = 5 where ingredient_product_id = '${ingredient}'`);
  await login(page, owner.email, owner.password);
  await openPage(page, '/inventory?vista=riordino');
  const row = page.getByTestId('inventory-row');
  await expect(row).toContainText('17 kg');
  await row.getByRole('button', { name: 'Verifica riordino' }).click();
  await expect(page.getByRole('dialog')).toContainText('Coperto dagli arrivi');
  await page.keyboard.press('Escape');
  await openPage(page, '/inventory/movements?tipo=purchase_receipt');
  await expect(page.getByRole('heading', { name: 'Scegli una materia prima' })).toBeVisible();
  await page.getByRole('searchbox').fill('Farina');
  await page.getByRole('button', { name: 'Cerca', exact: true }).click();
  await expect(page).toHaveURL(url => url.pathname === '/inventory/scheda/materia/' + ingredient &&
    url.searchParams.get('pannello') === 'movimenti' && url.searchParams.get('tipo') === 'purchase_receipt');
  await expect(page.getByTestId('movement-source-link')).toHaveAttribute('href', '/orders/' + order);
  const filters = page.getByTestId('movements-filter');
  const csv = page.getByTestId('movements-export');
  await filters.locator('select[name=tipo]').selectOption('manual_adjustment');
  await filters.getByRole('button', { name: 'Filtra' }).click();
  await expect(csv).toHaveAttribute('href', `/api/inventory/movements/export?ingredient=${ingredient}&tipo=manual_adjustment`);
  await expect(filters).toHaveCount(1);
  await filters.getByRole('link', { name: 'Azzera' }).click();
  await expect(csv).toHaveAttribute('href', `/api/inventory/movements/export?ingredient=${ingredient}`);
  await expect(filters).toHaveCount(1);
  await expect(filters.locator('select[name=tipo]')).toHaveValue('');
  await expect(page).toHaveURL(url => url.searchParams.get('q') === 'Farina');
  await expect(page.getByTestId('movement-source-link')).toHaveAttribute('href', '/orders/' + order);

  // Anche nell'anagrafica prevale il prodotto aperto, a prescindere dai filtri del vecchio registro.
  await openPage(page, `/ingredients/${ingredient}?pannello=movimenti&ingredient=${randomUUID()}#movimenti`);
  await expect(csv).toHaveAttribute('href', `/api/inventory/movements/export?ingredient=${ingredient}`);
  const catalogUrl = page.url();
  await page.getByRole('button', { name: 'Registra movimento', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(page.locator('#movement-ingredientProductId')).toHaveValue(ingredient);
  await dialog.getByRole('button', { name: 'Rettifica manuale', exact: true }).click();
  await dialog.locator('#movement-quantityDelta').fill('2');
  await expect(dialog.locator('#movement-preview')).toContainText('3 kg');
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: 'Continua a compilare' }).click();
  await expect(dialog.locator('#movement-quantityDelta')).toHaveValue('2');
  await dialog.getByRole('button', { name: 'Annulla' }).click();
  await dialog.getByRole('button', { name: 'Esci senza salvare' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(catalogUrl);
  await expect(csv).toHaveAttribute('href', `/api/inventory/movements/export?ingredient=${ingredient}`);
});

test('Magazzino · dalla scheda si cerca, si carica e si conta senza perdere il prodotto', async ({ page }) => {
  test.skip(!worldAvailable || !homeFixturesAvailable, 'Solo sullo stack E2E locale');
  const { A: { owner, orgId } } = await createSupplierWorld();
  const first = randomUUID();
  const next = randomUUID();
  db(`insert into ingredient_products (id, organization_id, name, sku, unit) values
    ('${first}', '${orgId}', 'Panna fresca', 'PAN01', 'l'),
    ('${next}', '${orgId}', 'Mandorle pelate', 'MAN01', 'kg')`);
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page, owner.email, owner.password);
  await openPage(page, '/inventory/scheda/materia/' + first);
  const modal = page.getByRole('dialog');
  await page.getByRole('button', { name: 'Cerca in magazzino' }).click();
  await expect(modal.getByRole('searchbox')).toBeFocused();
  await modal.getByRole('searchbox').fill('MAN01');
  await modal.getByRole('searchbox').press('Enter');
  const href = '/inventory/scheda/materia/' + next + '?q=MAN01';
  await expect(page).toHaveURL(href);
  const balance = page.locator('main [data-answer-state]');
  await expect(balance).toHaveAttribute('data-answer-state', 'not_initialized');
  await page.getByRole('button', { name: 'Carico iniziale' }).click();
  await expect(modal.locator('#movement-movementType')).toHaveValue('initial_stock');
  await expect(modal.locator('#movement-unit option')).toHaveCount(2);
  await modal.locator('#movement-quantityDelta').fill('3.2504');
  await expect(modal.locator('#movement-preview')).toContainText('+3,2504');
  await modal.getByRole('button', { name: 'Registra movimento' }).click();
  await expect(modal.getByTestId('movement-outcome')).toBeVisible();
  await modal.getByRole('button', { name: 'Torna alla scheda' }).click();
  await expect(balance).toContainText('3,2504');
  await expect(page.getByTestId('product-recent')).toContainText('+3,2504');
  await page.getByRole('button', { name: 'Conta adesso' }).click();
  await modal.getByLabel(/Totale contato/).fill('0');
  await modal.getByRole('button', { name: 'Conferma conteggio' }).click();
  await expect(balance).toContainText('Zero registrato');
  await expect(page.getByRole('button', { name: 'Scarto rapido' })).toHaveCount(0);
  await expect(page).toHaveURL(href);
  expect(db(`select count(*) from inventory_movements where organization_id='${orgId}' and ingredient_product_id='${next}'`)).toBe('2');
});

test('Magazzino · le schede scalano le dosi prodotte anche a metà infornata', async ({ page }) => {
  test.skip(!worldAvailable || !homeFixturesAvailable, 'Solo sullo stack E2E locale');
  const { A: { owner, orgId } } = await createSupplierWorld();
  const flour = randomUUID();
  const recipe = randomUUID();
  const plan = randomUUID();
  db(`insert into ingredient_products (id, organization_id, name, unit) values ('${flour}', '${orgId}', 'Farina', 'kg');
      insert into recipes (id, organization_id, name, category, base_portions, yield_quantity, yield_unit)
        values ('${recipe}', '${orgId}', 'Brioche', 'Colazione', 10, 10, 'pz');
      insert into recipe_ingredients (recipe_id, ingredient_product_id, quantity, unit, sort_order)
        values ('${recipe}', '${flour}', 500, 'g', 0);
      insert into production_plans (id, organization_id, plan_date, status, created_by)
        values ('${plan}', '${orgId}', (now() at time zone 'Europe/Rome')::date, 'in_progress', '${owner.id}');
      insert into production_plan_items (production_plan_id, recipe_id, batch_count, sort_order)
        values ('${plan}', '${recipe}', 2, 0)`);
  await login(page, owner.email, owner.password);
  for (const [posted, kg, pieces] of [[0, '1kg', '20pz'], [1, '0,5kg', '10pz'],
    [1.5, '0,25kg', '5pz'], [2, 'Nessuna quantità', 'Nessun pezzo']] as const) {
    db(`update production_plan_items set posted_batch_count = ${posted} where production_plan_id = '${plan}'`);
    await openPage(page, `/inventory/scheda/materia/${flour}/dettaglio`);
    await expect(page.getByText('Previsto in uso', { exact: true }).locator('..')).toContainText(kg);
    await openPage(page, `/inventory/scheda/finito/${recipe}/dettaglio`);
    await expect(page.getByText('In arrivo · da produrre', { exact: true }).locator('..')).toContainText(pieces);
  }
});

test('Magazzino · il CSV supera la pagina API e segnala il taglio oltre 5.000 movimenti', async ({ page }) => {
  test.skip(!worldAvailable || !homeFixturesAvailable, 'Solo sullo stack E2E locale');
  const { A: { owner, orgId } } = await createSupplierWorld();
  const id = randomUUID();
  db(`insert into ingredient_products (id, organization_id, name, unit) values ('${id}', '${orgId}', 'Zucchero', 'kg')`);
  await login(page, owner.email, owner.password);
  for (const [add, expected, partial] of [[1200, 1200, false], [3801, 5000, true]] as const) {
    // Tutti i movimenti dello stesso gruppo hanno il medesimo timestamp.
    db(`insert into inventory_movements (organization_id, ingredient_product_id, movement_type, quantity_delta, unit, performed_by, notes)
        select '${orgId}', '${id}', 'manual_adjustment', 1, 'kg', '${owner.id}', 'Verifica esportazione'
        from generate_series(1, ${add})`);
    await openPage(page, `/inventory/movements?ingredient=${id}&tipo=manual_adjustment`);
    await expect(page).toHaveURL(url => url.pathname === '/inventory/scheda/materia/' + id && url.searchParams.get('pannello') === 'movimenti');
    const history = page.getByRole('main').locator('#movimenti');
    const link = history.getByTestId('movements-export');
    await expect(link).toHaveText(partial ? 'Scarica CSV parziale' : 'Scarica CSV');
    const exportHref = await link.getAttribute('href');
    await expect(history.getByTestId('movements-count')).toContainText('Ultimi 25 movimenti');
    await page.getByRole('link', { name: 'Mostra gli ultimi 100' }).click();
    await expect(history.getByTestId('movements-count')).toContainText('Ultimi 100 movimenti');
    await expect(link).toHaveAttribute('href', exportHref!);
    const response = await page.request.get((await link.getAttribute('href'))!);
    expect(response.status()).toBe(200);
    expect(response.headers()['x-export-rows']).toBe(String(expected));
    expect(response.headers()['x-export-truncated']).toBe(String(partial));
    expect(response.headers()['content-disposition'].includes('_PARZIALE')).toBe(partial);
    const ids = (await response.text()).trim().split(/\r?\n/u).slice(1).map(line => line.split(',')[0]);
    const stored = db(`select id from inventory_movements where ingredient_product_id = '${id}'
      order by created_at desc, id desc limit 5000`).split('\n');
    expect(ids).toEqual(stored);
  }
});
