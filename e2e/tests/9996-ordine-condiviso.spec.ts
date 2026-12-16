import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { login } from '../helpers/flows';
import { openPage } from '../helpers/open-page';
import { db, homeFixturesAvailable } from '../helpers/home-fixtures';
import { createSupplierWorld, rest, userToken, worldAvailable } from '../helpers/supplier-world';

async function capturePanel(page: Page, filename: string) {
  // Mantieni la stessa larghezza del telefono e lascia fuori dall'immagine la barra di navigazione fissa.
  const panel = page.locator('#ricevimento');
  const viewport = page.viewportSize()!;
  const height = await panel.evaluate(el => el.clientHeight);
  await page.setViewportSize({ ...viewport, height: Math.max(viewport.height, height + 240) });
  await panel.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await panel.screenshot({ path: test.info().outputPath(filename) });
  await page.setViewportSize(viewport);
}

async function prepareOrder(page: Page, name: 'Farina del laboratorio' | 'Farina 00 Rilascio') {
  test.skip(!worldAvailable || !homeFixturesAvailable, 'Solo sullo stack E2E locale');
  test.setTimeout(240_000);
  const w = await createSupplierWorld();
  const supplierId = randomUUID();
  const productId = randomUUID();
  db(`insert into public.suppliers (id, organization_id, supplier_org_id, name, email) values
        ('${supplierId}', '${w.A.orgId}', '${w.S.orgId}', '${w.S.name}', '${supplierId}@example.test');
      insert into public.ingredient_products (id, organization_id, supplier_id, name, unit) values
        ('${productId}', '${w.A.orgId}', '${supplierId}', '${name}', 'kg');`);
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, w.A.owner.email, w.A.owner.password);
  await openPage(page, `/marketplace/orders/new?connection=${w.A.connectionId}`);
  await page.getByRole('textbox', { name: 'Quantità Farina 00 Rilascio' }).fill('10');
  await page.getByRole('button', { name: 'Invia ordine' }).click();
  await page.waitForURL(/\/marketplace\/orders\/[0-9a-f-]{36}/u);
  const orderId = page.url().match(/orders\/([0-9a-f-]{36})/u)![1];
  const facts = () => db(`select
      (select status from public.marketplace_orders where id = '${orderId}'),
      (select status from public.purchase_orders where marketplace_order_id = '${orderId}'),
      (select coalesce(trim_scale(sum(l.quantity_received)), 0) from public.order_line_items l
        join public.purchase_orders p on p.id = l.purchase_order_id where p.marketplace_order_id = '${orderId}'),
      (select count(*) from public.inventory_movements where organization_id = '${w.A.orgId}'),
      (select count(*) from public.ingredient_products where organization_id = '${w.A.orgId}'),
      (select coalesce(trim_scale(sum(current_quantity)), 0) from public.inventory_levels
        where organization_id = '${w.A.orgId}' and ingredient_product_id = '${productId}')`);

  return { w, supplierId, productId, orderId, facts };
}

