// =============================================================================
// e2e/measure/fornitore-path.spec.ts — percorso congiunto fornitore ↔ pasticceria
// sulla build di produzione, con i tempi (SUPPLIER_RELEASE.md, verifica finale).
//
// Il fornitore aggiorna il prezzo della farina → la pasticceria ordina al prezzo nuovo →
// il fornitore trova l'ordine in «Da accettare», lo porta avanti dalle code, allega il DDT
// e segna la consegna → la pasticceria apre l'originale e registra il carico → il fornitore
// ritrova l'ordine dalla scheda della pasticceria. Sessioni separate, terza organizzazione
// (fornitore T) per l'isolamento. Telefono: tocchi veri (iPhone 14); desktop: tastiera.
//
// Il fornitore ha 1031 ordini (1030 storici della pasticceria B): le code si misurano con una storia vera.
// Tempi: orologio del test fra il comando e l'esito sullo schermo (le attese di Playwright
// arrotondano per eccesso di qualche decina di ms). Le letture girano RUNS volte.
// Lancio: E2E_PW_CONFIG=./measure/playwright.config.ts scripts/e2e/local.sh test fornitore-path.spec.ts
// =============================================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { login } from '../helpers/flows';
import { db, homeFixturesAvailable } from '../helpers/home-fixtures';
import { createSupplierWorld, movementsOf, orderLines, syntheticPdf, worldAvailable, type WorldUser } from '../helpers/supplier-world';

const OUT = process.env.HOME_PATHS_OUT || path.resolve(__dirname, '..', 'artifacts', 'fornitore-path');
const RUNS = 3;

test.skip(!homeFixturesAvailable || !worldAvailable, 'solo sullo stack E2E locale');

const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];

async function timed(fn: () => Promise<unknown>): Promise<number> {
  const t0 = performance.now();
  await fn();
  return Math.round(performance.now() - t0);
}

