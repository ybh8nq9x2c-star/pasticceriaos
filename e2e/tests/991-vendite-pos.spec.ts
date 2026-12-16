// =============================================================================
// 991 · Reduction System (ADR 015) — vendite solo dalla cassa, lette in Analytics.
//
// Gira per ultima e sulla SECONDA pasticceria del seed: il passaggio al regime
// POS spegne i comandi di vendita manuale, che le altre spec usano sulla prima.
//
// Gli scontrini sono sintetici e nascono dal motore vero (ingest_sale_system,
// la stessa funzione chiamata dal webhook della cassa), sul solo stack locale:
// fuori da lì la spec si salta dichiarandolo.
//
//   ieri          60 scontrini (2 annullati), chiusura della cassa a 61 → incompleto
//   l'altro ieri  nulla dalla cassa → senza dati (NON zero)
//   3 giorni fa   2 scontrini, chiusura a 2 → verificato
//   4 giorni fa   chiusura a zero → zero verificato
// =============================================================================
import { expect, test, type Browser, type Page } from '@playwright/test';
import { openPage } from '../helpers/open-page';
import { S3_PROFILES } from '../helpers/accounts';
import { hasHorizontalOverflow, snap } from '../helpers/audit';
import { login } from '../helpers/flows';
import { db, homeFixturesAvailable } from '../helpers/home-fixtures';

test.describe.configure({ mode: 'serial' });

const who = S3_PROFILES.titolare2;
const ORG_NAME = 'Pasticceria Due E2E';
const romeDay = (offset: number) => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
const TODAY = romeDay(0);
const YESTERDAY = romeDay(-1);
const NO_DATA = romeDay(-2);
const VERIFIED = romeDay(-3);
const ZERO = romeDay(-4);

let orgId = '';
let recipeId = '';

async function ownerPage(browser: Browser, viewport = { width: 1440, height: 900 }): Promise<Page> {
  const ctx = await browser.newContext({ viewport, locale: 'it-IT', timezoneId: 'Europe/Rome' });
  const page = await ctx.newPage();
  await login(page, who!.email, who!.password);
  return page;
}

/** Uno scontrino della cassa, dal motore: riga collegata alla ricetta, banco scalato. */
const receipt = (id: string, day: string, hhmm: string, qty: number, amount: string) => db(`
  select public.ingest_sale_system('${orgId}'::uuid, jsonb_build_object(
    'external_sale_id', '${id}', 'external_store_id', 'CASSA-1', 'source', 'pos:mipos',
    'sold_at', ((('${day} ${hhmm}')::timestamp at time zone 'Europe/Rome'))::text,
    'status', 'processed', 'total_amount', '${amount}',
    'lines', jsonb_build_array(jsonb_build_object(
      'external_line_id', '0', 'external_product_ref', 'PLU-BRI', 'product_name_snapshot', 'Brioche',
      'recipe_id', '${recipeId}', 'quantity', ${qty}, 'unit_price', '1.20', 'status', 'deducted', 'sort_order', 0))))`);

test.beforeAll(() => {
  test.skip(!who, 'seconda organizzazione non nel seed (E2E_OWNER2_*)');
  test.skip(!homeFixturesAvailable, 'scontrini sintetici solo sullo stack E2E locale');
  orgId = db(`select id from public.organizations where name = '${ORG_NAME}'`);
  expect(orgId).toMatch(/^[0-9a-f-]{36}$/);
  // Idempotente: la spec può essere rilanciata da sola sullo stesso stack.
  db(`delete from public.pos_day_closures where organization_id = '${orgId}';
      delete from public.sales where organization_id = '${orgId}' and source = 'pos:mipos';
      delete from public.pos_configs where organization_id = '${orgId}';
      update public.organizations set sales_regime = 'manual', sales_regime_since = null where id = '${orgId}';`);
  recipeId = db(`select id from public.recipes where organization_id = '${orgId}' and name = 'Brioche e2e POS' limit 1`)
    || db(`insert into public.recipes (organization_id, name, base_portions) values ('${orgId}', 'Brioche e2e POS', 20) returning id`);
  db(`insert into public.product_mappings(organization_id,source,external_product_ref,recipe_id,portions_per_unit)
      values ('${orgId}','pos:mipos','plu-bri','${recipeId}',1) on conflict do nothing`);
});

