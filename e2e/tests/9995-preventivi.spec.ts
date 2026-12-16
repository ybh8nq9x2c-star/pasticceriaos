// Solo stack locale. Ogni prova prende in prestito un titolare e crea una pasticceria senza piano né vendite.
import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { openPage } from '../helpers/open-page';
import { S3_PROFILES } from '../helpers/accounts';
import { hasHorizontalOverflow, snap } from '../helpers/audit';
import { login } from '../helpers/flows';
import { db, homeFixturesAvailable } from '../helpers/home-fixtures';

const owner = S3_PROFILES.titolare2;
const today = "(now() at time zone 'Europe/Rome')::date";

async function withBakery(browser: Browser, baseURL: string | undefined, width: number,
  scenario: (data: { page: Page; org: string; user: string; cake: string }) => Promise<void>) {
  test.skip(!owner || !homeFixturesAvailable || !baseURL ||
    !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname), 'Solo collaudo locale');
  test.setTimeout(120_000);
  const org = randomUUID();
  const milk = randomUUID();
  const cake = randomUUID();
  const [user, original] = db(`select m.user_id,m.organization_id from public.org_members m
    join auth.users u on u.id=m.user_id where lower(u.email)=lower('${owner!.email.replaceAll("'", "''")}') and m.role='owner'`).split('|');
  expect(user).toMatch(/^[a-f0-9-]{36}$/);
  expect(original).toMatch(/^[a-f0-9-]{36}$/);
  const ctx = await browser.newContext({
    baseURL, viewport: { width, height: 844 }, hasTouch: width < 500, isMobile: width < 500,
    locale: 'it-IT', timezoneId: 'Europe/Rome',
  });
  try {
    db(`begin;
      insert into public.organizations(id,name,slug,city,account_type)
        values ('${org}','Laboratorio E2E','preventivi-${org}','Torino','customer');
      update public.org_members set organization_id='${org}' where user_id='${user}' and organization_id='${original}';
      insert into public.ingredient_products(id,organization_id,name,unit) values ('${milk}','${org}','Latte prova','l');
      select public.record_ingredient_price_event('${org}','${milk}',2,'l','manual',null,'${user}','Latte di prova');
      insert into public.inventory_movements(organization_id,ingredient_product_id,movement_type,quantity_delta,unit,performed_by)
        values ('${org}','${milk}','initial_stock',10,'l','${user}');
      insert into public.recipes(id,organization_id,name,base_portions,yield_quantity,yield_unit,sell_price_per_portion)
        values ('${cake}','${org}','Torta di prova',10,1,'pz',10);
      insert into public.recipe_ingredients(recipe_id,ingredient_product_id,quantity,unit)
        values ('${cake}','${milk}',1,'l');
      commit;`);
    const page = await ctx.newPage();
    await login(page, owner!.email, owner!.password);
    await scenario({ page, org, user, cake });
  } finally {
    await ctx.close();
    db(`update public.org_members set organization_id='${original}' where user_id='${user}' and organization_id='${org}'`);
  }
}

