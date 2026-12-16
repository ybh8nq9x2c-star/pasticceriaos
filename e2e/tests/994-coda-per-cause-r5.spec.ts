// =============================================================================
// 994 · Reduction System R5 (ADR 015) — «Da confermare» per CAUSA.
// Le eccezioni con la stessa causa stanno in una voce sola, con una correzione;
// la correzione si apre con il contesto già scelto (niente da ricopiare) e,
// fatta, la voce sparisce. Verifica desktop, telefono, tablet 768 px, tastiera,
// bersagli ≥ 44 px, e il grafico delle vendite con la sua tabella equivalente.
//
// Gira dopo la 993, sul secondo titolare del seed, in una pasticceria NUOVA
// (registri append-only: un giro pulito parte da un'organizzazione vuota).
// A fine spec il titolare torna alla sua. Solo stack locale, dati sintetici.
//
//   12 scontrini di cassa con «Maritozzo» (PLU-MAR) non collegato a una ricetta
//   Bigné R5 con saldo a banco −30 (uscite senza produzione registrata)
//   2 DDT dello stesso fornitore mai confrontati con un ordine
//   Latte R5: 10 l nel registro, lotto LAT-SCAD scaduto ieri con 2 l dentro
// =============================================================================
import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { S3_PROFILES } from '../helpers/accounts';
import { hasHorizontalOverflow, snap } from '../helpers/audit';
import { openPage } from '../helpers/open-page';
import { login } from '../helpers/flows';
import { db, homeFixturesAvailable } from '../helpers/home-fixtures';

test.describe.configure({ mode: 'serial' });

const who = S3_PROFILES.titolare2;
const HOME_ORG = 'Pasticceria Due E2E';
const orgId = randomUUID();
const supplierId = randomUUID();
const latte = randomUUID();
const latteCard = `/inventory/scheda/materia/${latte}`;
const wasteHref = latteCard + '?pannello=nuovo-movimento&tipo=waste#movimenti';
const farina = randomUUID();
const bigne = randomUUID();
const lotExpired = randomUUID();
let ownerId = '';
let homeOrgId = '';

const TODAY = `(now() at time zone 'Europe/Rome')::date`;
const lot = (id: string) => Number(db(`select quantity_remaining from public.ingredient_batches where id = '${id}'`));
const stock = (ingredient: string) => Number(db(`select current_quantity from public.inventory_levels where organization_id = '${orgId}' and ingredient_product_id = '${ingredient}'`));

async function ownerPage(browser: Browser, viewport = { width: 1440, height: 900 }): Promise<Page> {
  const ctx = await browser.newContext({ viewport, locale: 'it-IT', timezoneId: 'Europe/Rome' });
  const page = await ctx.newPage();
  await login(page, who!.email, who!.password);
  return page;
}

const group = (page: Page, kind: string) => page.locator(`[data-testid="cause-group"][data-kind="${kind}"]`);

