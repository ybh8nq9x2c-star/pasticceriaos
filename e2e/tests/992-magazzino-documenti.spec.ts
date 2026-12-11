// =============================================================================
// 992 · Reduction System R3 (ADR 015, migrazione 091) — Magazzino unico,
// documenti confrontati con ordinato e ricevuto, prezzi con regola temporale.
//
// Gira dopo la 991, sul secondo titolare del seed, in una pasticceria NUOVA
// (prezzi e movimenti sono registri append-only: un giro pulito parte da
// un'organizzazione vuota). A fine spec il titolare torna alla sua.
//
// Preparazione sintetica, solo sullo stack locale: fornitore, due ingredienti e
// tre ordini inviati. La merce entra dal motore vero (open_receipt_for_order →
// complete_purchase_receipt) con l'identità del titolare; i documenti nascono
// dal form del sito, quindi il confronto è quello dell'applicazione.
//
//   ordine A  farina 10 kg a 0,90   ricevuto tutto
//   ordine B  farina  5 kg a 0,90   ricevuto tutto
//   ordine C  burro   2 kg a 8,50   ricevuto tutto; poi prezzo a mano 9,00 (oggi)
// =============================================================================
import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { S3_PROFILES } from '../helpers/accounts';
import { hasHorizontalOverflow, snap } from '../helpers/audit';
import { login } from '../helpers/flows';
import { db, homeFixturesAvailable } from '../helpers/home-fixtures';

test.describe.configure({ mode: 'serial' });

const who = S3_PROFILES.titolare2;
const HOME_ORG = 'Pasticceria Due E2E';
const romeDay = (offset: number) => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
const TODAY = romeDay(0);
const TEN_DAYS_AGO = romeDay(-10);

const orgId = randomUUID();
const supplierId = randomUUID();
const farina = randomUUID();
const burro = randomUUID();
const orderA = randomUUID();
const orderB = randomUUID();
const orderC = randomUUID();
let ownerId = '';
let homeOrgId = '';

async function ownerPage(browser: Browser, viewport = { width: 1440, height: 900 }): Promise<Page> {
  const ctx = await browser.newContext({ viewport, locale: 'it-IT', timezoneId: 'Europe/Rome' });
  const page = await ctx.newPage();
  await login(page, who!.email, who!.password);
  return page;
}

/** Il motore vero dei ricevimenti, con l'identità del titolare: tutto il residuo dell'ordine entra a magazzino. */
const receiveInFull = (orderId: string) => db(`
  begin;
  set local role authenticated;
  select set_config('request.jwt.claims', json_build_object('sub', '${ownerId}', 'role', 'authenticated')::text, true);
  select public.open_receipt_for_order('${orderId}'::uuid);
  update public.purchase_receipt_lines l set qty_received = l.qty_expected
    from public.purchase_receipts r where r.id = l.receipt_id and r.purchase_order_id = '${orderId}';
  select public.complete_purchase_receipt((select id from public.purchase_receipts where purchase_order_id = '${orderId}' order by created_at desc limit 1));
  commit;`);

const order = (id: string, ingredient: string, qty: number, price: number) => db(`
  insert into public.purchase_orders (id, organization_id, supplier_id, status, order_date, sent_at, created_by)
    values ('${id}', '${orgId}', '${supplierId}', 'sent', (now() at time zone 'Europe/Rome')::date, now(), '${ownerId}');
  insert into public.order_line_items (purchase_order_id, ingredient_product_id, quantity_ordered, quantity_received, unit, unit_price_snapshot)
    values ('${id}', '${ingredient}', ${qty}, 0, 'kg', ${price});`);

const documentStatus = (number: string) => db(`select document_status from public.commercial_documents where organization_id = '${orgId}' and document_number = '${number}'`);
const priceOf = (ingredient: string) => Number(db(`select unit_price from public.ingredient_products where id = '${ingredient}'`));

/** Form «Nuovo documento» partendo dall'ordine: le righe arrivano precompilate dall'ordine. */
async function newDocumentFromOrder(page: Page, orderId: string, fields: { type: 'delivery_note' | 'invoice'; number: string; date?: string }) {
  await page.goto(`/documents/new?order=${orderId}`);
  await page.locator('#document-documentType').selectOption(fields.type);
  await page.locator('#document-documentNumber').fill(fields.number);
  if (fields.date) await page.locator('#document-documentDate').fill(fields.date);
  await expect(page.getByTestId('document-copied-lines')).toBeVisible();
}
const submitDocument = async (page: Page) => {
  await page.getByRole('button', { name: 'Registra e verifica' }).click();
  await page.waitForURL(/\/documents\/[0-9a-f-]{36}/);
};

