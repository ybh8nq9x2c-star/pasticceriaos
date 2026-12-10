// =============================================================================
// 999 · Turno fluido: le modifiche di velocità non cambiano che cosa succede.
//
//   R1  ricerca del magazzino: navigazione interna (il documento non si ricarica), indirizzo condivisibile
//   R2  due invii ravvicinati: vince l'ultimo termine, e resta lui
//   R3  un solo risultato apre la scheda; «indietro» torna da dove si era partiti
//   R4  il form resta un GET nativo (ripiego senza router)
//   V1  vendita rapida, rete caduta dopo l'invio: carrello e chiave restano, il secondo tocco non duplica
//   V2  Banco: i ritiri elencati sono quelli di OGGI ancora aperti, non quelli di domani né i consegnati
//   F1  fornitore: 1.050 ordini (oltre il tetto di righe dell'API) → conteggi esatti, pagine senza doppioni, l'ultimo inserito in fondo,
//       un'altra azienda non li vede
//
// Solo stack locale, dati sintetici: le preparazioni scrivono nel database del collaudo (helpers/home-fixtures).
// Doppio tocco e seconda cassa restano provati dalla 995 (L5), il cambio di giornata dalla 995 (L4d), la
// risposta tardiva del router dalla 997 e dalla 60.
// =============================================================================
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { BAKERY, BAKERY_STATE, SUPPLIER, SUPPLIER_STATE } from '../helpers/accounts';
import { db, homeFixturesAvailable } from '../helpers/home-fixtures';

test.describe.configure({ mode: 'serial' });
test.skip(!homeFixturesAvailable, 'preparazione sintetica solo sullo stack E2E locale');

const tag = randomUUID().slice(0, 6);
const NAMES = [`Fluido Alfa ${tag} uno`, `Fluido Alfa ${tag} due`, `Fluido Beta ${tag} uno`, `Fluido Beta ${tag} due`, `Fluido Unico ${tag}`];
const recipe = randomUUID();
const RECIPE = `Fluido Banco ${tag}`;
// Il selettore «Prodotto» del Banco compare da due prodotti in su: la prova non può dipendere da ciò che altri
// collaudi hanno lasciato al banco (su uno stack appena seminato non c'è nulla). Il secondo prodotto è della fixture.
const recipeBis = randomUUID();
let bakeryOrg = '';
let supplierOrg = '';
let ownerId = '';

const orgOf = (email: string) => db(`select m.organization_id from public.org_members m join auth.users u on u.id = m.user_id where lower(u.email) = lower('${email}') limit 1`);
const TODAY = `(now() at time zone 'Europe/Rome')::date`;

test.beforeAll(() => {
  bakeryOrg = orgOf(BAKERY.email);
  supplierOrg = orgOf(SUPPLIER.email);
  ownerId = db(`select id from auth.users where lower(email) = lower('${BAKERY.email}')`);
  expect(bakeryOrg).toMatch(/^[0-9a-f-]{36}$/);
  expect(supplierOrg).toMatch(/^[0-9a-f-]{36}$/);
  db(`insert into public.ingredient_products (organization_id, name, unit) values ${NAMES.map((n) => `('${bakeryOrg}', '${n}', 'kg')`).join(', ')};
      insert into public.recipes (id, organization_id, name, category, base_portions, yield_quantity, yield_unit) values ('${recipe}', '${bakeryOrg}', '${RECIPE}', 'Fixture', 20, 20, 'pz');
      insert into public.recipes (id, organization_id, name, category, base_portions, yield_quantity, yield_unit) values ('${recipeBis}', '${bakeryOrg}', '${RECIPE} bis', 'Fixture', 5, 5, 'pz');
      insert into public.finished_goods_movements (organization_id, recipe_id, movement_type, quantity_delta, notes, performed_by)
        values ('${bakeryOrg}', '${recipe}', 'production_output', 20, 'fixture 999', '${ownerId}'),
               ('${bakeryOrg}', '${recipeBis}', 'production_output', 5, 'fixture 999', '${ownerId}');`);
});

test.afterAll(() => {
  if (!bakeryOrg) return;
  // Il registro del banco non si cancella: la ricetta di prova esce dal Banco disattivandola e azzerando il saldo.
  db(`insert into public.finished_goods_movements (organization_id, recipe_id, movement_type, quantity_delta, notes, performed_by)
        select '${bakeryOrg}', recipe_id, 'manual_adjustment', -current_quantity, 'fixture 999 chiusura', '${ownerId}'
        from public.finished_goods_levels where organization_id = '${bakeryOrg}' and recipe_id in ('${recipe}', '${recipeBis}') and current_quantity <> 0;
      update public.recipes set is_active = false where id in ('${recipe}', '${recipeBis}');`);
  db(`delete from public.ingredient_products where organization_id = '${bakeryOrg}' and name like 'Fluido % ${tag}%';
      delete from public.customer_orders where organization_id = '${bakeryOrg}' and notes = 'fixture 999 ${tag}';
      delete from public.marketplace_orders where supplier_org_id = '${supplierOrg}' and notes like 'fixture 999 ${tag}%';`);
});

