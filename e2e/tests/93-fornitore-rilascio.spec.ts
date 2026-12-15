// =============================================================================
// Workspace fornitore pronto per il rilascio (SUPPLIER_RELEASE.md).
// Mondo sintetico proprio (e2e/helpers/supplier-world.ts): fornitore S con due
// operatori, pasticcerie A e B collegate a S, fornitore T con la sua pasticceria.
// Ogni scrittura si controlla sul database oltre al messaggio in pagina.
//   P · prezzi del catalogo       D · DDT originale fino al ricevimento
//   C · scheda della pasticceria  H · code della home e ciclo di vita
// =============================================================================
import { createHash, randomUUID } from 'node:crypto';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { login } from '../helpers/flows';
import { db, homeFixturesAvailable } from '../helpers/home-fixtures';
import {
  createSupplierWorld, movementsOf, orderLines, putStorageObject, rest, storageObject, syntheticPdf,
  userToken, worldAvailable, type SupplierWorld, type WorldUser,
} from '../helpers/supplier-world';

test.describe.configure({ mode: 'serial' });

let w: SupplierWorld;
const state: { order1?: string; order2?: string; order3?: string; docId?: string; pdf?: Buffer; lifecycle?: string } = {};

async function sessionFor(browser: Browser, user: WorldUser, viewport = { width: 1280, height: 900 }): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ viewport, storageState: { cookies: [], origins: [] } });
  const page = await ctx.newPage();
  await login(page, user.email, user.password);
  return { ctx, page };
}

