// Prova su telefono e database locale. Il latte che scade prima è arrivato per ultimo.
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { S3_PROFILES } from '../helpers/accounts';
import { login } from '../helpers/flows';
import { openPage } from '../helpers/open-page';
import { db, homeFixturesAvailable } from '../helpers/home-fixtures';

const owner = S3_PROFILES.titolare2;
const today = "(now() at time zone 'Europe/Rome')::date";

test('Con 10 kg di crema e 100 cornetti restano 7 kg di crema. Il latte si scarica una volta', async ({ browser, baseURL }) => {
  test.skip(!owner || !homeFixturesAvailable || !baseURL ||
    !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname), 'Solo collaudo locale');

  const org = randomUUID();
  const supplier = randomUUID();
  const milk = randomUUID();
  const cream = randomUUID();
  const roll = randomUUID();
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
        values ('${org}','Laboratorio E2E','basi-${org}','Torino','customer');
      update public.org_members set organization_id='${org}' where user_id='${user}' and organization_id='${original}';
      insert into public.suppliers(id,organization_id,name,email)
        values ('${supplier}','${org}','Caseificio prova','latte@example.test');
      insert into public.ingredient_products(id,organization_id,name,unit,supplier_id)
        values ('${milk}','${org}','Latte prova','l','${supplier}');
      select public.record_ingredient_price_event('${org}','${milk}',2,'l','manual',null,'${user}','Latte di prova');
      insert into public.inventory_movements(organization_id,ingredient_product_id,movement_type,quantity_delta,unit,performed_by)
        values ('${org}','${milk}','initial_stock',50,'l','${user}');
      insert into public.ingredient_batches(organization_id,ingredient_product_id,lot_number,expiry_date,received_at,quantity_received,quantity_remaining,unit)
        values ('${org}','${milk}','LATTE-A',${today}+7,now()-interval '1 day',42,42,'l'),
               ('${org}','${milk}','LATTE-B',${today}+3,now(),8,8,'l');
      insert into public.recipes(id,organization_id,name,base_portions,yield_quantity)
        values ('${cream}','${org}','Crema prova',10,10), ('${roll}','${org}','Cornetto prova',100,100);
      insert into public.recipe_ingredients(recipe_id,ingredient_product_id,quantity,unit)
        values ('${cream}','${milk}',8,'l'), ('${roll}','${milk}',1,'l');
      commit;`);

    const page = await ctx.newPage();
    await login(page, owner!.email, owner!.password);
    await openPage(page, `/recipes/${cream}`);
    const config = page.getByTestId('configure-preparation');
    await config.locator('summary').tap();
    await config.getByLabel('Resa per dose').fill('10');
    await config.getByLabel('Unità di magazzino').selectOption('kg');
    await config.getByLabel('Giorni alla scadenza').fill('2');
    await config.getByRole('button', { name: 'Salva semilavorato' }).tap();
    await expect(config.getByRole('status')).toContainText('Semilavorato salvato');

    await openPage(page, `/recipes/${roll}/edit`);
    const unit = page.locator('select').filter({ has: page.locator('option[value="kg"]') });
    await expect(unit).toHaveValue('l');
    await page.locator('select').filter({ hasText: 'Base · Crema prova' }).selectOption({ label: 'Base · Crema prova' });
    await expect(unit).toHaveValue('kg');
    await page.getByPlaceholder('Qtà').fill('3');
    await page.getByRole('button', { name: 'Salva modifiche' }).tap();
    await page.waitForURL(url => url.pathname === `/recipes/${roll}`);

    const plan = randomUUID();
    const future = randomUUID();
    db(`begin;
      insert into public.production_plans(id,organization_id,plan_date,status,created_by)
        values ('${plan}','${org}',${today},'in_progress','${user}'),
               ('${future}','${org}',${today}+4,'draft','${user}');
      insert into public.production_plan_items(production_plan_id,recipe_id,batch_count,sort_order)
        values ('${plan}','${roll}',1,0), ('${future}','${roll}',21,0);
      commit;`);
    // Tra quattro giorni servono 63 kg di crema, quindi sette dosi. Dei 50 l di latte solo 42 saranno validi.
    await openPage(page, `/production/${future}`);
    const later = page.getByTestId('plan-preparations');
    await expect(later).toContainText('Prepara 7 dosi dal');
    await expect(later).toContainText('Latte prova · 56 l · mancano 14 l');
    await expect(later.getByRole('link')).toHaveCount(0);
    await openPage(page, `/orders/new?plan=${future}`);
    await expect(page.getByLabel('Ingrediente riga 1')).toHaveValue(milk);
    await expect(page.getByLabel('Quantità riga 1')).toHaveValue('14');
    await expect(page.getByLabel('Ingrediente riga 1').locator('option', { hasText: 'Base · Crema prova' })).toHaveCount(0);
    await openPage(page, `/production/${plan}`);
    const suggestion = page.getByTestId('plan-preparations');
    await expect(page.getByRole('link', { name: 'Verifica i semilavorati mancanti' })).toBeVisible();
    await expect(suggestion).toContainText('Crema prova');
    await expect(suggestion).toContainText('mancano 3 kg');
    await expect(suggestion).toContainText('Latte prova · 8 l');
    await suggestion.getByRole('link', { name: 'Prepara 1 dose', exact: true }).tap();
    const prep = page.getByTestId('make-preparation');
    await expect(prep.getByLabel('Dosi preparate')).toHaveValue('1');
    await prep.getByRole('button', { name: 'Carica 10 kg in magazzino' }).tap();
    await expect(prep.getByRole('status')).toContainText('Carico registrato');
    await expect(prep.getByRole('status')).toContainText('1,60/kg');
    const stock = (id: string) => Number(db(`select current_quantity from public.inventory_levels
      where organization_id='${org}' and ingredient_product_id='${id}'`));
    const base = db(`select product_id from public.preparations where organization_id='${org}' and recipe_id='${cream}'`);
    expect(base).toMatch(/^[a-f0-9-]{36}$/);
    expect(stock(milk)).toBe(42);
    expect(stock(base)).toBe(10);
    expect(db(`select b.lot_number, trim_scale(c.quantity_used), trim_scale(b.quantity_remaining)
      from public.production_batch_ingredients c join public.ingredient_batches b on b.id=c.ingredient_batch_id
      join public.preparation_runs r on r.id=c.preparation_run_id
      where c.organization_id='${org}' and r.recipe_id='${cream}'`)).toBe('LATTE-B|8|0');

    await page.getByRole('link', { name: 'Torna al piano di produzione' }).tap();
    await expect(page.getByTestId('plan-block-ricette')).toContainText('Cornetto prova');
    await expect(page.getByText('Non posso verificare i semilavorati.', { exact: false })).toHaveCount(0);
    await expect(suggestion).toHaveCount(0);

    await openPage(page, `/production?registra=1&recipe=${roll}`);
    await page.getByTestId('produced-submit').tap();
    await expect(page.getByTestId('produced-outcome')).toContainText('100 pz a banco');
    await expect(page.getByTestId('produced-outcome')).toContainText('4,80');
    expect(stock(milk)).toBe(42);
    expect(stock(base)).toBe(7);
    expect(db(`select count(*) from public.inventory_movements where organization_id='${org}'
      and ingredient_product_id='${milk}' and movement_type='production_usage'`)).toBe('1');
    expect(db(`select recipe_id, trim_scale(current_quantity) from public.finished_goods_levels
      where organization_id='${org}' and current_quantity<>0`)).toBe(`${roll}|100`);
    expect(db(`select trim_scale(c.quantity_used), trim_scale(b.quantity_remaining),
        b.expiry_date=(r.created_at at time zone 'Europe/Rome')::date+2
      from public.preparation_runs r join public.ingredient_batches b on b.id=r.batch_id
      join public.production_batch_ingredients c on c.ingredient_batch_id=b.id
      where r.organization_id='${org}' and r.recipe_id='${cream}' and c.production_plan_id ='${plan}'`)).toBe('3|7|t');
    await openPage(page, '/production');
    await expect(page.locator('#semilavorati')).toContainText('7 kg disponibili');
    await page.getByText('Ingredienti e lotti usati per questa preparazione').tap();
    await expect(page.locator('#semilavorati')).toContainText('LATTE-B');
    await openPage(page, `/ingredients/${base}`);
    await expect(page.getByRole('heading', { name: 'Semilavorato del laboratorio' })).toBeVisible();
    await expect(page.getByText('7 kg disponibili', { exact: false })).toBeVisible();
    await openPage(page, `/recipes/${roll}`);
    await expect(page.getByTestId('recipe-batch-total')).toContainText('4,80');
    await openPage(page, '/sales/new');
    await page.locator('form select').last().selectOption(roll);
    await page.getByLabel('Quantità', { exact: true }).fill('1');
    await page.getByLabel('Prezzo unitario').fill('1.50');
    await page.getByRole('button', { name: 'Registra vendita' }).tap();
    await expect(page.getByTestId('sale-detail-total')).toContainText('1,50');
    expect(Number(db(`select current_quantity from public.finished_goods_levels
      where organization_id='${org}' and recipe_id='${roll}'`))).toBe(99);
    expect(stock(base)).toBe(7);
    expect(stock(milk)).toBe(42);
  } finally {
    await ctx.close();
    db(`update public.org_members set organization_id='${original}' where user_id='${user}' and organization_id='${org}'`);
  }
});
