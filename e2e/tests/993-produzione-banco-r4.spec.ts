// =============================================================================
// 993 · Reduction System R4 (ADR 015, migrazione 092) — produzione fatta con
// resa dichiarata, chiusura del banco con contati/conservati/scartati, scarto e
// reso di materia prima con il lotto.
//
// Gira dopo la 992, sul secondo titolare del seed, in una pasticceria NUOVA
// (i registri sono append-only: un giro pulito parte da un'organizzazione
// vuota). A fine spec il titolare torna alla sua. Solo stack locale, dati
// sintetici.
//
//   Farina R4   50 kg nel registro, nessun lotto
//   Burro R4    10 kg nel registro: lotto BUR-A 4 kg (scade fra 5 gg), BUR-B 3 kg (fra 20 gg), 3 kg senza lotto
//   Brioche R4  1 dose = 20 pezzi · 1 kg farina + 0,5 kg burro
//   Crostata R4 1 dose = 8 pezzi  · 0,4 kg farina
//   Bigné R4    mai prodotti, saldo a banco −3 (uscite senza produzione registrata)
// =============================================================================
import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { S3_PROFILES } from '../helpers/accounts';
import { hasHorizontalOverflow, snap } from '../helpers/audit';
import { login } from '../helpers/flows';
import { openPage } from '../helpers/open-page';
import { db, homeFixturesAvailable } from '../helpers/home-fixtures';

test.describe.configure({ mode: 'serial' });

const who = S3_PROFILES.titolare2;
const HOME_ORG = 'Pasticceria Due E2E';
const orgId = randomUUID();
const supplierId = randomUUID();
const farina = randomUUID();
const burro = randomUUID();
const brioche = randomUUID();
const crostata = randomUUID();
const bigne = randomUUID();
const lotA = randomUUID();
const lotB = randomUUID();
let ownerId = '';
let homeOrgId = '';

const TODAY = `(now() at time zone 'Europe/Rome')::date`;
const stock = (ingredient: string) => Number(db(`select current_quantity from public.inventory_levels where organization_id = '${orgId}' and ingredient_product_id = '${ingredient}'`));
const banco = (recipe: string) => Number(db(`select coalesce((select current_quantity from public.finished_goods_levels where organization_id = '${orgId}' and recipe_id = '${recipe}'), 0)`));
const lot = (id: string) => Number(db(`select quantity_remaining from public.ingredient_batches where id = '${id}'`));
const fgMoves = (recipe: string, type: string) => db(`select coalesce(string_agg(trim_scale(quantity_delta)::text, ',' order by created_at), '') from public.finished_goods_movements where organization_id = '${orgId}' and recipe_id = '${recipe}' and movement_type = '${type}'`);

async function ownerPage(browser: Browser, viewport = { width: 1440, height: 900 }): Promise<Page> {
  const ctx = await browser.newContext({ viewport, locale: 'it-IT', timezoneId: 'Europe/Rome' });
  const page = await ctx.newPage();
  await login(page, who!.email, who!.password);
  return page;
}