test.beforeAll(() => {
  test.skip(!who, 'secondo titolare non nel seed (E2E_OWNER2_*)');
  test.skip(!homeFixturesAvailable, 'preparazione sintetica solo sullo stack E2E locale');
  ownerId = db(`select id from auth.users where lower(email) = lower('${who!.email}')`);
  homeOrgId = db(`select id from public.organizations where name = '${HOME_ORG}'`);
  expect(ownerId).toMatch(/^[0-9a-f-]{36}$/);
  expect(homeOrgId).toMatch(/^[0-9a-f-]{36}$/);
  db(`insert into public.organizations (id, name, slug, city, account_type) values ('${orgId}', 'Pasticceria R5 E2E', 'e2e-r5-${orgId.slice(0, 8)}', 'Torino', 'customer');
      update public.org_members set organization_id = '${orgId}', role = 'owner' where user_id = '${ownerId}';
      insert into public.suppliers (id, organization_id, name, email) values ('${supplierId}', '${orgId}', 'Latteria R5 E2E', 'latteria.r5@example.test');
      insert into public.ingredient_products (id, organization_id, supplier_id, name, unit) values
        ('${latte}', '${orgId}', '${supplierId}', 'Latte R5', 'l'), ('${farina}', '${orgId}', '${supplierId}', 'Farina R5', 'kg');
      insert into public.inventory_movements (organization_id, ingredient_product_id, movement_type, quantity_delta, unit, notes, performed_by) values
        ('${orgId}', '${latte}', 'initial_stock', 10, 'l', 'fixture R5', '${ownerId}'),
        ('${orgId}', '${farina}', 'initial_stock', 50, 'kg', 'fixture R5', '${ownerId}');
      insert into public.ingredient_batches (id, organization_id, ingredient_product_id, supplier_id, lot_number, expiry_date, quantity_received, quantity_remaining, unit) values
        ('${lotExpired}', '${orgId}', '${latte}', '${supplierId}', 'LAT-SCAD', ${TODAY} - 1, 2, 2, 'l');
      insert into public.recipes (id, organization_id, name, category, base_portions, yield_quantity, yield_unit) values
        ('${bigne}', '${orgId}', 'Bigné R5', 'Fixture R5', 30, 30, 'pz');
      insert into public.recipe_ingredients (recipe_id, ingredient_product_id, quantity, unit, sort_order) values ('${bigne}', '${farina}', 0.5, 'kg', 0);
      insert into public.finished_goods_movements (organization_id, recipe_id, movement_type, quantity_delta, reference_type, performed_by, notes)
        values ('${orgId}', '${bigne}', 'manual_adjustment', -30, 'manual', '${ownerId}', 'fixture R5: uscite senza produzione');
      insert into public.commercial_documents (organization_id, supplier_id, document_type, document_number, document_date) values
        ('${orgId}', '${supplierId}', 'delivery_note', 'DDT-R5-E2E-1', ${TODAY}),
        ('${orgId}', '${supplierId}', 'delivery_note', 'DDT-R5-E2E-2', ${TODAY});`);
  // Dodici scontrini dal motore vero (la stessa funzione del webhook), con un prodotto che la cassa manda e nessuna ricetta conosce.
  for (let i = 1; i <= 12; i++) {
    db(`select public.ingest_sale_system('${orgId}'::uuid, jsonb_build_object(
          'external_sale_id', 'R5-E2E-${i}', 'external_store_id', 'CASSA-1', 'source', 'pos:mipos',
          'sold_at', (now() - interval '${i} minutes')::text, 'status', 'processed', 'total_amount', '2.50',
          'lines', jsonb_build_array(jsonb_build_object(
            'external_line_id', '0', 'external_product_ref', 'PLU-MAR', 'product_name_snapshot', 'Maritozzo',
            'recipe_id', null, 'quantity', 1, 'unit_price', '2.50', 'status', 'unlinked', 'sort_order', 0))))`);
  }
  expect(lot(lotExpired)).toBe(2);
});

test.afterAll(() => {
  if (ownerId && homeOrgId) db(`update public.org_members set organization_id = '${homeOrgId}', role = 'owner' where user_id = '${ownerId}'`);
});

