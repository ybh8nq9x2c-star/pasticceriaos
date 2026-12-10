// =============================================================================
// 995 · Banco: «Quanti pezzi posso vendere adesso tenendo da parte quelli dei ritiri di oggi?»
// (O-01 dell'analisi delle automazioni del turno).
//
// Gira dopo la 994, sul secondo titolare del seed, in una pasticceria NUOVA (i registri sono append-only: ogni
// caso ha la sua ricetta, così i saldi non si mescolano). A fine spec il titolare torna alla sua. Solo stack
// locale, dati sintetici.
//
//   Brioche L1    70 a banco · ritiri di oggi 30 + 24 + 12 + 6 = 72 (più 20 annullate)
//   Cornetto L1   10 a banco · 12 prenotate · piano di oggi con una dose da 20 ancora da sfornare
//   Crostata L1   20 a banco · 12 prenotate → 8 passano senza avviso
//   Bigné L1      20 a banco · 12 prenotate → 9 chiedono conferma
//   Sfoglia L1    20 a banco · un ritiro pronto da 6 (consegnato nella prova) e uno da 6
//   Pandolce L1   20 a banco · 12 prenotate → due casse sulla stessa pagina
// =============================================================================
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { S3_PROFILES } from '../helpers/accounts';
import { hasHorizontalOverflow, snap } from '../helpers/audit';
import { login } from '../helpers/flows';
import { db, homeFixturesAvailable } from '../helpers/home-fixtures';

test.describe.configure({ mode: 'serial' });

/** Schermata del telefono così come si vede (solo la finestra, non la pagina intera). */
const phoneShot = (page: Page, name: string) => page.screenshot({ path: path.join(__dirname, '..', 'artifacts', 'screenshots', `${name}.png`) });

const who = S3_PROFILES.titolare2;
const HOME_ORG = 'Pasticceria Due E2E';
const orgId = randomUUID();
const supplierId = randomUUID();
const farina = randomUUID();
const R = { brioche: randomUUID(), cornetto: randomUUID(), crostata: randomUUID(), bigne: randomUUID(), sfoglia: randomUUID(), pandolce: randomUUID() };
const NAME: Record<keyof typeof R, string> = { brioche: 'Brioche L1', cornetto: 'Cornetto L1', crostata: 'Crostata L1', bigne: 'Bigné L1', sfoglia: 'Sfoglia L1', pandolce: 'Pandolce L1' };
let ownerId = '';
let homeOrgId = '';

const TODAY = `(now() at time zone 'Europe/Rome')::date`;
const banco = (recipe: string) => Number(db(`select coalesce((select current_quantity from public.finished_goods_levels where organization_id = '${orgId}' and recipe_id = '${recipe}'), 0)`));
const moves = (recipe: string, type: string) => db(`select coalesce(string_agg(trim_scale(quantity_delta)::text, ',' order by created_at), '') from public.finished_goods_movements where organization_id = '${orgId}' and recipe_id = '${recipe}' and movement_type = '${type}'`);
/** Stato e pezzi di ogni prenotazione, per cliente: una vendita al banco non deve cambiarli. */
const bookings = () => db(`select coalesce(string_agg(o.customer_name || ':' || o.status || ':' || (select sum(quantity) from public.customer_order_items i where i.customer_order_id = o.id), ' | ' order by o.customer_name), '') from public.customer_orders o where o.organization_id = '${orgId}'`);
const salesOf = (recipe: string) => Number(db(`select count(distinct l.sale_id) from public.sale_lines l where l.organization_id = '${orgId}' and l.recipe_id = '${recipe}'`));

