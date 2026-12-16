// =============================================================================
// DDT · il riepilogo sopra «Conferma e aggiorna magazzino» legge il residuo EFFETTIVO dell'ordine, anche dopo
// un ricevimento parziale (review.overResidualLines). Ordine di 20 kg in una pasticceria sintetica propria
// (il secondo titolare spostato lì per la durata della spec, come la 993); solo dati @example.test.
//   1) 12 kg confermati: parziale vero (un movimento, 12 sull'ordine);
//   2) seconda consegna di 10 kg con 8 ancora attesi: prima del tap si legge
//      «Ricevuti 10 kg, 2 kg oltre il residuo dell'ordine» e non «tutto come atteso»; il tap è rifiutato
//      (P0046) e movimenti, ordine, riga e giacenza restano quelli del parziale;
//   3) 8 kg su 8: nessuna frase oltre il residuo, «tutto come atteso», la conferma chiude l'ordine.
// =============================================================================
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { S3_PROFILES } from '../helpers/accounts';
import { login } from '../helpers/flows';
import { db, homeFixturesAvailable } from '../helpers/home-fixtures';

test.describe.configure({ mode: 'serial' });

const who = S3_PROFILES.titolare2;
const HOME_ORG = 'Pasticceria Due E2E';
const orgId = randomUUID();
const supplierId = randomUUID();
const farina = randomUUID();
const orderId = randomUUID();
let ownerId = '';
let homeOrgId = '';

const TODAY = `((now() at time zone 'Europe/Rome')::date)`;
/** Ciò che una conferma rifiutata non deve toccare. */
const facts = () => {
  const [movements, orderReceived, posted, stock, orderStatus] = db(`select
      (select count(*) from public.inventory_movements where organization_id = '${orgId}'),
      (select trim_scale(quantity_received) from public.order_line_items where purchase_order_id = '${orderId}'),
      (select coalesce(trim_scale(sum(l.qty_posted)), 0) from public.purchase_receipt_lines l join public.purchase_receipts r on r.id = l.receipt_id where r.purchase_order_id = '${orderId}'),
      (select coalesce(trim_scale(current_quantity), 0) from public.inventory_levels where organization_id = '${orgId}' and ingredient_product_id = '${farina}'),
      (select status from public.purchase_orders where id = '${orderId}')`).split('|');
  return { movements: Number(movements), orderReceived: Number(orderReceived), posted: Number(posted), stock: Number(stock), orderStatus };
};

test.beforeAll(() => {
  test.skip(!who, 'secondo titolare non nel seed (E2E_OWNER2_*)');
  test.skip(!homeFixturesAvailable, 'preparazione sintetica solo sullo stack E2E locale');
  ownerId = db(`select id from auth.users where lower(email) = lower('${who!.email}')`);
  homeOrgId = db(`select id from public.organizations where name = '${HOME_ORG}'`);
  expect(ownerId).toMatch(/^[0-9a-f-]{36}$/);
  expect(homeOrgId).toMatch(/^[0-9a-f-]{36}$/);
  db(`insert into public.organizations (id, name, slug, city, account_type) values ('${orgId}', 'Pasticceria Residuo E2E', 'e2e-residuo-${orgId.slice(0, 8)}', 'Torino', 'customer');
      update public.org_members set organization_id = '${orgId}', role = 'owner' where user_id = '${ownerId}';
      insert into public.suppliers (id, organization_id, name, email) values ('${supplierId}', '${orgId}', 'Molino Residuo E2E', 'molino.residuo@example.test');
      insert into public.ingredient_products (id, organization_id, supplier_id, name, unit) values ('${farina}', '${orgId}', '${supplierId}', 'Farina Residuo', 'kg');
      insert into public.purchase_orders (id, organization_id, supplier_id, status, order_date, expected_date, notes, sent_at, dispatch_outcome, created_by)
        values ('${orderId}', '${orgId}', '${supplierId}', 'sent', ${TODAY} - 1, ${TODAY}, 'fixture residuo', now() - interval '1 day', 'delivered', '${ownerId}');
      insert into public.order_line_items (purchase_order_id, ingredient_product_id, quantity_ordered, quantity_received, unit)
        values ('${orderId}', '${farina}', 20, 0, 'kg');`);
});

test.afterAll(() => {
  if (ownerId && homeOrgId) db(`update public.org_members set organization_id = '${homeOrgId}', role = 'owner' where user_id = '${ownerId}'`);
});

async function writeReceived(page: Page, quantity: string): Promise<void> {
  const field = page.getByRole('region', { name: 'Righe del ricevimento' }).getByLabel(/^(Ricevuto|Arrivati ora)/u);
  await field.fill(quantity);
  await field.blur();
}

test('R1 · 10 kg con 8 ancora attesi dopo un parziale: la frase prima del tap, il rifiuto non cambia nulla, poi 8 su 8', async ({ page }) => {
  test.setTimeout(180_000);
  await login(page, who!.email, who!.password);
  await page.goto(`/orders/${orderId}`);
  await page.getByRole('button', { name: /Ricevi merce/u }).first().click();
  await page.waitForURL(/\/receipts\/[0-9a-f-]{36}/u, { timeout: 45_000 });
  const box = page.getByRole('main').locator('#conferma').filter({ visible: true });
  const confirm = page.getByRole('button', { name: 'Conferma e aggiorna magazzino' });

  // 1) Parziale vero: 12 di 20.
  await writeReceived(page, '12');
  await expect(box).toContainText('Alla conferma entrano 1 riga · carico parziale', { timeout: 30_000 });
  await confirm.click();
  await expect(page.getByRole('main').locator('[data-testid="passage-receipt"][data-kind="receipt"]').filter({ visible: true })).toContainText('carico parziale', { timeout: 45_000 });
  await expect.poll(() => facts().orderReceived, { timeout: 15_000 }).toBe(12);
  const afterPartial = facts();
  expect(afterPartial).toMatchObject({ orderReceived: 12, posted: 12, stock: 12 });

  // 2) Seconda consegna: 10 kg, 8 ancora attesi. Il campo chiede solo la nuova consegna. A magazzino ci sono già 12 kg.
  await page.reload();
  await writeReceived(page, '10');
  const over = box.getByTestId('receipt-over-residual');
  await expect(over).toContainText('Ricevuti 10 kg, 2 kg oltre il residuo dell\'ordine', { timeout: 30_000 });
  await expect(over).toContainText('Farina Residuo');
  await expect(box).toContainText('Così la conferma viene rifiutata e non entra nulla: una riga va oltre il residuo dell\'ordine.');
  await expect(box).not.toContainText('tutto come atteso');
  await confirm.click();
  await expect(page.getByRole('alert').filter({ hasText: /oltre il residuo dell'ordine/u })).toBeVisible({ timeout: 30_000 });
  expect(facts()).toEqual(afterPartial);

  // 3) 8 kg su 8: nessuna frase oltre il residuo, la conferma chiude l'ordine.
  await writeReceived(page, '8');
  await expect(box).toContainText('Alla conferma entrano 1 riga · tutto come atteso', { timeout: 30_000 });
  await expect(over).toHaveCount(0);
  await confirm.click();
  await expect.poll(() => facts().orderReceived, { timeout: 45_000 }).toBe(20);
  expect(facts()).toMatchObject({ movements: afterPartial.movements + 1, posted: 20, stock: 20, orderStatus: 'received' });
});