test('C1 · sedici eccezioni, quattro voci: la stessa causa compare una volta, con la sua correzione', async ({ browser }) => {
  const page = await ownerPage(browser);
  // Si arriva dal menu, non da un indirizzo scritto a mano.
  await openPage(page, '/dashboard');
  await page.getByRole('link', { name: /Da confermare/i }).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/activity\?coda=oggi/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const queue = page.getByTestId('cause-queue');
  await expect(queue).toBeVisible();
  await expect(queue).toHaveAttribute('data-causes', '4');
  await expect(queue.getByTestId('cause-queue-summary')).toHaveText('4 cause · 16 elementi');
  await expect(queue.getByTestId('cause-group')).toHaveCount(4);
  // Ordine per urgenza: cassa, banco, documenti, lotti.
  expect(await queue.getByTestId('cause-group').evaluateAll((els) => els.map((e) => e.getAttribute('data-kind'))))
    .toEqual(['pos_unmapped', 'counter_negative', 'document', 'lots_expired']);

  // Dodici scontrini, una causa, una correzione che li sistema tutti. È un'impostazione: si fa dal sito.
  const pos = group(page, 'pos_unmapped');
  await expect(pos).toHaveAttribute('data-count', '12');
  await expect(pos).toContainText('«Maritozzo» non è collegato a una ricetta: 12 righe di scontrino ferme');
  await expect(pos.getByTestId('cause-one-fix')).toHaveText('Un collegamento sblocca tutte le 12 righe.');
  await expect(pos.getByTestId('cause-channel')).toHaveAttribute('data-where', 'site');
  await expect(pos.getByTestId('cause-fix')).toHaveAttribute('href', /\/sales\/pos\?highlight=/);

  // Due documenti con la stessa causa: una voce, ognuno con il suo link.
  const docs = group(page, 'document');
  await expect(docs).toHaveAttribute('data-count', '2');
  await expect(docs).toContainText('2 documenti:');
  await docs.locator('summary').click();
  await expect(docs.getByRole('link', { name: /DDT n\. DDT-R5-E2E-1/ })).toBeVisible();
  await expect(docs.getByRole('link', { name: /DDT n\. DDT-R5-E2E-2/ })).toBeVisible();
  await expect(docs.getByTestId('cause-one-fix')).toHaveCount(0); // ogni documento va guardato: nessuna promessa falsa

  // Banco sotto zero e lotto scaduto: la correzione porta il contesto con sé, e si può anche dire in chat.
  await expect(group(page, 'counter_negative').getByTestId('cause-fix')).toHaveAttribute('href', `/production?registra=1&recipe=${bigne}#registra`);
  const lots = group(page, 'lots_expired');
  await expect(lots).toContainText('Latte R5: 2 l in lotti scaduti');
  await expect(lots.getByTestId('cause-fix')).toHaveAttribute('href', wasteHref);
  await expect(lots.getByTestId('cause-channel')).toHaveAttribute('data-where', 'chat');
  await expect(lots.getByTestId('cause-channel')).toContainText('«Butto 2 l di latte r5, scaduto»');
  // Le attività del turno restano in Oggi, raggiungibili senza duplicare il lotto scaduto.
  await expect(page.getByTestId('today-focus')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Attività del turno', exact: true })).toHaveAttribute('href', '/dashboard#attivita');
  // La coda dichiara da dove legge e quando.
  await expect(queue.locator('[data-section="eccezioni-per-causa"], [data-testid*="source-stamp"]').first()).toBeVisible();
  expect(await hasHorizontalOverflow(page)).toBe(false);
  await snap(page, 'C1-coda-per-cause-desktop');
  await page.context().close();
});

for (const [label, viewport] of [['telefono', { width: 390, height: 844 }], ['tablet-768', { width: 768, height: 1024 }]] as const) {
  test(`C2 · ${label}: la coda sta nello schermo e ogni correzione si tocca (≥ 44 px)`, async ({ browser }) => {
    const page = await ownerPage(browser, viewport);
    await openPage(page, '/activity?coda=oggi');
    const queue = page.getByTestId('cause-queue');
    // La pagina arriva in streaming: si misura quando la coda è a schermo, non mentre c'è lo scheletro.
    await expect(queue).toBeVisible();
    await expect(queue.getByTestId('cause-group')).toHaveCount(4);
    await expect(queue.getByTestId('cause-fix').first()).toBeVisible();
    expect(await hasHorizontalOverflow(page)).toBe(false);
    for (const fix of await queue.getByTestId('cause-fix').all()) {
      const box = await fix.boundingBox();
      expect(box, 'correzione visibile').not.toBeNull();
      expect(box!.height).toBeGreaterThanOrEqual(44);
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
    }
    if (viewport.width < 640) {
      // Sul telefono anche i link delle singole occorrenze sono bersagli da dito.
      await group(page, 'document').locator('summary').click();
      await expect(group(page, 'document').getByRole('link', { name: /DDT n\./ })).toHaveCount(2);
      for (const link of await group(page, 'document').getByRole('link', { name: /DDT n\./ }).all()) {
        expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
    }
    await queue.scrollIntoViewIfNeeded();
    await snap(page, `C2-coda-per-cause-${label}`);
    await page.context().close();
  });
}

test('C3 · tastiera: si arriva alla correzione con Tab, il fuoco si vede, Invio apre lo scarto con ingrediente e tipo già scelti', async ({ browser }) => {
  const page = await ownerPage(browser);
  await openPage(page, '/activity?coda=oggi');
  await expect(page.getByTestId('cause-queue')).toBeVisible();
  // Con il solo Tab si raggiunge la prima correzione della coda.
  let reached = false;
  for (let i = 0; i < 80 && !reached; i++) {
    await page.keyboard.press('Tab');
    reached = await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'cause-fix');
  }
  expect(reached, 'la correzione si raggiunge con Tab').toBe(true);
  const focus = await page.evaluate(() => {
    const s = getComputedStyle(document.activeElement as Element);
    return { outline: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0, shadow: s.boxShadow !== 'none' };
  });
  expect(focus.outline || focus.shadow, 'fuoco visibile').toBe(true);

  // Lotto scaduto: Invio sulla correzione apre il movimento con il contesto, niente da ricopiare.
  await group(page, 'lots_expired').getByTestId('cause-fix').focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(wasteHref);
  await expect(page.locator('#movement-movementType')).toHaveValue('waste');
  await expect(page.locator('#movement-ingredientProductId')).toHaveValue(latte);
  await expect(page.locator('#movement-ingredientProductId')).toHaveAttribute('type', 'hidden');
  await expect(page.locator('#movement-unit')).toHaveValue('l');
  await expect(page.getByTestId('stock-exit-coverage')).toContainText('2 l sono in lotti scaduti');
  await snap(page, 'C3-scarto-con-contesto');
  // Annullando si torna allo stesso prodotto, con il testo cercato.
  await openPage(page, latteCard + '?q=Latte&pannello=nuovo-movimento#movimenti');
  await page.getByRole('button', { name: 'Rettifica manuale', exact: true }).click();
  await expect(page.locator('#movement-notes')).toHaveAttribute('required', '');
  await page.getByRole('link', { name: 'Annulla', exact: true }).click();
  await expect(page).toHaveURL(latteCard + '?q=Latte#movimenti');
  await expect(page.locator('#movement-ingredientProductId')).toHaveCount(0);
  // Il vecchio indirizzo conserva solo i tipi ammessi e richiede una materia prima esistente.
  await openPage(page, `/inventory/movement?tipo=initial_stock&ingrediente=${latte}`);
  await expect(page.locator('#movement-ingredientProductId')).toHaveValue(latte);
  await expect(page.locator('#movement-movementType')).toHaveValue('');
  await openPage(page, '/inventory/movement?tipo=initial_stock&ingrediente=non-valido');
  await expect(page).toHaveURL('/inventory/cerca?pannello=nuovo-movimento');
  await expect(page.locator('#movement-ingredientProductId')).toHaveCount(0);
  const unknown = randomUUID();
  await openPage(page, `/inventory/movement?tipo=initial_stock&ingrediente=${unknown}`);
  await expect(page).toHaveURL(url => url.pathname === `/inventory/scheda/materia/${unknown}`);
  await expect(page.locator('#movement-ingredientProductId')).toHaveCount(0);
  await expect(page.getByTestId('stock-answer')).toHaveCount(0);
  await page.context().close();
});

test('C4 · una correzione, una voce in meno: scartato il lotto scaduto, la causa esce dalla coda e le altre restano', async ({ browser }) => {
  const page = await ownerPage(browser);
  await openPage(page, '/activity?coda=oggi');
  await group(page, 'lots_expired').getByTestId('cause-fix').click();
  await expect(page.locator('#movement-ingredientProductId')).toHaveValue(latte);
  // L'unità è quella dell'ingrediente (prima era sempre «g» e il primo invio veniva rifiutato).
  await expect(page.locator('#movement-unit')).toHaveValue('l');
  // Un errore non cancella ciò che è stato scelto e scritto: si corregge solo il numero.
  await page.locator('#movement-quantityDelta').fill('99');
  await page.getByRole('button', { name: 'Registra scarto' }).click();
  await expect(page.getByTestId('stock-exit-error')).toBeVisible({ timeout: 45_000 });
  expect(lot(lotExpired)).toBe(2);
  expect(stock(latte)).toBe(10);
  await expect(page.locator('#movement-movementType')).toHaveValue('waste');
  await expect(page.locator('#movement-ingredientProductId')).toHaveValue(latte);
  await expect(page.locator('#movement-unit')).toHaveValue('l');
  await expect(page.locator('#movement-quantityDelta')).toHaveValue('99');
  await page.locator('#movement-batchId').selectOption({ value: lotExpired });
  await page.locator('#movement-quantityDelta').fill('2');
  await page.getByRole('button', { name: 'Registra scarto' }).click();
  await expect(page.getByTestId('stock-exit-outcome')).toBeVisible({ timeout: 45_000 });
  await expect(page).toHaveURL(wasteHref);
  await expect(page.getByTestId('stock-answer').locator('[data-answer-state]')).toContainText('8');
  await expect.poll(() => lot(lotExpired), { timeout: 45_000 }).toBe(0);
  expect(stock(latte)).toBe(8);
  await page.getByRole('link', { name: /Da confermare/i }).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/activity\?coda=oggi/);
  const queue = page.getByTestId('cause-queue');
  await expect(queue).toHaveAttribute('data-causes', '3');
  await expect(group(page, 'lots_expired')).toHaveCount(0);
  await expect(queue.getByTestId('cause-queue-summary')).toHaveText('3 cause · 15 elementi');
  // Il banco sotto zero porta alla produzione fatta, con la ricetta già scelta.
  await group(page, 'counter_negative').getByTestId('cause-fix').click();
  await expect(page).toHaveURL(new RegExp(`/production\\?registra=1&recipe=${bigne}`));
  await expect(page.getByTestId('produced-section').getByLabel('Ricetta prodotta')).toHaveValue(bigne);
  await page.context().close();
});