function load(recipe: string, pieces: number): void {
  db(`insert into public.finished_goods_movements (organization_id, recipe_id, movement_type, quantity_delta, notes, performed_by)
      values ('${orgId}', '${recipe}', 'production_output', ${pieces}, 'fixture L1', '${ownerId}')`);
}
function book(customer: string, time: string, recipe: string | null, pieces: number, status = 'confirmed', description = 'Voce L1'): string {
  const id = randomUUID();
  db(`insert into public.customer_orders (id, organization_id, customer_name, pickup_date, pickup_time, notes, status, created_by)
        values ('${id}', '${orgId}', '${customer}', ${TODAY}, '${time}', 'fixture L1', '${status}', '${ownerId}');
      insert into public.customer_order_items (customer_order_id, recipe_id, description, quantity, sort_order)
        values ('${id}', ${recipe ? `'${recipe}'` : 'null'}, '${description}', ${pieces}, 0)`);
  return id;
}

async function ownerPage(browser: Browser, viewport = { width: 1440, height: 900 }): Promise<Page> {
  const ctx = await browser.newContext({ viewport, locale: 'it-IT', timezoneId: 'Europe/Rome', hasTouch: viewport.width < 500, isMobile: viewport.width < 500 });
  const page = await ctx.newPage();
  await login(page, who!.email, who!.password);
  return page;
}

/** Apre il Banco e sceglie il prodotto nella vendita rapida (variante compatta: una tessera alla volta). */
async function openTile(page: Page, recipe: string) {
  await page.goto('/banco');
  const sale = page.getByTestId('quick-sale');
  await expect(sale).toBeVisible();
  await sale.getByLabel('Prodotto').selectOption(recipe);
  return sale;
}
async function expectFacts(page: Page, onHand: string, reserved: string, free: string) {
  const sale = page.getByTestId('quick-sale');
  await expect(sale.getByTestId('quick-sale-on-hand')).toContainText(onHand);
  await expect(sale.getByTestId('quick-sale-reserved')).toContainText(reserved);
  await expect(sale.getByTestId('quick-sale-free')).toContainText(free);
}
async function tap(page: Page, times: number) {
  const tile = page.getByTestId('quick-sale-tile');
  for (let i = 0; i < times; i++) await tile.click();
}

test.beforeAll(() => {
  test.skip(!who, 'secondo titolare non nel seed (E2E_OWNER2_*)');
  test.skip(!homeFixturesAvailable, 'preparazione sintetica solo sullo stack E2E locale');
  ownerId = db(`select id from auth.users where lower(email) = lower('${who!.email}')`);
  homeOrgId = db(`select id from public.organizations where name = '${HOME_ORG}'`);
  expect(ownerId).toMatch(/^[0-9a-f-]{36}$/);
  expect(homeOrgId).toMatch(/^[0-9a-f-]{36}$/);
  const recipes = (Object.keys(R) as (keyof typeof R)[]).map((k) => `('${R[k]}', '${orgId}', '${NAME[k]}', 'Fixture L1', 20, 20, 'pz')`).join(', ');
  const usage = Object.values(R).map((id) => `('${id}', '${farina}', 1, 'kg', 0)`).join(', ');
  db(`insert into public.organizations (id, name, slug, city, account_type) values ('${orgId}', 'Pasticceria L1 E2E', 'e2e-l1-${orgId.slice(0, 8)}', 'Torino', 'customer');
      update public.org_members set organization_id = '${orgId}', role = 'owner' where user_id = '${ownerId}';
      insert into public.suppliers (id, organization_id, name, email) values ('${supplierId}', '${orgId}', 'Molino L1 E2E', 'molino.l1@example.test');
      insert into public.ingredient_products (id, organization_id, supplier_id, name, unit) values ('${farina}', '${orgId}', '${supplierId}', 'Farina L1', 'kg');
      insert into public.inventory_movements (organization_id, ingredient_product_id, movement_type, quantity_delta, unit, notes, performed_by)
        values ('${orgId}', '${farina}', 'initial_stock', 50, 'kg', 'fixture L1', '${ownerId}');
      insert into public.recipes (id, organization_id, name, category, base_portions, yield_quantity, yield_unit) values ${recipes};
      insert into public.recipe_ingredients (recipe_id, ingredient_product_id, quantity, unit, sort_order) values ${usage};`);

  load(R.brioche, 70);
  book('Bar Centrale (prova)', '07:30', R.brioche, 30);
  book('Hotel Roma (prova)', '08:00', R.brioche, 24);
  book('Sig.ra Bianchi (prova)', '08:30', R.brioche, 12);
  book('Sig. Verdi (prova)', '09:00', R.brioche, 6, 'pending');
  book('Sig. Neri (prova)', '08:00', R.brioche, 20, 'cancelled');

  load(R.cornetto, 10);
  book('Caffè Sole (prova)', '10:00', R.cornetto, 12);
  const planId = randomUUID();
  db(`insert into public.production_plans (id, organization_id, plan_date, status, notes, created_by) values ('${planId}', '${orgId}', ${TODAY}, 'in_progress', 'fixture L1', '${ownerId}');
      insert into public.production_plan_items (production_plan_id, recipe_id, batch_count, sort_order) values ('${planId}', '${R.cornetto}', 1, 0)`);

  load(R.crostata, 20);
  book('Trattoria Pino (prova)', '11:00', R.crostata, 12);
  load(R.bigne, 20);
  book('Sig.ra Gallo (prova)', '11:30', R.bigne, 12);
  load(R.sfoglia, 20);
  load(R.pandolce, 20);
  book('Circolo Arci (prova)', '12:00', R.pandolce, 12);
  expect(banco(R.brioche)).toBe(70);
});