for (const width of [390, 1440]) {
  test(`Dal preventivo alla vendita di 120 € con 40 € di acconto e 80 € di saldo a ${width} px`, async ({ browser, baseURL }) => {
    await withBakery(browser, baseURL, width, async ({ page, org, user, cake }) => {
      const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
      const pageFit = async () => expect(await hasHorizontalOverflow(page)).toBe(false);
      await openPage(page, '/customers');
      await page.getByRole('link', { name: 'Preventivi', exact: true }).click();
      await page.getByRole('link', { name: 'Nuovo preventivo' }).click();
      await page.locator('input[name="customerName"]').fill('Maria Rossi');
      await page.locator('input[name="customerPhone"]').fill('0212345678');
      await page.locator('input[name="pickupDate"]').fill(db(`select ${today}`));
      await page.locator('input[name="pickupTime"]').fill('17:00');
      const line = page.getByTestId('customer-item-0');
      await line.locator('select').selectOption(cake);
      await expect(line.locator('input[name="description"]')).toHaveValue('Torta di prova');
      await line.locator('[name="personalization"]').fill('Scritta Auguri Sofia');
      // Dieci porzioni formano una torta. Un prezzo per fetta non è il prezzo della torta.
      await expect(line.locator('[name="unitPrice"]')).toHaveValue('');
      const estimate = line.getByTestId('price-estimate');
      await estimate.locator('summary').click();
      await expect(estimate.getByLabel('Ingredienti (€)')).toHaveValue('2,00');
      await estimate.getByLabel('Manodopera (€)').fill('45');
      await estimate.getByLabel('Extra (€)').fill('8');
      await expect(estimate.getByRole('button', { name: 'Usa questo prezzo' })).toBeDisabled();
      await estimate.getByLabel('Margine sul ricavo (%)').fill('50');
      await expect(estimate).toContainText('110,00');
      await click('Usa questo prezzo');
      await expect(line.locator('[name="unitPrice"]')).toHaveValue(/^110(?:\.00?)?$/);
      await page.locator('input[name="depositRequested"]').fill('40');
      await page.locator('input[name="photo"]').setInputFiles({
        name: 'scritta.png', mimeType: 'image/png',
        buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
      });
      await pageFit();
      await click('Salva preventivo');
      await expect(page.getByTestId('quote-total')).toContainText('110,00');
      await page.getByRole('link', { name: 'Modifica', exact: true }).click();
      await expect(line.locator('[name="personalization"]')).toHaveValue('Scritta Auguri Sofia');
      await line.locator('[name="unitPrice"]').fill('120');
      await click('Salva preventivo');
      await expect(page.getByTestId('quote-total')).toContainText('120,00');
      await expect(page.getByRole('link', { name: 'Apri foto del laboratorio' })).toBeVisible();
      await pageFit();
      await click('Condividi');
      const text = page.getByLabel('Testo da condividere');
      await expect(text).toHaveValue(/Scritta Auguri Sofia/);
      await expect(text).not.toHaveValue(/0212345678|https?:|\.png|Manodopera|Margine|55,00/);
      await page.getByRole('button', { name: 'Chiudi finestra' }).click();
      await page.evaluate(() => {
        window.print = () => {
          document.documentElement.dataset.printed = document.querySelector('[data-testid="customer-print"]')?.textContent ?? '';
        };
      });
      await click('Stampa o salva PDF');
      await expect(page.locator('html')).toHaveAttribute('data-printed', /120,00/);
      await expect(page.locator('html')).not.toHaveAttribute('data-printed', /0212345678|Manodopera|Margine|55,00/);
      expect(db(`select count(*) from public.customer_orders where organization_id='${org}'`)).toBe('0');
      expect(db(`select count(*) from public.production_plans where organization_id='${org}'`)).toBe('0');

      await click('Accetta preventivo');
      await click('Conferma e prenota');
      await expect(page.getByTestId('customer-due')).toContainText('120,00');
      await expect(page.getByTestId('customer-paid')).toContainText('0,00');
      const orderId = db(`select id from public.customer_orders where organization_id='${org}' and status='confirmed'`);
      const planId = db(`select id from public.production_plans where organization_id='${org}' and plan_date=${today}`);
      expect(orderId).toMatch(/^[a-f0-9-]{36}$/);
      expect(planId).toMatch(/^[a-f0-9-]{36}$/);
      const doses = () => db(`select batch_count from public.production_plan_items where production_plan_id='${planId}' and recipe_id='${cake}'`);
      expect(Number(doses())).toBe(1);
      await expect(page.getByRole('link', { name: 'Apri piano di produzione' })).toHaveAttribute('href', '/production/' + planId);
      await pageFit();
      await click('Aggiorna piano');
      await page.waitForURL(url => url.searchParams.get('piano') === 'covered');
      expect(Number(doses())).toBe(1);
      await page.evaluate(() => {
        window.print = () => {
          document.documentElement.dataset.printed = document.querySelector('[data-testid="customer-print"]')?.textContent ?? '';
        };
      });
      await click('Stampa scheda di lavorazione');
      await expect(page.locator('html')).toHaveAttribute('data-printed', /Scritta Auguri Sofia/);
      await expect(page.locator('html')).not.toHaveAttribute('data-printed', /€|0212345678/);
      await click('Registra acconto');
      await click('Conferma incasso');
      await expect(page.getByTestId('customer-due')).toContainText('80,00');
      await expect(page.getByTestId('customer-paid')).toContainText('40,00');

      db(`begin; set local role authenticated;
        set local request.jwt.claims = '{"sub":"${user}","role":"authenticated"}';
        select public.complete_production_plan('${planId}',gen_random_uuid(),null); commit;`);
      await openPage(page, '/customers');
      await click('→ In produzione');
      await click('→ Pronto');
      await page.getByRole('link', { name: 'Consegna e vendita' }).click();
      await page.waitForURL(url => url.pathname === '/sales/new' && url.searchParams.get('ordine') === orderId);
      await expect(page.getByLabel('Prezzo unitario')).toHaveValue('120');
      await expect(page.getByTestId('pickup-sale-due')).toContainText('80,00');
      await pageFit();
      expect(db(`select status from public.customer_orders where id='${orderId}'`)).toBe('ready');
      await page.locator('input[name="collect"]').check();
      await snap(page, 'ritiro-acconto-' + width);
      await click('Consegna e registra vendita');
      await page.waitForURL(/\/sales\/[a-f0-9-]{36}/);
      await expect(page.getByTestId('sale-pickup')).toContainText('Saldo registrato con la vendita · 80,00 €');
      expect(db(`select status from public.customer_orders where id='${orderId}'`)).toBe('delivered');
      const payments = () => db(`select kind,amount::int from public.customer_payments where order_id='${orderId}' order by kind`);
      expect(payments()).toBe('balance|80\ndeposit|40');
      const sales = () => db(`select total_amount::int from public.sales where organization_id='${org}'`);
      expect(sales()).toBe('120');
      await openPage(page, '/sales/new?ordine=' + orderId);
      await expect(page.getByRole('heading', { name: 'Vendita del ritiro già registrata' })).toBeVisible();
      expect(sales()).toBe('120');
      expect(payments()).toBe('balance|80\ndeposit|40');
      await openPage(page, '/customers/' + orderId);
      await expect(page.getByTestId('customer-paid')).toContainText('120,00');
      await expect(page.getByTestId('customer-due')).toHaveText('0,00 €');

      // Stornare uno scontrino non restituisce denaro al cliente.
      const saleId = db(`select sale_id from public.customer_order_sales where order_id='${orderId}'`);
      db(`begin; set local role authenticated;
        set local request.jwt.claims = '{"sub":"${user}","role":"authenticated"}';
        select public.reverse_sale('${saleId}'); commit;`);
      await page.reload();
      await expect(page.getByRole('link', { name: 'Vendita stornata 1' })).toHaveAttribute('href', '/sales/' + saleId);
      await openPage(page, '/sales/new?ordine=' + orderId);
      await expect(page.getByTestId('pickup-sale-due')).toHaveText('Nessun saldo da incassare');
      await expect(page.locator('input[name="collect"]')).toHaveCount(0);
      await page.locator('#sale-externalSaleId').fill('sostitutiva-' + orderId);
      await click('Registra vendita');
      await page.waitForURL(/\/sales\/[a-f0-9-]{36}/);
      expect(payments()).toBe('balance|80\ndeposit|40');
      expect(db(`select count(*) from public.sales where organization_id='${org}' and status='processed'`)).toBe('1');
    });
  });
}

