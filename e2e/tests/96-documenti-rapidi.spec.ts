import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { login } from '../helpers/flows';
import { openPage } from '../helpers/open-page';
import { db, homeFixturesAvailable } from '../helpers/home-fixtures';
import { createSupplierWorld, worldAvailable } from '../helpers/supplier-world';

test.skip(!worldAvailable || !homeFixturesAvailable, 'Solo sullo stack E2E locale');

test('Documenti · ricerca, conteggi, frecce e ritorno alla seconda pagina', async ({ page }) => {
  const { A: { owner, orgId } } = await createSupplierWorld();
  const supplier = randomUUID(), issue = randomUUID();
  db(`
    insert into suppliers (id, organization_id, name, email) values ('${supplier}', '${orgId}', 'Molìno Verde', 'verde@example.test');
    insert into commercial_documents (organization_id, supplier_id, document_type, document_status, document_number, document_date)
      select '${orgId}', '${supplier}', 'invoice', (case when g=53 then 'archived' else 'received' end)::document_status,
        'FT-' || g, current_date - g from generate_series(1,53) g;
    insert into commercial_documents (id, organization_id, supplier_id, document_type, document_status, document_number, document_date)
      values ('${issue}', '${orgId}', '${supplier}', 'invoice', 'anomaly', 'FT-0', current_date);
    insert into commercial_documents (organization_id, supplier_read, document_type, document_number, document_date)
      values ('${orgId}', '{"name":"Forno delle Rose"}', 'delivery_note', 'DDT-1', current_date);
    insert into document_line_items (document_id, description, quantity, unit, source)
      select '${issue}', 'Riga ' || g, 12, 'kg', 'operator' from generate_series(1,1001) g;
    insert into document_anomalies (document_id, anomaly_type, description, resolved)
      values ('${issue}', 'quantity_mismatch', 'Quantità diversa', false), ('${issue}', 'price_mismatch', 'Prezzo diverso', true);
  `);
  await login(page, owner.email, owner.password);
  await openPage(page, '/documents');
  const rows = page.getByTestId('document-row');
  const cards = page.getByTestId('document-card');
  const search = page.getByTestId('documents-search').getByRole('searchbox');
  const filters = page.getByTestId('documents-status-filter');
  await expect(rows).toHaveCount(50);
  await expect(cards).toHaveCount(50);
  await expect(filters.getByRole('link', { name: /Attivi/ })).toContainText('54');
  await search.fill('molino');
  await page.getByRole('combobox', { name: 'Tipo documento' }).selectOption('invoice');
  await expect(filters.getByRole('link', { name: /Attivi/ })).toContainText('53');
  await expect(filters.getByRole('link', { name: /Archiviati/ })).toContainText('1');
  await expect(rows.first()).toContainText('1001 righe');
  await expect(rows.first().getByTestId('document-cause')).toHaveText("quantità diversa dall'ordine");
  await search.press('ArrowDown');
  await expect(cards.first()).toBeFocused();
  await cards.first().press('ArrowDown');
  await expect(cards.nth(1)).toBeFocused();
  const received = filters.getByRole('link', { name: /Da confrontare/ });
  await expect(received).toContainText('52');
  await received.click();
  await expect(received).toHaveAttribute('aria-current', 'page');
  await page.getByRole('link', { name: 'Successivi' }).click();
  await expect(rows).toHaveCount(2);
  await cards.first().click();
  const back = page.getByRole('main').getByRole('link', { name: 'Documenti', exact: true });
  await expect(back).toHaveAttribute('href', '/documents?stato=received&tipo=invoice&q=molino&pagina=2');
  await back.click();
  await expect(rows).toHaveCount(2);
  await expect(search).toHaveValue('molino');
  await openPage(page, '/documents?q=rose&pagina=20');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Forno delle Rose');
  await expect(rows).toContainText('Da collegare');
});