test.afterAll(() => {
  if (ownerId && homeOrgId) db(`update public.org_members set organization_id = '${homeOrgId}', role = 'owner' where user_id = '${ownerId}'`);
});

test('L1 · telefono: 70 a banco, 72 per i ritiri → zero liberi e 2 mancanti; 1 pezzo con «Vendi comunque» → 69 e 3 mancanti, un solo movimento', async ({ browser }) => {
  const page = await ownerPage(browser, { width: 390, height: 844 });
  const sale = await openTile(page, R.brioche);
  await expectFacts(page, '70', '72', '0');
  await expect(sale.getByTestId('quick-sale-note')).toHaveText('Mancano 2 pz per il ritiro delle 09:00, Sig. Verdi (prova).');
  await expect(sale.getByTestId('quick-sale-note')).toBeVisible();
  expect(await hasHorizontalOverflow(page)).toBe(false);
  await phoneShot(page, 'L1-banco-telefono-liberi');
  const before = bookings();

  await tap(page, 1);
  await expect(sale.getByTestId('quick-sale-over')).toContainText('1 pezzo oltre i liberi');
  // Il tetto di sei gesti del Banco (F0b) regge: la riga in più è testo.
  expect(await page.locator('.f0b-page').locator(':is(a[href], button:not([disabled]), summary):visible').count()).toBeLessThanOrEqual(6);
  await page.getByTestId('quick-sale-submit').click();
  const warning = page.getByTestId('quick-sale-warning');
  await expect(warning).toBeVisible({ timeout: 45_000 });
  await expect(page.getByRole('dialog')).toHaveAccessibleName('Questi pezzi sono per i ritiri di oggi');
  await expect(warning).toContainText('Brioche L1: 1 pz oltre i liberi. A banco 70 · per i ritiri 72 · liberi ora 0.');
  await expect(warning).toContainText('ai ritiri mancheranno 3 pz');
  // Il foglio dal basso finisce di entrare (200 ms) prima dello scatto.
  await expect(page.getByRole('button', { name: 'Vendi comunque' })).toBeInViewport();
  await page.waitForTimeout(400);
  await phoneShot(page, 'L1-banco-telefono-avviso');
  // L'avviso non ha scritto nulla.
  expect(moves(R.brioche, 'sale_deduction')).toBe('');

  await page.getByRole('button', { name: 'Vendi comunque' }).click();
  await expect(page.getByTestId('quick-sale-outcome')).toContainText('Vendita registrata', { timeout: 45_000 });
  await expect(page.getByTestId('quick-sale-outcome')).toContainText('oltre i pezzi liberi');
  expect(banco(R.brioche)).toBe(69);
  expect(moves(R.brioche, 'sale_deduction')).toBe('-1');
  expect(bookings()).toBe(before);
  expect(db(`select notes from public.sales where organization_id = '${orgId}' and external_sale_id like 'banco-%'`)).toContain('Vendi comunque: Brioche L1 1 oltre i liberi (a banco 70, per i ritiri 72, mancanti dopo 3)');
  await expectFacts(page, '69', '72', '0');
  await expect(sale.getByTestId('quick-sale-note')).toContainText('Mancano 3 pz');
  await phoneShot(page, 'L1-banco-telefono-dopo');
  await page.context().close();
});