test.describe('ricerca del magazzino', () => {
  test.use({ storageState: BAKERY_STATE });

  test('R1 · l’invio è una navigazione interna con indirizzo condivisibile', async ({ page }) => {
    await page.goto('/inventory');
    const origin = await page.evaluate(() => performance.timeOrigin);
    await page.locator('#stock-search-q').fill(`Fluido Alfa ${tag}`);
    await page.locator('#stock-search-q').press('Enter');
    await expect(page).toHaveURL(new RegExp(`/inventory/cerca\\?q=Fluido(\\+|%20)Alfa(\\+|%20)${tag}$`));
    const results = page.getByTestId('stock-search-results');
    await expect(results).toBeVisible();
    await expect(results.getByRole('link')).toHaveCount(2);
    await expect(results).toContainText(NAMES[0]);
    await expect(results).toContainText(NAMES[1]);
    // Stesso documento: il menu e lo script non sono stati ricaricati.
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
    // L'indirizzo, aperto da solo, dà la stessa risposta.
    await page.goto(page.url());
    await expect(page.getByTestId('stock-search-results').getByRole('link')).toHaveCount(2);
  });

  test('R2 · due invii ravvicinati: vince l’ultimo termine', async ({ page }) => {
    await page.goto('/inventory');
    const field = page.locator('#stock-search-q');
    await field.fill(`Fluido Alfa ${tag}`);
    await field.press('Enter');
    await field.fill(`Fluido Beta ${tag}`);
    await field.press('Enter');
    const results = page.getByTestId('stock-search-results');
    await expect(page).toHaveURL(new RegExp(`q=Fluido(\\+|%20)Beta(\\+|%20)${tag}$`));
    await expect(results).toContainText(NAMES[2]);
    await expect(results).not.toContainText('Fluido Alfa');
    // Nessuna risposta tardiva del primo termine rimette i risultati vecchi (ADR 018).
    await page.waitForTimeout(2500);
    await expect(page).toHaveURL(new RegExp(`q=Fluido(\\+|%20)Beta(\\+|%20)${tag}$`));
    await expect(results).toContainText(NAMES[3]);
    await expect(results).not.toContainText('Fluido Alfa');
    await expect(page.locator('#stock-search-q')).toHaveValue(`Fluido Beta ${tag}`);
  });

  test('R3 · un solo risultato apre la scheda; indietro torna al Magazzino', async ({ page }) => {
    await page.goto('/inventory');
    await page.locator('#stock-search-q').fill(NAMES[4]);
    await page.locator('#stock-search-q').press('Enter');
    await expect(page).toHaveURL(/\/inventory\/scheda\/materia\/[0-9a-f-]{36}\?q=/);
    await expect(page.getByTestId('stock-answer').getByRole('heading', { level: 1 })).toContainText(NAMES[4]);
    await page.goBack();
    await expect(page).toHaveURL(/\/inventory$/);
    await expect(page.locator('#stock-search-q')).toBeVisible();
  });

  // Senza JavaScript le pagine autenticate non mostrano il contenuto (lo streaming lo rivela con uno script: era
  // così anche prima). Qui si prova il ripiego che conta: il form resta un GET nativo verso lo stesso indirizzo,
  // e l'invio che NON passa dal router (HTMLFormElement.submit) carica un documento nuovo con i risultati.
  test('R4 · il form resta un GET nativo: l’invio fuori dal router dà gli stessi risultati', async ({ page }) => {
    await page.goto('/inventory');
    const form = page.getByTestId('stock-search');
    await expect(form).toHaveAttribute('action', '/inventory/cerca');
    expect(((await form.getAttribute('method')) ?? 'get').toLowerCase()).toBe('get');
    await expect(page.locator('#stock-search-q')).toHaveAttribute('name', 'q');
    const origin = await page.evaluate(() => performance.timeOrigin);
    await page.locator('#stock-search-q').fill(`Fluido Beta ${tag}`);
    await form.evaluate((f) => (f as HTMLFormElement).submit());
    await expect(page).toHaveURL(new RegExp(`/inventory/cerca\\?q=Fluido(\\+|%20)Beta(\\+|%20)${tag}$`));
    await expect(page.getByTestId('stock-search-results').getByRole('link')).toHaveCount(2);
    expect(await page.evaluate(() => performance.timeOrigin)).not.toBe(origin);
  });
});