test.beforeAll(() => {
  test.skip(!who, 'secondo titolare non nel seed (E2E_OWNER2_*)');
  test.skip(!homeFixturesAvailable, 'preparazione sintetica solo sullo stack E2E locale');
  ownerId = db(`select id from auth.users where lower(email) = lower('${who!.email}')`);
  homeOrgId = db(`select id from public.organizations where name = '${HOME_ORG}'`);
  expect(ownerId).toMatch(/^[0-9a-f-]{36}$/);
  expect(homeOrgId).toMatch(/^[0-9a-f-]{36}$/);
  db(`insert into public.organizations (id, name, slug, city, account_type) values ('${orgId}', 'Pasticceria R4 E2E', 'e2e-r4-${orgId.slice(0, 8)}', 'Torino', 'customer');
      update public.org_members set organization_id = '${orgId}', role = 'owner' where user_id = '${ownerId}';
      insert into public.suppliers (id, organization_id, name, email) values ('${supplierId}', '${orgId}', 'Latteria R4 E2E', 'latteria.r4@example.test');
      insert into public.ingredient_products (id, organization_id, supplier_id, name, unit) values
        ('${farina}', '${orgId}', '${supplierId}', 'Farina R4', 'kg'), ('${burro}', '${orgId}', '${supplierId}', 'Burro R4', 'kg');
      insert into public.inventory_movements (organization_id, ingredient_product_id, movement_type, quantity_delta, unit, notes, performed_by) values
        ('${orgId}', '${farina}', 'initial_stock', 50, 'kg', 'fixture R4', '${ownerId}'),
        ('${orgId}', '${burro}', 'initial_stock', 10, 'kg', 'fixture R4', '${ownerId}');
      insert into public.ingredient_batches (id, organization_id, ingredient_product_id, supplier_id, lot_number, expiry_date, quantity_received, quantity_remaining, unit) values
        ('${lotA}', '${orgId}', '${burro}', '${supplierId}', 'BUR-A', ${TODAY} + 5, 4, 4, 'kg'),
        ('${lotB}', '${orgId}', '${burro}', '${supplierId}', 'BUR-B', ${TODAY} + 20, 3, 3, 'kg');
      insert into public.recipes (id, organization_id, name, category, base_portions, yield_quantity, yield_unit) values
        ('${brioche}', '${orgId}', 'Brioche R4', 'Fixture R4', 20, 20, 'pz'),
        ('${crostata}', '${orgId}', 'Crostata R4', 'Fixture R4', 8, 8, 'pz'),
        ('${bigne}', '${orgId}', 'Bigné R4', 'Fixture R4', 30, 30, 'pz');
      insert into public.recipe_ingredients (recipe_id, ingredient_product_id, quantity, unit, sort_order) values
        ('${brioche}', '${farina}', 1, 'kg', 0), ('${brioche}', '${burro}', 0.5, 'kg', 1),
        ('${crostata}', '${farina}', 0.4, 'kg', 0), ('${bigne}', '${farina}', 0.5, 'kg', 0);`);
  expect(stock(farina)).toBe(50);
  expect(stock(burro)).toBe(10);
});

test.afterAll(() => {
  if (ownerId && homeOrgId) db(`update public.org_members set organization_id = '${homeOrgId}', role = 'owner' where user_id = '${ownerId}'`);
});