test('L2 · 10 a banco, 12 prenotate, 20 da sfornare → zero liberi ora; i 20 contano solo dopo la sfornata registrata', async ({ browser }) => {
  const page = await ownerPage(browser);
  const sale = await openTile(page, R.cornetto);
  await expectFacts(page, '10', '12', '0');
  await expect(sale.getByTestId('quick-sale-note')).toContainText('Mancano 2 pz');
  // La sfornata effettiva, dal percorso normale di Produzione.
  await page.goto(`/production?registra=1&recipe=${R.cornetto}`);
  const section = page.getByTestId('produced-section');
  await section.getByLabel('Dosi fatte').fill('1');
  await expect(section.getByTestId('produced-expected')).toHaveText('20');
  await section.getByTestId('produced-submit').click();
  await expect(section.getByTestId('produced-outcome')).toBeVisible({ timeout: 45_000 });
  expect(banco(R.cornetto)).toBe(30);
  await openTile(page, R.cornetto);
  await expectFacts(page, '30', '12', '18');
  await expect(page.getByTestId('quick-sale-note')).toHaveCount(0);
  await page.context().close();
});

test('L3 · 20 a banco, 12 prenotate: 8 pezzi passano senza avviso; 9 chiedono conferma e «Annulla» non scrive nulla', async ({ browser }) => {
  const page = await ownerPage(browser);
  await openTile(page, R.crostata);
  await expectFacts(page, '20', '12', '8');
  await tap(page, 8);
  await expect(page.getByTestId('quick-sale-over')).toHaveCount(0);
  await page.getByTestId('quick-sale-submit').click();
  await expect(page.getByTestId('quick-sale-outcome')).toContainText('Vendita registrata', { timeout: 45_000 });
  await expect(page.getByTestId('quick-sale-warning')).toHaveCount(0);
  expect(banco(R.crostata)).toBe(12);
  expect(moves(R.crostata, 'sale_deduction')).toBe('-8');

  await openTile(page, R.bigne);
  await expectFacts(page, '20', '12', '8');
  await tap(page, 9);
  await expect(page.getByTestId('quick-sale-over')).toContainText('1 pezzo oltre i liberi');
  await page.getByTestId('quick-sale-submit').click();
  const warning = page.getByTestId('quick-sale-warning');
  await expect(warning).toContainText('Bigné L1: 1 pz oltre i liberi. A banco 20 · per i ritiri 12 · liberi ora 8.', { timeout: 45_000 });
  await expect(warning).toContainText('ai ritiri mancherà 1 pz per il ritiro delle 11:30');
  await page.getByRole('button', { name: 'Annulla' }).click();
  await expect(warning).toHaveCount(0);
  expect(moves(R.bigne, 'sale_deduction')).toBe('');
  expect(banco(R.bigne)).toBe(20);
  // Il carrello è rimasto: tolgo un pezzo e la stessa vendita passa senza avviso.
  await page.getByRole('button', { name: 'Bigné L1: togli un pezzo' }).click();
  await page.getByTestId('quick-sale-submit').click();
  await expect(page.getByTestId('quick-sale-outcome')).toContainText('Vendita registrata', { timeout: 45_000 });
  expect(moves(R.bigne, 'sale_deduction')).toBe('-8');
  await page.context().close();
});