test('Prenotazione senza preventivo, ricetta collegata dopo, saldo, annullamento e rimborso', async ({ browser, baseURL }) => {
  await withBakery(browser, baseURL, 390, async ({ page, org, cake }) => {
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
    await openPage(page, '/customers/new');
    await page.locator('input[name="customerName"]').fill('Anna Prova');
    await page.locator('input[name="pickupDate"]').fill(db(`select ${today}`));
    await page.locator('input[name="description"]').fill('Dolce da personalizzare');
    await page.locator('[name="quantity"]').fill('2');
    await page.locator('[name="unitPrice"]').fill('19.99');
    await page.locator('input[name="depositPaid"]').fill('5.50');
    await click('Registra ordine');
    await page.waitForURL(/\/customers\?creata=/);
    await page.getByRole('link', { name: 'Anna Prova', exact: true }).click();
    await expect(page.getByTestId('customer-due')).toContainText('34,48');
    const orderId = db(`select id from public.customer_orders where organization_id='${org}'`);
    expect(orderId).toMatch(/^[a-f0-9-]{36}$/);
    await page.getByLabel('Dolce da personalizzare', { exact: true }).selectOption(cake);
    await click('Collega ricetta');
    await expect(page.getByText('Ricetta collegata.', { exact: false })).toBeVisible();
    await click('Aggiorna piano');
    await page.waitForURL(url => url.searchParams.get('piano') === 'updated');
    expect(Number(db(`select batch_count from public.production_plan_items where recipe_id='${cake}'`))).toBe(2);

    await click('Registra saldo');
    await click('Conferma incasso');
    await expect(page.getByTestId('customer-due')).toHaveText('0,00 €');
    await expect(page.getByTestId('customer-paid')).toHaveText('39,98 €');
    await click('Annulla prenotazione');
    await click('Conferma annullamento');
    await expect(page.getByTestId('customer-due')).toHaveText('39,98 €');
    await click('Registra rimborso');
    await click('Conferma rimborso');
    await expect(page.getByTestId('customer-paid')).toHaveText('0,00 €');
    expect(db(`select status from public.customer_orders where id='${orderId}'`)).toBe('cancelled');
    expect(db(`select kind,amount from public.customer_payments where order_id='${orderId}' order by kind`))
      .toBe('balance|34.48\nrefund|39.98');
    expect(db(`select count(*) from public.sales where organization_id='${org}'`)).toBe('0');
    expect(await hasHorizontalOverflow(page)).toBe(false);
  });
});

