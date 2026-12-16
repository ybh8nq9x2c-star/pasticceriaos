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
//   Sfoglia L1    20 a banco · un ritiro da 6 consegnato SENZA vendita e uno da 6 ancora prenotato → carrello da 9
//   Ciambella L1  20 a banco · un ritiro da 6 consegnato CON la sua vendita e uno da 6 (caso inverso)
//   Krapfen L1    20 a banco · due ritiri da 6: uno cambia fascia mentre si decide
//   Maritozzo L1  20 a banco · 12 prenotate → pagina rimasta aperta al cambio di data
//
// Che cosa NON può provare: l'orologio del server non si sposta, quindi «subito dopo la mezzanotte italiana» è
// provato nei test unitari (counter-service.test.ts, con TZ=UTC); qui la pagina rimasta aperta è simulata
// consegnando al telefono il documento con la giornata di ieri (L4d): da lì richieste e risposte sono quelle vere.
//   Pandolce L1   20 a banco · 12 prenotate → due casse sulla stessa pagina
// =============================================================================
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { openPage } from '../helpers/open-page';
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
const R = { brioche: randomUUID(), cornetto: randomUUID(), crostata: randomUUID(), bigne: randomUUID(), sfoglia: randomUUID(), pandolce: randomUUID(), ciambella: randomUUID(), krapfen: randomUUID(), maritozzo: randomUUID() };
const NAME: Record<keyof typeof R, string> = { brioche: 'Brioche L1', cornetto: 'Cornetto L1', crostata: 'Crostata L1', bigne: 'Bigné L1', sfoglia: 'Sfoglia L1', pandolce: 'Pandolce L1', ciambella: 'Ciambella L1', krapfen: 'Krapfen L1', maritozzo: 'Maritozzo L1' };
let ownerId = '';
let homeOrgId = '';