test('L4 · ritiro consegnato: senza vendita il registro conta ancora i pezzi (si dice); con la vendita non si tolgono due volte; l\'annullata libera', async ({ browser }) => {
  const delivered = book('Sig.ra Conti (prova)', '08:30', R.sfoglia, 6, 'ready');
  const open = book('Sig. Riva (prova)', '09:00', R.sfoglia, 6);
  const page = await ownerPage(browser);
  await openTile(page, R.sfoglia);
  // «Pronto» non toglie pezzi dal saldo: restano a banco e restano destinati.
  await expectFacts(page, '20', '12', '8');

  // «Consegnato» dal percorso normale, poi «Annulla» sulla vendita proposta: nessun movimento.
  await page.goto('/customers');
  await page.getByRole('button', { name: /Consegnato/ }).click();
  await page.waitForURL(/\/sales\/new\?ordine=/, { timeout: 45_000 });
  expect(db(`select status from public.customer_orders where id = '${delivered}'`)).toBe('delivered');
  expect(banco(R.sfoglia)).toBe(20);
  await page.getByRole('link', { name: 'Annulla' }).click();
  await openTile(page, R.sfoglia);
  await expectFacts(page, '20', '6', '14');
  await expect(page.getByTestId('quick-sale-uncertain')).toContainText('almeno 6 pz sono usciti senza una vendita');
  await snap(page, 'L4-banco-consegnato-senza-vendita');

  // La vendita del ritiro registrata dal suo form: il saldo scende una volta sola.
  await page.goto(`/sales/new?ordine=${delivered}`);
  await page.getByRole('button', { name: 'Registra vendita' }).click();
  await expect.poll(() => banco(R.sfoglia), { timeout: 45_000 }).toBe(14);
  expect(moves(R.sfoglia, 'sale_deduction')).toBe('-6');
  await openTile(page, R.sfoglia);
  await expectFacts(page, '14', '6', '8');
  await expect(page.getByTestId('quick-sale-uncertain')).toHaveCount(0);

  // Prenotazione annullata: i suoi pezzi tornano liberi, il saldo non cambia.
  db(`update public.customer_orders set status = 'cancelled' where id = '${open}'`);
  await openTile(page, R.sfoglia);
  await expectFacts(page, '14', '0', '14');
  expect(banco(R.sfoglia)).toBe(14);
  await page.context().close();
});

test('L5 · seconda cassa e doppia conferma: il server avvisa con i numeri di adesso, la conferma vale per ciò che si è visto, una vendita sola', async ({ browser }) => {
  const first = await ownerPage(browser);
  const second = await ownerPage(browser);
  await openTile(first, R.pandolce);
  await expectFacts(first, '20', '12', '8');
  const before = bookings();

  // La seconda cassa vende 5 pezzi mentre la prima pagina resta aperta.
  await openTile(second, R.pandolce);
  await tap(second, 5);
  await second.getByTestId('quick-sale-submit').click();
  await expect(second.getByTestId('quick-sale-outcome')).toContainText('Vendita registrata', { timeout: 45_000 });
  expect(banco(R.pandolce)).toBe(15);

  // Prima cassa: per la pagina 8 pezzi sono liberi, per il server ne restano 3.
  await tap(first, 8);
  await expect(first.getByTestId('quick-sale-over')).toHaveCount(0);
  await first.getByTestId('quick-sale-submit').click();
  const warning = first.getByTestId('quick-sale-warning');
  await expect(warning).toContainText('Pandolce L1: 5 pz oltre i liberi. A banco 15 · per i ritiri 12 · liberi ora 3.', { timeout: 45_000 });
  expect(moves(R.pandolce, 'sale_deduction')).toBe('-5');

  // Mentre si decide, la seconda cassa ne vende un altro: «Vendi comunque» non vale più per quei numeri.
  await tap(second, 1);
  await second.getByTestId('quick-sale-submit').click();
  await expect.poll(() => banco(R.pandolce), { timeout: 45_000 }).toBe(14);
  await first.getByRole('button', { name: 'Vendi comunque' }).click();
  await expect(warning).toContainText('La situazione è cambiata mentre decidevi', { timeout: 45_000 });
  await expect(warning).toContainText('A banco 14 · per i ritiri 12 · liberi ora 2.');
  expect(moves(R.pandolce, 'sale_deduction')).toBe('-5,-1');

  // Conferma premuta due volte: una vendita, un movimento.
  await first.getByRole('button', { name: 'Vendi comunque' }).dblclick();
  await expect(first.getByTestId('quick-sale-outcome')).toContainText('Vendita registrata', { timeout: 45_000 });
  expect(banco(R.pandolce)).toBe(6);
  expect(moves(R.pandolce, 'sale_deduction')).toBe('-5,-1,-8');
  expect(salesOf(R.pandolce)).toBe(3);
  expect(bookings()).toBe(before);
  await expectFacts(first, '6', '12', '0');
  await expect(first.getByTestId('quick-sale-note')).toContainText('Mancano 6 pz');
  await first.context().close();
  await second.context().close();
});