test('Prenotazione diretta, completa un prezzo mancante e registra un acconto prima del ritiro', async ({ browser, baseURL }) => {
  await withBakery(browser, baseURL, 390, async ({ page, org }) => {
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
    await openPage(page, '/customers/new');
    await page.locator('[name="customerName"]').fill('Bianca Prova');
    await page.locator('[name="pickupDate"]').fill(db(`select ${today}`));
    await page.locator('input[name="description"]').fill('Candelina');
    await page.locator('[name="unitPrice"]').fill('1.50');
    await click('Aggiungi articolo');
    const line = page.getByTestId('customer-item-1');
    await line.locator('[name="description"]').fill('Crostata');
    await line.locator('[name="quantity"]').fill('2');
    await click('Registra ordine');
    await page.waitForURL(/\/customers\?creata=/);
    await page.getByRole('link', { name: 'Bianca Prova', exact: true }).click();
    const prices = page.getByTestId('complete-prices');
    await expect(prices).toContainText('1,50 € al pezzo');
    await expect(prices.getByRole('spinbutton')).toHaveCount(1);
    await prices.getByRole('spinbutton').fill('19.25');
    await expect(prices).toContainText('Subtotale 38,50 €');
    await expect(prices).toContainText('Totale 40,00 €');
    expect(await hasHorizontalOverflow(page)).toBe(false);
    await click('Salva prezzi');
    await click('Conferma prezzi');
    await page.waitForURL(url => url.searchParams.get('prezzi') === '1');
    await expect(prices).toHaveCount(0);
    await expect(page.getByTestId('customer-due')).toHaveText('40,00 €');
    await page.getByLabel('Movimento', { exact: true }).selectOption('deposit');
    await page.locator('#pay-amount').fill('15');
    await click('Registra acconto');
    await click('Conferma incasso');
    await expect(page.getByTestId('customer-paid')).toHaveText('15,00 €');
    await expect(page.getByTestId('customer-due')).toHaveText('25,00 €');
    expect(db(`select count(*) from public.sales where organization_id='${org}'`)).toBe('0');
  });
});

