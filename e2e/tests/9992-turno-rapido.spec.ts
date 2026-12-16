// Solo stack sintetico locale. Il fornitore usa un indirizzo .test.
// La preparazione iniziale non fa parte dei nove gesti di un turno ricorrente.
import { randomUUID } from 'node:crypto';
import { expect, test, type Locator } from '@playwright/test';
import { S3_PROFILES } from '../helpers/accounts';
import { login } from '../helpers/flows';
import { openPage } from '../helpers/open-page';
import { db, homeFixturesAvailable } from '../helpers/home-fixtures';

const owner = S3_PROFILES.titolare2;
test.describe.configure({ mode: 'serial' });

for (const width of [390, 1440]) {
  test(`Riordino, ricezione, produzione e vendita in nove clic a ${width} px`, async ({ browser, baseURL }) => {
    test.skip(!owner || !homeFixturesAvailable || !baseURL ||
      !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname), 'Solo collaudo locale');
    const org = randomUUID();
    const supplier = randomUUID();
    const flour = randomUUID();
    const bread = randomUUID();
    const [user, original] = db(`select m.user_id, m.organization_id from public.org_members m
      join auth.users u on u.id=m.user_id where lower(u.email)=lower('${owner!.email}') and m.role='owner'`).split('|');
    expect(user).toMatch(/^[a-f0-9-]{36}$/);
    expect(original).toMatch(/^[a-f0-9-]{36}$/);
    const ctx = await browser.newContext({ baseURL, viewport: { width, height: 844 },
      hasTouch: width < 500, isMobile: width < 500, locale: 'it-IT', timezoneId: 'Europe/Rome' });
    try {
      db(`begin;
        insert into public.organizations(id,name,slug,city,account_type)
          values ('${org}','Turno E2E','turno-${org}','Torino','customer');
        update public.org_members set organization_id='${org}' where user_id='${user}' and organization_id='${original}';
        insert into public.suppliers(id,organization_id,name,email)
          values ('${supplier}','${org}','Molino Turno','molino@example.test');
        insert into public.ingredient_products(id,organization_id,supplier_id,name,unit)
          values ('${flour}','${org}','${supplier}','Farina Turno','kg');
        insert into public.recipes(id,organization_id,name,base_portions,yield_quantity,sell_price_per_portion)
          values ('${bread}','${org}','Panino Turno',60,60,1.5);
        insert into public.recipe_ingredients(recipe_id,ingredient_product_id,quantity,unit)
          values ('${bread}','${flour}',1,'kg');
        commit;`);
      const page = await ctx.newPage();
      await login(page, owner!.email, owner!.password);
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      await openPage(page, '/production');
      await page.getByText('Scegli le ricette preferite').click();
      await page.getByLabel('Panino Turno', { exact: true }).check();
      await button('Salva preferite').click();
      await expect(page.getByTestId('favorite-recipe')).toBeVisible();

      await openPage(page, '/orders/new');
      await page.locator('#order-new-supplierId').selectOption(supplier);
      await page.getByLabel('Ingrediente riga 1').selectOption(flour);
      await page.getByLabel('Quantità riga 1').fill('10');
      await button('Rivedi ordine').click();
      await button('Crea bozza').click();
      await button('Invia ordine').click();
      await expect(button('Ricevi merce')).toBeVisible();
      const arrivals = page.getByRole('region', { name: 'Ordini ai fornitori' });
      await openPage(page, '/dashboard');
      await arrivals.getByRole('button', { name: 'Ricevuto' }).click();
      await button('Conferma ricezione').click();
      await expect(arrivals.getByRole('link', { name: 'Vai in produzione' })).toBeVisible();

      let steps = 0;
      const tap = async (target: Locator) => {
        if (width < 500) await target.tap();
        else await target.click();
        steps++;
      };
      await tap(arrivals.getByRole('link', { name: /Ripeti ultimo ordine.*Molino Turno/ }));
      await tap(button('Crea bozza'));
      await tap(button('Invia ordine'));
      await expect(button('Ricevi merce')).toBeVisible();
      await openPage(page, '/dashboard');
      await tap(arrivals.getByRole('button', { name: 'Ricevuto' }));
      await tap(button('Conferma ricezione'));
      await tap(arrivals.getByRole('link', { name: 'Vai in produzione' }));
      await tap(button('Conferma produzione · 60 pz'));
      await tap(page.getByRole('link', { name: 'Prepara vendita di 1 pezzo' }));
      await expect(page.getByTestId('sale-amount')).toContainText('1,50');
      await tap(page.getByTestId('quick-sale-submit'));
      await expect(page.getByTestId('quick-sale-outcome')).toBeVisible();
      expect(steps).toBe(9);
      expect(Number(db(`select current_quantity from public.inventory_levels where ingredient_product_id='${flour}'`))).toBe(19);

      steps = 0;
      await tap(button('Tastierino'));
      await tap(button('5'));
      await tap(button('0'));
      await expect(page.getByTestId('sale-amount')).toContainText('75,00');
      await tap(page.getByTestId('quick-sale-submit'));
      await expect(page.getByTestId('quick-sale-outcome')).toBeVisible();
      expect(steps).toBe(4);
      expect(Number(db(`select current_quantity from public.finished_goods_levels where recipe_id='${bread}'`))).toBe(9);
      expect(Number(db(`select sum(total_amount) from public.sales where organization_id='${org}'`))).toBe(76.5);

      await openPage(page, '/sales/new');
      await page.locator('form select').last().selectOption(bread);
      await page.getByLabel('Quantità', { exact: true }).fill('2');
      await page.getByLabel('Prezzo unitario').fill('1.75');
      await button('Registra vendita').click();
      await expect(page.getByTestId('sale-detail-total')).toContainText('3,50');
      expect(Number(db(`select sum(total_amount) from public.sales where organization_id='${org}'`))).toBe(80);
    } finally {
      db(`update public.org_members set organization_id='${original}' where user_id='${user}' and organization_id='${org}'`);
      await ctx.close();
    }
  });
}