test.beforeAll(() => {
  test.skip(!who, 'secondo titolare non nel seed (E2E_OWNER2_*)');
  test.skip(!homeFixturesAvailable, 'preparazione sintetica solo sullo stack E2E locale');
  ownerId = db(`select id from auth.users where lower(email) = lower('${who!.email}')`);
  homeOrgId = db(`select id from public.organizations where name = '${HOME_ORG}'`);
  expect(ownerId).toMatch(/^[0-9a-f-]{36}$/);
  expect(homeOrgId).toMatch(/^[0-9a-f-]{36}$/);
  db(`insert into public.organizations (id, name, slug, city, account_type) values ('${orgId}', 'Pasticceria R3 E2E', 'e2e-r3-${orgId.slice(0, 8)}', 'Torino', 'customer');
      update public.org_members set organization_id = '${orgId}', role = 'owner' where user_id = '${ownerId}';
      insert into public.suppliers (id, organization_id, name, email) values ('${supplierId}', '${orgId}', 'Molino R3 E2E', 'molino.r3@example.test');
      insert into public.ingredient_products (id, organization_id, supplier_id, name, unit) values
        ('${farina}', '${orgId}', '${supplierId}', 'Farina R3', 'kg'), ('${burro}', '${orgId}', '${supplierId}', 'Burro R3', 'kg');`);
  order(orderA, farina, 10, 0.9);
  order(orderB, farina, 5, 0.9);
  order(orderC, burro, 2, 8.5);
  for (const id of [orderA, orderB, orderC]) receiveInFull(id);
  expect(db(`select string_agg(status::text, ',' order by status::text) from public.purchase_orders where organization_id = '${orgId}'`)).toBe('received,received,received');
  // Il titolare aggiorna a mano il prezzo del burro DOPO la consegna: da oggi vale 9,00 €/kg.
  db(`select public.record_ingredient_price_event('${orgId}', '${burro}', 9.00, 'kg', 'manual', null, '${ownerId}', 'fixture R3: prezzo di oggi')`);
  expect(priceOf(burro)).toBe(9);
});

test.afterAll(() => {
  if (ownerId && homeOrgId) db(`update public.org_members set organization_id = '${homeOrgId}', role = 'owner' where user_id = '${ownerId}'`);
});

test('M1 · una sola voce «Magazzino»: ordini, ricevimenti, documenti e movimenti sono le sue viste', async ({ browser }) => {
  const page = await ownerPage(browser);
  await page.goto('/dashboard');
  const service = page.getByRole('navigation', { name: 'Menu di servizio' });
  await service.locator('summary').click();
  await expect(service.locator('details').getByRole('link')).toHaveText(['Produzione', /Magazzino/, 'Ingredienti', 'Fornitori']);
  for (const gone of ['Ordini', 'Ricevimenti', 'Documenti', 'Movimenti']) {
    await expect(service.getByRole('link', { name: gone, exact: true })).toHaveCount(0);
  }
  await service.getByRole('link', { name: /Magazzino/ }).click();
  await expect(page).toHaveURL(/\/inventory$/);

  const tabs = page.getByTestId('warehouse-tabs');
  await expect(tabs.getByRole('link')).toHaveText([/Scorte/, /Ordini/, /Ricevimenti/, /Documenti/, /Movimenti/]);
  const views = [
    ['ordini', '/orders'], ['ricevimenti', '/receipts'], ['documenti', '/documents'], ['movimenti', '/inventory/movements'], ['scorte', '/inventory'],
  ] as const;
  for (const [key, href] of views) {
    await page.getByTestId(`warehouse-tab-${key}`).click();
    await expect(page).toHaveURL(new RegExp(`${href.replace(/\//g, '\\/')}(\\?.*)?$`));
    // La vista attiva è marcata, e in tutte resta accesa la stessa voce di menu.
    await expect(page.getByTestId(`warehouse-tab-${key}`)).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('warehouse-tabs').locator('[aria-current="page"]')).toHaveCount(1);
    await expect(service.getByRole('link', { name: /Magazzino/ })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('navigation', { name: 'Destinazioni principali' }).locator('[aria-current="page"]')).toHaveCount(0);
  }
  // Anche il dettaglio di un ordine appartiene a Magazzino.
  await page.goto(`/orders/${orderA}`);
  await expect(service.getByRole('link', { name: /Magazzino/ })).toHaveAttribute('aria-current', 'page');
  await snap(page, 'R3-magazzino-desktop');
  await page.context().close();
});