test('percorso congiunto: prezzo, ordine, code, DDT, carico, scheda', async ({ browser, browserName: _b }, info) => {
  test.setTimeout(420_000);
  const phone = info.project.name === 'telefono';
  const press = (l: Locator) => (phone ? l.tap() : l.click());
  const times: Record<string, number[]> = {};
  const note = (k: string, ms: number) => { (times[k] ??= []).push(ms); };

  const w = await createSupplierWorld();
  const session = async (b: Browser, u: WorldUser): Promise<Page> => {
    const ctx = await b.newContext({ ...info.project.use, storageState: { cookies: [], origins: [] } });
    const p = await ctx.newPage();
    await login(p, u.email, u.password);
    return p;
  };
  const sup = await session(browser, w.S.owner);
  const cust = await session(browser, w.A.owner);
  const other = await session(browser, w.T.owner);

  // 1 · prezzo della farina: da 1,20 a 1,35 (desktop: solo tastiera; telefono: tocchi).
  await sup.goto('/supplier/catalog');
  const row = sup.locator(`[data-testid="catalog-row-${w.items.farina}"]:visible, [data-testid="catalog-row-m-${w.items.farina}"]:visible`).first();
  for (const [i, price] of ['1,30', '1,32', '1,35'].entries()) {
    const open = row.getByRole('button', { name: /^Cambia il prezzo di/u });
    if (phone) await open.tap(); else { await open.focus(); await sup.keyboard.press('Enter'); }
    const input = row.getByLabel(/prezzo per/u);
    await expect(input).toBeFocused();
    await input.fill(price);
    note('salvataggio prezzo', await timed(async () => {
      if (phone) await row.getByRole('button', { name: 'Salva prezzo' }).tap(); else await sup.keyboard.press('Enter');
      await expect(row.getByRole('status')).toContainText(`in vigore €${price}/kg`);
    }));
    // Il fuoco torna al comando: si può cambiare ancora senza mouse.
    await expect(row.getByRole('button', { name: /^Cambia il prezzo di/u })).toBeFocused();
    if (i === 0) expect(db(`select trim_scale(unit_price) from public.supplier_catalog_items where id = '${w.items.farina}'`)).toBe('1.3');
  }

  // 2 · la pasticceria ordina al prezzo nuovo.
  await cust.goto(`/marketplace/orders/new?connection=${w.A.connectionId}`);
  await cust.locator(`#qty-${w.items.farina}:visible, #qty-m-${w.items.farina}:visible`).first().fill('10');
  await expect(cust.getByTestId('cart-total')).toContainText('13,50 €');
  await press(cust.getByRole('button', { name: 'Invia ordine' }));
  await cust.waitForURL(/\/marketplace\/orders\/[0-9a-f-]{36}/u, { timeout: 45_000 });
  const orderId = cust.url().match(/orders\/([0-9a-f-]{36})/u)![1];
  expect(orderLines(orderId)).toEqual([{ name: 'Farina 00 Rilascio', qty: 10, price: 1.35 }]);
  const movementsBefore = movementsOf(w.A.orgId);

  // Un fornitore con storia: 1030 ordini già evasi (pasticceria B), oltre le 1000 righe del Data API.
  db(`with o as (insert into public.marketplace_orders (customer_org_id, supplier_org_id, connection_id, status, submitted_at, created_at)
        select '${w.B.orgId}', '${w.S.orgId}', '${w.B.connectionId}', 'delivered', now() - interval '200 days' - make_interval(mins => g), now() - interval '200 days' - make_interval(mins => g)
        from generate_series(1, 1030) g returning id)
      insert into public.marketplace_order_lines (order_id, name_snapshot, unit, quantity, unit_price_snapshot, sort_order) select id, 'Burro Rilascio', 'kg', 1, 8.5, 0 from o`);

  // 3 · il fornitore apre la home: l'ordine è in «Da accettare».
  for (let r = 0; r < RUNS; r++) {
    note('apertura code (home)', await timed(async () => {
      await sup.goto('/supplier');
      await expect(sup.getByTestId('queue-da_accettare').locator(`[data-order-id="${orderId}"]`)).toBeVisible();
    }));
  }
  await expect(sup.getByTestId('queue-count-da_accettare')).toHaveText('(1)');

  // 4 · dalle code: accetta (doppio tocco sul telefono, un passaggio solo), prepara, spedisce.
  const steps: [string, string, string][] = [
    ['da_accettare', 'Accetta ordine', 'accepted'],
    ['da_preparare', 'Metti in preparazione', 'in_preparation'],
    ['da_spedire', 'Segna come spedito', 'shipped'],
  ];
  for (const [queue, action, to] of steps) {
    await sup.goto('/supplier');
    await press(sup.getByTestId(`queue-${queue}`).locator(`[data-order-id="${orderId}"] a`));
    await sup.waitForURL(new RegExp(`/supplier/orders/${orderId}`, 'u'));
    const button = sup.getByRole('button', { name: action });
    note('cambio di stato', await timed(async () => {
      if (phone && to === 'accepted') { await button.tap(); await button.tap({ force: true }).catch(() => undefined); } else await press(button);
      await expect(sup.getByTestId('status-done')).toBeVisible({ timeout: 30_000 });
    }));
    expect(db(`select status from public.marketplace_orders where id = '${orderId}'`)).toBe(to);
    expect(db(`select count(*) from public.marketplace_order_status_history where order_id = '${orderId}' and to_status = '${to}'`)).toBe('1');
  }

  // 5 · DDT originale: scelta del file, invio, poi la consegna. Un primo invio con la rete giù.
  const pdf = syntheticPdf(`DDT-PERCORSO-${w.tag}-${info.project.name}`, 4 * 1024 * 1024);
  const box = sup.getByTestId('supplier-document-upload');
  await box.getByLabel('Numero').fill(`200/${w.tag}`);
  await box.getByLabel(/^File/u).setInputFiles({ name: 'ddt-200.pdf', mimeType: 'application/pdf', buffer: pdf });
  await expect(box.getByTestId('supplier-document-file')).toContainText('ddt-200.pdf');
  const orderUrl = new RegExp(`/supplier/orders/${orderId}`, 'u');
  await sup.route(orderUrl, (r) => (r.request().method() === 'POST' ? r.abort('internetdisconnected') : r.continue()));
  await press(box.getByRole('button', { name: 'Invia il DDT' }));
  await expect(box.getByTestId('supplier-document-error')).toContainText('Connessione interrotta', { timeout: 30_000 });
  await sup.unroute(orderUrl);
  await expect(box.getByTestId('supplier-document-file')).toContainText('ddt-200.pdf');
  let sentAt = 0;
  note('invio DDT 4 MB (trasferimento)', await timed(async () => {
    await press(box.getByRole('button', { name: /Invia il DDT|Riprova l'invio/u }));
    await expect(box.getByTestId('supplier-document-sent')).toBeVisible({ timeout: 45_000 });
  }));
  sentAt = performance.now();
  await cust.goto(`/marketplace/orders/${orderId}`);
  await expect(cust.getByTestId('order-documents')).toContainText(`200/${w.tag}`);
  note('DDT visibile alla pasticceria (dalla fine dell\'invio)', Math.round(performance.now() - sentAt));
  expect(db(`select count(*) from public.commercial_documents where marketplace_order_id = '${orderId}'`)).toBe('1');
  const href = await cust.getByTestId('order-document-file').getAttribute('href');
  expect(Buffer.from(await (await cust.request.get(href!)).body()).equals(pdf)).toBe(true);

  // Fattura vicina al limite dei 10 MB: passa intera, stessi byte dall'altra parte.
  const big = syntheticPdf(`FATTURA-PERCORSO-${w.tag}`, 9.5 * 1024 * 1024);
  await box.getByLabel('Tipo').selectOption({ label: 'Fattura' });
  await box.getByLabel('Numero').fill(`F-200/${w.tag}`);
  await box.getByLabel(/^File/u).setInputFiles({ name: 'fattura-200.pdf', mimeType: 'application/pdf', buffer: big });
  note('invio fattura 9,5 MB (trasferimento)', await timed(async () => {
    await press(box.getByRole('button', { name: 'Invia la fattura' }));
    await expect(box.getByTestId('supplier-sent-documents')).toContainText(`F-200/${w.tag}`, { timeout: 90_000 });
  }));
  await cust.goto(`/marketplace/orders/${orderId}`);
  const bigLink = cust.getByTestId('order-documents').locator('li', { hasText: `F-200/${w.tag}` }).getByTestId('order-document-file');
  expect(Buffer.from(await (await cust.request.get((await bigLink.getAttribute('href'))!)).body()).equals(big)).toBe(true);

  await press(sup.getByRole('button', { name: 'Segna come consegnato' }));
  await expect(sup.getByTestId('status-done')).toBeVisible({ timeout: 30_000 });
  expect(movementsOf(w.A.orgId)).toBe(movementsBefore);

  // 6 · la pasticceria registra il carico: solo ora il magazzino si muove, il DDT si lega.
  await cust.goto(`/marketplace/orders/${orderId}`);
  await press(cust.getByRole('button', { name: 'Registra carico a magazzino' }));
  await expect(cust.getByText('Carico registrato a magazzino')).toBeVisible({ timeout: 45_000 });
  expect(movementsOf(w.A.orgId)).toBeGreaterThan(movementsBefore);
  expect(db(`select count(*) from public.commercial_documents d join public.purchase_orders p on p.id = d.purchase_order_id where d.marketplace_order_id = '${orderId}'`)).toBe('2');

  // 7 · il fornitore ricostruisce la fornitura dalla scheda e torna indietro.
  for (let r = 0; r < RUNS; r++) {
    await sup.goto('/supplier/customers');
    note('apertura scheda cliente', await timed(async () => {
      await press(sup.locator(`[data-testid="customer-row"][data-customer-id="${w.A.orgId}"] a`));
      await expect(sup.getByTestId('card-history-count')).toHaveText('(1)');
    }));
  }
  await expect(sup.getByTestId('card-docs')).toContainText(`200/${w.tag}`);
  await press(sup.locator(`[data-testid="history-order"][data-order-id="${orderId}"] a`));
  await expect(sup.getByTestId('order-back')).toHaveText('← Scheda cliente');
  if (phone) await sup.getByTestId('order-back').tap();
  else { await sup.getByTestId('order-back').focus(); await sup.keyboard.press('Enter'); }
  await sup.waitForURL(new RegExp(`/supplier/customers/${w.A.orgId}$`, 'u'));

  // Terza organizzazione: niente di tutto questo.
  await other.goto('/supplier');
  await expect(other.getByTestId('queue-count-da_accettare')).toHaveText('(0)');
  await other.goto(`/supplier/customers/${w.A.orgId}`);
  await expect(other.getByRole('heading', { name: '404' })).toBeVisible();
  await other.goto(`/supplier/orders/${orderId}`);
  await expect(other.getByText(`200/${w.tag}`)).toHaveCount(0);

  const report = Object.fromEntries(Object.entries(times).map(([k, v]) => [k, { mediana: median(v), min: Math.min(...v), max: Math.max(...v), n: v.length }]));
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `fornitore-${info.project.name}.json`), JSON.stringify({ ddtBytes: pdf.length, fatturaBytes: big.length, ...report }, null, 2));
  console.log(`[misure ${info.project.name}] ${JSON.stringify(report)}`);
});