test('Ordine condiviso · 7 kg su 10 prima della risposta del fornitore e 3 kg residui dopo la consegna', async ({ page }) => {
  // Il nome diverso richiede un abbinamento esplicito, senza creare un altro ingrediente.
  const { w, productId, orderId, facts } = await prepareOrder(page, 'Farina del laboratorio');
  const shared = page.locator(`a[href="/marketplace/orders/${orderId}#ricevimento"]`);
  // Anche senza ordini locali, l’ordine condiviso si trova fra le consegne.
  await openPage(page, '/orders');
  await page.getByRole('link', { name: 'Da ricevere', exact: true }).click();
  await expect(page).toHaveURL(/\/orders\?stato=da-ricevere$/u);
  await expect(page.getByTestId('warehouse-tab-ordini')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('link', { name: 'Tutti gli ordini', exact: true })).toHaveAttribute('href', '/orders');
  await expect(shared).toBeVisible();
  await expect(page.getByText('Nessun ricevimento aperto o ordine in attesa.')).toHaveCount(0);
  await page.getByRole('link', { name: 'Nuova consegna' }).click();
  await expect(page).toHaveURL(/\/receipts\/new$/u);
  await page.getByRole('link', { name: new RegExp(w.S.name, 'u') }).click();
  const panel = page.locator('#ricevimento');
  await expect(panel).toContainText('Residuo 10 kg');
  await panel.getByLabel('Ingrediente per Farina 00 Rilascio').selectOption(productId);
  await panel.getByRole('button', { name: 'Verifica abbinamenti e carichi' }).click();
  await expect(panel.getByRole('button', { name: 'Apri il ricevimento' })).toBeVisible();
  await expect(panel.locator('input[name^="product:"]')).toHaveValue(productId);
  await panel.getByRole('button', { name: 'Apri il ricevimento' }).click();
  await page.waitForURL(/\/receipts\/[0-9a-f-]{36}/u);
  expect(facts()).toMatch(/^submitted\|(confirmed|sent)\|0\|0\|1\|0$/u);
  const receipt = new URL(page.url()).pathname;
  await openPage(page, '/inventory?vista=ricevi');
  await expect(page).toHaveURL(/\/orders\?stato=da-ricevere$/u);
  await expect(shared).toHaveCount(0);
  await page.locator(`a[href="${receipt}"]`).click();
  const field = page.locator('section[aria-label="Righe del ricevimento"] li').first().getByLabel(/^Ricevuto/u);
  await field.fill('7');
  await field.blur();
  await expect(page.locator('#conferma')).toContainText('carico parziale');
  const confirm = page.getByRole('button', { name: 'Conferma e aggiorna magazzino' });
  await confirm.click();
  await expect.poll(facts, { timeout: 30_000 }).toBe('submitted|partial|7|1|1|7');

  // Il fornitore recupera gli aggiornamenti in ritardo. Nessun movimento automatico.
  const token = await userToken(w.S.owner);
  for (const status of ['accepted', 'in_preparation', 'shipped', 'delivered']) {
    const response = await rest(token, `marketplace_orders?id=eq.${orderId}`, {
      method: 'PATCH', body: JSON.stringify({ status }),
    });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
  }
  expect(facts()).toBe('delivered|partial|7|1|1|7');
  await openPage(page, '/orders?stato=da-ricevere');
  await expect(page.locator(`a[href="${receipt}"]`)).toHaveText('Riprendi');
  await expect(shared).toHaveCount(0);
  await expect(page.getByText('Ordini con merce ancora da ricevere')).toHaveCount(0);
  await openPage(page, `/marketplace/orders/${orderId}`);
  await expect(panel).toContainText('Ricevuto 7 kg');
  await expect(panel).toContainText('Residuo 3 kg');
  await capturePanel(page, 'ordine-condiviso-residuo.png');
  await panel.getByRole('button', { name: 'Ricevi residuo' }).click();
  await page.waitForURL(/\/receipts\/[0-9a-f-]{36}/u);
  await page.getByRole('button', { name: 'Segna tutto arrivato' }).click();
  await expect(page.locator('#conferma')).toContainText('tutto come atteso');
  await confirm.click();
  await expect.poll(facts, { timeout: 30_000 }).toBe('delivered|received|10|2|1|10');
  await openPage(page, '/orders?stato=da-ricevere');
  await expect(page.getByText('Nessun ricevimento aperto o ordine in attesa.')).toBeVisible();
  await page.getByRole('link', { name: 'Storico consegne' }).click();
  await expect(page.getByRole('heading', { name: 'Storico consegne', level: 1 })).toBeVisible();
  await expect(page.getByTestId('warehouse-tabs')).toHaveCount(0);
  await expect(page.locator(`a[href="${receipt}"]`)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Torna agli ordini' })).toHaveAttribute('href', '/orders');
  await openPage(page, `/marketplace/orders/${orderId}`);
  await expect(panel).toContainText('Residuo 0 kg');
  await expect(panel.getByRole('button')).toHaveCount(0);
});

test('Ordine condiviso · collegare un carico libero già confermato lascia un solo movimento', async ({ page }) => {
  const { w, supplierId, productId, orderId, facts } = await prepareOrder(page, 'Farina 00 Rilascio');
  const receiptId = randomUUID();
  db(`insert into public.purchase_receipts (id, organization_id, mode, supplier_id, status, created_by, ddt_number, ddt_date)
        values ('${receiptId}', '${w.A.orgId}', 'bakery', '${supplierId}', 'draft', '${w.A.owner.id}', '9996', current_date);
      insert into public.purchase_receipt_lines (receipt_id, product_id, raw_product_name, qty_received, unit, line_status)
        values ('${receiptId}', '${productId}', 'Farina 00 Rilascio', 7, 'kg', 'matched');`);
  const result = await rest(await userToken(w.A.owner), 'rpc/complete_purchase_receipt', {
    method: 'POST', body: JSON.stringify({ p_receipt_id: receiptId }),
  });
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  expect(facts()).toBe('submitted||0|1|1|7');
  await openPage(page, `/marketplace/orders/${orderId}`);
  const panel = page.locator('#ricevimento');
  await expect(panel).toContainText('DDT 9996');
  await expect(panel.getByRole('button', { name: 'Apri il ricevimento' })).toBeDisabled();
  await expect(panel.getByLabel('È un altro acquisto')).not.toBeChecked();
  await panel.getByLabel('Collega carico esistente').check();
  await capturePanel(page, 'ordine-condiviso-carico-libero.png');
  await panel.getByRole('button', { name: 'Conferma collegamento' }).click();
  await expect(panel).toContainText('Residuo 3 kg', { timeout: 30_000 });
  await expect(panel.getByRole('button', { name: 'Ricevi residuo' })).toBeVisible();
  expect(facts()).toBe('submitted|partial|7|1|1|7');
  expect(db(`select count(*) from public.purchase_receipts r join public.purchase_orders p on p.id=r.purchase_order_id
    where p.marketplace_order_id='${orderId}' and r.id='${receiptId}'`)).toBe('1');
  expect(db(`select count(*) from public.purchase_receipts where organization_id='${w.A.orgId}'`)).toBe('1');
});