for (const [name, viewport] of [['telefono 360', { width: 360, height: 780 }], ['tablet 768', { width: 768, height: 1024 }], ['desktop 1440', { width: 1440, height: 900 }]] as const) {
  test(`M2 · ${name}: le cinque viste senza scorrimento orizzontale, schede da almeno 44 px`, async ({ browser }) => {
    const page = await ownerPage(browser, viewport);
    for (const path of ['/inventory', '/orders', '/receipts', '/documents', '/inventory/movements', `/orders/${orderA}`]) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
      expect(await hasHorizontalOverflow(page), `${path} a ${viewport.width}px`).toBe(false);
      if (!path.startsWith('/orders/')) {
        const heights = await page.getByTestId('warehouse-tabs').getByRole('link').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height)));
        expect(heights).toHaveLength(5);
        expect(Math.min(...heights), `schede in ${path} a ${viewport.width}px`).toBeGreaterThanOrEqual(44);
      }
    }
    if (viewport.width < 768) {
      // Sul telefono la barra in basso ha una sola voce accesa: Magazzino, anche dentro Ordini e Documenti.
      const quick = page.getByRole('navigation', { name: 'Navigazione rapida' });
      await expect(quick.getByRole('link')).toHaveText(['Oggi', 'Produzione', 'Banco', /Magazzino/]);
      for (const path of ['/orders', '/documents', '/receipts']) {
        await page.goto(path);
        await expect(quick.locator('a[aria-current="page"]')).toHaveText(/Magazzino/);
      }
      await snap(page, 'R3-magazzino-telefono');
    }
    await page.context().close();
  });
}

test('D1 · righe copiate dall\'ordine: nessuna differenza ma non verificato, con la causa in elenco; controllate, lo diventa', async ({ browser }) => {
  const page = await ownerPage(browser);
  await newDocumentFromOrder(page, orderA, { type: 'delivery_note', number: 'DDT-R3-E2E-1' });
  await expect(page.getByTestId('document-copied-lines')).toHaveAttribute('data-copied', '1');
  // Non spunto «Ho controllato le righe»: restano una copia dell'ordine.
  await submitDocument(page);
  await expect(page.getByTestId('doc-verification-limit')).toBeVisible();
  await expect(page.getByTestId('doc-verification-limit')).toContainText(/copiate dall.ordine/);
  await expect(page.getByTestId('doc-line-source').filter({ visible: true }).first()).toContainText(/ordine/i);
  expect(documentStatus('DDT-R3-E2E-1')).toBe('received');
  // Ordinato, ricevuto e documentato sulla stessa riga, nella stessa unità.
  const row = page.getByTestId('doc-comparison-row').filter({ visible: true }).first();
  await expect(row).toContainText('Farina R3');
  await expect(row).toContainText(/10\s*kg/);
  await snap(page, 'R3-documento-righe-copiate');

  // In elenco: è fra quelli da controllare, e si legge PERCHÉ.
  await page.goto('/documents?stato=received');
  const card = page.locator('[data-testid="document-row"], [data-testid="document-card"]').filter({ hasText: 'DDT-R3-E2E-1' }).filter({ visible: true }).first();
  await expect(card).toBeVisible();
  await expect(card.getByTestId('document-cause')).toContainText(/righe copiate dall.ordine/);

  // Chi ha guardato il foglio lo dice: da lì il confronto vale.
  await page.goto('/documents?q=DDT-R3-E2E-1');
  await page.locator('a[href^="/documents/"]').filter({ hasText: /DDT-R3-E2E-1|Apri/ }).filter({ visible: true }).first().click();
  await page.waitForURL(/\/documents\/[0-9a-f-]{36}/);
  await page.getByTestId('doc-confirm-copied').getByRole('button').click();
  await expect(page.getByTestId('doc-verification-limit')).toHaveCount(0);
  await expect.poll(() => documentStatus('DDT-R3-E2E-1')).toBe('matched');
  await page.context().close();
});

test('D2 · 5 g contro 5 kg ricevuti: il DDT non passa come uguale', async ({ browser }) => {
  const page = await ownerPage(browser);
  await newDocumentFromOrder(page, orderB, { type: 'delivery_note', number: 'DDT-R3-E2E-2' });
  // Sul foglio c'è scritto «5 g»: l'operatore corregge la riga precompilata (5 kg).
  const line = page.locator('.grid.grid-cols-12').filter({ visible: true }).first();
  // Il primo menu della riga è l'unità; il secondo (106) è l'aliquota IVA.
  await line.locator('select').first().selectOption('g');
  await expect(page.getByTestId('document-copied-lines')).toHaveAttribute('data-copied', '0');
  await submitDocument(page);
  expect(documentStatus('DDT-R3-E2E-2')).not.toBe('matched');
  await expect(page.getByTestId('doc-verification-limit')).toBeVisible();
  await expect(page.getByTestId('doc-comparison-notes')).toContainText(/ricevuti 5 kg/);
  await expect(page.getByTestId('doc-comparison-notes')).toContainText(/0,005 kg/);
  await snap(page, 'R3-documento-5g-5kg');
  await page.context().close();
});