test.describe('Banco', () => {
  test.use({ storageState: BAKERY_STATE });

  test('V1 · rete caduta dopo l’invio: il carrello resta e il secondo tocco non duplica la vendita', async ({ page }) => {
    const sales = () => Number(db(`select count(distinct l.sale_id) from public.sale_lines l where l.organization_id = '${bakeryOrg}' and l.recipe_id = '${recipe}'`));
    const unloads = () => Number(db(`select count(*) from public.finished_goods_movements where organization_id = '${bakeryOrg}' and recipe_id = '${recipe}' and movement_type = 'sale_deduction'`));
    const onHand = () => Number(db(`select current_quantity from public.finished_goods_levels where organization_id = '${bakeryOrg}' and recipe_id = '${recipe}'`));
    await page.goto('/banco');
    const sale = page.getByTestId('quick-sale');
    await sale.getByLabel('Prodotto').selectOption(recipe);
    await expect(sale.getByTestId('quick-sale-on-hand-value')).toHaveText('20');
    await sale.getByTestId('quick-sale-tile').click();
    await sale.getByTestId('quick-sale-tile').click();

    // Il server riceve e scrive; la risposta non arriva al telefono.
    let dropped = 0;
    await page.route('**/banco', async (route) => {
      if (route.request().method() !== 'POST' || dropped > 0) return route.continue();
      dropped++;
      await route.fetch();
      await route.abort('connectionreset');
    });
    await sale.getByTestId('quick-sale-submit').click();
    await expect(sale.getByTestId('quick-sale-lost')).toBeVisible();
    expect(dropped).toBe(1);
    expect(sales()).toBe(1);
    expect(unloads()).toBe(1);
    expect(onHand()).toBe(18);
    // Carrello ancora lì, nessun falso «niente è stato registrato».
    await expect(sale.getByTestId('quick-sale-submit')).toContainText('2 pz');
    await expect(sale).not.toContainText('Niente è stato registrato');

    await page.unroute('**/banco');
    await sale.getByTestId('quick-sale-submit').click();
    await expect(sale.getByTestId('quick-sale-outcome')).toContainText('era già stata registrata, non è stata duplicata');
    await expect(sale.getByTestId('quick-sale-on-hand-value')).toHaveText('18');
    // Un solo scontrino e un solo scarico, anche dopo il secondo invio.
    expect(sales()).toBe(1);
    expect(unloads()).toBe(1);
    expect(onHand()).toBe(18);
  });

  test('V2 · i ritiri elencati sono quelli di oggi ancora aperti', async ({ page }) => {
    const book = (customer: string, day: string, status: string) => db(`with o as (insert into public.customer_orders (organization_id, customer_name, pickup_date, pickup_time, notes, status, created_by)
        values ('${bakeryOrg}', '${customer}', ${day}, '10:00', 'fixture 999 ${tag}', '${status}', '${ownerId}') returning id)
      insert into public.customer_order_items (customer_order_id, recipe_id, description, quantity, sort_order) select id, '${recipe}', 'Voce 999', 3, 0 from o`);
    book(`Oggi aperto ${tag}`, TODAY, 'confirmed');
    book(`Oggi consegnato ${tag}`, TODAY, 'delivered');
    book(`Oggi annullato ${tag}`, TODAY, 'cancelled');
    book(`Domani aperto ${tag}`, `${TODAY} + 1`, 'confirmed');
    await page.goto('/banco');
    const section = page.locator('section[aria-labelledby="ritiri"]');
    await expect(section).toContainText(`Oggi aperto ${tag}`);
    await expect(section).not.toContainText(`Oggi consegnato ${tag}`);
    await expect(section).not.toContainText(`Oggi annullato ${tag}`);
    await expect(section).not.toContainText(`Domani aperto ${tag}`);
    await expect(section.locator('li', { hasText: `Oggi aperto ${tag}` })).toContainText('3');
    await expect(page.locator('[data-testid="source-stamp"][data-section="ritiri"]')).toHaveAttribute('data-state', 'ok');
  });
});