test('Chat del sito dal telefono, conferma del preventivo, piano e pagamento visibile nella scheda', async ({ browser, baseURL }) => {
  await withBakery(browser, baseURL, 390, async ({ page, org, cake }) => {
    await openPage(page, '/customers/quotes');
    const panel = page.getByTestId('agent-panel');
    const thread = panel.getByTestId('agent-thread');
    const say = async (text: string) => {
      await panel.getByTestId('agent-input').fill(text);
      await panel.getByTestId('agent-send').tap();
    };
    const confirm = (name: string) => thread.getByRole('button', { name, exact: true }).last().tap();
    await page.getByTestId('agent-entry').tap();
    await say('Preventivo per Maria Rossi, 1 torta di prova per domani alle 17, totale 120 euro, acconto richiesto 40 euro');
    await expect(thread).toContainText('120,00 €');
    await confirm('Salva preventivo');
    await expect(thread).toContainText('Preventivo salvato.');
    const num = db(`select number from public.customer_quotes where organization_id='${org}'`);
    expect(num).toMatch(/^\d+$/);
    expect(db(`select count(*) from public.customer_orders where organization_id='${org}'`)).toBe('0');
    await say('Accetta preventivo ' + num);
    await expect(thread).toContainText('Confermo il ritiro');
    await confirm('Accetta preventivo');
    await expect(thread).toContainText('Prenotazione confermata.');
    const orderId = db(`select order_id from public.customer_quotes where organization_id='${org}'`);
    expect(db(`select batch_count from public.production_plan_items where recipe_id='${cake}'`)).toBe('1');
    await say('Registra acconto di 40 euro per Maria Rossi');
    await expect(thread).toContainText('Resta da incassare 80,00 €');
    expect(db(`select count(*) from public.customer_payments where order_id='${orderId}'`)).toBe('0');
    await confirm('Registra acconto');
    await expect(thread).toContainText('Acconto registrato per Maria Rossi');
    await openPage(page, '/customers/' + orderId);
    await expect(page.getByTestId('customer-due')).toHaveText('80,00 €');
    await page.getByTestId('agent-entry').tap();
    // La cronologia finisce con il riepilogo inviato dopo l’acconto. La nuova domanda
    // genera un riepilogo identico con un nuovo pulsante e disattiva il precedente.
    const replies = thread.getByTestId('agent-msg-agent');
    await expect(replies.last()).toContainText('versato 40,00 € · da incassare 80,00 €');
    const before = await replies.count();
    await panel.getByRole('button', { name: 'Saldo della prenotazione' }).tap();
    const detail = replies.nth(before);
    await expect(detail).toContainText('da incassare 80,00 €');
    await detail.getByRole('button', { name: 'Registra saldo', exact: true }).tap();
    await expect(thread).toContainText('Resta da incassare 0,00 €');
    await confirm('Registra saldo');
    await expect(thread).toContainText('Saldo registrato per Maria Rossi');
    await page.reload();
    await expect(page.getByTestId('customer-due')).toHaveText('0,00 €');
    expect(db(`select count(*) from public.sales where organization_id='${org}'`)).toBe('0');
    expect(await hasHorizontalOverflow(page)).toBe(false);
  });
});

test('Dal banco, ritiro già pagato. Un solo scarico e nessun nuovo incasso', async ({ browser, baseURL }) => {
  await withBakery(browser, baseURL, 390, async ({ page, org, user, cake }) => {
    const id = randomUUID();
    db(`insert into public.finished_goods_movements (organization_id,recipe_id,movement_type,quantity_delta,performed_by)
        values ('${org}','${cake}','production_output',10,'${user}');
      insert into public.customer_orders (id,organization_id,customer_name,pickup_date,status,total_amount,deposit_paid,created_by)
        values ('${id}','${org}','Anna Saldo',${today},'ready',60,60,'${user}');
      insert into public.customer_order_items (customer_order_id,recipe_id,description,quantity,unit_price,sort_order)
        values ('${id}','${cake}','Torta di prova',2,30,0)`);
    await openPage(page, '/banco');
    await expect(page.getByTestId('reservation-facts')).toContainText('Riservati 2 su 2');
    await page.getByRole('link', { name: 'Consegna e registra la vendita per Anna Saldo' }).click();
    await expect(page.getByText(/Ordine già pagato/)).toBeVisible();
    await snap(page, 'ritiro-saldato');
    await expect(page.locator('input[name="collect"]')).toHaveCount(0);
    expect(await hasHorizontalOverflow(page)).toBe(false);
    await page.getByRole('button', { name: 'Consegna e registra vendita' }).click();
    await page.waitForURL(/\/sales\/[a-f0-9-]{36}/);
    await expect(page.getByTestId('sale-pickup')).toContainText('Nessun nuovo incasso');
    await openPage(page, '/sales/new?ordine=' + id);
    await expect(page.getByRole('heading', { name: 'Vendita del ritiro già registrata' })).toBeVisible();
    expect(db(`select status,deposit_paid::int from public.customer_orders where id='${id}'`)).toBe('delivered|60');
    expect(db(`select count(*) from public.customer_payments where order_id='${id}'`)).toBe('0');
    expect(db(`select total_amount::int from public.sales where organization_id='${org}'`)).toBe('60');
    expect(db(`select current_quantity::int from public.finished_goods_levels where recipe_id='${cake}'`)).toBe('8');
  });
});