test('D3 · la scheda dell\'ordine porta ai suoi ricevimenti e documenti; il documento riporta all\'ordine', async ({ browser }) => {
  const page = await ownerPage(browser);
  await page.goto(`/orders/${orderA}`);
  const linked = page.getByTestId('order-block-collegati');
  await expect(linked.getByTestId('order-receipt-link')).toHaveCount(1);
  await expect(linked.getByTestId('order-document-link')).toHaveCount(1);
  await expect(linked.getByTestId('order-document-link')).toContainText('DDT-R3-E2E-1');
  await linked.getByTestId('order-receipt-link').click();
  await page.waitForURL(/\/receipts\/[0-9a-f-]{36}/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Molino R3 E2E');
  // Si torna alla scheda dell'ordine con un caricamento pieno: la prova riguarda i collegamenti,
  // non la cronologia del browser (un «indietro» durante il render della pagina la rende instabile).
  await page.goto(`/orders/${orderA}`);
  await linked.getByTestId('order-document-link').click();
  await page.waitForURL(/\/documents\/[0-9a-f-]{36}/);
  await expect(page.locator(`a[href="/orders/${orderA}"]`).filter({ visible: true }).first()).toBeVisible();
  await page.context().close();
});

test('D4 · fattura più vecchia del prezzo corrente: verificata, ma il prezzo non cambia da solo; lo cambia solo una scelta esplicita', async ({ browser }) => {
  const page = await ownerPage(browser);
  await newDocumentFromOrder(page, orderC, { type: 'invoice', number: 'FT-R3-E2E-1', date: TEN_DAYS_AGO });
  await page.getByTestId('document-lines-checked').check();
  await submitDocument(page);
  await expect.poll(() => documentStatus('FT-R3-E2E-1')).toBe('matched');
  const panel = page.getByTestId('invoice-prices');
  await expect(panel).toHaveAttribute('data-to-apply', '0');
  const row = panel.getByTestId('invoice-price-row');
  await expect(row).toHaveAttribute('data-status', 'late');
  await expect(row).toContainText('fattura più vecchia del prezzo corrente');
  await expect(row).toContainText(TODAY.split('-').reverse().join('/'));
  // Nessun pulsante principale da premere per sbaglio: il prezzo resta 9,00.
  await expect(panel.getByRole('button', { name: /^Applica (il prezzo|i \d+ prezzi)$/ })).toHaveCount(0);
  expect(priceOf(burro)).toBe(9);
  await snap(page, 'R3-fattura-tardiva');

  const late = page.getByTestId('invoice-prices-late');
  const explicit = late.getByRole('button', { name: 'Applica comunque il prezzo più vecchio' });
  const box = await explicit.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);
  await explicit.click();
  await expect.poll(() => priceOf(burro)).toBe(8.5);
  expect(db(`select count(*) from public.ingredient_price_events where ingredient_product_id = '${burro}' and source = 'invoice'`)).toBe('1');
  await page.context().close();
});

test('F1 · i filtri di una vista restano quando si passa da un\'altra scheda e si torna', async ({ browser }) => {
  const page = await ownerPage(browser);
  await page.goto('/documents');
  await page.getByTestId('documents-status-filter').getByRole('link', { name: /Registrati/ }).click();
  await expect(page).toHaveURL(/stato=matched/);
  await expect(page.locator('[data-testid="document-row"], [data-testid="document-card"]').filter({ hasText: 'FT-R3-E2E-1' }).filter({ visible: true }).first()).toBeVisible();
  // Passo agli ordini, cerco un fornitore, poi torno ai documenti: ritrovo «Registrati».
  await page.getByTestId('warehouse-tab-ordini').click();
  await expect(page).toHaveURL(/\/orders/);
  await page.getByTestId('orders-search').locator('input[name="q"]').fill('Molino R3');
  await page.getByTestId('orders-search').locator('input[name="q"]').press('Enter');
  await expect(page).toHaveURL(/q=Molino/);
  await expect(page.getByTestId('warehouse-tab-documenti')).toHaveAttribute('href', /stato=matched/);
  await page.getByTestId('warehouse-tab-documenti').click();
  await expect(page).toHaveURL(/\/documents\?.*stato=matched/);
  await expect(page.getByTestId('documents-status-filter').locator('[aria-current="page"]')).toHaveText(/Registrati/);
  // E gli ordini ricordano la ricerca.
  await expect(page.getByTestId('warehouse-tab-ordini')).toHaveAttribute('href', /q=Molino/);
  // La scheda attiva riporta alla vista senza filtri.
  await expect(page.getByTestId('warehouse-tab-documenti')).toHaveAttribute('href', '/documents');
  // Un filtro senza risultati lo dice, non mostra una pagina vuota.
  await page.goto('/orders?q=nessun-fornitore-cosi');
  await expect(page.getByTestId('orders-empty-filter')).toBeVisible();
  await page.context().close();
});