test.describe('ordini del fornitore', () => {
  test.use({ storageState: SUPPLIER_STATE });

  test('F1 · oltre 1.000 ordini: conteggi esatti per stato, pagine senza doppioni, ultimo in fondo, isolamento', async ({ page, browser }) => {
    const before = Number(db(`select count(*) from public.marketplace_orders where supplier_org_id = '${supplierOrg}' and status <> 'draft'`));
    const waitingBefore = Number(db(`select count(*) from public.marketplace_orders where supplier_org_id = '${supplierOrg}' and status = 'submitted'`));
    db(`with o as (insert into public.marketplace_orders (customer_org_id, supplier_org_id, connection_id, status, notes, submitted_at, created_at)
          select '${bakeryOrg}', '${supplierOrg}', (select id from public.supplier_customer_connections where supplier_org_id = '${supplierOrg}' and customer_org_id = '${bakeryOrg}' limit 1),
                 (array['submitted','accepted','in_preparation','shipped','delivered','cancelled'])[1 + g % 6]::public.marketplace_order_status,
                 'fixture 999 ${tag}', now() - interval '400 days' - make_interval(mins => g / 10), now() - interval '400 days' - make_interval(mins => g / 10)
          from generate_series(1, 1050) g returning id)
        insert into public.marketplace_order_lines (order_id, name_snapshot, unit, quantity, unit_price_snapshot, sort_order) select id, 'Voce 999', 'kg', 2, 1.5, 0 from o`);
    const total = before + 1050;
    expect(total).toBeGreaterThan(1000);
    const byStatus = new Map(db(`select status, count(*) from public.marketplace_orders where supplier_org_id = '${supplierOrg}' and status <> 'draft' group by status`)
      .split('\n').filter(Boolean).map((r) => { const [k, n] = r.split('|'); return [k, Number(n)] as const; }));
    const sum = (...keys: string[]) => keys.reduce((n, k) => n + (byStatus.get(k) ?? 0), 0);
    const waiting = sum('submitted');
    expect(waiting).toBe(waitingBefore + 175);

    await page.goto('/supplier/orders');
    await expect(page.locator('main')).toContainText(`${total} ordini ricevuti`);
    // Ogni filtro porta il conteggio del database, non quello delle righe arrivate.
    for (const [label, n] of [['Tutti', total], ['In attesa', waiting], ['In lavorazione', sum('accepted', 'in_preparation', 'shipped')], ['Evasi', sum('delivered')], ['Annullati', sum('cancelled')]] as const) {
      await expect(page.getByRole('link', { name: `${label} (${n})`, exact: true })).toBeVisible();
    }

    // Tutte le pagine: nessun doppione, totale esatto. Dieci ordini hanno lo stesso istante: decide l'id.
    const seen = new Set<string>();
    const pager = page.getByTestId('supplier-orders-pager');
    const pages = Math.ceil(total / 50);
    for (let n = 1; n <= pages; n++) {
      await expect(pager).toContainText(`Pagina ${n} di ${pages}`);
      const hrefs = await page.locator('ul.md\\:hidden a[href^="/supplier/orders/"], table a[href^="/supplier/orders/"]').evaluateAll((as) => [...new Set(as.map((a) => a.getAttribute('href') ?? ''))]);
      for (const h of hrefs) { expect(seen.has(h), `doppione fra pagine: ${h}`).toBe(false); seen.add(h); }
      if (n < pages) await pager.getByRole('link', { name: /Meno recenti/ }).click();
    }
    expect(seen.size).toBe(total);
    // L'ultimo inserito (il più vecchio) è in fondo all'ultima pagina.
    const oldest = db(`select id from public.marketplace_orders where supplier_org_id = '${supplierOrg}' and status <> 'draft' order by created_at asc, id asc limit 1`);
    await expect(page.locator(`a[href="/supplier/orders/${oldest}"]`).first()).toBeAttached();

    // Filtro sul database, pagina conservata nell'indirizzo, pagina oltre la fine → l'ultima.
    await page.goto('/supplier/orders?stato=in_attesa&pagina=99');
    await expect(page.getByRole('link', { name: `In attesa (${waiting})` })).toHaveAttribute('aria-current', 'true');
    if (waiting > 50) await expect(page.getByTestId('supplier-orders-pager')).toContainText(`Pagina ${Math.ceil(waiting / 50)} di ${Math.ceil(waiting / 50)}`);
    await expect(page.locator('main')).not.toContainText('Nessun ordine con questo stato');

    // Un'altra azienda non vede né gli ordini né i conteggi (RLS): la pasticceria non entra nel workspace fornitore.
    const other = await browser.newContext({ storageState: BAKERY_STATE });
    const otherPage = await other.newPage();
    await otherPage.goto('/supplier/orders');
    await expect(otherPage).not.toHaveURL(/\/supplier\/orders/);
    await other.close();
  });
});