test('Q1 · «Scarica per ricetta» non è più un ingresso: il vecchio indirizzo porta dentro Produzione, con la ricetta conservata', async ({ browser }) => {
  const page = await ownerPage(browser);
  await openPage(page, `/production/quick?recipe=${brioche}`);
  await expect(page).toHaveURL(new RegExp(`/production\\?registra=1&recipe=${brioche}`));
  await expect(page.getByRole('heading', { level: 1, name: /Produzione/ })).toBeVisible();
  const section = page.getByRole('main').getByTestId('produced-section');
  await expect(section).toBeVisible();
  await expect(section.getByLabel('Ricetta prodotta')).toHaveValue(brioche);
  // Senza ricetta: stessa sezione, niente pagina a parte.
  await openPage(page, '/production/quick');
  await expect(page).toHaveURL(/\/production\?registra=1/);
  await expect(section).toBeVisible();
  // Da Produzione la sezione si apre con un pulsante, e nessun menu ha la vecchia voce.
  await openPage(page, '/production');
  await expect(page.getByTestId('produced-section')).toHaveCount(0);
  await page.getByTestId('produced-open').click();
  await expect(page.getByTestId('produced-section')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Scarica per ricetta' })).toHaveCount(0);
  await page.context().close();
});

test('Q2 · produzione fatta: 5 dosi, ottenuti 92 su 100 → a banco 92, ingredienti per 5 dosi intere', async ({ browser }) => {
  const page = await ownerPage(browser);
  await openPage(page, `/production?registra=1&recipe=${brioche}`);
  const section = page.getByTestId('produced-section');
  await section.getByLabel('Dosi fatte').fill('5');
  await expect(section.getByTestId('produced-expected')).toHaveText('100');
  await expect(section.getByTestId('produced-yield-note')).toHaveCount(0);
  await section.getByTestId('produced-obtained').fill('92');
  // La resa diversa è dichiarata, e il consumo resta un calcolo di ricetta: nessuna riduzione proporzionale.
  await expect(section.getByTestId('produced-yield-note')).toContainText('A banco vanno 92 pezzi invece di 100');
  await expect(section.getByTestId('produced-yield-note')).toContainText('Calcolo il consumo su 5 dosi');
  await expect(section.getByText('Quantità previste dalla ricetta')).toBeVisible();
  await expect(section.getByRole('list').first().getByRole('listitem').filter({ hasText: 'Farina R4' })).toContainText('5 kg');
  await expect(section.getByRole('list').first().getByRole('listitem').filter({ hasText: 'Burro R4' })).toContainText('2,5 kg');
  await snap(page, 'Q2-produzione-fatta-resa');
  await section.getByTestId('produced-submit').click();
  const outcome = section.getByTestId('produced-outcome');
  await expect(outcome).toBeVisible({ timeout: 45_000 });
  await expect(outcome).toContainText('92 pz a banco');
  await expect(outcome).toContainText('ottenuti 92 su 100 previsti');
  expect(banco(brioche)).toBe(92);
  expect(stock(farina)).toBe(45);
  expect(stock(burro)).toBe(7.5);
  // Il burro è sceso dal lotto che scade prima (2,5 kg dai 4 di BUR-A); BUR-B è intatto.
  expect(lot(lotA)).toBe(1.5);
  expect(lot(lotB)).toBe(3);
  // Un solo carico a banco, con la nota della resa dichiarata.
  expect(fgMoves(brioche, 'production_output')).toBe('92');
  await page.context().close();
});

test('Q3 · completamento del piano con pezzi ottenuti diversi: a banco quelli veri, e ciò che era già registrato non si consuma di nuovo', async ({ browser }) => {
  // Il piano di oggi esiste (lo ha aperto la produzione fatta, con le 5 infornate di brioche già registrate). Si aggiungono 2 infornate di crostata da fare.
  const planId = db(`select id from public.production_plans where organization_id = '${orgId}' and plan_date = ${TODAY}`);
  expect(planId).toMatch(/^[0-9a-f-]{36}$/);
  db(`insert into public.production_plan_items (production_plan_id, recipe_id, batch_count, sort_order) values ('${planId}', '${crostata}', 2, 5)`);
  const page = await ownerPage(browser);
  await openPage(page, `/production/${planId}`);
  await page.getByTestId('complete-production').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('complete-production-yield').locator('summary').click();
  const obtained = dialog.getByLabel('Pezzi ottenuti di Crostata R4');
  await expect(obtained).toHaveAttribute('placeholder', '16');
  await obtained.fill('15');
  await expect(dialog.getByTestId('complete-production-yield')).toContainText('Per cambiare le quantità scaricate modifica anche i consumi');
  await dialog.getByRole('button', { name: 'Sì, ho prodotto questo' }).click();
  await expect(dialog).toBeHidden({ timeout: 45_000 });
  await expect.poll(() => db(`select status from public.production_plans where id = '${planId}'`)).toBe('completed');
  expect(banco(crostata)).toBe(15);
  // Solo le 2 infornate di crostata: 0,8 kg di farina. Le brioche già registrate non scendono un'altra volta.
  expect(stock(farina)).toBe(44.2);
  expect(stock(burro)).toBe(7.5);
  expect(banco(brioche)).toBe(92);
  await page.context().close();
});

test('Q4 · chiusura del banco: contati, conservati e scartati sono tre numeri; la differenza è di conteggio; il saldo negativo si vede', async ({ browser }) => {
  // Bigné: 3 pezzi usciti senza una produzione registrata → saldo −3.
  db(`insert into public.finished_goods_movements (organization_id, recipe_id, movement_type, quantity_delta, reference_type, performed_by, notes)
      values ('${orgId}', '${bigne}', 'manual_adjustment', -3, 'manual', '${ownerId}', 'fixture R4: uscite senza produzione')`);
  expect(banco(bigne)).toBe(-3);
  const sales = db(`select count(*) from public.sales where organization_id = '${orgId}'`);
  const page = await ownerPage(browser, { width: 390, height: 844 });
  await openPage(page, '/banco/chiusura');
  await expect(page.getByTestId('counter-close')).toBeVisible();
  const row = (recipe: string) => page.locator(`[data-testid="counter-row"][data-recipe="${recipe}"]`);

  // Brioche: registrati 92. Ne conto 7, ne conservo 5 → 2 da scartare; 85 di differenza di conteggio.
  await expect(row(brioche)).toContainText('92');
  await row(brioche).getByLabel('Contati', { exact: true }).fill('7');
  await row(brioche).getByTestId('counter-row-keep').fill('5');
  await expect(row(brioche).getByTestId('counter-row-split')).toHaveText('2 da scartare · 5 restano a banco');
  await expect(row(brioche).getByTestId('counter-row-difference')).toContainText('85 in meno dei registrati');
  await expect(row(brioche).getByTestId('counter-row-difference')).toContainText('non come vendita né come scarto');
  // Conservare più di quanti se ne sono contati non è ammesso.
  await row(brioche).getByTestId('counter-row-keep').fill('9');
  await expect(row(brioche).getByRole('alert')).toContainText('Non puoi conservarne più di quanti ne hai contati');
  await row(brioche).getByTestId('counter-row-keep').fill('5');

  // Crostata: 15 registrate, le lascio fuori dalla chiusura (restano a banco, riporto a domani).
  await row(crostata).getByLabel('Includi Crostata R4').uncheck();

  // Bigné: saldo negativo visibile, riga non inclusa da sola. La includo e dichiaro 0 contati.
  await expect(row(bigne).getByTestId('counter-row-negative')).toContainText('Saldo negativo');
  await expect(row(bigne).getByLabel('Includi Bigné R4')).not.toBeChecked();
  await row(bigne).getByLabel('Includi Bigné R4').check();
  await expect(row(bigne).getByLabel('Contati', { exact: true })).toHaveValue('0');

  await expect(page.getByTestId('counter-close-summary')).toContainText('2 prodotti selezionati');
  await expect(page.getByTestId('counter-close-summary')).toContainText('2 pezzi da scaricare come invenduto');
  await expect(page.getByTestId('counter-close-kept')).toHaveText('5');
  expect(await hasHorizontalOverflow(page)).toBe(false);
  await snap(page, 'Q4-chiusura-contati-conservati');
  await page.getByTestId('counter-close-submit').click();
  const outcomes = page.getByTestId('counter-row-outcome');
  await expect(outcomes).toHaveCount(2, { timeout: 45_000 });
  await expect(row(brioche).getByTestId('counter-row-outcome')).toHaveAttribute('data-status', 'recorded');
  // L'esito per riga viene dai numeri registrati dal server, non da quelli digitati.
  await expect(row(brioche).getByTestId('counter-row-detail')).toHaveText('contati 7 · 2 scartati · 5 conservati · 85 in meno dei registrati: rettifica di conteggio, non vendita né scarto');
  await expect(row(bigne).getByTestId('counter-row-outcome')).toHaveAttribute('data-status', /recorded|none/);
  await expect(page.getByTestId('counter-close-done')).toBeVisible();
  await snap(page, 'Q4-chiusura-esito');

  // Registro: brioche a 5 (rettifica −85, scarto −2), bigné a 0 (rettifica +3, nessuno scarto), crostata intatta.
  expect(banco(brioche)).toBe(5);
  expect(fgMoves(brioche, 'manual_adjustment')).toBe('-85');
  expect(fgMoves(brioche, 'waste')).toBe('-2');
  expect(banco(bigne)).toBe(0);
  expect(fgMoves(bigne, 'waste')).toBe('');
  expect(banco(crostata)).toBe(15);
  // Nessuna vendita nata dalla differenza.
  expect(db(`select count(*) from public.sales where organization_id = '${orgId}'`)).toBe(sales);
  expect(db(`select string_agg(trim_scale(counted) || '/' || trim_scale(wasted) || '/' || trim_scale(kept) || '/' || trim_scale(difference), ' ' order by counted desc) from public.counter_counts where organization_id = '${orgId}'`)).toBe('7/2/5/-85 0/0/0/3');
  await page.context().close();
});

test('Q5 · reso e scarto di materia prima: il lotto si sceglie, registro e lotto scendono insieme, la merce senza lotto è dichiarata', async ({ browser }) => {
  const page = await ownerPage(browser);
  const cardHref = `/inventory/scheda/materia/${burro}`;
  const form = page.locator('form:has(#movement-ingredientProductId)');
  const startExit = async (type: 'return_to_supplier' | 'waste') => {
    await openPage(page, cardHref);
    await page.getByRole('button', { name: type === 'waste' ? 'Scarto rapido' : 'Reso rapido' }).click();
    await expect(page).toHaveURL(cardHref);
    await expect(form.locator('#movement-ingredientProductId')).toHaveAttribute('type', 'hidden');
    await expect(form.locator('#movement-ingredientProductId')).toHaveValue(burro);
    await expect(page.getByRole('dialog').getByRole('heading')).toContainText('Burro R4');
    await expect(form.locator('#movement-movementType')).toHaveValue(type);
  };
  await startExit('return_to_supplier');
  const lots = page.getByTestId('stock-exit-lots');
  await expect(lots).toBeVisible();
  // Due lotti aperti: per un reso va indicato quale. Registro 7,5 kg, lotti 4,5 kg: 3 kg senza lotto, dichiarati.
  await expect(lots.locator('#movement-batchId')).toHaveAttribute('required', '');
  await expect(lots.locator('#movement-batchId option')).toHaveCount(3);
  await expect(page.getByTestId('stock-exit-coverage')).toContainText('In magazzino 7,5 kg, nei lotti 4,5 kg');
  await expect(page.getByTestId('stock-exit-coverage')).toContainText('3 kg non hanno un lotto');
  await lots.locator('#movement-batchId').selectOption(lotB);
  await page.locator('#movement-quantityDelta').fill('2');
  await page.locator('#movement-unit').selectOption('kg');
  await page.locator('#movement-notes').fill('Reso: confezione rotta');
  await page.getByRole('button', { name: 'Registra reso' }).click();
  const outcome = page.getByTestId('stock-exit-outcome');
  await expect(outcome).toBeVisible({ timeout: 45_000 });
  await expect(outcome).toContainText('Reso registrato: 2 kg');
  await expect(outcome).toContainText('lotto BUR-B');
  await expect(outcome).toContainText('Adesso in magazzino: 5,5 kg');
  await expect(page).toHaveURL(cardHref);
  await expect(page.getByTestId('stock-answer').locator('[data-answer-state]')).toContainText('5,5');
  await expect(form.locator('#movement-quantityDelta')).toHaveValue('');
  await expect(form.locator('#movement-notes')).toHaveValue('');
  await form.getByRole('button', { name: 'Torna alla scheda' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Reso rapido' })).toBeFocused();
  expect(stock(burro)).toBe(5.5);
  expect(lot(lotB)).toBe(1);
  expect(lot(lotA)).toBe(1.5);
  expect(db(`select movement_type || ':' || trim_scale(quantity_delta) from public.inventory_movements where organization_id = '${orgId}' and ingredient_product_id = '${burro}' and movement_type = 'return_to_supplier'`)).toBe('return_to_supplier:-2');
  expect(db(`select count(*) from public.inventory_movement_lots l join public.inventory_movements m on m.id = l.inventory_movement_id where m.organization_id = '${orgId}' and m.movement_type = 'return_to_supplier' and l.ingredient_batch_id = '${lotB}'`)).toBe('1');

  // Più del residuo del lotto: rifiutato, niente cambia.
  await startExit('return_to_supplier');
  await page.locator('#movement-batchId').selectOption(lotB);
  await page.locator('#movement-quantityDelta').fill('4');
  await page.locator('#movement-unit').selectOption('kg');
  await page.getByRole('button', { name: 'Registra reso' }).click();
  await expect(page.getByTestId('stock-exit-error')).toBeVisible({ timeout: 45_000 });
  await expect(page.locator('#movement-batchId')).toHaveValue(lotB);
  expect(stock(burro)).toBe(5.5);
  expect(lot(lotB)).toBe(1);

  // Scarto senza scegliere il lotto: esce da quello che scade prima.
  await startExit('waste');
  await expect(page.locator('#movement-batchId')).not.toHaveAttribute('required', '');
  await page.locator('#movement-quantityDelta').fill('1');
  await page.locator('#movement-unit').selectOption('kg');
  await page.getByRole('button', { name: 'Registra scarto' }).click();
  await expect(page.getByTestId('stock-exit-outcome')).toContainText('Scarto registrato: 1 kg', { timeout: 45_000 });
  await expect(page.getByTestId('stock-exit-outcome')).toContainText('lotto BUR-A');
  expect(stock(burro)).toBe(4.5);
  expect(lot(lotA)).toBe(0.5);
  await snap(page, 'Q5-scarto-con-lotto');

  // B ha 1 kg. Dopo un rifiuto correggo solo la quantità. Lo scarto deve restare su B
  // anche se A scade prima.
  await startExit('waste');
  await page.locator('#movement-batchId').selectOption(lotB);
  await page.locator('#movement-quantityDelta').fill('2');
  await page.getByRole('button', { name: 'Registra scarto' }).click();
  await expect(page.getByTestId('stock-exit-error')).toBeVisible({ timeout: 45_000 });
  await expect(page.locator('#movement-batchId')).toHaveValue(lotB);
  await page.locator('#movement-quantityDelta').fill('1');
  await page.getByRole('button', { name: 'Registra scarto' }).click();
  await expect(page.getByTestId('stock-exit-outcome')).toContainText('lotto BUR-B', { timeout: 45_000 });
  expect(stock(burro)).toBe(3.5);
  expect(lot(lotA)).toBe(0.5);
  expect(lot(lotB)).toBe(0);
  await expect(page.locator('#movement-batchId')).toHaveValue('');
  await expect(page.locator(`#movement-batchId option[value="${lotB}"]`)).toHaveCount(0);

  // Il codice esaurito si può ancora cercare. La scheda distingue il residuo dal saldo del burro.
  await openPage(page, '/inventory/cerca?q=BUR-B');
  await expect(page).toHaveURL(new RegExp(`/inventory/scheda/materia/${burro}/dettaglio.*lotto=${lotB}`));
  const card = page.getByRole('main');
  const selected = card.getByTestId('stock-answer-selected-lot');
  await expect(selected).toContainText('BUR-B');
  await expect(selected).toContainText('Esaurito');
  await expect(card.getByTestId('stock-answer')).toContainText('3,5');
  await expect(card.getByTestId('stock-answer-lots')).not.toContainText('BUR-B');
  await expect(card.getByTestId('stock-answer-lots')).toContainText('BUR-A');
  await card.getByRole('link', { name: 'Torna alla scheda' }).click();
  await expect(page).toHaveURL(cardHref + '?q=BUR-B');
  await expect(card.getByTestId('stock-answer-selected-lot')).toHaveCount(0);
  await page.context().close();
});

test('Q6 · uno scarto rifiutato richiede di ricontrollare il residuo se un collega ha usato il lotto', async ({ browser }) => {
  const page = await ownerPage(browser);
  const other = await page.context().newPage();
  const prepare = async (target: Page, amount: string) => {
    // Anche i vecchi indirizzi arrivano alla scheda con ingrediente e scarto già scelti.
    await openPage(target, `/inventory/movement?tipo=waste&ingrediente=${burro}`);
    await expect(target).toHaveURL(url => url.pathname === `/inventory/scheda/materia/${burro}`
      && url.searchParams.get('pannello') === 'nuovo-movimento' && url.searchParams.get('tipo') === 'waste');
    await expect(target.locator('#movement-ingredientProductId')).toHaveValue(burro);
    await expect(target.locator('#movement-movementType')).toHaveValue('waste');
    await target.locator('#movement-batchId').selectOption(lotA);
    await target.locator('#movement-quantityDelta').fill(amount);
  };
  const submit = (target: Page) => target.getByRole('button', { name: 'Registra scarto' });
  const useQuarter = async () => {
    await prepare(other, '0.25');
    await submit(other).click();
    await expect(other.getByTestId('stock-exit-outcome')).toContainText('lotto BUR-A');
  };

  expect(lot(lotA)).toBe(0.5);
  await prepare(page, '0.5');
  await useQuarter();
  await submit(page).click();
  const check = page.getByRole('button', { name: 'Ho verificato il nuovo residuo' });
  await expect(check).toBeVisible();
  await expect(page.locator('#movement-batchId')).toHaveValue(lotA);
  await expect(submit(page)).toBeDisabled();
  await check.click();
  await page.locator('#movement-quantityDelta').fill('0.25');
  await expect(submit(page)).toBeEnabled();

  await useQuarter();
  await submit(page).click();
  await expect(page.getByText(/Il lotto scelto non è più disponibile/u)).toBeVisible();
  await expect(submit(page)).toBeDisabled();
  expect(lot(lotA)).toBe(0);
  expect(stock(burro)).toBe(3);
  await page.context().close();
});