test('C5 · grafico delle vendite con tabella equivalente, anche a 768 px', async ({ browser }) => {
  const page = await ownerPage(browser, { width: 768, height: 1024 });
  await page.goto('/analytics?vista=conti');
  const disclosure = page.getByTestId('sales-days-disclosure');
  await expect(disclosure).toBeVisible({ timeout: 30_000 });
  const table = page.getByTestId('sales-days-table');
  const summary = disclosure.locator('summary');
  expect((await summary.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // Con molti giorni la tabella è richiusa sotto il grafico: si apre anche da tastiera.
  if (!(await table.isVisible())) {
    await summary.focus();
    await page.keyboard.press('Enter');
  }
  await expect(table).toBeVisible();
  // La tabella dice le stesse cose del grafico a chi non lo vede: ha una didascalia e intestazioni di colonna.
  await expect(table.locator('caption')).toContainText('Vendite per giorno');
  expect(await table.locator('thead th').count()).toBeGreaterThanOrEqual(4);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await table.scrollIntoViewIfNeeded();
  await snap(page, 'C5-vendite-tabella-768');
  await page.context().close();
});

test('C6 · quindici documenti, rientro sulla seconda pagina e poi sul successivo dopo l’archiviazione', async ({ browser }) => {
  db(`insert into public.commercial_documents (organization_id, supplier_id, document_type, document_number, document_date)
      select '${orgId}', '${supplierId}', 'delivery_note', 'DDT-R5-E2E-' || n, ${TODAY} from generate_series(3,15) n`);
  const page = await ownerPage(browser, { width: 390, height: 664 });
  await page.goto('/dashboard');
  await page.getByRole('link', { name: /Da confermare/i }).filter({ visible: true }).first().click();
  const docs = group(page, 'document');
  await expect(docs).toHaveAttribute('data-count', '15');
  await docs.locator('summary').click();
  const links = docs.getByRole('link', { name: /DDT n\./ });
  await expect(links).toHaveCount(12);
  await docs.getByRole('link', { name: 'Successivi' }).click();
  await expect(links).toHaveCount(3);
  await expect(docs.getByRole('link', { name: 'Precedenti' })).toBeVisible();
  const number = (await links.nth(1).innerText()).match(/DDT-R5-E2E-\d+/)![0];
  const next = (await links.nth(2).innerText()).match(/DDT-R5-E2E-\d+/)![0];
  await links.nth(1).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(number);
  await page.getByRole('link', { name: /Torna a Da confermare/ }).click();
  await expect(docs.locator('#cause')).toContainText(number);
  await expect(docs.locator('#cause')).toBeInViewport();
  await docs.locator('#cause').click();
  await page.getByRole('button', { name: 'Archivia documento' }).click();
  await expect(page.getByRole('button', { name: 'Archivia documento' })).toHaveCount(0, { timeout: 30_000 });
  await page.getByRole('link', { name: 'Riprendi le verifiche' }).click();
  await expect(docs).toHaveAttribute('data-count', '14');
  await expect(links).toHaveCount(2);
  await expect(docs.locator('#cause')).toContainText(next);
  await expect(docs.locator('#cause')).toBeInViewport();
  await page.context().close();
});
