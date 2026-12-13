// Solo stack locale. La prima produzione precede la verifica degli allergeni.
import { randomUUID } from 'node:crypto';
import { expect, test, type Locator } from '@playwright/test';
import { S3_PROFILES } from '../helpers/accounts';
import { login } from '../helpers/flows';
import { db, homeFixturesAvailable } from '../helpers/home-fixtures';

const owner = S3_PROFILES.titolare2;

async function expand(panel: Locator) {
  if (await panel.getAttribute('open') === null) await panel.locator(':scope > summary').tap();
}

test('Dal latte alla crema ai cornetti, il banco stampa gli allergeni del lotto anche se la scheda cambia', async ({ browser, baseURL }) => {
  test.skip(!owner || !homeFixturesAvailable || !baseURL ||
    !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname), 'Solo collaudo locale');

  const org = randomUUID();
  const milk = randomUUID();
  const cream = randomUUID();
  const roll = randomUUID();
  const pudding = randomUUID();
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
        values ('${org}','Laboratorio E2E','allergeni-${org}','Torino','customer');
      update public.org_members set organization_id='${org}' where user_id='${user}' and organization_id='${original}';
      insert into public.ingredient_products(id,organization_id,name,unit) values ('${milk}','${org}','Latte prova','l');
      select public.record_ingredient_price_event('${org}','${milk}',2,'l','manual',null,'${user}','Latte di prova');
      insert into public.inventory_movements(organization_id,ingredient_product_id,movement_type,quantity_delta,unit,performed_by)
        values ('${org}','${milk}','initial_stock',10,'l','${user}');
      insert into public.ingredient_batches(organization_id,ingredient_product_id,lot_number,expiry_date,received_at,quantity_received,quantity_remaining,unit)
        values ('${org}','${milk}','LATTE-01',(now() at time zone 'Europe/Rome')::date+7,now(),10,10,'l');
      insert into public.recipes(id,organization_id,name,base_portions,yield_quantity)
        values ('${cream}','${org}','Crema prova',10,10), ('${roll}','${org}','Cornetto prova',100,100),
               ('${pudding}','${org}','Budino prova',5,5);
      insert into public.recipe_ingredients(recipe_id,ingredient_product_id,quantity,unit)
        values ('${cream}','${milk}',8,'l'), ('${pudding}','${milk}',1,'l');
      set local role authenticated;
      set local request.jwt.claims = '{"sub":"${user}","role":"authenticated"}';
      select public.replace_recipe_lines('${roll}',jsonb_build_array(jsonb_build_object(
        'ingredientProductId',public.configure_preparation('${cream}','kg',10,2),'quantity',3,'unit','kg')));
      select public.quick_produce('${pudding}',1,null,gen_random_uuid());
      commit;`);

    const page = await ctx.newPage();
    await login(page, owner!.email, owner!.password);
    await page.goto(`/recipes/${roll}`);
    const allergens = page.getByTestId('recipe-allergens');
    await expect(allergens).toContainText('Da verificare');
    await expect(allergens).toContainText('Latte prova');

    const declaration = page.getByTestId('ingredient-declaration');
    const traces = declaration.locator('select[data-allergen="hazelnut"]');
    async function declareMilk(version: 1 | 2) {
      await page.goto(`/ingredients/${milk}`);
      await expand(declaration);
      await declaration.locator('textarea[name="composition"]').fill('Latte intero pastorizzato');
      await declaration.locator('input[name="source"]').fill(`Scheda del caseificio, revisione ${version}`);
      await declaration.locator('select[data-allergen="milk"]').selectOption('contains');
      if (version === 2) await expect(traces).toHaveValue('traces');
      await traces.selectOption(version === 1 ? 'traces' : '');
      await declaration.locator('input[name="reviewed"]').check();
      await declaration.getByRole('button', { name: 'Salva scheda' }).tap();
      await expect(declaration.getByRole('status')).toBeVisible();
    }

    await declareMilk(1);
    // Anche il budino viene verificato ora. Il lotto già prodotto deve restare bloccato.
    for (const recipe of [pudding, cream, roll]) {
      await page.goto(`/recipes/${recipe}`);
      const review = page.getByTestId('recipe-review');
      await expand(review);
      await review.locator('input[name="expiryDays"]').fill('2');
      await review.locator('input[name="reviewed"]').check();
      await review.getByRole('button', { name: 'Salva verifica' }).tap();
      await expect(review.getByRole('status')).toBeVisible();
      await expect(allergens).toContainText('Schede verificate');
      await expect(allergens).toContainText('Latte');
      await expect(allergens).toContainText('Nocciole');
    }

    await page.goto(`/production?base=${cream}&dosi=1#semilavorati`);
    const prep = page.getByTestId('make-preparation');
    await prep.getByRole('button', { name: 'Carica 10 kg in magazzino' }).tap();
    await expect(prep.getByRole('status')).toContainText('Carico registrato');
    await page.goto(`/production?registra=1&recipe=${roll}`);
    await page.getByTestId('produced-submit').tap();
    await expect(page.getByTestId('produced-outcome')).toContainText('100 pz a banco');
    const [code, expiry] = db(`select lot_code, to_char(expires_on,'DD/MM/YYYY') from public.allergen_lots
      where organization_id='${org}' and recipe_id='${roll}' and kind='finished'`).split('|');
    expect(code).toMatch(/^\S+$/);
    expect(expiry).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);

    const counter = page.getByTestId('counter-allergens');
    const lot = counter.getByTestId('lot-card').filter({ hasText: 'Cornetto prova' });
    const earlier = counter.getByTestId('lot-card').filter({ hasText: 'Budino prova' });
    const print = { name: 'Stampa etichetta' };
    async function checkCounter() {
      await page.goto('/banco');
      await expand(counter);
      await expect(earlier).toBeVisible();
      await expect(earlier.getByRole('button', print)).toHaveCount(0);
      await expect(lot).toContainText(code);
      await expect(lot).toContainText(expiry);
      await expect(lot).toContainText(/Contiene\s*:?\s*Latte/i);
      await expect(lot).toContainText(/Può contenere tracce di\s*:?\s*Nocciole/i);
      await expect(lot.getByRole('button', print)).toBeEnabled();
    }

    await checkCounter();
    await declareMilk(2);
    await page.reload();
    await expand(declaration);
    await expect(traces).toHaveValue('');
    await checkCounter();

    // Cattura solo ciò che la pagina invia alla stampa, mentre il portale è montato.
    await page.evaluate(() => {
      window.print = () => {
        const area = document.querySelector('[data-testid="lot-print"]');
        document.documentElement.dataset.printed = area?.textContent ?? '';
        document.documentElement.dataset.visibleOnPaper = [...document.body.children]
          .filter(element => element.getBoundingClientRect().height > 0)
          .map(element => element.getAttribute('data-testid') ?? element.tagName).join(',');
      };
    });
    const html = page.locator('html');
    await lot.getByRole('button', print).tap();
    await expect(html).toHaveAttribute('data-printed', /Cornetto prova/);
    await expect(lot.getByRole('button', print)).toBeEnabled();
    await page.evaluate(() => { delete document.documentElement.dataset.printed; });
    await page.emulateMedia({ media: 'print' });
    // L'anteprima CSS nasconde i comandi del banco, azioniamo lo stesso gestore della stampa.
    await lot.locator('button').filter({ hasText: print.name }).evaluate((el: HTMLButtonElement) => el.click());
    await expect(html).toHaveAttribute('data-printed', /Cornetto prova/);
    const label = await html.getAttribute('data-printed');
    expect(label).toContain(code);
    expect(label).toContain(expiry);
    expect(label).toContain('Latte');
    expect(label).toContain('Nocciole');
    expect(label).not.toContain('Budino prova');
    await expect(html).toHaveAttribute('data-visible-on-paper', 'lot-print');
    await page.emulateMedia({ media: 'screen' });
    await page.goto('/production#etichette');
    await page.getByLabel('Codice del lotto', { exact: true }).fill(code.toLowerCase());
    await page.getByRole('button', { name: 'Cerca lotto' }).tap();
    await page.waitForURL(url => url.searchParams.get('lotto') === code.toLowerCase());
    await expect(page.getByTestId('lot-card')).toHaveCount(1);
    await expect(page.getByTestId('lot-card')).toContainText('Nocciole');
    await page.getByLabel('Codice del lotto', { exact: true }).fill('L-INESISTENTE');
    await page.getByRole('button', { name: 'Cerca lotto' }).tap();
    await expect(page.getByText('Nessun lotto trovato.', { exact: false })).toBeVisible();
    await expect(page.getByTestId('lot-card')).toHaveCount(0);

    // Dalle pagine di laboratorio si apre la stessa conversazione. Le domande sul record usano il suo id.
    const panel = page.getByTestId('agent-panel');
    const thread = panel.getByTestId('agent-thread');
    await page.getByTestId('agent-entry').tap();
    await expect(panel.getByTestId('agent-chat')).toBeVisible();
    await panel.getByRole('button', { name: 'Semilavorati disponibili' }).tap();
    await expect(thread).toContainText('7 kg disponibili');
    await panel.getByRole('button', { name: 'Allergeni e lotti di oggi' }).tap();
    await expect(thread).toContainText(code);
    await expect(thread).toContainText('Nocciole');
    await panel.getByRole('button', { name: 'Registra semilavorato' }).tap();
    await thread.getByRole('button', { name: 'Crema prova' }).tap();
    await thread.getByRole('button', { name: '1 dose', exact: true }).tap();
    await expect(thread).toContainText('quantità effettiva');
    // La seconda dose richiederebbe più latte di quello disponibile. Nessun movimento dalla chat.
    await panel.getByTestId('agent-input').fill('9 kg');
    await panel.getByTestId('agent-send').tap();
    await expect(thread).toContainText('Controlla il magazzino');
    await expect(thread.getByRole('button', { name: 'Registra lotto' })).toHaveCount(0);
    await page.goto(`/recipes/${roll}`);
    await page.getByTestId('agent-entry').tap();
    await expect(panel.getByTestId('agent-answer')).toContainText('Ricetta attuale');
    await expect(panel.getByTestId('agent-answer')).not.toContainText('Nocciole');
    await page.goto(`/ingredients/${milk}`);
    await page.getByTestId('agent-entry').tap();
    await expect(panel.getByTestId('agent-answer')).toContainText('Scheda del caseificio, revisione 2');
    await expect(thread).toContainText(code);
  } finally {
    await ctx.close();
    db(`update public.org_members set organization_id='${original}' where user_id='${user}' and organization_id='${org}'`);
  }
});
