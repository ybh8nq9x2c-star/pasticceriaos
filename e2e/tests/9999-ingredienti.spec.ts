// Solo stack locale. La farina ha un prezzo, ma nessun movimento o ricetta che ne blocchi l’unità.
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { S3_PROFILES } from '../helpers/accounts';
import { login } from '../helpers/flows';
import { db, homeFixturesAvailable } from '../helpers/home-fixtures';

const owner = S3_PROFILES.titolare2;

test('Ingredienti da telefono, selezione visibile, riattivazione e prezzo per grammo', async ({ browser, baseURL }) => {
  test.skip(!owner || !homeFixturesAvailable || !baseURL ||
    !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname), 'Solo collaudo locale');

  const org = randomUUID();
  const supplier = randomUUID();
  const secondSupplier = randomUUID();
  const butter = randomUUID();
  const flour = randomUUID();
  const cream = randomUUID();
  const [user, original] = db(`select m.user_id, m.organization_id from public.org_members m
    join auth.users u on u.id=m.user_id where lower(u.email)=lower('${owner!.email.replaceAll("'", "''")}') and m.role='owner'`).split('|');
  expect(user).toMatch(/^[a-f0-9-]{36}$/);
  expect(original).toMatch(/^[a-f0-9-]{36}$/);
  const ctx = await browser.newContext({
    baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
    locale: 'it-IT', timezoneId: 'Europe/Rome',
  });

  try {
    db(`begin;
      insert into public.organizations(id,name,slug,city,account_type)
        values ('${org}','Laboratorio E2E','ingredienti-${org}','Torino','customer');
      update public.org_members set organization_id='${org}' where user_id='${user}' and organization_id='${original}';
      insert into public.suppliers(id,organization_id,name,email)
        values ('${supplier}','${org}','Forniture laboratorio','ordini.forniture.laboratorio@example.test'),
               ('${secondSupplier}','${org}','Altro fornitore','altro@example.test');
      insert into public.ingredient_products(id,organization_id,name,sku,unit,supplier_id)
        values ('${butter}','${org}','Burro prova','BUR-01','kg','${supplier}'),
               ('${flour}','${org}','Farina prova','FAR-00','kg',null);
      select public.record_ingredient_price_event('${org}','${flour}',2,'kg','manual',null,'${user}','Prezzo di prova');
      insert into public.recipes(id,organization_id,name,base_portions,yield_quantity)
        values ('${cream}','${org}','Crema prova',1,1);
      insert into public.recipe_ingredients(recipe_id,ingredient_product_id,quantity,unit)
        values ('${cream}','${butter}',1,'kg');
      set local role authenticated;
      set local request.jwt.claims = '{"sub":"${user}","role":"authenticated"}';
      select public.configure_preparation('${cream}','kg',1,2);
      commit;`);

    const page = await ctx.newPage();
    const butterVersion = () => db(`select updated_at from public.ingredient_products where id='${butter}'`);
    const history = () => db(`select id from public.ingredient_price_events where ingredient_product_id='${flour}' order by seq`);
    const originalButter = butterVersion();
    const originalPrice = history();
    expect(originalPrice).toMatch(/^[a-f0-9-]{36}$/);
    const checkWidth = async () => {
      expect(await page.evaluate(() => [document.documentElement, document.querySelector('main')!]
        .every(el => el.scrollWidth <= el.clientWidth + 1))).toBe(true);
    };

    await login(page, owner!.email, owner!.password);
    await page.goto('/ingredients');
    await expect(page.getByText('Base · Crema prova', { exact: true }).filter({ visible: true })).toBeVisible();
    await expect(page.getByRole('checkbox', { name: /Crema prova/ })).toHaveCount(0);
    await checkWidth();
    await page.screenshot({ path: test.info().outputPath('elenco.png') });
    const search = page.getByRole('searchbox', { name: 'Cerca per nome o codice' });
    await search.fill('far-00');
    await expect(page.getByRole('link', { name: 'Farina prova' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Burro prova' })).toHaveCount(0);
    await search.clear();
    await page.getByLabel('Filtra per fornitore').selectOption(supplier);
    await page.getByRole('button', { name: /^Senza prezzo/ }).tap();
    await expect(page.getByRole('link', { name: 'Burro prova' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Farina prova' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Azzera filtri' }).tap();
    await page.getByRole('checkbox', { name: 'Seleziona Burro prova' }).check();
    const picker = page.getByLabel('Fornitore da assegnare');
    await picker.selectOption(secondSupplier);
    await page.getByRole('button', { name: /^Sposta\b/ }).tap();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Burro prova (ora da Forniture laboratorio)');
    await expect(dialog).toContainText('Altro fornitore');
    await dialog.getByRole('button', { name: 'Annulla' }).tap();
    await page.getByRole('button', { name: /^Senza fornitore/ }).tap();
    await expect(page.getByRole('checkbox', { name: 'Seleziona Burro prova' })).toHaveCount(0);
    await expect(page.getByText('Base · Crema prova', { exact: true })).toHaveCount(0);
    await expect(picker).not.toBeVisible();
    await page.getByRole('checkbox', { name: 'Seleziona tutti i visibili' }).check();
    await expect(page.getByRole('checkbox', { name: 'Seleziona Farina prova' })).toBeChecked();
    await picker.selectOption(supplier);
    const assign = page.getByRole('button', { name: /^Assegna\b/ });
    await expect(assign).toBeEnabled();
    await checkWidth();
    await expect(assign).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: test.info().outputPath('assegnazione.png') });
    await assign.tap();
    await expect.poll(() => db(`select supplier_id from public.ingredient_products where id='${flour}'`)).toBe(supplier);
    await expect(page.getByRole('link', { name: 'Farina prova' })).toHaveCount(0);
    // Anche se il fornitore è lo stesso, un UPDATE sul burro ne cambierebbe la versione.
    expect(butterVersion()).toBe(originalButter);
    expect(db(`select i.supplier_id is null from public.ingredient_products i
      join public.preparations p on p.product_id=i.id where p.recipe_id='${cream}'`)).toBe('t');

    await page.getByRole('button', { name: 'Azzera filtri' }).tap();
    await page.getByRole('link', { name: 'Farina prova' }).tap();
    await page.waitForURL(url => url.pathname === `/ingredients/${flour}`);
    await checkWidth();
    await page.getByRole('button', { name: 'Disattiva', exact: true }).tap();
    await page.getByRole('button', { name: 'Conferma disattivazione' }).tap();
    await page.waitForURL(url => url.pathname === '/ingredients');
    await page.goto('/ingredients/new');
    await page.locator('#ingredient-new-name').fill('Farina prova');
    await expect(page.getByRole('button', { name: 'Riattiva Farina prova' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Salva ingrediente' })).toBeDisabled();
    await page.goto('/ingredients');
    await page.getByRole('button', { name: /^Disattivati/ }).tap();
    await page.getByRole('button', { name: 'Riattiva Farina prova' }).tap();
    await page.getByRole('dialog').getByRole('button', { name: 'Conferma riattivazione' }).tap();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Disattivati (0)' })).toBeVisible();
    await expect.poll(() => db(`select is_active, supplier_id, sku from public.ingredient_products
      where id='${flour}'`)).toBe(`t|${supplier}|FAR-00`);

    await page.getByRole('button', { name: /^Attivi/ }).tap();
    await page.getByRole('link', { name: 'Farina prova' }).tap();
    await page.getByRole('combobox', { name: /^Unità/ }).selectOption('g');
    const price = page.getByRole('textbox', { name: /^Prezzo \(/ });
    await expect(price).toHaveValue(/^0[,.]0020*$/);
    await page.getByRole('button', { name: 'Salva modifiche' }).tap();
    await page.waitForURL(url => url.pathname === '/ingredients');
    expect(db(`select unit, unit_price=0.002, is_active from public.ingredient_products where id='${flour}'`)).toBe('g|t|t');
    expect(history()).toBe(originalPrice);

    // Un prezzo aggiornato mentre il modulo era aperto deve fermare il salvataggio.
    await page.goto(`/ingredients/${flour}`);
    const notes = page.getByRole('textbox', { name: /^Note/ });
    await notes.fill('Nota da conservare');
    await expect(notes).toHaveValue('Nota da conservare');
    db(`select public.record_ingredient_price_event('${org}','${flour}',0.003,'g','manual',null,'${user}','Nuovo prezzo')`);
    await page.getByRole('button', { name: 'Salva modifiche' }).tap();
    await expect(page.getByRole('button', { name: 'Ricarica scheda' })).toBeVisible();
    await expect(notes).toHaveValue('Nota da conservare');
    expect(db(`select unit_price=0.003, notes is null from public.ingredient_products where id='${flour}'`)).toBe('t|t');
    expect(history().split('\n')).toHaveLength(2);
    await page.getByRole('button', { name: 'Ricarica scheda' }).tap();
    await expect(price).toHaveValue(/^0[,.]0030*$/);
    await notes.fill('Nota da conservare');
    await page.getByRole('button', { name: 'Salva modifiche' }).tap();
    await page.waitForURL(url => url.pathname === '/ingredients');
    expect(db(`select unit_price=0.003, notes from public.ingredient_products where id='${flour}'`)).toBe('t|Nota da conservare');
    expect(history().split('\n')).toHaveLength(2);

    await page.setViewportSize({ width: 1366, height: 900 });
    await expect(page.getByRole('columnheader', { name: 'Prezzo per unità' })).toBeVisible();
    await checkWidth();
    await page.screenshot({ path: test.info().outputPath('desktop.png') });

    await page.getByRole('link', { name: 'Nuovo ingrediente' }).click();
    const newPrice = page.locator('#ingredient-new-unitPrice');
    await page.locator('#ingredient-new-name').fill('Miele prova');
    await page.locator('#ingredient-new-unit').selectOption('kg');
    await newPrice.fill('4,20 euro');
    await page.getByRole('button', { name: 'Salva ingrediente' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Scrivi il prezzo' })).toBeVisible();
    await expect(newPrice).toHaveValue('4,20 euro');
    const honey = () => db(`select unit, unit_price=4.2 from public.ingredient_products where organization_id='${org}' and name='Miele prova'`);
    expect(honey()).toBe('');
    await newPrice.fill('4,20');
    await page.getByRole('button', { name: 'Salva ingrediente' }).click();
    await page.waitForURL(url => url.pathname === '/ingredients');
    expect(honey()).toBe('kg|t');
  } finally {
    await ctx.close();
    db(`update public.org_members set organization_id='${original}' where user_id='${user}' and organization_id='${org}'`);
  }
});