test('Documenti · anteprima P7M, cambio file, importazione XML e blocco dei duplicati', async ({ page }) => {
  const { A: { owner, orgId } } = await createSupplierWorld();
  const supplier = randomUUID();
  db(`
    update organizations set vat_number='12345678903' where id='${orgId}';
    insert into suppliers (organization_id, name, email) select '${orgId}', 'Azienda ' || g, 'azienda' || g || '@example.test' from generate_series(1,1001) g;
    insert into suppliers (id, organization_id, name, vat_number, email)
      values ('${supplier}', '${orgId}', 'Zeta', '01234567890', 'zeta@example.test');
  `);
  const count = () => db(`select count(*) from commercial_documents where organization_id='${orgId}'`);
  await login(page, owner.email, owner.password);
  await openPage(page, '/documents/importa');
  const file = page.getByTestId('einvoice-file');
  const xml = resolve(process.cwd(), '../modules/fiscal/__tests__/fixtures/IT01234567890_FPR01.xml');
  const read = page.getByTestId('einvoice-read');
  const preview = page.getByTestId('einvoice-preview');
  await file.setInputFiles(xml + '.p7m');
  await read.click();
  await expect(preview).toContainText('FT-2026-0412');
  await expect(page.getByTestId('einvoice-supplier')).toHaveValue(supplier);
  await file.setInputFiles(xml);
  await expect(preview).toHaveCount(0);
  await read.click();
  await expect(preview).toBeVisible();
  expect(count()).toBe('0');
  await page.getByTestId('einvoice-import').click();
  await expect(page.getByTestId('einvoice-done-document')).toHaveAttribute('data-result', 'imported');
  await openPage(page, '/documents/importa');
  await file.setInputFiles(xml);
  await read.click();
  await expect(page.getByTestId('einvoice-twin')).toBeVisible();
  await expect(page.getByTestId('einvoice-import')).toHaveCount(0);
  expect(count()).toBe('1');
});

test('Documenti · ordine meno recente, conferma di sostituzione, allegato e numero già usato', async ({ page }) => {
  const { A: { owner, orgId } } = await createSupplierWorld();
  const supplier = randomUUID(), product = randomUUID(), twin = randomUUID();
  db(`
    insert into suppliers (id, organization_id, name, email) values ('${supplier}', '${orgId}', 'Forno', 'forno@example.test');
    insert into ingredient_products (id, organization_id, supplier_id, name, sku, unit, unit_price)
      values ('${product}', '${orgId}', '${supplier}', 'Farina integrale', 'FAR-22', 'kg', 2);
    with orders as (
      insert into purchase_orders (organization_id, supplier_id, created_by, order_date, sent_at, status)
      select '${orgId}', '${supplier}', '${owner.id}', current_date - g, now() - g * interval '1 day', 'confirmed'
        from generate_series(1,51) g returning id
    ) insert into order_line_items(purchase_order_id, ingredient_product_id, quantity_ordered, unit, unit_price_snapshot)
      select id, '${product}', 4, 'kg', 2 from orders;
    insert into commercial_documents (id, organization_id, supplier_id, document_type, document_number, document_date)
      values ('${twin}', '${orgId}', '${supplier}', 'invoice', 'FT-22', '2026-03-16');
    insert into document_line_items (document_id, description, quantity, unit, source)
      values ('${twin}', 'Farina integrale', 4, 'kg', 'operator');
  `);
  const oldest = db(`select id from purchase_orders where organization_id='${orgId}' order by order_date limit 1`);
  await login(page, owner.email, owner.password);
  await openPage(page, '/documents/new?order=' + oldest);
  const order = page.locator('#document-purchaseOrderId');
  const first = page.getByLabel('Descrizione riga 1', { exact: true });
  await expect(order).toHaveValue(oldest);
  await expect(first).toHaveValue('Farina integrale');
  await openPage(page, '/documents/new?ritorno=' + encodeURIComponent('/documents?stato=received&q=forno'));
  await expect(order.locator('option')).toHaveCount(51);
  await first.fill('Da conservare');
  await order.selectOption({ index: 1 });
  await expect(first).toHaveValue('Da conservare');
  await page.getByText('Usa le righe dell’ordine del', { exact: false }).click();
  await page.getByRole('button', { name: 'Sostituisci le righe' }).click();
  await expect(first).toHaveValue('Farina integrale');
  await page.locator('#document-documentType').selectOption('invoice');
  await page.locator('#document-documentDate').fill('2026-03-16');
  await page.locator('#document-documentNumber').fill('FT-22');
  await page.locator('#document-file').setInputFiles({ name: 'prova.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.6') });
  const register = page.getByRole('button', { name: 'Registra e verifica' });
  await register.click();
  await expect(page.getByTestId('document-twin-choice')).toBeVisible();
  await expect(page.getByText('prova.pdf', { exact: true })).toBeVisible();
  await expect(first).toHaveValue('Farina integrale');
  await page.getByRole('button', { name: 'Rimuovi allegato' }).click();
  await page.locator('#document-documentNumber').fill('FT-23');
  await expect(page.getByTestId('document-twin-choice')).toHaveCount(0);
  await register.click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('FT-23');
  await expect(page.getByRole('main').getByRole('link', { name: 'Documenti', exact: true }))
    .toHaveAttribute('href', '/documents?stato=received&q=forno');
});