test('P1 · navigazione: Analytics nella Console, nessuna voce Vendite o Scarica per ricetta; ricette, produzione, documenti e ritiri raggiungibili', async ({ browser }) => {
  const page = await ownerPage(browser);
  await openPage(page, '/dashboard');
  const primary = page.getByRole('navigation', { name: 'Destinazioni principali' });
  await expect(primary.getByRole('link')).toHaveText(['Oggi', /^Da confermare/, 'Banco', 'Analytics', 'Impostazioni']);
  const service = page.getByRole('navigation', { name: 'Menu di servizio' });
  await expect(service.getByRole('link', { name: 'Ricette e anagrafiche' })).toHaveAttribute('href', '/recipes');
  await service.locator('summary').click();
  for (const gone of ['Vendite', 'Scarica per ricetta']) await expect(page.getByRole('link', { name: gone, exact: true })).toHaveCount(0);
  // R3: documenti e ricevimenti sono viste di «Magazzino» (una voce sola nel menu).
  for (const [label, href] of [['Produzione', '/production'], ['Magazzino', '/inventory']] as const) {
    await expect(service.getByRole('link', { name: label }).first()).toHaveAttribute('href', href);
  }
  await openPage(page, '/inventory');
  for (const [key, href] of [['documenti', '/documents'], ['ricevimenti', '/receipts']] as const) {
    await expect(page.getByTestId(`warehouse-tab-${key}`)).toHaveAttribute('href', href);
  }
  await openPage(page, '/dashboard');
  await primary.getByRole('link', { name: 'Analytics' }).click();
  await expect(page).toHaveURL(/\/analytics$/);
  await expect(page.getByRole('navigation', { name: 'Percorso' }).getByRole('listitem')).toHaveText(['Console', 'Analytics']);
  await expect(primary.getByRole('link', { name: 'Analytics' })).toHaveAttribute('aria-current', 'page');
  // I ritiri restano raggiungibili dal Banco, e accendono il Banco.
  await openPage(page, '/customers');
  await expect(page.getByRole('heading', { name: 'Ordini cliente' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Percorso' }).locator('[aria-current="page"]')).toHaveText('Banco');
  await page.context().close();
});

test('P2 · regime manuale: Analytics lo dichiara; il passaggio al regime POS è rifiutato senza una cassa verificata', async ({ browser }) => {
  const page = await ownerPage(browser);
  await openPage(page, '/analytics?vista=conti');
  await expect(page.getByTestId('sales-regime')).toContainText('regime manuale');
  await expect(page.getByTestId('sales-manual-link')).toBeVisible();
  await openPage(page, '/sales/pos#regime');
  const card = page.getByTestId('sales-regime-card');
  await expect(card).toHaveAttribute('data-regime', 'manual');
  // Nessuna cassa verificata: il comando non c'è e il motivo è scritto.
  await expect(card.getByTestId('sales-regime-not-ready')).toBeVisible();
  await expect(card.getByTestId('sales-regime-change')).toHaveCount(0);
  await page.context().close();
});

test('P3 · il titolare attiva il regime POS dopo il collaudo della cassa; da lì nessuna vendita a mano, da nessun indirizzo', async ({ browser }) => {
  // La cassa viene collegata e verificata (prima ricevuta firmata): lo scrive il webhook, qui la preparazione.
  db(`insert into public.pos_configs (organization_id, provider, store_id, is_active, verified_at)
      values ('${orgId}', 'mipos', 'E2E-POS-${orgId.slice(0, 8)}', true, now())`);
  const page = await ownerPage(browser);
  await openPage(page, '/sales/pos#regime');
  const card = page.getByTestId('sales-regime-card');
  await card.getByTestId('sales-regime-change').click();
  await expect(card).toContainText('Spariscono la vendita rapida al Banco');
  await card.getByTestId('sales-regime-confirm').click();
  await expect(card.getByTestId('sales-regime-outcome')).toContainText('Regime POS attivo');
  await expect(card).toHaveAttribute('data-regime', 'pos');
  expect(db(`select sales_regime from public.organizations where id = '${orgId}'`)).toBe('pos');
  // Come se il regime fosse attivo da dieci giorni: i giorni passati senza scontrini sono «senza dati».
  db(`update public.organizations set sales_regime_since = now() - interval '10 days' where id = '${orgId}'`);

  // Vecchio indirizzo del form: resta valido ma non offre il comando.
  await openPage(page, '/sales/new');
  await expect(page.getByTestId('sales-manual-blocked')).toContainText('Le vendite arrivano dalla cassa');
  await expect(page.locator('input[id^="sale-line-"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Registra vendita' })).toHaveCount(0);
  // Banco: nessuna seconda cassa.
  await openPage(page, '/banco');
  await expect(page.getByTestId('banco-pos-sales')).toContainText('Ogni vendita nasce dallo scontrino');
  await expect(page.getByTestId('quick-sale')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Vendita manuale' })).toHaveCount(0);
  await page.context().close();
});

test('P4 · grafico per giorno sull\'intero periodo: 60 scontrini, annulli, giorno senza dati, zero verificato, scontrino mancante', async ({ browser }) => {
  for (let i = 1; i <= 60; i++) receipt(`Y${String(i).padStart(3, '0')}`, YESTERDAY, `${String(8 + Math.floor(i / 10)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`, 2, '2.40');
  for (const id of ['Y010', 'Y020']) {
    db(`select public.reverse_sale_system('${orgId}'::uuid, (select id from public.sales where organization_id = '${orgId}' and external_sale_id = '${id}'))`);
  }
  receipt('V001', VERIFIED, '09:00', 3, '3.60');
  receipt('V002', VERIFIED, '09:30', 1, '1.20');
  // Cambio giorno a Roma: 00:20 di ieri è ieri, non l'altro ieri (sarebbe «senza dati» violato).
  const closure = (day: string, n: number, cents: number | null) => db(`
    select public.record_pos_day_closure('${orgId}'::uuid, 'mipos', 'CASSA-1', '${day}'::date, ${n}, ${cents === null ? 'null' : cents}, '', '', '{}'::jsonb)`);
  closure(YESTERDAY, 61, null);
  closure(VERIFIED, 2, 480);
  closure(ZERO, 0, 0);

  const page = await ownerPage(browser);
  await openPage(page, '/analytics?periodo=7g');
  const section = page.getByTestId('analytics-block-vendite');
  await expect(section.getByTestId('sales-regime')).toContainText('scontrini della cassa (regime POS)');
  await expect(section.getByTestId('sales-manual-link')).toHaveCount(0);

  // Una barra per giorno del periodo, non per scontrino della pagina.
  const bars = section.getByTestId('sales-bar');
  await expect(bars).toHaveCount(7);
  const bar = (day: string) => section.locator(`[data-testid="sales-bar"][data-day="${day}"]`);
  await expect(bar(YESTERDAY)).toHaveAttribute('data-coverage', 'incomplete');
  await expect(bar(YESTERDAY)).toHaveAttribute('data-amount', '139.20');
  await expect(bar(YESTERDAY)).toHaveAttribute('aria-label', /€139,20 al netto degli annulli, 60 scontrini\. Incompleto\./);
  await expect(bar(NO_DATA)).toHaveAttribute('data-coverage', 'no_data');
  await expect(bar(NO_DATA)).toHaveAttribute('data-amount', '');
  await expect(bar(NO_DATA)).toHaveAttribute('aria-label', /valore non noto\. Senza dati dalla cassa\./);
  await expect(bar(VERIFIED)).toHaveAttribute('data-coverage', 'complete');
  await expect(bar(VERIFIED)).toHaveAttribute('data-amount', '4.80');
  await expect(bar(ZERO)).toHaveAttribute('data-coverage', 'complete');
  await expect(bar(ZERO)).toHaveAttribute('data-amount', '0.00');
  await expect(bar(TODAY)).toHaveAttribute('data-coverage', 'open');

  // Totali dell'intero periodo (62 scontrini: non i 50 di una pagina), con le avvertenze accanto.
  await expect(section.getByTestId('sales-total-receipts')).toContainText('62');
  await expect(section.getByTestId('sales-total-receipts')).toContainText('di cui 2 annullati');
  await expect(section.getByTestId('sales-total-amount')).toContainText('€144,00');
  await expect(section.getByTestId('sales-total-amount')).toContainText('€148,80 lordi − €4,80 annullati');
  await expect(section.getByTestId('sales-total-units')).toContainText('120');
  const caveats = section.getByTestId('sales-caveats');
  await expect(caveats).toContainText('senza dati dalla cassa');
  await expect(caveats).toContainText('Chiusure mancanti o discordanti');
  await expect(caveats).toContainText('la giornata di oggi è ancora in corso');
  await expect(section).toContainText('non l’incasso');
  await expect(section.getByTestId('sales-comparison')).toContainText('Confronto non calcolato');

  // Tabella equivalente: stessi giorni e stessi numeri del grafico.
  const table = section.getByTestId('sales-days-table');
  await expect(table.getByTestId('sales-day-row')).toHaveCount(7);
  const row = (day: string) => table.locator(`[data-testid="sales-day-row"][data-day="${day}"]`);
  await expect(row(YESTERDAY).locator('td')).toHaveText(['60', '2', '€139,20', '116 / 0', 'Incompleto']);
  await expect(row(NO_DATA).locator('td')).toHaveText(['—', '—', 'non noto', '—', 'Senza dati dalla cassa']);
  await expect(row(ZERO).locator('td')).toHaveText(['0', '0', '€0,00', '0 / 0', 'Verificato con la chiusura cassa']);
  await expect(row(VERIFIED).locator('td')).toHaveText(['2', '0', '€4,80', '4 / 0', 'Verificato con la chiusura cassa']);
  await expect(section.getByTestId('sales-top-row').first()).toContainText('Brioche e2e POS');
  await expect(section.getByTestId('sales-top-row').first()).toContainText('120 pz');
  await snap(page, 'R2-analytics-vendite-1440');

  // Tastiera: la barra è un collegamento, Invio apre il giorno.
  // Lo screenshot a pagina intera qui sopra ridimensiona la finestra e la ripristina: un focus
  // dato in quell'istante può andare perso (non è un comportamento dell'app). Si ridà il focus
  // finché resta; l'asserzione è la stessa: la barra prende il focus e Invio apre il giorno.
  await expect(async () => {
    await bar(YESTERDAY).focus();
    await expect(bar(YESTERDAY)).toBeFocused({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`periodo=7g&giorno=${YESTERDAY}#giorno$`));
  const detail = page.getByRole('main').getByTestId('sales-day-detail');
  await expect(detail).toHaveAttribute('data-day', YESTERDAY);
  await expect(detail.getByTestId('sales-day-coverage')).toContainText('la cassa ne dichiara 1 in più di quelli ricevuti');
  await expect(detail.getByTestId('sales-day-closure')).toContainText('Ne mancano 1');
  await expect(detail.getByTestId('sales-day-net')).toHaveText('€139,20');
  // Gli scontrini che compongono la barra: 50 per pagina, poi gli altri 10.
  await expect(detail.getByTestId('sales-day-receipt')).toHaveCount(50);
  await expect(detail.getByTestId('sales-day-pages')).toContainText('1–50 di 60');
  await detail.getByRole('link', { name: 'Successivi →' }).click();
  await expect(page).toHaveURL(/pagina=2#giorno$/);
  await expect(page.getByTestId('sales-day-receipt')).toHaveCount(10);
  // I totali del periodo non cambiano con la pagina degli scontrini.
  await expect(section.getByTestId('sales-total-receipts')).toContainText('62');
  await snap(page, 'R2-analytics-giorno-1440');

  // Dal giorno allo scontrino e ritorno.
  await page.getByTestId('sales-day-receipt').first().click();
  await page.waitForURL(/\/sales\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { name: /Scontrino/ })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Percorso' }).getByRole('listitem').first()).toHaveText('Console');
  await page.getByRole('link', { name: '← Vendite' }).click();
  await expect(page).toHaveURL(/\/analytics\?vista=conti#vendite$/);
  await page.context().close();
});

test('P5 · vecchi indirizzi: /sales porta ad Analytics conservando giorno e periodo', async ({ browser }) => {
  const page = await ownerPage(browser);
  await openPage(page, '/sales');
  await expect(page).toHaveURL(/\/analytics\?vista=conti#vendite$/);
  await expect(page.getByRole('region', { name: 'Vendite', exact: true })).toBeVisible();
  await openPage(page, `/sales?periodo=7g&giorno=${YESTERDAY}`);
  await expect(page).toHaveURL(new RegExp(`/analytics\\?periodo=7g&giorno=${YESTERDAY}#giorno$`));
  await expect(page.getByRole('main').getByTestId('sales-day-detail').filter({ visible: true })).toHaveAttribute('data-day', YESTERDAY);
  // Un parametro ostile non diventa una destinazione.
  await openPage(page, '/sales?giorno=%2F%2Fevil.example&next=https%3A%2F%2Fevil.example');
  await expect(page).toHaveURL(/\/analytics\?vista=conti#vendite$/);
  // Periodo scelto a mano dal form.
  await page.getByTestId('sales-period-label').filter({ visible: true }).click();
  const form = page.getByTestId('sales-period-form').filter({ visible: true });
  await form.getByLabel('Dal', { exact: true }).fill(VERIFIED);
  await form.getByLabel('Al', { exact: true }).fill(YESTERDAY);
  await form.getByRole('button', { name: 'Mostra' }).click();
  await expect(page).toHaveURL(new RegExp(`dal=${VERIFIED}&al=${YESTERDAY}`));
  await expect(page.getByTestId('sales-bar')).toHaveCount(3);
  await expect(page.getByTestId('sales-total-receipts').filter({ visible: true })).toContainText('62');
  await page.context().close();
});

test('P6 · telefono e tablet: grafico leggibile, tabella equivalente, nessuno scorrimento della pagina, comandi da 44 px', async ({ browser }) => {
  for (const [width, height] of [[375, 812], [768, 1024]] as const) {
    const page = await ownerPage(browser, { width, height });
    await openPage(page, '/analytics?vista=conti');
    const section = page.getByTestId('analytics-block-vendite');
    await expect(section.getByTestId('sales-bar')).toHaveCount(30);
    expect(await hasHorizontalOverflow(page), `${width}px`).toBe(false);
    // Trenta giorni: la tabella è richiudibile e si apre con un gesto.
    const disclosure = section.getByTestId('sales-days-disclosure');
    await expect(disclosure).toHaveJSProperty('open', false);
    await disclosure.locator('summary').click();
    await expect(section.getByTestId('sales-day-row')).toHaveCount(30);
    expect(await hasHorizontalOverflow(page), `${width}px con tabella`).toBe(false);
    const small = await section.locator('a, summary, button').filter({ visible: true }).evaluateAll((targets) =>
      targets.filter((el) => el.getBoundingClientRect().height < 44).map((el) => el.textContent?.trim()));
    expect(small, `${width}px`).toEqual([]);
    // Su telefono il grafico scorre dentro il suo riquadro e parte dai giorni più recenti.
    // La pagina è scesa alla tabella appena aperta: si riporta in vista il RIQUADRO del grafico
    // (scorrimento verticale della pagina), senza toccare lo scorrimento interno che si verifica.
    if (width === 375) {
      await section.getByRole('group', { name: /per giorno/ }).scrollIntoViewIfNeeded();
      await expect(section.locator(`[data-testid="sales-bar"][data-day="${TODAY}"]`)).toBeInViewport({ ratio: 0.5 });
    }
    await snap(page, `R2-analytics-vendite-${width}`);
    await openPage(page, `/analytics?periodo=7g&giorno=${YESTERDAY}`);
    await expect(page.getByRole('main').getByTestId('sales-day-detail')).toBeVisible();
    expect(await hasHorizontalOverflow(page), `${width}px giorno`).toBe(false);
    await snap(page, `R2-analytics-giorno-${width}`);
    await page.context().close();
  }
});

test('P7 · prenotazione consegnata nel regime POS: nessun secondo form di vendita, nessuna vendita creata', async ({ browser }) => {
  const page = await ownerPage(browser);
  const before = db(`select count(*) from public.sales where organization_id = '${orgId}'`);
  await openPage(page, '/customers/new');
  await page.locator('input[name="customerName"]').fill('Cliente e2e POS');
  await page.locator('input[name="pickupDate"]').fill(TODAY);
  await page.locator('input[name="description"]').first().fill('Torta e2e POS');
  await page.getByRole('button', { name: /Registra|Salva/ }).last().click();
  await page.waitForURL(/\/customers\?creata=/, { timeout: 30_000 });
  await expect(page.getByText('Cliente e2e POS').first()).toBeVisible();
  // Avanza fino a «Consegnato» (è l'unica prenotazione di questa pasticceria): il pulsante non promette una vendita.
  const deliver = page.getByRole('button', { name: '→ Consegnato', exact: true });
  for (let step = 0; step < 4 && (await deliver.count()) === 0; step++) {
    const next = page.getByRole('button', { name: /^→ / }).first();
    const label = await next.textContent();
    await next.click();
    await expect(page.getByRole('button', { name: label!.trim(), exact: true })).toHaveCount(0);
  }
  await expect(page.getByRole('button', { name: /registra vendita/i })).toHaveCount(0);
  await page.getByRole('button', { name: '→ Consegnato', exact: true }).first().click();
  await expect(page).toHaveURL(/\/customers\?consegnata=1$/);
  await expect(page.getByTestId('booking-delivered-pos')).toContainText('non va reinserita');
  expect(db(`select count(*) from public.sales where organization_id = '${orgId}'`)).toBe(before);
  await page.context().close();
});