test('L6 · voce di un ritiro senza ricetta: non è di nessun prodotto, e la sezione lo dice', async ({ browser }) => {
  book('Sig.ra Rossi (prova)', '16:00', null, 4, 'confirmed', 'Brioche alla crema');
  const page = await ownerPage(browser);
  await openTile(page, R.brioche);
  await expectFacts(page, '69', '72', '0');
  const note = page.getByTestId('quick-sale-unlinked');
  await expect(note).toContainText('«Brioche alla crema» di Sig.ra Rossi (prova) (4 pz, alle 16:00)');
  await expect(note).toContainText('i pezzi liberi potrebbero essere meno');
  await page.context().close();
});

test('L6b · ritiri di oggi illeggibili: la tessera non scrive «per i ritiri 0», e la vendita chiede conferma dicendo che il dato manca', async ({ browser }) => {
  const page = await ownerPage(browser);
  db('revoke select on public.customer_orders from authenticated');
  try {
    const sale = await openTile(page, R.crostata);
    await expectFacts(page, '12', '?', '?');
    await expect(sale.getByTestId('quick-sale-note')).toHaveText('Ritiri di oggi non letti: non so quanti pezzi sono liberi.');
    await expect(page.locator('[data-testid="source-stamp"][data-section="vendita-rapida"]')).toHaveAttribute('data-state', 'partial');
    await tap(page, 1);
    await page.getByTestId('quick-sale-submit').click();
    const warning = page.getByTestId('quick-sale-warning');
    await expect(warning).toContainText('Non riesco a leggere i ritiri di oggi', { timeout: 45_000 });
    await expect(page.getByRole('dialog')).toHaveAccessibleName('Non so se questi pezzi sono liberi');
    await page.getByRole('button', { name: 'Annulla' }).click();
    expect(moves(R.crostata, 'sale_deduction')).toBe('-8');
  } finally {
    db('grant select on public.customer_orders to authenticated');
  }
  await page.context().close();
});

test('L7 · regime POS: nessuna vendita dal Banco, ma i pezzi liberi restano da leggere prima dello scontrino', async ({ browser }) => {
  db(`update public.organizations set sales_regime = 'pos', sales_regime_since = now() where id = '${orgId}'`);
  const page = await ownerPage(browser, { width: 390, height: 844 });
  await page.goto('/banco');
  await expect(page.getByTestId('banco-pos-sales')).toContainText('Ogni vendita nasce dallo scontrino');
  await expect(page.getByTestId('quick-sale')).toHaveCount(0);
  const free = page.getByTestId('banco-pos-free');
  await expect(free).toContainText('La cassa non conosce le prenotazioni');
  const row = free.getByTestId('banco-pos-free-row').filter({ hasText: 'Brioche L1' });
  await expect(row).toContainText('A banco 69');
  await expect(row).toContainText('Per i ritiri 72');
  await expect(row).toContainText('Liberi ora 0');
  await expect(row).toContainText('Mancano 3 pz');
  expect(await hasHorizontalOverflow(page)).toBe(false);
  await snap(page, 'L7-banco-pos-liberi');
  db(`update public.organizations set sales_regime = 'manual', sales_regime_since = null where id = '${orgId}'`);
  await page.context().close();
});