const TODAY = `(now() at time zone 'Europe/Rome')::date`;
const banco = (recipe: string) => Number(db(`select coalesce((select current_quantity from public.finished_goods_levels where organization_id = '${orgId}' and recipe_id = '${recipe}'), 0)`));
const moves = (recipe: string, type: string) => db(`select coalesce(string_agg(trim_scale(quantity_delta)::text, ',' order by created_at), '') from public.finished_goods_movements where organization_id = '${orgId}' and recipe_id = '${recipe}' and movement_type = '${type}'`);
/** Stato e pezzi di ogni prenotazione, per cliente: una vendita al banco non deve cambiarli. */
const bookings = () => db(`select coalesce(string_agg(o.customer_name || ':' || o.status || ':' || (select sum(quantity) from public.customer_order_items i where i.customer_order_id = o.id), ' | ' order by o.customer_name), '') from public.customer_orders o where o.organization_id = '${orgId}'`);
/** Chiave e nota di ogni vendita del prodotto, in ordine: «banco-…» = vendita rapida. */
const saleNotes = (recipe: string) => db(`select coalesce(string_agg(case when s.external_sale_id like 'banco-%' then 'rapida' else 'form' end || ': ' || coalesce(s.notes, ''), ' || ' order by s.created_at), '') from public.sales s where s.organization_id = '${orgId}' and exists (select 1 from public.sale_lines l where l.sale_id = s.id and l.recipe_id = '${recipe}')`);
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
  await openPage(page, '/banco');
  const sale = page.getByTestId('quick-sale');
  await expect(sale).toBeVisible();
  await sale.getByLabel('Prodotto').selectOption(recipe);
  return sale;
}
/** I tre numeri della tessera, testo ESATTO («14» non passa su «da 8 a 14»). `doubt` = c'è la parola «incerto». */
async function expectFacts(page: Page, onHand: string, reserved: string, free: string, doubt = false) {
  const sale = page.getByTestId('quick-sale');
  await expect(sale.getByTestId('quick-sale-on-hand-value')).toHaveText(onHand);
  await expect(sale.getByTestId('quick-sale-reserved-value')).toHaveText(reserved);
  await expect(sale.getByTestId('quick-sale-free-value')).toHaveText(free);
  await expect(sale.getByTestId('quick-sale-free-doubt')).toHaveCount(doubt ? 1 : 0);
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
  load(R.ciambella, 20);
  load(R.krapfen, 20);
  load(R.maritozzo, 20);
  book('Bar Stazione (prova)', '13:00', R.maritozzo, 12);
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
  await expect(page.getByTestId('quick-sale-outcome')).toContainText('Confermata con «Vendi comunque»');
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
  await expect(page.getByTestId('reservation-facts').filter({ hasText: 'Riservati 10 su 12' })).toContainText('Liberi ora 0');
  await openPage(page, '/production');
  const projection = page.getByRole('region', { name: 'Pezzi per i ritiri di oggi' }).getByRole('listitem').filter({ hasText: 'Cornetto L1' });
  await expect(projection).toContainText('Riservati 10 su 12');
  await expect(projection).toContainText('a fine piano 18 pz liberi');
  // La sfornata effettiva, dal percorso normale di Produzione.
  await openPage(page, `/production?registra=1&recipe=${R.cornetto}`);
  const section = page.getByTestId('produced-section');
  await section.getByLabel('Dosi fatte').fill('1');
  await expect(section.getByTestId('produced-expected')).toHaveText('20');
  await section.getByTestId('produced-submit').click();
  await expect(section.getByTestId('produced-outcome')).toBeVisible({ timeout: 45_000 });
  expect(banco(R.cornetto)).toBe(30);
  await openTile(page, R.cornetto);
  await expectFacts(page, '30', '12', '18');
  await expect(page.getByTestId('reservation-facts').filter({ hasText: 'A banco 30' })).toContainText('Riservati 12 su 12');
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

const UNSOLD_NOTE = 'Liberi incerti: oggi risultano consegnati 6 pz e vendite che possono essere dei ritiri per 0 pz. Se i pezzi consegnati sono usciti dal banco senza una vendita, i liberi sono 8. Se la vendita del ritiro non è stata registrata, registrala.';
const NINE_WARNING = 'Sfoglia L1: non è certo che 9 pz siano liberi. Secondo il registro: a banco 20 · per i ritiri 6 · liberi 14. Ma oggi risultano consegnati 6 pz e vendite che possono essere dei ritiri per 0 pz: se i pezzi consegnati sono usciti dal banco senza una vendita, i liberi sono 8, e vendendo 9 pz ai ritiri mancherà 1 pz per il ritiro delle 09:00, Sig. Riva (prova).';

test('L4 · telefono: 20 a registro, 6 consegnati senza vendita, 6 prenotati → «da 8 a 14, incerto»; 9 pezzi chiedono una scelta; il dubbio non sparisce vendendo', async ({ browser }) => {
  const delivered = book('Sig.ra Conti (prova)', '08:30', R.sfoglia, 6, 'ready');
  book('Sig. Riva (prova)', '09:00', R.sfoglia, 6);
  const page = await ownerPage(browser, { width: 390, height: 844 });
  const sale = await openTile(page, R.sfoglia);
  // «Pronto» non toglie pezzi dal saldo: restano a banco e restano destinati.
  await expectFacts(page, '20', '12', '8');

  // Annullando prima della conferma restano sia lo stato pronto sia la riserva.
  await openPage(page, '/customers');
  await page.getByRole('link', { name: 'Consegna e vendita', exact: true }).click();
  await page.waitForURL(/\/sales\/new\?ordine=/, { timeout: 45_000 });
  expect(db(`select status from public.customer_orders where id = '${delivered}'`)).toBe('ready');
  await page.getByRole('link', { name: 'Annulla' }).click();
  expect(banco(R.sfoglia)).toBe(20);
  expect(moves(R.sfoglia, 'sale_deduction')).toBe('');

  await openTile(page, R.sfoglia);
  await expectFacts(page, '20', '12', '8');
  // Simula un vecchio ritiro rimasto senza vendita prima della 146.
  db(`update public.customer_orders set status='delivered' where id='${delivered}'`);
  // I due dati certi restano leggibili (saldo 20, ancora prenotati 6); i liberi sono un intervallo, non «14».
  await openTile(page, R.sfoglia);
  await expectFacts(page, '20', '6', 'da 8 a 14', true);
  await expect(sale.getByTestId('quick-sale-uncertain')).toHaveText(UNSOLD_NOTE);
  await expect(sale.getByTestId('quick-sale-uncertain')).toBeVisible();
  expect(await hasHorizontalOverflow(page)).toBe(false);
  await phoneShot(page, 'L4-banco-telefono-liberi-incerti');
  const before = bookings();

  // Il tentativo di vendere 9 pezzi: prima erano «14 liberi» e passava; ora chiede, e non scrive.
  await tap(page, 9);
  await expect(sale.getByTestId('quick-sale-over')).toHaveText('1 pezzo oltre i liberi certi: potrebbero servire ai ritiri.');
  await page.getByTestId('quick-sale-submit').click();
  const warning = page.getByTestId('quick-sale-warning');
  await expect(warning).toBeVisible({ timeout: 45_000 });
  await expect(page.getByRole('dialog')).toHaveAccessibleName('Non è certo che questi pezzi siano liberi');
  await expect(warning).toContainText(NINE_WARNING);
  await expect(page.getByRole('button', { name: 'Vendi comunque' })).toBeInViewport();
  await page.waitForTimeout(400);
  await phoneShot(page, 'L4-banco-telefono-avviso-9-pezzi');
  expect(moves(R.sfoglia, 'sale_deduction')).toBe('');
  await page.getByRole('button', { name: 'Annulla' }).click();
  await expect(warning).toHaveCount(0);
  expect(moves(R.sfoglia, 'sale_deduction')).toBe('');
  expect(banco(R.sfoglia)).toBe(20);
  expect(salesOf(R.sfoglia)).toBe(0);

  // Stesso carrello, di nuovo «Registra vendita»: lo stesso avviso, e questa volta la scelta esplicita.
  await page.getByTestId('quick-sale-submit').click();
  await expect(warning).toContainText(NINE_WARNING, { timeout: 45_000 });
  await page.getByRole('button', { name: 'Vendi comunque' }).click();
  await expect(page.getByTestId('quick-sale-outcome')).toContainText('Vendita registrata', { timeout: 45_000 });
  // Un solo movimento, nessuna correzione automatica del magazzino, prenotazioni intatte.
  expect(moves(R.sfoglia, 'sale_deduction')).toBe('-9');
  expect(db(`select string_agg(distinct movement_type::text, ',' order by movement_type::text) from public.finished_goods_movements where organization_id = '${orgId}' and recipe_id = '${R.sfoglia}'`)).toBe('production_output,sale_deduction');
  expect(banco(R.sfoglia)).toBe(11);
  expect(bookings()).toBe(before);
  expect(saleNotes(R.sfoglia)).toBe('rapida: Vendita al banco. Vendi comunque: Sfoglia L1 9 con liberi incerti (a banco 20, per i ritiri 6, consegnati oggi 6, vendite possibili dei ritiri 0, liberi da 8 a 14, mancanti dopo fino a 1).');

  // Le vendite rapide sono al passaggio: non «pagano» il ritiro consegnato. La tessera resta coerente con l'avviso.
  await expectFacts(page, '11', '6', 'da 0 a 5', true);
  await expect(sale.getByTestId('quick-sale-uncertain')).toContainText('i liberi sono 0 e ai ritiri manca 1 pz per il ritiro delle 09:00, Sig. Riva (prova)');
  await phoneShot(page, 'L4-banco-telefono-dopo-vendi-comunque');
  await tap(page, 1);
  await page.getByTestId('quick-sale-submit').click();
  await expect(warning).toContainText('Sfoglia L1: non è certo che 1 pz siano liberi.', { timeout: 45_000 });
  await page.getByRole('button', { name: 'Annulla' }).click();
  expect(moves(R.sfoglia, 'sale_deduction')).toBe('-9');

  // Si registra la vendita del ritiro dal suo form: i totali tornano, il dubbio sparisce e il registro dice il vero.
  await openPage(page, `/sales/new?ordine=${delivered}`);
  // La prenotazione non conteneva il prezzo. Il ritiro richiede un totale prima della vendita.
  await expect(page.getByRole('button', { name: 'Registra vendita' })).toBeDisabled();
  await page.getByLabel('Prezzo unitario').fill('2.50');
  await expect(page.getByTestId('pickup-sale-due')).toContainText('15,00');
  await page.getByRole('button', { name: 'Registra vendita' }).click();
  await expect.poll(() => banco(R.sfoglia), { timeout: 45_000 }).toBe(5);
  expect(moves(R.sfoglia, 'sale_deduction')).toBe('-9,-6');
  await openTile(page, R.sfoglia);
  await expectFacts(page, '5', '6', '0');
  await expect(sale.getByTestId('quick-sale-uncertain')).toHaveCount(0);
  await expect(sale.getByTestId('quick-sale-note')).toHaveText('Manca 1 pz per il ritiro delle 09:00, Sig. Riva (prova).');
  await page.context().close();
});

test('L4b · caso inverso: la vendita del ritiro è registrata, il saldo è già sceso e i 6 pezzi non si tolgono una seconda volta; vendite al passaggio; l\'annullata libera', async ({ browser }) => {
  const delivered = book('Sig.ra Fabbri (prova)', '08:30', R.ciambella, 6, 'ready');
  const open = book('Sig. Costa (prova)', '09:00', R.ciambella, 6);
  const page = await ownerPage(browser);
  // Stato e vendita si registrano alla stessa conferma.
  await openPage(page, '/customers');
  await page.getByRole('link', { name: 'Consegna e vendita', exact: true }).click();
  await page.waitForURL(/\/sales\/new\?ordine=/, { timeout: 45_000 });
  expect(db(`select status from public.customer_orders where id = '${delivered}'`)).toBe('ready');
  await page.getByLabel('Prezzo unitario').fill('1.50');
  await page.getByRole('button', { name: 'Consegna e registra vendita' }).click();
  await expect.poll(() => banco(R.ciambella), { timeout: 45_000 }).toBe(14);
  expect(db(`select status from public.customer_orders where id = '${delivered}'`)).toBe('delivered');
  expect(db(`select count(*) from public.customer_payments where order_id = '${delivered}'`)).toBe('0');
  expect(moves(R.ciambella, 'sale_deduction')).toBe('-6');

  const sale = await openTile(page, R.ciambella);
  await expectFacts(page, '14', '6', '8');
  await expect(sale.getByTestId('quick-sale-uncertain')).toHaveCount(0);

  // Vendite al passaggio dello stesso prodotto: 8 pezzi passano senza avviso, e non fanno nascere un dubbio.
  await tap(page, 8);
  await expect(sale.getByTestId('quick-sale-over')).toHaveCount(0);
  await page.getByTestId('quick-sale-submit').click();
  await expect(page.getByTestId('quick-sale-outcome')).toContainText('Vendita registrata', { timeout: 45_000 });
  await expect(page.getByTestId('quick-sale-warning')).toHaveCount(0);
  expect(moves(R.ciambella, 'sale_deduction')).toBe('-6,-8');
  await expectFacts(page, '6', '6', '0');
  await expect(sale.getByTestId('quick-sale-uncertain')).toHaveCount(0);
  await expect(sale.getByTestId('quick-sale-note')).toHaveCount(0);
  // Il pezzo successivo è del ritiro delle 09:00: avviso certo, non «incerto».
  await tap(page, 1);
  await page.getByTestId('quick-sale-submit').click();
  await expect(page.getByTestId('quick-sale-warning')).toContainText('Ciambella L1: 1 pz oltre i liberi. A banco 6 · per i ritiri 6 · liberi ora 0. Vendendo 1 pz, ai ritiri mancherà 1 pz per il ritiro delle 09:00, Sig. Costa (prova).', { timeout: 45_000 });
  await expect(page.getByRole('dialog')).toHaveAccessibleName('Questi pezzi sono per i ritiri di oggi');
  await page.getByRole('button', { name: 'Annulla' }).click();
  expect(moves(R.ciambella, 'sale_deduction')).toBe('-6,-8');

  // Prenotazione annullata: i suoi pezzi tornano liberi, il saldo non cambia.
  db(`update public.customer_orders set status = 'cancelled' where id = '${open}'`);
  await openTile(page, R.ciambella);
  await expectFacts(page, '6', '0', '6');
  expect(banco(R.ciambella)).toBe(6);
  await page.context().close();
});

test('L4c · cambia la fascia di un ritiro a quantità totale invariata mentre si decide: «Vendi comunque» vale solo per le conseguenze appena mostrate', async ({ browser }) => {
  const early = book('Sig.ra Marino (prova)', '08:30', R.krapfen, 6);
  book('Sig. Greco (prova)', '09:00', R.krapfen, 6);
  const page = await ownerPage(browser);
  await openTile(page, R.krapfen);
  await expectFacts(page, '20', '12', '8');
  await tap(page, 9);
  await page.getByTestId('quick-sale-submit').click();
  const warning = page.getByTestId('quick-sale-warning');
  await expect(warning).toContainText('Krapfen L1: 1 pz oltre i liberi. A banco 20 · per i ritiri 12 · liberi ora 8. Vendendo 9 pz, ai ritiri mancherà 1 pz per il ritiro delle 09:00, Sig. Greco (prova).', { timeout: 45_000 });

  // Stessi 12 pezzi prenotati, stessi 8 liberi, stesso pezzo mancante: ma ora manca a un altro cliente, più tardi.
  db(`update public.customer_orders set pickup_time = '09:30' where id = '${early}'`);
  await page.getByRole('button', { name: 'Vendi comunque' }).click();
  await expect(warning).toContainText('La situazione è cambiata mentre decidevi', { timeout: 45_000 });
  await expect(warning).toContainText('A banco 20 · per i ritiri 12 · liberi ora 8. Vendendo 9 pz, ai ritiri mancherà 1 pz per il ritiro delle 09:30, Sig.ra Marino (prova).');
  expect(moves(R.krapfen, 'sale_deduction')).toBe('');

  // Ora la conferma si riferisce a ciò che è scritto: una vendita, e la nota dice che cosa si vedeva.
  await page.getByRole('button', { name: 'Vendi comunque' }).click();
  await expect(page.getByTestId('quick-sale-outcome')).toContainText('Vendita registrata', { timeout: 45_000 });
  expect(moves(R.krapfen, 'sale_deduction')).toBe('-9');
  expect(salesOf(R.krapfen)).toBe(1);
  await page.context().close();
});

test('L4d · pagina rimasta aperta al cambio di giornata: primo tocco rifiutato, poi giorno nuovo, pezzi e ritiri aggiornati, una vendita sola', async ({ browser }) => {
  const today = db(`select ${TODAY}::text`);
  const yesterday = db(`select (${TODAY} - 1)::text`);
  const page = await ownerPage(browser, { width: 390, height: 844 });
  // La pagina arriva al telefono com'era stata resa «ieri»: nel documento la giornata di oggi diventa quella di
  // ieri (l'orologio di app e database non si sposta). Da qui in poi nessuna richiesta viene toccata.
  await page.route('**/banco', async (route) => {
    if (route.request().method() !== 'GET' || route.request().resourceType() !== 'document') return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).split(today).join(yesterday) });
  });
  const sale = await openTile(page, R.maritozzo);
  await page.unroute('**/banco');
  await expect(sale).toHaveAttribute('data-day', yesterday);
  await expectFacts(page, '20', '12', '8');

  // Nel frattempo la giornata va avanti: un ritiro nuovo per oggi e una vendita da un'altra cassa.
  book('Sig.ra Alba (prova)', '07:00', R.maritozzo, 4);
  const other = await ownerPage(browser);
  await openTile(other, R.maritozzo);
  await tap(other, 3);
  await other.getByTestId('quick-sale-submit').click();
  await expect(other.getByTestId('quick-sale-outcome')).toContainText('Vendita registrata', { timeout: 45_000 });
  await other.context().close();
  expect(moves(R.maritozzo, 'sale_deduction')).toBe('-3');

  // Primo tocco dalla pagina vecchia: per lei 2 pezzi sono liberi. Il server rifiuta e non scrive.
  await tap(page, 2);
  await expect(sale.getByTestId('quick-sale-over')).toHaveCount(0);
  await page.getByTestId('quick-sale-submit').click();
  const stale = page.getByTestId('quick-sale-stale');
  await expect(stale).toContainText('È cambiata la giornata', { timeout: 45_000 });
  await expect(stale).toContainText('Niente è stato registrato');
  const label = new Intl.DateTimeFormat('it-IT', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${today}T12:00:00Z`));
  await expect(stale).toContainText(`i pezzi e i ritiri di oggi, ${label}`);
  expect(moves(R.maritozzo, 'sale_deduction')).toBe('-3');
  expect(salesOf(R.maritozzo)).toBe(1);

  // Dopo il rifiuto, senza ricaricare: la pagina è sul giorno nuovo, con i pezzi e i ritiri di adesso.
  await expect(sale).toHaveAttribute('data-day', today);
  await expectFacts(page, '17', '16', '1');
  // Il carrello è rimasto (2 pezzi): ora uno è oltre i liberi, e la tessera lo dice.
  await expect(sale.getByTestId('quick-sale-over')).toContainText('1 pezzo oltre i liberi');
  expect(await hasHorizontalOverflow(page)).toBe(false);
  await phoneShot(page, 'L4d-banco-telefono-giornata-cambiata');

  // Nuovo tocco: il controllo vale sui numeri nuovi (avviso per il ritiro), poi con 1 pezzo la vendita passa.
  await page.getByTestId('quick-sale-submit').click();
  const warning = page.getByTestId('quick-sale-warning');
  await expect(warning).toContainText('Maritozzo L1: 1 pz oltre i liberi. A banco 17 · per i ritiri 16 · liberi ora 1.', { timeout: 45_000 });
  await page.getByRole('button', { name: 'Annulla' }).click();
  await page.getByRole('button', { name: 'Maritozzo L1: togli un pezzo' }).click();
  await expect(stale).toHaveCount(0);
  // Doppio tocco: una vendita, un movimento.
  await page.getByTestId('quick-sale-submit').dblclick();
  await expect(page.getByTestId('quick-sale-outcome')).toContainText('Vendita registrata', { timeout: 45_000 });
  expect(moves(R.maritozzo, 'sale_deduction')).toBe('-3,-1');
  expect(salesOf(R.maritozzo)).toBe(2);
  await expectFacts(page, '16', '16', '0');
  await expect(sale).toHaveAttribute('data-day', today);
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
  await openPage(page, '/banco');
  await expect(page.getByTestId('banco-pos-sales')).toContainText('Ogni vendita nasce dallo scontrino');
  await expect(page.getByTestId('quick-sale')).toHaveCount(0);
  const free = page.getByTestId('banco-pos-free');
  await expect(free).toContainText('La cassa non conosce le prenotazioni');
  const row = free.getByTestId('banco-pos-free-row').filter({ hasText: 'Brioche L1' });
  await expect(row).toContainText('A banco 69');
  await expect(row).toContainText('Per i ritiri 72');
  await expect(row).toContainText('Riservati 69');
  await expect(row).toContainText('Liberi ora 0');
  // Il prodotto con il ritiro consegnato e la sua vendita registrata: nessuna incertezza.
  await expect(free.getByTestId('banco-pos-free-row').filter({ hasText: 'Sfoglia L1' })).toContainText('Liberi ora 0');
  await expect(free).not.toContainText('incerto');
  await expect(row).toContainText('Mancano 3 pz');
  expect(await hasHorizontalOverflow(page)).toBe(false);
  await snap(page, 'L7-banco-pos-liberi');
  db(`update public.organizations set sales_regime = 'manual', sales_regime_since = null where id = '${orgId}'`);
  await page.context().close();
});

test('L8 · chiusura con ritiri aperti e due conteggi, uno a saldo invariato', async ({ browser }) => {
  const tart = randomUUID();
  const biscuit = randomUUID();
  db(`insert into public.recipes (id, organization_id, name, category, base_portions, yield_quantity, yield_unit) values
        ('${tart}', '${orgId}', 'Tartelletta L8', 'Fixture L8', 5, 5, 'pz'),
        ('${biscuit}', '${orgId}', 'Biscotto L8', 'Fixture L8', 6, 6, 'pz')`);
  load(tart, 5);
  load(biscuit, 6);
  book('Cliente L8', '18:00', tart, 3, 'ready');
  const counts = () => Number(db(`select count(*) from public.counter_counts
    where organization_id = '${orgId}' and business_date = ${TODAY}`));
  const page = await ownerPage(browser);
  await openPage(page, '/banco/chiusura');
  const row = (id: string) => page.locator(`[data-testid="counter-row"][data-recipe="${id}"]`);
  await page.getByRole('checkbox', { name: /Seleziona tutti/ }).uncheck();
  await row(tart).getByRole('checkbox').check();
  await row(biscuit).getByRole('checkbox').check();
  await row(biscuit).getByTestId('counter-row-keep').fill('6');
  const pickup = row(tart).getByTestId('counter-row-pickups');
  await expect(pickup).toContainText('3 pz');
  await expect(pickup).toContainText('Verifica quanti ne conservi');
  await row(tart).getByTestId('counter-row-keep').fill('3');
  await expect(pickup).not.toContainText('Verifica quanti ne conservi');
  await row(tart).getByLabel('Contati', { exact: true }).fill('4');
  await row(tart).getByTestId('counter-row-keep').fill('1');
  await expect(pickup).toContainText('Verifica quanti ne conservi');
  await page.getByTestId('counter-close-submit').click();
  const warning = page.getByTestId('counter-pickup-warning');
  await expect(warning).toContainText('Mancheranno 2 pezzi');
  expect(counts()).toBe(0);
  expect(banco(tart)).toBe(5);

  // Il consenso sui tre pezzi non copre il nuovo ritiro arrivato mentre si decide.
  book('Secondo cliente L8', '18:30', tart, 1);
  await warning.getByRole('button', { name: 'Chiudi comunque' }).click();
  await expect(warning).toContainText('Mancheranno 3 pezzi');
  expect(counts()).toBe(0);
  await warning.getByRole('button', { name: 'Chiudi comunque' }).click();
  await expect(page.getByTestId('counter-close-done')).toBeVisible({ timeout: 45_000 });
  expect(counts()).toBe(2);
  expect(banco(tart)).toBe(1);
  expect(moves(tart, 'manual_adjustment')).toBe('-1');
  expect(moves(tart, 'waste')).toBe('-3');
  expect(banco(biscuit)).toBe(6);

  await openPage(page, '/inventory?sezione=banco');
  const today = page.getByTestId('today-counts');
  await expect(today.locator('summary')).toHaveText('Contati oggi · 2 conteggi');
  await today.locator('summary').click();
  await expect(today.getByRole('listitem')).toHaveCount(2);
  await expect(today.getByRole('listitem').filter({ hasText: 'Tartelletta L8' })).toContainText('Contati 4 · scartati 3 · conservati 1');
  await expect(today.getByRole('listitem').filter({ hasText: 'Biscotto L8' })).toContainText('Contati 6 · scartati 0 · conservati 6');
  await page.context().close();
});