const priceOf = (itemId: string) => db(`select coalesce(trim_scale(unit_price)::text, 'null') from public.supplier_catalog_items where id = '${itemId}'`);
const auditCount = (itemId: string) => Number(db(`select count(*) from public.audit_logs where entity_id = '${itemId}' and action = 'catalog_item.price_changed'`));
/** Transizione fatta dal fornitore col suo JWT (trigger di stato e cronologia veri). */
async function supplierMoves(orderId: string, ...steps: string[]) {
  const token = await userToken(w.S.owner);
  for (const to of steps) {
    const r = await rest(token, `marketplace_orders?id=eq.${orderId}`, { method: 'PATCH', body: JSON.stringify({ status: to }) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
}
const ordersOf = (orgId: string) => Number(db(`select count(*) from public.marketplace_orders where customer_org_id = '${orgId}'`));

/** La riga del catalogo (tabella su desktop, scheda su telefono) visibile in questa finestra. */
function catalogRow(page: Page, itemId: string) {
  return page.locator(`[data-testid="catalog-row-${itemId}"]:visible, [data-testid="catalog-row-m-${itemId}"]:visible`).first();
}

async function setPrice(page: Page, itemId: string, value: string) {
  const row = catalogRow(page, itemId);
  await row.getByRole('button', { name: /^Cambia il prezzo di/u }).click();
  const input = row.getByLabel(/prezzo per/u);
  await expect(input).toBeFocused();
  await input.fill(value);
  await row.getByRole('button', { name: 'Salva prezzo' }).click();
}

async function placeOrder(page: Page, quantities: Record<string, string>): Promise<string> {
  await page.goto(`/marketplace/orders/new?connection=${w.A.connectionId}`);
  for (const [itemId, qty] of Object.entries(quantities)) await page.locator(`#qty-${itemId}:visible`).fill(qty);
  await page.getByRole('button', { name: 'Invia ordine' }).click();
  await page.waitForURL(/\/marketplace\/orders\/[0-9a-f-]{36}/u, { timeout: 45_000 });
  return page.url().match(/orders\/([0-9a-f-]{36})/u)![1];
}

test.beforeAll(async () => {
  test.skip(!homeFixturesAvailable || !worldAvailable, 'mondo sintetico solo sullo stack E2E locale');
  w = await createSupplierWorld();
});

// ── 1. PREZZI ────────────────────────────────────────────────────────────────

test('P1 · ordine al prezzo A, prezzo cambiato in B: il primo resta ad A, il secondo nasce a B, nei due workspace', async ({ browser }) => {
  test.setTimeout(240_000);
  const cust = await sessionFor(browser, w.A.owner);
  const sup = await sessionFor(browser, w.S.owner);

  state.order1 = await placeOrder(cust.page, { [w.items.farina]: '10' });
  expect(orderLines(state.order1)).toEqual([{ name: 'Farina 00 Rilascio', qty: 10, price: 1.2 }]);

  await sup.page.goto('/supplier/catalog');
  await expect(catalogRow(sup.page, w.items.farina)).toContainText('€1,20/kg');
  await setPrice(sup.page, w.items.farina, '1,35');
  await expect(catalogRow(sup.page, w.items.farina).getByRole('status')).toContainText('in vigore €1,35/kg');
  await expect(catalogRow(sup.page, w.items.farina).getByTestId(`catalog-price-${w.items.farina}`)).toContainText('€1,35/kg');
  expect(priceOf(w.items.farina)).toBe('1.35');
  expect(auditCount(w.items.farina)).toBe(1);
  await expect(catalogRow(sup.page, w.items.farina).getByRole('button', { name: /^Cambia il prezzo di/u })).toBeFocused();

  // Il primo ordine conserva il prezzo d'origine, nei due workspace.
  expect(orderLines(state.order1)).toEqual([{ name: 'Farina 00 Rilascio', qty: 10, price: 1.2 }]);
  await cust.page.goto(`/marketplace/orders/${state.order1}`);
  await expect(cust.page.getByTestId('order-total')).toHaveText('12,00 €');
  await sup.page.goto(`/supplier/orders/${state.order1}`);
  await expect(sup.page.getByTestId('order-total')).toHaveText('12,00 €');

  // Il secondo ordine nasce al prezzo nuovo.
  state.order2 = await placeOrder(cust.page, { [w.items.farina]: '10' });
  expect(orderLines(state.order2)).toEqual([{ name: 'Farina 00 Rilascio', qty: 10, price: 1.35 }]);
  await expect(cust.page.getByTestId('order-total')).toHaveText('13,50 €');
  await sup.page.goto(`/supplier/orders/${state.order2}`);
  await expect(sup.page.getByTestId('order-total')).toHaveText('13,50 €');
  await cust.ctx.close(); await sup.ctx.close();
});

test('P2 · carrello aperto durante la modifica: nessun ordine al prezzo non visto, nuovo totale prima di reinviare', async ({ browser }) => {
  test.setTimeout(240_000);
  const cust = await sessionFor(browser, w.A.owner);
  const sup = await sessionFor(browser, w.S.owner);

  await cust.page.goto(`/marketplace/orders/new?connection=${w.A.connectionId}`);
  await cust.page.locator(`#qty-${w.items.farina}`).fill('10');
  await expect(cust.page.getByTestId('cart-total')).toContainText('13,50 €');

  await sup.page.goto('/supplier/catalog');
  await setPrice(sup.page, w.items.farina, '1,50');
  await expect(catalogRow(sup.page, w.items.farina).getByRole('status')).toContainText('in vigore €1,50/kg');

  const before = ordersOf(w.A.orgId);
  await cust.page.getByRole('button', { name: 'Invia ordine' }).click();
  await expect(cust.page.getByTestId('order-error')).toContainText('Farina 00 Rilascio da €1,35/kg a €1,50/kg', { timeout: 30_000 });
  await expect(cust.page.getByTestId('order-error')).toContainText("L'ordine non è partito");
  expect(ordersOf(w.A.orgId)).toBe(before);
  // Il carrello si ricarica: prezzo nuovo, «era», totale nuovo, quantità ancora lì.
  await expect(cust.page.getByTestId('cart-total')).toContainText('15,00 €', { timeout: 30_000 });
  await expect(cust.page.getByText('era €1,35/kg', { exact: true })).toBeVisible();
  await expect(cust.page.locator(`#qty-${w.items.farina}`)).toHaveValue('10');

  await cust.page.getByRole('button', { name: 'Invia ordine' }).click();
  await cust.page.waitForURL(/\/marketplace\/orders\/[0-9a-f-]{36}/u, { timeout: 45_000 });
  state.order3 = cust.page.url().match(/orders\/([0-9a-f-]{36})/u)![1];
  expect(orderLines(state.order3)).toEqual([{ name: 'Farina 00 Rilascio', qty: 10, price: 1.5 }]);
  expect(ordersOf(w.A.orgId)).toBe(before + 1);
  await cust.ctx.close(); await sup.ctx.close();
});

test('P3 · doppio salvataggio, risposta persa, rete giù, collega più veloce: un prezzo solo, mai sovrascritto in silenzio', async ({ browser }) => {
  test.setTimeout(240_000);
  const sup = await sessionFor(browser, w.S.owner);
  const page = sup.page;
  await page.goto('/supplier/catalog');
  const row = catalogRow(page, w.items.burro);

  // Doppio tocco su «Salva prezzo»: una scrittura e una riga di registro.
  const audits = auditCount(w.items.burro);
  await row.getByRole('button', { name: /^Cambia il prezzo di/u }).click();
  await row.getByLabel(/prezzo per/u).fill('8,90');
  await row.getByRole('button', { name: 'Salva prezzo' }).dblclick();
  await expect(row.getByRole('status')).toContainText('in vigore €8,90/kg');
  expect(priceOf(w.items.burro)).toBe('8.9');
  expect(auditCount(w.items.burro)).toBe(audits + 1);

  // Rete giù prima del server: il campo resta, nessuna scrittura; poi riprova e salva.
  await page.route('**/supplier/catalog', (r) => (r.request().method() === 'POST' ? r.abort('internetdisconnected') : r.continue()));
  await row.getByRole('button', { name: /^Cambia il prezzo di/u }).click();
  await row.getByLabel(/prezzo per/u).fill('9,10');
  await row.getByRole('button', { name: 'Salva prezzo' }).click();
  await expect(row.getByRole('alert')).toContainText('Connessione interrotta');
  await expect(row.getByLabel(/prezzo per/u)).toHaveValue('9,10');
  expect(priceOf(w.items.burro)).toBe('8.9');
  await page.unroute('**/supplier/catalog');
  await row.getByRole('button', { name: 'Salva prezzo' }).click();
  await expect(row.getByRole('status')).toContainText('in vigore €9,10/kg');
  expect(priceOf(w.items.burro)).toBe('9.1');

  // Risposta persa DOPO il salvataggio: il nuovo tentativo dice che era già quello.
  let dropped = false;
  await page.route('**/supplier/catalog', async (r) => {
    if (r.request().method() !== 'POST' || dropped) return r.continue();
    dropped = true;
    await r.fetch();          // il server salva
    return r.abort('connectionreset'); // la risposta non arriva
  });
  await row.getByRole('button', { name: /^Cambia il prezzo di/u }).click();
  await row.getByLabel(/prezzo per/u).fill('9,30');
  await row.getByRole('button', { name: 'Salva prezzo' }).click();
  await expect(row.getByRole('alert')).toContainText('Connessione interrotta');
  expect(priceOf(w.items.burro)).toBe('9.3');
  await row.getByRole('button', { name: 'Salva prezzo' }).click();
  await expect(row.getByRole('status')).toContainText('il prezzo era già questo');
  await page.unroute('**/supplier/catalog');
  const auditsAfterLost = auditCount(w.items.burro);

  // Un collega cambia il prezzo mentre il campo è aperto: niente sovrascrittura.
  await row.getByRole('button', { name: /^Cambia il prezzo di/u }).click();
  await row.getByLabel(/prezzo per/u).fill('9,50');
  const colleague = await sessionFor(browser, w.S.colleague, { width: 390, height: 844 });
  await colleague.page.goto('/supplier/catalog');
  await setPrice(colleague.page, w.items.burro, '9,40');
  await expect(catalogRow(colleague.page, w.items.burro).getByRole('status')).toContainText('in vigore €9,40/kg');
  await row.getByRole('button', { name: 'Salva prezzo' }).click();
  await expect(row.getByRole('alert')).toContainText('ora è €9,40/kg');
  expect(priceOf(w.items.burro)).toBe('9.4');
  expect(auditCount(w.items.burro)).toBe(auditsAfterLost + 1);
  // Riletto il prezzo nuovo, il salvataggio voluto passa.
  await row.getByRole('button', { name: 'Salva prezzo' }).click();
  await expect(row.getByRole('status')).toContainText('in vigore €9,50/kg');
  expect(priceOf(w.items.burro)).toBe('9.5');
  await colleague.ctx.close(); await sup.ctx.close();
});

test('P4 · telefono: prezzo assente e prezzo zero sono diversi; valore ambiguo rifiutato; Esc riporta al comando', async ({ browser }) => {
  test.setTimeout(180_000);
  const sup = await sessionFor(browser, w.S.colleague, { width: 375, height: 812 });
  const page = sup.page;
  await page.goto('/supplier/catalog');
  const row = catalogRow(page, w.items.zucchero);
  await expect(row).toContainText('Prezzo non indicato');

  await row.getByRole('button', { name: /^Cambia il prezzo di/u }).click();
  await row.getByLabel(/prezzo per/u).fill('1.234,56');
  await row.getByRole('button', { name: 'Salva prezzo' }).click();
  await expect(row.getByRole('alert')).toContainText('senza punti delle migliaia');
  expect(priceOf(w.items.zucchero)).toBe('null');
  await page.keyboard.press('Escape');
  await expect(row.getByRole('button', { name: /^Cambia il prezzo di/u })).toBeFocused();

  await setPrice(page, w.items.zucchero, '0');
  await expect(row.getByRole('status')).toContainText('in vigore €0,00/kg');
  expect(priceOf(w.items.zucchero)).toBe('0');
  await setPrice(page, w.items.zucchero, '');
  await expect(row.getByRole('status')).toContainText('nessun prezzo indicato');
  expect(priceOf(w.items.zucchero)).toBe('null');

  // Nel carrello il prezzo assente resta fuori dal totale e si dice.
  const cust = await sessionFor(browser, w.A.owner);
  await cust.page.goto(`/marketplace/orders/new?connection=${w.A.connectionId}`);
  await cust.page.locator(`#qty-${w.items.zucchero}`).fill('2');
  await expect(cust.page.getByTestId('cart-total')).toContainText('1 articolo senza prezzo, fuori dal totale');
  await cust.ctx.close(); await sup.ctx.close();
});

test('P5 · un altro fornitore non cambia il prezzo di S: né dalla sua pagina né con il suo JWT', async ({ browser }) => {
  const t = await sessionFor(browser, w.T.owner);
  await t.page.goto('/supplier/catalog');
  await expect(t.page.getByRole('cell', { name: /^Mascarpone Terzo/u })).toBeVisible();
  await expect(t.page.getByText('Farina 00 Rilascio')).toHaveCount(0);
  const token = await userToken(w.T.owner);
  const before = priceOf(w.items.farina);
  const r = await rest(token, `supplier_catalog_items?id=eq.${w.items.farina}`, { method: 'PATCH', body: JSON.stringify({ unit_price: 0.01 }) });
  expect(r.body).toEqual([]);
  expect(priceOf(w.items.farina)).toBe(before);
  // Nemmeno la pasticceria (cliente) scrive il catalogo.
  const a = await rest(await userToken(w.A.owner), `supplier_catalog_items?id=eq.${w.items.farina}`, { method: 'PATCH', body: JSON.stringify({ unit_price: 0.01 }) });
  expect(a.body).toEqual([]);
  expect(priceOf(w.items.farina)).toBe(before);
  await t.ctx.close();
});

// ── 2. DDT ORIGINALE ─────────────────────────────────────────────────────────

const docsOf = (orderId: string) => db(`select count(*) from public.commercial_documents where marketplace_order_id = '${orderId}'`);

test('D1 · il fornitore invia il PDF, la pasticceria apre lo stesso originale dall\'ordine e dai documenti; zero movimenti', async ({ browser }) => {
  test.setTimeout(240_000);
  await supplierMoves(state.order1!, 'accepted');
  const movementsBefore = movementsOf(w.A.orgId);
  const sup = await sessionFor(browser, w.S.owner, { width: 390, height: 844 });
  state.pdf = syntheticPdf(`DDT-E2E-${w.tag}-1`);
  await sup.page.goto(`/supplier/orders/${state.order1}`);
  const box = sup.page.getByTestId('supplier-document-upload');
  await box.getByLabel('Numero').fill(`142/${w.tag}`);
  await box.getByLabel(/^File/u).setInputFiles({ name: 'ddt-142.pdf', mimeType: 'application/pdf', buffer: state.pdf });
  await expect(box.getByTestId('supplier-document-file')).toContainText('ddt-142.pdf');
  await box.getByRole('button', { name: 'Invia il DDT' }).click();
  await expect(box.getByTestId('supplier-document-sent')).toContainText("La pasticceria lo trova sull'ordine", { timeout: 45_000 });
  await expect(box.getByTestId('supplier-sent-documents')).toContainText(`DDT n. 142/${w.tag}`);

  const [docId, path, sha, org, by, lines] = db(`select d.id, d.storage_path, d.content_sha256, d.organization_id, d.uploaded_by_org_id,
      (select count(*) from public.document_line_items l where l.document_id = d.id)
    from public.commercial_documents d where d.marketplace_order_id = '${state.order1}'`).split('|');
  state.docId = docId;
  expect(sha).toBe(createHash('sha256').update(state.pdf).digest('hex'));
  expect(org).toBe(w.A.orgId);
  expect(by).toBe(w.S.orgId);
  expect(Number(lines)).toBe(1);
  expect(path.startsWith(`${w.A.orgId}/delivery_note/`)).toBe(true);
  expect((await storageObject(path))?.equals(state.pdf)).toBe(true);
  expect(movementsOf(w.A.orgId)).toBe(movementsBefore);

  // Il fornitore riapre il suo file.
  const supHref = await box.getByRole('link', { name: 'Apri il file' }).getAttribute('href');
  expect(Buffer.from(await (await sup.page.request.get(supHref!)).body()).equals(state.pdf)).toBe(true);

  // La pasticceria: dall'ordine e dai documenti, stesso documento e stessi byte.
  const cust = await sessionFor(browser, w.A.owner);
  await cust.page.goto(`/marketplace/orders/${state.order1}`);
  const docs = cust.page.getByTestId('order-documents');
  await expect(docs).toContainText(`DDT n. 142/${w.tag}`);
  const href = await docs.getByTestId('order-document-file').getAttribute('href');
  expect(Buffer.from(await (await cust.page.request.get(href!)).body()).equals(state.pdf)).toBe(true);
  await docs.getByRole('link', { name: 'Scheda documento' }).click();
  await cust.page.waitForURL(new RegExp(`/documents/${docId}$`, 'u'));
  await cust.page.goto('/documents');
  await expect(cust.page.locator(`a[href="/documents/${docId}"]:visible`).first()).toBeVisible();
  expect(movementsOf(w.A.orgId)).toBe(movementsBefore);
  await sup.ctx.close(); await cust.ctx.close();
});

test('D2 · risposta interrotta dopo il salvataggio, poi riprova: un solo documento; file rifiutato: niente', async ({ browser }) => {
  test.setTimeout(240_000);
  const sup = await sessionFor(browser, w.S.owner);
  const page = sup.page;
  await page.goto(`/supplier/orders/${state.order1}`);
  const box = page.getByTestId('supplier-document-upload');
  const second = syntheticPdf(`DDT-E2E-${w.tag}-2`);
  let dropped = false;
  await page.route(`**/supplier/orders/${state.order1}`, async (r) => {
    if (r.request().method() !== 'POST' || dropped) return r.continue();
    dropped = true;
    await r.fetch();
    return r.abort('connectionreset');
  });
  await box.getByLabel('Numero').fill(`143/${w.tag}`);
  await box.getByLabel(/^File/u).setInputFiles({ name: 'ddt-143.pdf', mimeType: 'application/pdf', buffer: second });
  await box.getByRole('button', { name: 'Invia il DDT' }).click();
  await expect(box.getByTestId('supplier-document-error')).toContainText('Connessione interrotta', { timeout: 45_000 });
  await expect(box.getByLabel('Numero')).toHaveValue(`143/${w.tag}`);
  await expect(box.getByTestId('supplier-document-file')).toContainText('ddt-143.pdf');
  expect(docsOf(state.order1!)).toBe('2');
  await page.unroute(`**/supplier/orders/${state.order1}`);
  await box.getByRole('button', { name: "Riprova l'invio" }).click();
  await expect(box.getByTestId('supplier-document-sent')).toContainText('era già arrivato', { timeout: 45_000 });
  expect(docsOf(state.order1!)).toBe('2');
  expect(Number(db(`select count(*) from public.document_line_items l join public.commercial_documents d on d.id = l.document_id where d.marketplace_order_id = '${state.order1}'`))).toBe(2);

  // File rifiutato (SVG travestito da PDF): nessun documento, nessun oggetto.
  await box.getByLabel('Numero').fill(`144/${w.tag}`);
  await box.getByLabel(/^File/u).setInputFiles({ name: 'ddt.pdf', mimeType: 'application/pdf', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>') });
  await box.getByRole('button', { name: 'Invia il DDT' }).click();
  await expect(box.getByTestId('supplier-document-error')).toBeVisible({ timeout: 30_000 });
  expect(docsOf(state.order1!)).toBe('2');
  await sup.ctx.close();
});

test('D3 · file già nello storage ma documento non scritto (errore fra i due): l\'invio converge su un documento', async ({ browser }) => {
  test.setTimeout(180_000);
  const pdf = syntheticPdf(`DDT-E2E-${w.tag}-3`);
  const sha = createHash('sha256').update(pdf).digest('hex');
  const path = `${w.A.orgId}/delivery_note/fornitore-${state.order2}-${sha.slice(0, 16)}.pdf`;
  await supplierMoves(state.order2!, 'accepted');
  await putStorageObject(path, pdf, 'application/pdf');
  const sup = await sessionFor(browser, w.S.owner);
  await sup.page.goto(`/supplier/orders/${state.order2}`);
  const box = sup.page.getByTestId('supplier-document-upload');
  await box.getByLabel('Numero').fill(`145/${w.tag}`);
  await box.getByLabel(/^File/u).setInputFiles({ name: 'ddt-145.pdf', mimeType: 'application/pdf', buffer: pdf });
  await box.getByRole('button', { name: 'Invia il DDT' }).click();
  await expect(box.getByTestId('supplier-document-sent')).toContainText("La pasticceria lo trova sull'ordine", { timeout: 45_000 });
  expect(db(`select count(*) || '|' || min(storage_path) from public.commercial_documents where marketplace_order_id = '${state.order2}'`)).toBe(`1|${path}`);
  await sup.ctx.close();
});

test('D4 · ordine storico con soli riferimenti; seconda pasticceria e altro fornitore non vedono il documento', async ({ browser }) => {
  test.setTimeout(180_000);
  await supplierMoves(state.order3!, 'accepted');
  db(`insert into public.commercial_documents (organization_id, marketplace_order_id, document_type, document_number, document_date, uploaded_by_org_id, notes)
      values ('${w.A.orgId}', '${state.order3}', 'delivery_note', 'STORICO-${w.tag}', current_date - 30, '${w.S.orgId}', 'solo riferimenti')`);
  const cust = await sessionFor(browser, w.A.owner);
  await cust.page.goto(`/marketplace/orders/${state.order3}`);
  await expect(cust.page.getByTestId('order-documents')).toContainText('Solo riferimenti');
  await expect(cust.page.getByTestId('order-document-file')).toHaveCount(0);

  const b = await sessionFor(browser, w.B.owner);
  const r1 = await b.page.goto(`/marketplace/orders/${state.order1}`);
  expect(r1?.status() === 404 || (await b.page.getByTestId('order-documents').count()) === 0).toBe(true);
  await b.page.goto(`/documents/${state.docId}`);
  await expect(b.page.getByText(`142/${w.tag}`)).toHaveCount(0);
  expect((await rest(await userToken(w.B.owner), `commercial_documents?id=eq.${state.docId}&select=id`)).body).toEqual([]);

  const t = await sessionFor(browser, w.T.owner);
  await t.page.goto(`/supplier/orders/${state.order1}`);
  await expect(t.page.getByTestId('supplier-document-upload')).toHaveCount(0);
  expect((await rest(await userToken(w.T.owner), `commercial_documents?id=eq.${state.docId}&select=id`)).body).toEqual([]);
  await cust.ctx.close(); await b.ctx.close(); await t.ctx.close();
});

// ── 3. SCHEDA DELLA PASTICCERIA ─────────────────────────────────────────────

const OPEN = `('submitted','accepted','in_preparation','shipped')`;
const openOf = (orgId: string) => Number(db(`select count(*) from public.marketplace_orders where supplier_org_id = '${w.S.orgId}' and customer_org_id = '${orgId}' and status in ${OPEN}`));
const historyOf = (orgId: string) => Number(db(`select count(*) from public.marketplace_orders where supplier_org_id = '${w.S.orgId}' and customer_org_id = '${orgId}' and status <> 'draft'`));
const sentDocsOf = (orgId: string) => Number(db(`select count(*) from public.commercial_documents where organization_id = '${orgId}' and uploaded_by_org_id = '${w.S.orgId}'`));

test('C1 · elenco clienti, scheda con conteggi, documento aperto, andata e ritorno dall\'ordine; indirizzi altrui 404', async ({ browser }) => {
  test.setTimeout(240_000);
  const sup = await sessionFor(browser, w.S.owner);
  const page = sup.page;
  await page.goto('/supplier/customers');
  const rows = page.getByTestId('customer-row');
  await expect(rows).toHaveCount(2);
  await expect(page.locator(`[data-customer-id="${w.T.customerOrgId}"]`)).toHaveCount(0);
  const rowA = page.locator(`[data-testid="customer-row"][data-customer-id="${w.A.orgId}"]`);
  await expect(rowA.getByTestId('customer-open-count')).toContainText(String(openOf(w.A.orgId)));

  await rowA.getByRole('link').click();
  await page.waitForURL(new RegExp(`/supplier/customers/${w.A.orgId}$`, 'u'));
  await expect(page.getByTestId('customer-name')).toHaveText(w.A.name);
  await expect(page.getByTestId('card-open-count')).toHaveText(`(${openOf(w.A.orgId)})`);
  await expect(page.getByTestId('card-history-count')).toHaveText(`(${historyOf(w.A.orgId)})`);
  await expect(page.getByTestId('card-docs-count')).toHaveText(`(${sentDocsOf(w.A.orgId)})`);
  await expect(page.getByTestId('card-last-order')).toBeVisible();

  // Il file dalla scheda è l'originale archiviato (hash uguale a quello registrato).
  const fileHref = await page.getByTestId('card-docs').getByRole('link', { name: 'Apri il file' }).first().getAttribute('href');
  const bytes = Buffer.from(await (await page.request.get(fileHref!)).body());
  const shas = db(`select content_sha256 from public.commercial_documents where organization_id = '${w.A.orgId}' and uploaded_by_org_id = '${w.S.orgId}' and content_sha256 is not null`).split('\n');
  expect(shas).toContain(createHash('sha256').update(bytes).digest('hex'));

  // Andata e ritorno: dall'ordine si torna alla scheda, non all'elenco degli ordini.
  await page.getByTestId('history-order').first().getByRole('link').click();
  await page.waitForURL(/\/supplier\/orders\/[0-9a-f-]{36}\?da=/u);
  await expect(page.getByTestId('order-back')).toHaveText('← Scheda cliente');
  await page.getByTestId('order-back').click();
  await page.waitForURL(new RegExp(`/supplier/customers/${w.A.orgId}$`, 'u'));
  // Un «da» qualsiasi non diventa un link: si torna agli ordini.
  await page.goto(`/supplier/orders/${state.order1}?da=https://example.test/`);
  await expect(page.getByTestId('order-back')).toHaveText('← Ordini clienti');

  // Con app/supplier/loading.tsx la risposta parte in streaming e lo stato HTTP resta 200: conta che
  // al posto della scheda ci sia la pagina «non trovata» e nessun dato della pasticceria.
  const expectNotFound = async (p: Page, id: string) => {
    await p.goto(`/supplier/customers/${id}`);
    await expect(p.getByRole('heading', { name: '404' }), id).toBeVisible();
    await expect(p.getByTestId('customer-name')).toHaveCount(0);
  };
  for (const id of [w.T.customerOrgId, '00000000-0000-4000-8000-000000000000', 'non-un-id']) await expectNotFound(page, id);
  const t = await sessionFor(browser, w.T.owner);
  await expectNotFound(t.page, w.A.orgId);
  await expect(t.page.getByText(w.A.name)).toHaveCount(0);
  await sup.ctx.close(); await t.ctx.close();
});

test('C2 · pasticceria collegata senza ordini: scheda vuota ma onesta', async ({ browser }) => {
  const sup = await sessionFor(browser, w.S.owner, { width: 390, height: 844 });
  await sup.page.goto(`/supplier/customers/${w.B.orgId}`);
  await expect(sup.page.getByTestId('card-no-orders')).toBeVisible();
  await expect(sup.page.getByTestId('card-open-count')).toHaveText('(0)');
  await expect(sup.page.getByTestId('card-history-count')).toHaveText('(0)');
  await expect(sup.page.getByTestId('card-docs-count')).toHaveText('(0)');
  await sup.ctx.close();
});

test('C3 · collegamento revocato: nell\'elenco come revocato, storico consultabile', async ({ browser }) => {
  const rOrg = randomUUID();
  const rConn = randomUUID();
  db(`insert into public.organizations (id, name, slug, city, account_type) values ('${rOrg}', 'Pasticceria Revocata ${w.tag}', 'e2e-${rOrg.slice(0, 13)}', 'Torino', 'customer');
      insert into public.supplier_customer_connections (id, supplier_org_id, customer_org_id, status, revoked_at) values ('${rConn}', '${w.S.orgId}', '${rOrg}', 'revoked', now() - interval '3 days');
      with o as (insert into public.marketplace_orders (customer_org_id, supplier_org_id, connection_id, status, submitted_at, created_at)
        select '${rOrg}', '${w.S.orgId}', '${rConn}', 'delivered', now() - make_interval(days => 10 + g), now() - make_interval(days => 10 + g) from generate_series(1, 2) g returning id)
      insert into public.marketplace_order_lines (order_id, name_snapshot, unit, quantity, unit_price_snapshot, sort_order) select id, 'Farina 00 Rilascio', 'kg', 5, 1.2, 0 from o`);
  const sup = await sessionFor(browser, w.S.owner);
  await sup.page.goto('/supplier/customers');
  const row = sup.page.locator(`[data-testid="customer-row"][data-customer-id="${rOrg}"]`);
  await expect(row).toContainText('Revocata');
  await row.getByRole('link').click();
  await expect(sup.page.getByTestId('customer-link-status')).toContainText('Collegamento revocato');
  await expect(sup.page.getByTestId('card-history-count')).toHaveText('(2)');
  await expect(sup.page.getByTestId('history-order')).toHaveCount(2);
  await sup.ctx.close();
});

test('C4 · storico oltre il limite delle 1000 righe: conteggio esatto, pagine senza doppioni fino all\'ultima', async ({ browser }) => {
  test.setTimeout(180_000);
  db(`with o as (insert into public.marketplace_orders (customer_org_id, supplier_org_id, connection_id, status, submitted_at, created_at)
        select '${w.B.orgId}', '${w.S.orgId}', '${w.B.connectionId}', 'delivered', now() - interval '200 days' - make_interval(mins => g), now() - interval '200 days' - make_interval(mins => g)
        from generate_series(1, 1030) g returning id)
      insert into public.marketplace_order_lines (order_id, name_snapshot, unit, quantity, unit_price_snapshot, sort_order) select id, 'Burro Rilascio', 'kg', 1, 8.5, 0 from o`);
  expect(historyOf(w.B.orgId)).toBe(1030);
  const sup = await sessionFor(browser, w.S.owner);
  const page = sup.page;
  await page.goto(`/supplier/customers/${w.B.orgId}`);
  await expect(page.getByTestId('card-history-count')).toHaveText('(1030)');
  const ids = async () => page.getByTestId('history-order').evaluateAll((els) => els.map((e) => e.getAttribute('data-order-id')));
  const first = await ids();
  expect(first).toHaveLength(20);
  await page.getByTestId('card-history-pager').getByRole('link', { name: /Meno recenti/u }).click();
  await page.waitForURL(/pagina=2/u);
  const second = await ids();
  expect(second).toHaveLength(20);
  expect(second.filter((id) => first.includes(id))).toEqual([]);
  await page.goto(`/supplier/customers/${w.B.orgId}?pagina=52`);
  expect(await ids()).toHaveLength(10);
  await expect(page.getByTestId('card-history-pager')).toContainText('52');
  await sup.ctx.close();
});

// ── 4. CODE DELLA HOME E CICLO DI VITA ──────────────────────────────────────

const statusOf = (orderId: string) => db(`select status from public.marketplace_orders where id = '${orderId}'`);
const historyRows = (orderId: string, to?: string) => Number(db(`select count(*) from public.marketplace_order_status_history where order_id = '${orderId}'${to ? ` and to_status = '${to}'` : ''}`));
const QUEUE_OF: Record<string, string> = { submitted: 'da_accettare', accepted: 'da_preparare', in_preparation: 'da_spedire', shipped: 'da_consegnare' };

/** In home: ogni coda conta come il database e l'ordine sta solo nella coda del suo stato. */
async function expectQueues(page: Page, orderId: string) {
  await page.goto('/supplier');
  const status = statusOf(orderId);
  for (const [st, key] of Object.entries(QUEUE_OF)) {
    const n = Number(db(`select count(*) from public.marketplace_orders where supplier_org_id = '${w.S.orgId}' and status = '${st}'`));
    await expect(page.getByTestId(`queue-count-${key}`), key).toHaveText(`(${n})`);
    await expect(page.getByTestId(`queue-${key}`).locator(`[data-order-id="${orderId}"]`), `${key} per ${status}`).toHaveCount(st === status ? 1 : 0);
  }
}

test('H1 · un ordine attraversa le code fino al ricevimento: conteggi, cronologia, DDT collegato, magazzino solo alla fine', async ({ browser }) => {
  test.setTimeout(300_000);
  const cust = await sessionFor(browser, w.A.owner);
  const sup = await sessionFor(browser, w.S.owner);
  const page = sup.page;
  const orderId = await placeOrder(cust.page, { [w.items.burro]: '3' });
  state.lifecycle = orderId;
  // La fixture inserisce la connessione direttamente. Riproduci la scheda fornitore
  // creata da connect_supplier e l'ingrediente già presente in pasticceria.
  db(`insert into public.suppliers (organization_id, supplier_org_id, name, email)
        values ('${w.A.orgId}', '${w.S.orgId}', '${w.S.name}', '${w.S.orgId}@example.test') on conflict do nothing;
      insert into public.ingredient_products (organization_id, supplier_id, name, unit)
        select '${w.A.orgId}', id, 'Burro Rilascio', 'kg' from public.suppliers
        where organization_id = '${w.A.orgId}' and supplier_org_id = '${w.S.orgId}';`);
  const movementsBefore = movementsOf(w.A.orgId);

  const steps: [string, string, string][] = [
    ['Accetta ordine', 'accepted', 'accettato'],
    ['Metti in preparazione', 'in_preparation', 'in preparazione'],
    ['Segna come spedito', 'shipped', 'spedito'],
  ];
  await expectQueues(page, orderId);
  for (const [action, to, label] of steps) {
    const before = historyRows(orderId);
    await page.getByTestId(`queue-${QUEUE_OF[statusOf(orderId)]}`).locator(`[data-order-id="${orderId}"] a`).click();
    await page.waitForURL(new RegExp(`/supplier/orders/${orderId}\\?da=`, 'u'));
    await expect(page.getByTestId('order-back')).toHaveText('← Home');
    await page.getByRole('button', { name: action }).click();
    await expect(page.getByTestId('status-done')).toHaveText(`Fatto: ora è «${label}».`, { timeout: 30_000 });
    expect(statusOf(orderId)).toBe(to);
    expect(historyRows(orderId)).toBe(before + 1);
    expect(movementsOf(w.A.orgId)).toBe(movementsBefore);
    await expectQueues(page, orderId);
  }

  // DDT originale e consegna dall'ordine, poi la pasticceria registra il carico.
  await page.goto(`/supplier/orders/${orderId}`);
  const box = page.getByTestId('supplier-document-upload');
  await box.getByLabel('Numero').fill(`150/${w.tag}`);
  await box.getByLabel(/^File/u).setInputFiles({ name: 'ddt-150.pdf', mimeType: 'application/pdf', buffer: syntheticPdf(`DDT-E2E-${w.tag}-150`) });
  await box.getByRole('button', { name: 'Invia il DDT' }).click();
  await expect(box.getByTestId('supplier-document-sent')).toBeVisible({ timeout: 45_000 });
  await page.getByRole('button', { name: 'Segna come consegnato' }).click();
  await expect(page.getByTestId('status-done')).toContainText('Fatto', { timeout: 30_000 });
  expect(statusOf(orderId)).toBe('delivered');
  await expectQueues(page, orderId);
  expect(movementsOf(w.A.orgId)).toBe(movementsBefore);

  await cust.page.goto(`/marketplace/orders/${orderId}`);
  await expect(cust.page.getByTestId('order-documents')).toContainText(`150/${w.tag}`);
  await cust.page.getByRole('button', { name: 'Apri il ricevimento' }).click();
  await cust.page.waitForURL(/\/receipts\/[0-9a-f-]{36}/u);
  await cust.page.getByRole('button', { name: 'Segna tutto arrivato' }).click();
  await expect(cust.page.locator('#conferma')).toContainText('tutto come atteso');
  expect(movementsOf(w.A.orgId)).toBe(movementsBefore);
  await cust.page.getByRole('button', { name: 'Conferma e aggiorna magazzino' }).click();
  await expect(cust.page.locator('[data-testid="passage-receipt"][data-kind="receipt"]')).toBeVisible({ timeout: 45_000 });
  await cust.page.goto(`/marketplace/orders/${orderId}`);
  await expect(cust.page.getByText('Carico registrato a magazzino')).toBeVisible({ timeout: 45_000 });
  expect(movementsOf(w.A.orgId)).toBeGreaterThan(movementsBefore);
  const [po, linked] = db(`select p.id, d.purchase_order_id from public.purchase_orders p
      join public.commercial_documents d on d.marketplace_order_id = p.marketplace_order_id where p.marketplace_order_id = '${orderId}'`).split('|');
  expect(po).toMatch(/^[0-9a-f-]{36}$/u);
  expect(linked).toBe(po);

  // La scheda di A ritrova l'ordine nello storico, già evaso.
  await page.goto(`/supplier/customers/${w.A.orgId}`);
  await expect(page.locator(`[data-testid="history-order"][data-order-id="${orderId}"]`)).toBeVisible();
  await expect(page.getByTestId('card-open-orders').locator(`[data-order-id="${orderId}"]`)).toHaveCount(0);
  await cust.ctx.close(); await sup.ctx.close();
});

test('H2 · doppio tocco, due operatori, pasticceria che annulla: un cambio solo e la pagina dice lo stato vero', async ({ browser }) => {
  test.setTimeout(240_000);
  const cust = await sessionFor(browser, w.A.owner);
  const owner = await sessionFor(browser, w.S.owner);
  const colleague = await sessionFor(browser, w.S.colleague, { width: 390, height: 844 });

  // Doppio tocco: il pulsante si blocca, un solo passaggio in cronologia.
  const o1 = await placeOrder(cust.page, { [w.items.farina]: '2' });
  await owner.page.goto(`/supplier/orders/${o1}`);
  await owner.page.getByRole('button', { name: 'Accetta ordine' }).dblclick();
  await expect(owner.page.getByTestId('status-done')).toBeVisible({ timeout: 30_000 });
  expect(historyRows(o1, 'accepted')).toBe(1);

  // Due operatori sullo stesso comando: il secondo riceve «era già», nessun secondo passaggio.
  await colleague.page.goto(`/supplier/orders/${o1}`);
  await owner.page.goto(`/supplier/orders/${o1}`);
  await owner.page.getByRole('button', { name: 'Metti in preparazione' }).click();
  await expect(owner.page.getByTestId('status-done')).toContainText('in preparazione', { timeout: 30_000 });
  await colleague.page.getByRole('button', { name: 'Metti in preparazione' }).click();
  await expect(colleague.page.getByTestId('status-done')).toContainText("L'ordine era già «in preparazione»", { timeout: 30_000 });
  expect(historyRows(o1, 'in_preparation')).toBe(1);

  // Il collega è rimasto indietro di due passi: il comando non vale più e lo dice.
  await colleague.page.goto(`/supplier/orders/${o1}`);
  await supplierMoves(o1, 'shipped', 'delivered');
  await colleague.page.getByRole('button', { name: 'Segna come spedito' }).click();
  await expect(colleague.page.getByTestId('status-error')).toContainText('adesso è «consegna segnata dal fornitore»', { timeout: 30_000 });
  expect(historyRows(o1, 'shipped')).toBe(1);

  // La pasticceria annulla mentre il fornitore sta per accettare.
  const o2 = await placeOrder(cust.page, { [w.items.farina]: '1' });
  await owner.page.goto(`/supplier/orders/${o2}`);
  const token = await userToken(w.A.owner);
  const r = await rest(token, `marketplace_orders?id=eq.${o2}`, { method: 'PATCH', body: JSON.stringify({ status: 'cancelled' }) });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  await owner.page.getByRole('button', { name: 'Accetta ordine' }).click();
  await expect(owner.page.getByTestId('status-error')).toContainText('adesso è «annullato»', { timeout: 30_000 });
  expect(statusOf(o2)).toBe('cancelled');
  await expect(owner.page.getByRole('button', { name: 'Accetta ordine' })).toHaveCount(0);

  // Rete caduta sul comando: messaggio chiaro, il secondo tentativo non raddoppia.
  const o3 = await placeOrder(cust.page, { [w.items.farina]: '1' });
  await owner.page.goto(`/supplier/orders/${o3}`);
  let dropped = false;
  await owner.page.route(`**/supplier/orders/${o3}`, async (route) => {
    if (route.request().method() !== 'POST' || dropped) return route.continue();
    dropped = true;
    await route.fetch();
    return route.abort('connectionreset');
  });
  await owner.page.getByRole('button', { name: 'Accetta ordine' }).click();
  await expect(owner.page.getByTestId('status-error')).toContainText('Connessione interrotta', { timeout: 30_000 });
  await owner.page.unroute(`**/supplier/orders/${o3}`);
  await owner.page.getByRole('button', { name: 'Accetta ordine' }).click();
  await expect(owner.page.getByTestId('status-done')).toContainText('era già «accettato»', { timeout: 30_000 });
  expect(historyRows(o3, 'accepted')).toBe(1);

  // Due operatori nello stesso istante: un solo passaggio, nessun errore per nessuno dei due.
  const o4 = await placeOrder(cust.page, { [w.items.farina]: '1' });
  await Promise.all([owner.page.goto(`/supplier/orders/${o4}`), colleague.page.goto(`/supplier/orders/${o4}`)]);
  await Promise.all([
    owner.page.getByRole('button', { name: 'Accetta ordine' }).click(),
    colleague.page.getByRole('button', { name: 'Accetta ordine' }).click(),
  ]);
  for (const p of [owner.page, colleague.page]) await expect(p.getByTestId('status-done')).toContainText('accettato', { timeout: 30_000 });
  await expect(owner.page.getByTestId('status-error')).toHaveCount(0);
  await expect(colleague.page.getByTestId('status-error')).toHaveCount(0);
  expect(historyRows(o4, 'accepted')).toBe(1);
  await cust.ctx.close(); await owner.ctx.close(); await colleague.ctx.close();
});
