import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { login } from '../helpers/flows';
import { openPage } from '../helpers/open-page';
import { db, homeFixturesAvailable } from '../helpers/home-fixtures';
import { createSupplierWorld, worldAvailable } from '../helpers/supplier-world';

test('Ordini rapidi · una riga per ordine, filtri, ritorno dalla scheda e conferme', async ({ page }) => {
  test.skip(!worldAvailable || !homeFixturesAvailable, 'Solo sullo stack E2E locale');
  const { A: { owner, orgId }, S } = await createSupplierWorld();
  const supplier = randomUUID(), linked = randomUUID(), flour = randomUUID();
  db(`
    insert into suppliers (id, organization_id, name, email, supplier_org_id) values
      ('${supplier}', '${orgId}', 'Molino Verde', 'verde@example.test', null),
      ('${linked}', '${orgId}', 'Orto Blu', 'blu@example.test', '${S.orgId}');
    insert into ingredient_products (id, organization_id, supplier_id, name, sku, unit, unit_price)
      values ('${flour}', '${orgId}', '${supplier}', 'Farina integrale', 'FAR-22', 'kg', 2);
    with orders as (
      insert into purchase_orders (organization_id, supplier_id, created_by, order_date, sent_at, status)
      select '${orgId}', (case when g=56 then '${linked}' else '${supplier}' end)::uuid, '${owner.id}', current_date - g,
        case when g between 53 and 55 then now() - g * interval '1 day' end,
        (case when g=53 then 'confirmed' when g in (54,55) then 'received' else 'draft' end)::order_status
        from generate_series(1,56) g returning id, status
    ) insert into order_line_items(purchase_order_id, ingredient_product_id, quantity_ordered, quantity_received, unit, unit_price_snapshot)
      select id, '${flour}', 4, case when status='received' then 4 else 0 end, 'kg', null from orders;`);
  const count = () => db(`select count(*) from purchase_orders where organization_id='${orgId}' and status='draft'`);
  await login(page, owner.email, owner.password);
  await openPage(page, '/orders');
  const rows = page.getByTestId('order-row');
  const search = page.getByTestId('orders-search').getByRole('searchbox');
  const filters = page.getByTestId('orders-status-filter');
  await expect(rows).toHaveCount(50);
  await search.fill('molino');
  await search.press('Enter');
  const drafts = filters.getByRole('link', { name: /Bozze/ });
  await expect(drafts).toContainText('52');
  await drafts.click();
  await expect(drafts).toHaveAttribute('aria-current', 'page');
  await page.getByRole('link', { name: 'Successivi' }).click();
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('Prezzo mancante');
  await rows.first().getByRole('link').first().click();
  const back = page.getByRole('navigation', { name: 'Ordini di acquisto' }).getByRole('link', { name: 'Ordini', exact: true });
  await expect(back).toHaveAttribute('href', '/orders?stato=bozze&q=molino&pagina=2');
  await back.click();
  await expect(search).toHaveValue('molino');
  await expect(rows).toHaveCount(2);
  await page.getByRole('button', { name: 'Seleziona le 2 bozze' }).click();
  await page.getByRole('button', { name: 'Invia selezionate' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Annulla' }).click();
  await filters.getByRole('link', { name: /In arrivo/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Invia selezionate' })).toHaveCount(0);
  await rows.getByRole('button', { name: /Ricevi/ }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(db(`select count(*) from inventory_movements where ingredient_product_id='${flour}'`)).toBe('0');
  await page.keyboard.press('Escape');
  await openPage(page, '/orders?stato=bozze&q=Orto');
  await expect(rows).toHaveCount(1);
  await expect(rows.getByRole('checkbox')).toHaveCount(0);
  await expect(rows).toContainText('Converti');
  await page.setViewportSize({ width: 360, height: 800 });
  await openPage(page, '/orders?q=Molino&pagina=999');
  await expect(rows).toHaveCount(5);
  await expect(rows.filter({ hasText: 'Ricevuto' }).first()).toBeHidden();
  await page.locator('summary').filter({ hasText: 'Storico' }).click();
  await expect(rows.filter({ hasText: 'Ricevuto' }).first()).toBeVisible();
  await openPage(page, '/orders/new');
  await page.getByLabel(/^Fornitore/).selectOption(supplier);
  const add = page.locator('#order-product-search');
  await add.fill('far-22');
  await add.press('Enter');
  const quantity = page.getByLabel('Quantità riga 1');
  await expect(quantity).toBeFocused();
  await quantity.fill('3');
  await quantity.press('Enter');
  await expect(add).toBeFocused();
  await page.getByRole('button', { name: 'Rivedi ordine' }).click();
  await expect(page.getByRole('button', { name: 'Crea bozza' })).toBeVisible();
  expect(count()).toBe('53');

  await openPage(page, '/orders?stato=in_arrivo&q=Molino');
  await rows.getByRole('button', { name: /Ricevi/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Conferma ricezione' }).click();
  await expect(page.getByTestId('orders-empty-filter')).toBeVisible();
  await expect(search).toHaveValue('Molino');
  expect(db(`select count(*), trim_scale(sum(quantity_delta)) from inventory_movements where ingredient_product_id='${flour}'`)).toBe('1|4');
});
