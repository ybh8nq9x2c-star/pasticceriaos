import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { BAKERY_STATE } from '../helpers/accounts';
import { hasHorizontalOverflow, loadState, snap } from '../helpers/audit';

const container = process.env.E2E_LOCAL_DB_CONTAINER;
test.use({ storageState: BAKERY_STATE });
test.skip(container !== 'supabase_db_bakeryos-e2e', 'fixture sintetiche nello stack E2E locale');

const db = (sql: string) => execFileSync(
  'docker', ['exec', container!, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt', '-c', sql],
  { encoding: 'utf8' },
).trim();

function routeId(path: string) {
  const id = new URL(path, 'http://localhost').pathname.split('/').at(-1);
  if (!id || !/^[a-f0-9-]{36}$/.test(id)) throw new Error('Fixture di giornata assente');
  return id;
}

async function withUnavailable(relations: string, inspect: () => Promise<void>) {
  db(`revoke select on ${relations} from authenticated`);
  try {
    await inspect();
  } finally {
    db(`grant select on ${relations} to authenticated`);
  }
}

const stamp = (page: Page, section: string) => page.locator(`[data-testid="source-stamp"][data-section="${section}"]`);

async function openDetail(page: Page, type: 'plan' | 'order', label: string | RegExp) {
  const root = page.getByTestId(`${type}-block-dettaglio`);
  const summary = root.locator(':scope > summary');
  if (!(await root.evaluate((el: HTMLDetailsElement) => el.open))) await summary.click();
  const subsection = root.locator('details > summary').filter({ hasText: label });
  if (!(await subsection.evaluate((el) => (el.parentElement as HTMLDetailsElement).open))) await subsection.click();
}

let completedPlan: string;
let openPlan: string;
let receivedOrder: string;
let orders: Record<string, string>;

test.beforeAll(() => {
  const { planUrl, poUrl } = loadState();
  completedPlan = routeId(planUrl);
  receivedOrder = routeId(poUrl);
  openPlan = db(`
    with source as (select organization_id from production_plans where id = '${completedPlan}'),
    new_plan as (
      insert into production_plans (organization_id, plan_date, notes)
      select source.organization_id,
        (select least(min(p.plan_date), current_date) - 7 from production_plans p where p.organization_id = source.organization_id),
        'Piano sintetico per verifica del dettaglio'
      from source returning id
    )
    insert into production_plan_items (production_plan_id, recipe_id, batch_count, sort_order)
    select p.id, i.recipe_id, i.batch_count, i.sort_order
    from new_plan p join production_plan_items i on i.production_plan_id = '${completedPlan}'
    returning production_plan_id
  `).split('\n')[0];

  const rows = db(`
    with seed as (
      select organization_id from purchase_orders where id = '${receivedOrder}'
    ), supplier as (
      insert into suppliers (organization_id, name, email)
      select organization_id, 'Fornitore dettaglio E2E', 'dettaglio@example.test' from seed
      returning id, organization_id
    ), linked as (
      select s.id, s.organization_id
      from suppliers s join seed on seed.organization_id = s.organization_id
      join supplier_customer_connections c on c.supplier_org_id = s.supplier_org_id
        and c.customer_org_id = s.organization_id and c.status = 'active'
      limit 1
    ), fixtures as (
      select gen_random_uuid() id, x.key, x.status, x.outcome, s.id supplier_id, s.organization_id
      from supplier s cross join (values
        ('draft', 'draft'::order_status, null::text),
        ('sent', 'sent'::order_status, null),
        ('partial', 'partial'::order_status, null),
        ('failed', 'sent'::order_status, 'failed')
      ) x(key, status, outcome)
      union all select gen_random_uuid(), 'linked', 'draft'::order_status, null, id, organization_id from linked
    ), inserted as (
      insert into purchase_orders (id, organization_id, supplier_id, status, dispatch_outcome, notes, total_amount, sent_at)
      select id, organization_id, supplier_id, status, outcome, 'Fixture ' || key, 20,
        case when status <> 'draft' then now() end
      from fixtures returning id, status
    ), lines as (
      insert into order_line_items (purchase_order_id, ingredient_product_id, quantity_ordered, quantity_received, unit, unit_price_snapshot)
      select o.id, i.ingredient_product_id, 5, case when o.status = 'partial' then 2 else 0 end, i.unit, 4
      from inserted o
      cross join lateral (
        select ingredient_product_id, unit from order_line_items
        where purchase_order_id = '${receivedOrder}' and unit = 'kg' limit 1
      ) i
      returning purchase_order_id
    ), history as (
      insert into order_status_history (purchase_order_id, to_status, notes)
      select id, status, 'Evento sintetico' from inserted
    )
    select f.key || '|' || f.id from fixtures f join lines l on l.purchase_order_id = f.id
  `);
  orders = Object.fromEntries(rows.split('\n').map((row) => row.split('|')));
  expect(Object.keys(orders).sort()).toEqual(['draft', 'failed', 'linked', 'partial', 'sent']);
});

test('F0b-3 · piano aperto: tre blocchi, fonti e una conferma', async ({ page }) => {
  await page.goto(`/production/${openPlan}?creato=1`);
  const act = page.getByTestId('plan-block-atto');
  await expect(act.getByTestId('complete-production')).toHaveCount(1);
  await expect(act.getByTestId('complete-production')).toBeVisible();
  await expect(act).toContainText(/Servono \d+ ingredienti/);
  await expect(page.getByTestId('plan-saved')).toHaveAttribute('role', 'status');
  await expect(page.getByTestId('plan-block-ricette')).toBeVisible();
  await expect(stamp(page, 'piano')).toBeVisible();
  await expect(stamp(page, 'preflight')).toBeVisible();
  await expect(act.getByTestId('preflight-exceptions')).toHaveCount(0);

  const detail = page.getByTestId('plan-block-dettaglio');
  await expect(detail).toHaveJSProperty('open', false);
  const summary = detail.locator(':scope > summary');
  await page.keyboard.press('Tab');
  await summary.focus();
  await expect(summary).toBeFocused();
  await expect(summary).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Enter');
  await expect(detail).toHaveJSProperty('open', true);
  await openDetail(page, 'plan', 'Fabbisogno ingredienti');
  await expect(stamp(page, 'fabbisogno')).toHaveAttribute('data-state', 'ok');
  await expect(stamp(page, 'fabbisogno')).toBeVisible();
  await expect(detail.getByText('OK', { exact: true })).toHaveCount(0);
  await expect(page.locator('.f0b-page')).not.toContainText(/[✓📖🍰🥐]/u);
  await expect(page.getByText('Su WhatsApp mi scrivi')).toHaveCount(0);

  await act.getByTestId('complete-production').click();
  await expect(page.getByTestId('production-preflight')).toBeVisible();
});

test('F0b-3 · piano completato: una ricevuta, resoconto e movimenti', async ({ page }) => {
  await page.goto(`/production/${completedPlan}`);
  const act = page.getByTestId('plan-block-atto');
  const receipt = act.locator('[data-testid="passage-receipt"][data-kind="plan_outcome"]');
  await expect(receipt).toBeVisible();
  await expect(page.getByTestId('complete-production')).toHaveCount(0);
  await expect(page.getByText('Produzione completata', { exact: true })).toHaveCount(0);
  await expect(receipt.getByTestId('passage-residual')).toBeVisible();
  await expect(page.getByTestId('plan-block-dettaglio')).toHaveJSProperty('open', false);
  const movementLink = receipt.getByRole('link', { name: 'Vedi i movimenti del piano' });
  await expect(movementLink).toBeVisible();
  await movementLink.click();
  await expect(page.getByTestId('plan-movements')).toBeVisible();
  await expect(stamp(page, 'movimenti-piano')).toBeVisible();
  await openDetail(page, 'plan', 'Rimanenza teorica');
  await expect(stamp(page, 'rimanenza')).toBeVisible();
  await expect(act.getByText('Lotti usati e scaduti')).toHaveCount(0);
  await openDetail(page, 'plan', 'Lotti usati e scaduti');
  await expect(page.getByText('Lotti indicati in produzione e lotti assegnati in ordine di scadenza')).toBeVisible();
  await expect(stamp(page, 'lotti-piano')).toBeVisible();
});

test('F0b-3 · ordine: un gesto per stato, residuo e lotti nelle sezioni giuste', async ({ page }) => {
  const names = {
    draft: 'Invia ordine', linked: 'Crea ordine condiviso',
    sent: 'Ricevi merce', partial: 'Ricevi il resto', failed: 'Riprova invio',
  } as const;
  for (const [key, name] of Object.entries(names)) {
    await page.goto(`/orders/${orders[key]}?flash=Ordine%20salvato`);
    // Streaming: il contenuto arriva prima in un segmento nascosto (`<div hidden id="S:0">`) e React lo rivela poco
    // dopo; nel frattempo il DOM ha due copie della pagina, una nascosta (rosso del 2026-12-10, strict mode su
    // order-block-righe). Si aspetta la rivelazione prima di contare.
    await expect(page.locator('div[hidden][id^="S:"]')).toHaveCount(0);
    const act = page.getByTestId('order-block-atto');
    const primary = act.getByTestId('order-primary');
    await expect(primary.getByRole('button').or(primary.getByRole('link'))).toHaveCount(1);
    await expect(primary.getByRole('button', { name }).or(primary.getByRole('link', { name }))).toBeVisible();
    await expect(page.getByTestId('order-block-righe')).toBeVisible();
    await expect(stamp(page, 'righe-ordine')).toBeVisible();
    await expect(page.getByTestId('order-block-dettaglio')).toHaveJSProperty('open', false);
    await expect(page.getByRole('status').filter({ hasText: 'Ordine salvato' })).toBeVisible();
    await expect(page.locator('.f0b-page')).not.toContainText(/[✓📖🍰🥐]/u);
    await expect(page.getByText('Su WhatsApp mi scrivi')).toHaveCount(0);
    if (key === 'failed') {
      await expect(act.getByTestId('dispatch-failed')).toContainText('Invio non riuscito');
      await expect(act.getByRole('button', { name: 'Ricevi merce' })).toHaveCount(0);
    }
    if (key === 'partial') {
      await expect(act.getByTestId('order-residual-summary')).toHaveText(/Mancano 3 kg su 1 riga/);
      await openDetail(page, 'order', 'Ricezione parziale');
      await expect(page.getByText(/Ordinato 5 · Ricevuto 2 kg/)).toBeVisible();
      await openDetail(page, 'order', 'Lotti e scadenze');
      await expect(stamp(page, 'lotti')).toBeVisible();
      await expect(page.getByLabel('Quantità', { exact: true })).toHaveValue('2');
    }
    await openDetail(page, 'order', 'Storico stato');
    await expect(stamp(page, 'storico')).toBeVisible();
    await expect(page.getByText('Evento sintetico')).toBeVisible();
  }
});

test('F0b-3 · letture secondarie fallite: ente primario e gesti ancora leggibili', async ({ page }) => {
  await withUnavailable('public.v_ingredient_requirements, public.ingredient_batches', async () => {
    await page.goto(`/production/${openPlan}`);
    await expect(page.getByTestId('plan-block-ricette')).toBeVisible();
    await expect(page.getByTestId('plan-block-atto')).toContainText('Anteprima non disponibile');
    await expect(stamp(page, 'preflight')).toHaveAttribute('data-state', 'unavailable');
    await openDetail(page, 'plan', 'Fabbisogno ingredienti');
    await expect(stamp(page, 'fabbisogno')).toHaveAttribute('data-state', 'unavailable');
    await expect(stamp(page, 'fabbisogno').getByRole('link', { name: 'Riprova' })).toBeVisible();
    await expect(page.getByText('Nessun fabbisogno registrato per questo piano.')).toHaveCount(0);
    await expect(page.getByTestId('complete-production')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Ricarica ingredienti e dosi prima di confermare' })).toBeVisible();
  });

  await withUnavailable('public.order_status_history, public.ingredient_batches', async () => {
    await page.goto(`/orders/${orders.partial}`);
    await expect(page.getByTestId('order-primary').getByRole('button', { name: 'Ricevi il resto' })).toBeVisible();
    await openDetail(page, 'order', 'Lotti e scadenze');
    await expect(stamp(page, 'lotti')).toHaveAttribute('data-state', 'unavailable');
    await expect(stamp(page, 'lotti').getByRole('link', { name: 'Riprova' })).toBeVisible();
    await expect(page.locator('form.order-batch-form')).toHaveCount(0);
    await openDetail(page, 'order', 'Storico stato');
    await expect(stamp(page, 'storico')).toHaveAttribute('data-state', 'unavailable');
    await expect(page.getByText('Nessun passaggio registrato.')).toHaveCount(0);
  });

  // La policy dell’organizzazione usa la connessione anche durante il login.
  // Togli solo created_at, letto dalla lista dei canali ma estraneo alla policy.
  const connectionColumns = db(`
    select string_agg(quote_ident(column_name), ', ') from information_schema.columns
    where table_schema = 'public' and table_name = 'supplier_customer_connections' and column_name <> 'created_at'
  `);
  db(`revoke select on public.supplier_customer_connections from authenticated;
      grant select (${connectionColumns}) on public.supplier_customer_connections to authenticated`);
  try {
    await page.goto(`/orders/${orders.linked}`);
    await expect(page.getByTestId('order-block-righe')).toBeVisible();
    await expect(stamp(page, 'canale-ordine')).toHaveAttribute('data-state', 'unavailable');
    await expect(page.getByTestId('order-primary')).toHaveCount(0);
  } finally {
    db(`revoke select (${connectionColumns}) on public.supplier_customer_connections from authenticated;
        grant select on public.supplier_customer_connections to authenticated`);
  }

  await withUnavailable('public.inventory_movements', async () => {
    await page.goto(`/production/${completedPlan}`);
    await expect(page.getByTestId('passage-receipt')).toContainText('autore non disponibile');
    await expect(stamp(page, 'resoconto')).toHaveAttribute('data-state', 'partial');
    await openDetail(page, 'plan', 'Movimenti del piano');
    await expect(stamp(page, 'movimenti-piano')).toHaveAttribute('data-state', 'partial');
    await expect(stamp(page, 'movimenti-piano').getByRole('link', { name: 'Riprova' })).toBeVisible();
  });
});

test('F0b-3 · dettaglio responsivo, focus, tipografia e tocchi', async ({ page }) => {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    for (const width of [360, 375, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      for (const [type, path, subsection, largeNumber] of [
        ['plan', `/production/${completedPlan}`, 'Movimenti del piano', '[data-testid="plan-block-ricette"] .text-3xl'],
        ['order', `/orders/${orders.partial}`, 'Lotti e scadenze', '[data-testid="order-total"]'],
      ] as const) {
        await page.goto(path);
        await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
        await openDetail(page, type, subsection);
        const layout = page.locator('.f0b-page');
        await expect(layout.getByTestId(`${type}-block-atto`).locator('.text-sm').first()).toHaveCSS('font-size', '17px');
        await expect(layout.locator(largeNumber).first()).toHaveCSS('font-size', '30px');
        expect(await hasHorizontalOverflow(page), `${type} ${width}px ${colorScheme}`).toBe(false);
        const undersized = await layout.locator('a, button:not(:disabled), summary, input:not([type=hidden])').filter({ visible: true })
          .evaluateAll((targets) => targets
            .filter((el) => el.getBoundingClientRect().height < 44)
            .map((el) => el.textContent?.trim() || el.getAttribute('name')));
        expect(undersized, `${type} ${width}px ${colorScheme}`).toEqual([]);
        if (width === 375 || width === 768) await snap(page, `F0b3-${type}-${width}-${colorScheme}`);
      }
    }
  }
});

// ── D7 (087) · il fabbisogno dichiara le righe con unità non convertibile ─────
// Una riga ricetta in grammi su un ingrediente tenuto a pezzi non entra più nel
// totale con fattore 1: il dettaglio piano la dichiara e manda alla ricetta.
// Fixture sintetiche dedicate, rimosse a fine test.
test('D7 · fabbisogno: unità da correggere, esclusa dal calcolo', async ({ page }) => {
  const org = db(`select organization_id from production_plans where id = '${completedPlan}'`);
  const [ing, rec, plan] = db('select gen_random_uuid(), gen_random_uuid(), gen_random_uuid()').split('|');
  db(`
    insert into ingredient_products (id, organization_id, name, unit) values ('${ing}', '${org}', '[E2E] Uova a pezzi D7', 'pz');
    insert into recipes (id, organization_id, name, base_portions) values ('${rec}', '${org}', '[E2E] Glassa D7', 10);
    insert into recipe_ingredients (recipe_id, ingredient_product_id, quantity, unit) values ('${rec}', '${ing}', 200, 'g');
    insert into production_plans (id, organization_id, plan_date, notes)
      select '${plan}', '${org}', greatest(max(plan_date), current_date) + 7, 'Piano sintetico D7' from production_plans where organization_id = '${org}';
    insert into production_plan_items (production_plan_id, recipe_id, batch_count, sort_order) values ('${plan}', '${rec}', 2, 0);
  `);
  try {
    await page.goto(`/production/${plan}`);
    await expect(page.getByTestId('plan-block-atto')).toContainText('Puoi confermare la produzione dal');
    await expect(page.getByTestId('complete-production')).toHaveCount(0);
    await expect(page.getByText('Registra solo questa ricetta')).toHaveCount(0);
    await openDetail(page, 'plan', 'Fabbisogno ingredienti');
    const detail = page.getByTestId('plan-block-dettaglio');
    const row = detail.locator('li[data-state="unit_excluded"]');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('[E2E] Uova a pezzi D7');
    await expect(row.getByTestId('requirement-unit-exception')).toContainText('unità da correggere · esclusa dal calcolo');
    // niente fabbisogno inventato (prima: «Serve 400 pz · manca 400 pz»)
    await expect(row).not.toContainText('Serve');
    await expect(row).not.toContainText('manca');
    const fix = row.getByRole('link', { name: 'Correggi la ricetta →' });
    await expect(fix).toHaveAttribute('href', `/recipes/${rec}/edit`);
    expect((await fix.boundingBox())!.height, 'target touch del link').toBeGreaterThanOrEqual(44);
    // nessun mancante → nessun ordine dai mancanti proposto
    await expect(detail.getByRole('link', { name: /Componi l.ordine a mano/ })).toHaveCount(0);
    await snap(page, 'D7-unita-da-correggere');
  } finally {
    db(`
      delete from production_plans where id = '${plan}';
      delete from recipes where id = '${rec}';
      delete from inventory_levels where ingredient_product_id = '${ing}';
      delete from ingredient_products where id = '${ing}';
    `);
  }
});
