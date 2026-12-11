// =============================================================================
// Workspace fornitore pronto per il rilascio (SUPPLIER_RELEASE.md).
// Mondo sintetico proprio (e2e/helpers/supplier-world.ts): fornitore S con due
// operatori, pasticcerie A e B collegate a S, fornitore T con la sua pasticceria.
// Ogni scrittura si controlla sul database oltre al messaggio in pagina.
//   P · prezzi del catalogo       D · DDT originale fino al ricevimento
// =============================================================================
import { createHash } from 'node:crypto';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { login } from '../helpers/flows';
import { db, homeFixturesAvailable } from '../helpers/home-fixtures';
import {
  createSupplierWorld, movementsOf, orderLines, putStorageObject, rest, storageObject, syntheticPdf,
  userToken, worldAvailable, type SupplierWorld, type WorldUser,
} from '../helpers/supplier-world';

test.describe.configure({ mode: 'serial' });

let w: SupplierWorld;
const state: { order1?: string; order2?: string; order3?: string; docId?: string; pdf?: Buffer } = {};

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
  for (const [itemId, qty] of Object.entries(quantities)) await page.locator(`#qty-${itemId}`).fill(qty);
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
