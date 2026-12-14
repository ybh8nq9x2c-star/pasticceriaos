// =============================================================================
// LA HOME DEL MATTINO — dal messaggio in chat al piano sul sito, e da lì all'azione.
//
// Sette prove sul percorso del titolare (richiesta del lavoro):
//   H1 · comunico il piano in chat: la home GIÀ APERTA lo mostra senza ricaricare;
//        una consegna duplicata produce un solo risultato;
//   H2 · un vocale parla di ieri e di oggi: nel piano entra solo oggi;
//   H3 · una foto con una quantità illeggibile: chiarimento, e la quantità incerta
//        resta fuori da dati confermati e analisi;
//   H4 · una ricetta con tutti i prezzi e una senza il prezzo del burro: valori
//        corretti, subtotale dichiarato, percorso per completare il dato;
//   H5 · una fonte non risponde / un'analisi è lenta: le altre sezioni si usano e
//        un dato mancante non diventa zero;
//   H6 · da telefono e da tastiera si raggiungono piano, dettaglio del costo e
//        attività urgente; permessi e isolamento valgono su riepiloghi e link diretti.
//   H7 · il primo comando resta visibile con sette ricette e il resto del piano si espande sul posto.
//
// Telegram è il banco di prova dello stesso motore di WhatsApp (API di Telegram e
// MiMo simulati in locale, e2e/helpers/telegram-sim.ts): ciò che qui è verde vale
// per il motore; firma Meta, numero reale e modelli WhatsApp restano da collaudare.
// Solo stack locale (fixture SQL via docker exec): altrove la spec si salta.
// =============================================================================

import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { HOME_OWNER, HOME_VIEWER, TELEGRAM_OWNER } from '../helpers/accounts';
import { snap } from '../helpers/audit';
import { login } from '../helpers/flows';
import { clearTodayPlan, countTodayPlans, db, freshHomeWorld, homeFixturesAvailable, telegramHomeWorld, todayPlanRows } from '../helpers/home-fixtures';
import { confirmOf, TelegramSim, telegramSimAvailable, textOf } from '../helpers/telegram-sim';

const TG_ORG = process.env.E2E_TELEGRAM_ORG_ID ?? '';
const PLAN_PHRASE = 'Oggi facciamo 3 infornate di crostata di frutta e 2 infornate di croissant';

test.describe.configure({ mode: 'serial' });
// Ogni prova entra con il proprio profilo: nessuna sessione ereditata dal progetto.
test.use({ storageState: { cookies: [], origins: [] } });

const planRow = (page: Page, recipe: string) => page.getByTestId('home-plan-row').filter({ hasText: recipe });
const costRow = (page: Page, recipe: string) => page.getByTestId('home-cost-row').filter({ hasText: recipe });
const count = (sql: string) => Number(db(sql));

async function asUser(browser: Browser, profile: { email: string; password: string }, options: Parameters<Browser['newContext']>[0] = {}) {
  const context = await browser.newContext({ baseURL: process.env.BAKERYOS_E2E_BASE_URL, locale: 'it-IT', timezoneId: 'Europe/Rome', ...options });
  const page = await context.newPage();
  await login(page, profile.email, profile.password);
  return { context, page };
}

/** Tab finché il fuoco arriva sull'elemento: il percorso da tastiera esiste ed è finito. */
async function tabTo(page: Page, target: Locator, max = 80): Promise<number> {
  for (let i = 1; i <= max; i++) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return i;
  }
  throw new Error('elemento non raggiungibile da tastiera');
}

test.describe('Home del mattino · chat → sito (banco di prova Telegram)', () => {
  test.skip(!homeFixturesAvailable || !TELEGRAM_OWNER || !telegramSimAvailable || !TG_ORG, 'solo stack locale con il banco di prova Telegram (scripts/e2e/local.sh)');
  const sim = new TelegramSim();
  test.beforeAll(async () => { await sim.start(); });
  test.afterAll(async () => { await sim.stop(); });

  test('H1 · il piano comunicato in chat compare sulla home già aperta; la consegna duplicata non lo raddoppia', async ({ page, request }) => {
    telegramHomeWorld(TG_ORG, TELEGRAM_OWNER!.email);
    await login(page, TELEGRAM_OWNER!.email, TELEGRAM_OWNER!.password);
    await page.goto('/dashboard');
    await expect(page.getByTestId('home-plan')).toHaveAttribute('data-state', 'empty');
    await expect(page.getByTestId('home-plan')).toContainText('Nessun piano per oggi');
    // Il canale mostrato è quello vero di questo ambiente: il banco di prova, non WhatsApp.
    await expect(page.getByTestId('home-channel')).toHaveAttribute('data-channel', 'telegram-test');
    // Segno la pagina: se venisse ricaricata o riaperta il segno sparirebbe.
    await page.evaluate(() => { (window as unknown as { __aperta?: number }).__aperta = 1; });

    // Il testo digitato entra diretto: MiMo non viene chiamato.
    const calls = sim.mimoCalls;
    const message = sim.textUpdate(PLAN_PHRASE);
    const proposal = await sim.deliver(request, message);
    expect(sim.mimoCalls).toBe(calls);
    expect(textOf(proposal)).toContain('Crostata di frutta');
    const confirm = confirmOf(proposal);
    expect(confirm, textOf(proposal)).toBeTruthy();
    // Finché non si conferma, sul sito non c'è nulla.
    expect(countTodayPlans(TG_ORG)).toBe(0);

    const tapped = sim.tapUpdate(confirm!.callback_data);
    expect(textOf(await sim.deliver(request, tapped))).toContain('Piano creato');

    // La home era aperta: il piano arriva da solo, senza ricaricare e senza reinserire nulla.
    await expect(planRow(page, 'Crostata di frutta')).toContainText('3 dosi (36 porzioni)', { timeout: 45_000 });
    await expect(planRow(page, 'Croissant')).toContainText('2 dosi');
    await expect(planRow(page, 'Crostata di frutta')).toContainText('0 di 3');
    await expect(page.getByTestId('home-plan')).toHaveAttribute('data-state', 'draft');
    expect(await page.evaluate(() => (window as unknown as { __aperta?: number }).__aperta)).toBe(1);
    await snap(page, 'H1-home-aggiornata-dalla-chat');

    // Consegna duplicata: lo stesso tocco e lo stesso messaggio arrivano una seconda volta.
    await sim.deliver(request, tapped);
    await sim.deliver(request, message);
    expect(countTodayPlans(TG_ORG)).toBe(1);
    expect(todayPlanRows(TG_ORG)).toEqual([{ recipe: 'Crostata di frutta', batches: 3 }, { recipe: 'Croissant', batches: 2 }]);
    await page.waitForTimeout(10_000);
    await expect(page.getByTestId('home-plan-row')).toHaveCount(2);
    await expect(planRow(page, 'Crostata di frutta')).toContainText('3 dosi');

    // Un tocco apre il piano.
    await page.getByTestId('home-plan-open').click();
    await page.waitForURL(/\/production\/[0-9a-f-]{36}$/);
    await expect(page.getByText('Crostata di frutta').first()).toBeVisible();
    // Un'eventuale proposta rimasta aperta dalla riconsegna non deve restare in chat.
    await sim.say(request, 'annulla');
  });

  test('H2 · vocale con la produzione di ieri e quella di oggi: nel piano entra solo oggi', async ({ page, request }) => {
    clearTodayPlan(TG_ORG);
    const yesterdayPlans = () => count(`select count(*) from production_plans where organization_id = '${TG_ORG}' and plan_date = (now() at time zone 'Europe/Rome')::date - 1`);
    const before = yesterdayPlans();
    const calls = sim.mimoCalls;
    const heard = await sim.voice(request, {
      text: 'Ieri abbiamo fatto 4 infornate di croissant. Oggi facciamo 2 infornate di crostata di frutta.',
      issues: [], status: 'leggibile',
    });
    // Il vocale passa da MiMo (una volta); l'interpretazione resta del motore a regole.
    expect(sim.mimoCalls).toBe(calls + 1);
    const said = textOf(heard);
    expect(said).toContain('Crostata di frutta');
    expect(said).toMatch(/passato|ieri/i);
    const confirm = confirmOf(heard);
    expect(confirm, said).toBeTruthy();
    expect(textOf(await sim.tap(request, confirm!.callback_data))).toContain('Piano creato');

    expect(todayPlanRows(TG_ORG)).toEqual([{ recipe: 'Crostata di frutta', batches: 2 }]);
    expect(yesterdayPlans()).toBe(before);

    await login(page, TELEGRAM_OWNER!.email, TELEGRAM_OWNER!.password);
    await page.goto('/dashboard');
    await expect(page.getByTestId('home-plan-row')).toHaveCount(1);
    await expect(planRow(page, 'Crostata di frutta')).toContainText('2 dosi (24 porzioni)');
    await expect(page.getByTestId('home-plan')).not.toContainText('Croissant');
    await snap(page, 'H2-solo-oggi');
  });

  test('H3 · foto con una quantità illeggibile: chiede solo quella, e l’incerto resta fuori da magazzino, prezzi e home', async ({ page, request }) => {
    const facts = () => ({
      movements: count(`select count(*) from inventory_movements where organization_id = '${TG_ORG}'`),
      prices: count(`select count(*) from ingredient_price_events where organization_id = '${TG_ORG}'`),
      receipts: count(`select count(*) from purchase_receipts where organization_id = '${TG_ORG}'`),
      documents: count(`select count(*) from commercial_documents where organization_id = '${TG_ORG}'`),
    });
    const before = facts();
    const supplier = db(`select name from suppliers where organization_id = '${TG_ORG}' order by created_at limit 1`).split('\n')[0];
    const asked = await sim.photo(request, {
      text: [
        `${supplier.toUpperCase()} - Ingrosso alimentare`, 'DOCUMENTO DI TRASPORTO (DDT)', 'Numero: DDT-2026-0987    Data: 02/12/2026', '',
        'RIGA  DESCRIZIONE                  QTA      PREZZO    TOTALE',
        '1     Burro lotto BU26-1202        10 kg    8,50      85,00',
        '2     Latte intero                 [illeggibile] l      1,10      [illeggibile]',
      ].join('\n'),
      issues: [{ where: 'riga 2, quantità', kind: 'illeggibile' }, { where: 'riga 2, totale', kind: 'illeggibile' }],
      status: 'parziale',
    }, 'archivia');
    const said = textOf(asked);
    // Chiede il solo dato che manca, e non offre nessuna conferma finché non c'è.
    expect(said).toContain('Riga 2 «Latte intero»: la quantità non si legge');
    expect(said).not.toMatch(/Burro[^\n]*non si legge/);
    expect(confirmOf(asked)).toBeUndefined();
    // Nulla di incerto è entrato nei dati: né movimenti, né prezzi, né ricevimenti, né documenti.
    expect(facts()).toEqual(before);

    await login(page, TELEGRAM_OWNER!.email, TELEGRAM_OWNER!.password);
    await page.goto('/dashboard');
    await expect(page.getByTestId('today-focus')).not.toContainText('DDT-2026-0987');
    await expect(page.getByTestId('today-focus')).not.toContainText('Latte');
    await page.goto('/dashboard/costi');
    await expect(page.locator('.f0b-page')).not.toContainText('8,50');
    // Si lascia la chat pulita: la domanda aperta viene annullata, e ancora nulla è stato scritto.
    await sim.say(request, 'annulla');
    expect(facts()).toEqual(before);
  });
});

test.describe('Home del mattino · costi, fonti, accesso', () => {
  test.skip(!homeFixturesAvailable || !HOME_OWNER, 'solo stack locale (scripts/e2e/local.sh)');

  test('H4 · una ricetta valorizzata e una senza il prezzo del burro: valori, subtotale dichiarato e percorso per completare', async ({ page }) => {
    const world = freshHomeWorld(HOME_OWNER!.email, HOME_VIEWER?.email ?? null);
    await login(page, HOME_OWNER!.email, HOME_OWNER!.password);
    await page.goto('/dashboard');

    const costs = page.getByTestId('home-costs');
    await expect(costs).toHaveAttribute('data-state', 'partial');
    await expect(costs).toContainText('Costo ingredienti previsto');
    await expect(page.getByTestId('home-cost-missing')).toBeVisible();
    await expect(page.getByTestId('home-cost-value').first()).toBeHidden();
    await page.getByTestId('home-cost-expand').click();
    // Tre dosi da 12 € l'una: 36 €; 12 porzioni per dose: 1 € a porzione.
    await expect(costRow(page, 'Crostata di frutta')).toContainText('€1,00 a porzione');
    await expect(costRow(page, 'Crostata di frutta').getByTestId('home-cost-value')).toContainText('€36,00');
    await expect(costRow(page, 'Crostata di frutta')).toContainText('per 3 dosi');
    // Il croissant non ha un importo: dice quale prezzo manca.
    await expect(costRow(page, 'Croissant')).toContainText('Manca il prezzo del burro');
    await expect(costRow(page, 'Croissant')).not.toContainText('€');
    // Subtotale dichiarato, nessun totale del piano.
    await expect(page.getByTestId('home-cost-subtotal')).toContainText('Subtotale di 1 ricetta su 2');
    await expect(page.getByTestId('home-cost-subtotal')).toContainText('€36,00');
    await expect(page.getByTestId('home-cost-total')).toHaveCount(0);
    await snap(page, 'H4-costi-parziali');

    // Dal valore si apre il dettaglio: ingredienti, quantità, prezzi, conversioni.
    await costRow(page, 'Crostata di frutta').getByTestId('home-cost-value').click();
    await page.waitForURL(/\/dashboard\/costi#r-/);
    const detail = page.locator(`#r-${world.recipes.crostata}`);
    await expect(detail).toBeInViewport();
    const farina = detail.getByTestId('cost-line').filter({ hasText: 'Farina 00' });
    await expect(farina).toContainText('5 kg × €1,20/kg');
    await expect(farina).toContainText('€6,00');
    await expect(farina).toContainText('€18,00');
    await expect(detail.getByTestId('cost-line').filter({ hasText: 'Zucchero' })).toContainText('4 kg × €1,50/kg');
    await expect(detail.getByTestId('cost-detail-planned')).toHaveText('€36,00');
    await expect(detail).toContainText('€12,00 ÷ 12 porzioni');
    // Andamento: c'è uno storico confrontabile, quindi si può dire, con periodo e motivo.
    const trend = detail.getByTestId('cost-trend');
    await expect(trend).toHaveAttribute('data-state', 'up');
    await expect(trend).toContainText('aumentato di €0,08');
    await expect(trend).toContainText('da €0,92 a €1,00');
    await expect(trend).toContainText('30 giorni fa');
    await expect(trend).toContainText('Farina 00');
    await expect(trend).toContainText('da €1,00 a €1,20 al kg');
    // Il croissant, incompleto, non ha né importo né andamento.
    const croissant = page.locator(`#r-${world.recipes.croissant}`);
    await expect(croissant).toContainText('Manca il prezzo del burro');
    await expect(croissant.getByTestId('cost-trend')).toHaveCount(0);
    await expect(croissant.getByTestId('cost-detail-planned')).toHaveCount(0);
    await expect(page.getByTestId('cost-detail-summary')).toContainText('Subtotale di 1 ricetta su 2');
    await snap(page, 'H4-dettaglio-costi');

    // Dalla home al prezzo che manca: un tocco, un campo, e si torna a Oggi.
    await page.goto('/dashboard');
    await page.getByTestId('home-cost-missing').click();
    await page.waitForURL(new RegExp(`/recipes/${world.recipes.croissant}/costo\\?da=oggi`));
    // Un valore sbagliato: l'errore si legge e ciò che è stato scritto resta nel campo.
    const price = page.getByLabel('Burro — € al kg');
    await price.fill('otto euro');
    await page.getByRole('button', { name: 'Calcola il costo' }).click();
    await expect(page.getByTestId('cost-error')).toContainText('Il prezzo deve essere un numero maggiore di 0');
    await expect(price).toHaveValue('otto euro');
    expect(count(`select count(*) from ingredient_price_events where ingredient_product_id = '${world.ingredients.burro}'`)).toBe(0);
    await price.fill('8,00');
    await page.getByRole('button', { name: 'Calcola il costo' }).click();
    const back = page.getByTestId('cost-return');
    await expect(back).toContainText('Costo calcolato');
    await back.getByRole('link', { name: 'Torna a Oggi' }).click();
    await page.waitForURL(/\/dashboard$/);
    // 2 kg di farina a 1,20 + 1 kg di burro a 8,00 = 10,40 € a infornata; due infornate: 20,80 €.
    await page.getByTestId('home-cost-expand').click();
    await expect(costRow(page, 'Croissant').getByTestId('home-cost-value')).toContainText('€20,80');
    await expect(costRow(page, 'Croissant')).toContainText('€0,43 a porzione');
    await expect(page.getByTestId('home-costs')).toHaveAttribute('data-state', 'complete');
    await expect(page.getByTestId('home-cost-total')).toContainText('€56,80');
    await expect(page.getByTestId('home-cost-subtotal')).toHaveCount(0);
    await expect(page.getByTestId('home-cost-missing')).toHaveCount(0);
    // Il prezzo è passato dal registro (append-only), non da una scrittura diretta.
    expect(count(`select count(*) from ingredient_price_events where ingredient_product_id = '${world.ingredients.burro}'`)).toBe(1);
    await snap(page, 'H4-costi-completi');
  });

  test('H5 · una fonte non risponde o è lenta: piano e attività restano utilizzabili, e ciò che manca non è zero', async ({ page }) => {
    const world = freshHomeWorld(HOME_OWNER!.email, HOME_VIEWER?.email ?? null);
    await login(page, HOME_OWNER!.email, HOME_OWNER!.password);
    const receiptTask = page.getByTestId('home-task').filter({ hasText: 'Molino Rossi' });

    // 1 · I costi non si leggono: piano e attività ci sono; nessun importo al posto del dato.
    db('revoke select on public.v_recipe_cost_breakdown from authenticated');
    try {
      await page.goto('/dashboard');
      await expect(planRow(page, 'Crostata di frutta')).toContainText('3 dosi');
      await expect(receiptTask.getByRole('link')).toHaveText('Completa il ricevimento di Molino Rossi');
      const costs = page.getByTestId('home-costs');
      await expect(costs).toHaveAttribute('data-state', 'unavailable');
      await expect(costs).toContainText('Costi non disponibili');
      await expect(costs).not.toContainText('€');
      await expect(costs.getByTestId('source-stamp')).toHaveAttribute('data-state', 'unavailable');
      await expect(costs.getByRole('link', { name: 'Riprova' })).toBeVisible();
      await snap(page, 'H5-costi-non-disponibili');
    } finally {
      db('grant select on public.v_recipe_cost_breakdown to authenticated');
    }

    // 2 · Il piano non si legge: «non disponibile» non è «nessun piano»; l'attività resta e si apre.
    db('revoke select on public.production_plans from authenticated');
    try {
      await page.goto('/dashboard');
      const plan = page.getByTestId('home-plan');
      await expect(plan).toHaveAttribute('data-state', 'unavailable');
      await expect(plan).toContainText('Piano non disponibile');
      await expect(plan).not.toContainText('Nessun piano per oggi');
      await expect(plan.getByRole('link', { name: 'Riprova' })).toBeVisible();
      await expect(page.getByTestId('home-costs')).not.toContainText('€');
      await expect(page.getByText('Tutto sotto controllo')).toHaveCount(0);
      await expect(page.locator('[data-testid="source-stamp"][data-section="prossima-cosa"]')).toContainText('piano di oggi');
      await snap(page, 'H5-piano-non-disponibile');
      await receiptTask.getByRole('link').click();
      await page.waitForURL(new RegExp(`/receipts/${world.receiptId}`));
    } finally {
      db('grant select on public.production_plans to authenticated');
    }

    // 3 · L'analisi dei costi è lenta (3 s): piano e attività sono sullo schermo mentre i costi si calcolano.
    db(`alter view public.v_recipe_cost_breakdown rename to v_recipe_cost_breakdown_vera;
        create view public.v_recipe_cost_breakdown with (security_invoker = on) as
          with attesa as materialized (select pg_sleep(3)) select v.* from public.v_recipe_cost_breakdown_vera v, attesa;
        grant select on public.v_recipe_cost_breakdown to authenticated;
        notify pgrst, 'reload schema'`);
    try {
      // L'API del database ricarica lo schema dopo il cambio della vista: si aspetta che sia pronta.
      await page.waitForTimeout(2_500);
      const t0 = Date.now();
      await page.goto('/dashboard', { waitUntil: 'commit' });
      await expect(planRow(page, 'Crostata di frutta')).toBeVisible();
      await expect(receiptTask).toBeVisible();
      const usable = Date.now() - t0;
      await expect(page.getByTestId('home-costs-pending')).toBeVisible();
      await expect(page.getByTestId('home-costs')).toHaveCount(0);
      await snap(page, 'H5-costi-in-calcolo');
      await expect(page.getByTestId('home-costs')).toHaveAttribute('data-state', 'partial', { timeout: 20_000 });
      const complete = Date.now() - t0;
      expect(usable, 'piano e attività non aspettano i costi').toBeLessThan(2_500);
      expect(complete).toBeGreaterThan(2_900);
      test.info().annotations.push({ type: 'tempi', description: `piano e attività dopo ${usable} ms; costi dopo ${complete} ms (analisi rallentata di 3 s)` });
    } finally {
      db(`drop view public.v_recipe_cost_breakdown;
          alter view public.v_recipe_cost_breakdown_vera rename to v_recipe_cost_breakdown;
          notify pgrst, 'reload schema'`);
    }
    // Vista originale di nuovo al suo posto: i costi tornano, senza attesa artificiale.
    await expect(async () => {
      await page.goto('/dashboard');
      await expect(page.getByTestId('home-cost-subtotal')).toContainText('€36,00', { timeout: 3_000 });
    }).toPass({ timeout: 30_000 });
  });

  test('H6 · telefono e tastiera raggiungono piano, costo e attività; permessi e isolamento valgono su riepiloghi e link diretti', async ({ browser, request }) => {
    const world = freshHomeWorld(HOME_OWNER!.email, HOME_VIEWER?.email ?? null);

    // ── Telefono: al primo colpo d'occhio data, piano e prossima azione ──
    // 664 px è l'altezza utile con le barre del browser visibili: il caso stretto, non lo schermo intero.
    const phone = await asUser(browser, HOME_OWNER!, { viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });
    try {
      const page = phone.page;
      await page.goto('/dashboard');
      await expect(page.getByRole('heading', { level: 1 })).toContainText('Oggi');
      await expect(page.getByRole('heading', { level: 1 }).locator('time')).toBeInViewport();
      await expect(planRow(page, 'Crostata di frutta')).toBeInViewport({ ratio: 1 });
      await expect(page.getByTestId('home-task').first().getByRole('link')).toBeInViewport({ ratio: 1 });
      // «Nel primo schermo» vuol dire sopra la barra di navigazione fissa, non dietro.
      const action = (await page.getByTestId('home-task').first().getByRole('link').boundingBox())!;
      const bar = (await page.locator('nav.fixed.bottom-0').boundingBox())!;
      expect(action.y + action.height).toBeLessThanOrEqual(bar.y);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      await snap(page, 'H6-telefono-home');
      // Bersagli da dito: almeno 44 px.
      await page.getByTestId('home-cost-expand').tap();
      for (const target of [
        page.getByTestId('home-plan-open'), page.getByTestId('home-plan-expand'),
        page.getByTestId('home-plan-register').first(), page.getByTestId('home-task').first().getByRole('link'),
        page.getByTestId('home-cost-expand'), page.getByTestId('home-cost-value').first(), page.getByTestId('home-cost-missing'),
      ]) {
        await expect(target).toBeVisible();
        expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      // Il link al piano resta distinto dalla registrazione della ricetta in evidenza.
      await page.getByTestId('home-plan-open').tap();
      await page.waitForURL(new RegExp(`/production/${world.planId}$`));
      await page.goto('/dashboard');
      await page.getByTestId('home-cost-expand').tap();
      await page.getByTestId('home-cost-value').first().tap();
      await page.waitForURL(/\/dashboard\/costi#r-/);
      await expect(page.getByTestId('cost-detail-planned').first()).toHaveText('€36,00');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      await page.goto('/dashboard');
      await page.getByTestId('home-task').filter({ hasText: 'Molino Rossi' }).getByRole('link').tap();
      await page.waitForURL(new RegExp(`/receipts/${world.receiptId}`));
    } finally {
      await phone.context.close();
    }

    // ── Tastiera: gli stessi tre percorsi, con Tab e Invio ──
    const desk = await asUser(browser, HOME_OWNER!, { viewport: { width: 1440, height: 900 } });
    try {
      const page = desk.page;
      const reach = async (target: Locator, arrived: RegExp, expandCosts = false) => {
        await page.goto('/dashboard');
        if (expandCosts) {
          const disclosure = page.getByTestId('home-cost-expand');
          await expect(disclosure).toBeVisible();
          await tabTo(page, disclosure);
          await page.keyboard.press('Enter');
        }
        await expect(target).toBeVisible();
        await tabTo(page, target);
        await expect(target).toHaveCSS('outline-style', 'solid');
        await page.keyboard.press('Enter');
        await page.waitForURL(arrived);
      };
      await reach(page.getByTestId('home-plan-open'), new RegExp(`/production/${world.planId}$`));
      await reach(page.getByTestId('home-task').filter({ hasText: 'Molino Rossi' }).getByRole('link'), new RegExp(`/receipts/${world.receiptId}`));
      await reach(page.getByTestId('home-cost-value').first(), /\/dashboard\/costi#r-/, true);
      await reach(page.getByTestId('home-cost-missing'), /\/costo\?da=oggi/);
      // Desktop: piano, attività e costi insieme nel primo schermo.
      await page.goto('/dashboard');
      for (const id of ['home-plan', 'today-focus']) await expect(page.getByTestId(id)).toBeInViewport({ ratio: 1 });
      await expect(page.getByTestId('home-cost-row').first()).toBeInViewport({ ratio: 1 });
      await snap(page, 'H6-desktop-home');
    } finally {
      await desk.context.close();
    }

    // ── Permessi: chi legge soltanto vede, ma non riceve azioni di scrittura ──
    test.skip(!HOME_VIEWER, 'profilo di sola lettura assente');
    const viewer = await asUser(browser, HOME_VIEWER!, { viewport: { width: 1440, height: 900 } });
    try {
      const page = viewer.page;
      await page.goto('/dashboard');
      await expect(planRow(page, 'Crostata di frutta')).toContainText('3 dosi');
      await expect(page.getByTestId('home-plan-register')).toHaveCount(0);
      await expect(page.getByTestId('home-task').filter({ hasText: 'Molino Rossi' }).getByRole('link')).toHaveText('Vedi il ricevimento di Molino Rossi');
      await expect(costRow(page, 'Croissant')).toContainText('Manca il prezzo del burro');
      await expect(page.getByTestId('home-cost-missing')).toHaveText(/Vedi il dettaglio/);
      await expect(page.getByTestId('home-cost-missing')).toHaveAttribute('href', new RegExp(`/dashboard/costi#r-${world.recipes.croissant}`));
      // ADR 015: ogni membro collega il PROPRIO numero, anche chi legge soltanto (dal canale consulta, non scrive).
      // Questa pasticceria non è quella del banco di prova Telegram: il canale vero di questo ambiente è WhatsApp,
      // e l'invito porta alle impostazioni, mai a una chat che per questo profilo non c'è.
      await expect(page.getByTestId('home-channel')).toHaveAttribute('data-channel', 'whatsapp-link');
      await expect(page.getByTestId('home-channel')).toHaveAttribute('href', '/settings');
      // Link diretto al flusso del prezzo: anche provandoci, il prezzo non si scrive.
      await page.goto(`/recipes/${world.recipes.croissant}/costo?da=oggi`);
      const field = page.getByLabel('Burro — € al kg');
      if (await field.count()) {
        await field.fill('1,00');
        await page.getByRole('button', { name: 'Calcola il costo' }).click();
        await page.waitForTimeout(1500);
      }
      expect(count(`select count(*) from ingredient_price_events where ingredient_product_id = '${world.ingredients.burro}'`)).toBe(0);
    } finally {
      await viewer.context.close();
    }

    // ── Isolamento: un'altra pasticceria non vede nulla, né nei riepiloghi né dai link diretti ──
    test.skip(!TELEGRAM_OWNER, 'seconda pasticceria assente');
    const other = await asUser(browser, TELEGRAM_OWNER!, { viewport: { width: 1440, height: 900 } });
    try {
      const page = other.page;
      await page.goto('/dashboard');
      await expect(page.locator('.f0b-page')).not.toContainText('Molino Rossi');
      await expect(page.locator('.f0b-page')).not.toContainText('Pasticceria Home E2E');
      await page.goto(`/dashboard/costi#r-${world.recipes.croissant}`);
      await expect(page.locator(`#r-${world.recipes.croissant}`)).toHaveCount(0);
      await expect(page.locator(`#r-${world.recipes.crostata}`)).toHaveCount(0);
      for (const url of [`/production/${world.planId}`, `/receipts/${world.receiptId}`, `/recipes/${world.recipes.croissant}/costo?da=oggi`]) {
        await page.goto(url);
        // La pagina è «non trovata» (lo stato HTTP resta 200: il segmento risponde in streaming).
        await expect(page.getByText('This page could not be found.'), url).toBeVisible();
        await expect(page.locator('body')).not.toContainText('Molino Rossi');
        await expect(page.locator('body')).not.toContainText('Crostata di frutta');
      }
      // L'impronta della giornata è per pasticceria, e senza sessione non si ottiene.
      const mine = await (await page.request.get('/api/home/pulse')).json() as { pulse: string };
      expect(mine.pulse).toMatch(/^[0-9a-f]{24}$/);
      const anonymous = await request.get('/api/home/pulse', { maxRedirects: 0 });
      expect(anonymous.status()).not.toBe(200);
    } finally {
      await other.context.close();
    }

    // ── Senza piano: chi scrive può prepararlo, chi legge soltanto no ──
    clearTodayPlan(world.orgId);
    for (const [profile, canPrepare] of [[HOME_OWNER!, 1], [HOME_VIEWER!, 0]] as const) {
      const who = await asUser(browser, profile, { viewport: { width: 1440, height: 900 } });
      try {
        await who.page.goto('/dashboard');
        await expect(who.page.getByTestId('home-plan')).toHaveAttribute('data-state', 'empty');
        await expect(who.page.getByTestId('home-plan')).toContainText('Nessun piano per oggi');
        await expect(who.page.getByRole('link', { name: 'Prepara il piano' })).toHaveCount(canPrepare);
        await expect(who.page.getByTestId('home-costs')).toHaveAttribute('data-state', 'no-plan');
      } finally {
        await who.context.close();
      }
    }
  });

  test('H7 · sette ricette, prima attività sopra la barra e accesso diretto alle dosi', async ({ browser }) => {
    const world = freshHomeWorld(HOME_OWNER!.email, null);
    // Stesso piano di H6, con altre cinque ricette. L'ultima ha una frazione di dose.
    db(`with extra as (
          insert into recipes (organization_id, name, category, base_portions)
          select '${world.orgId}', 'Ricetta turno ' || i, 'Fixture home', 12 from generate_series(1, 5) as i
          returning id, name
        )
        insert into production_plan_items (production_plan_id, recipe_id, batch_count, sort_order)
        select '${world.planId}', id, case when name = 'Ricetta turno 5' then 0.75 else 1 end,
          1 + right(name, 1)::integer from extra`);
    const { page, context } = await asUser(browser, HOME_OWNER!, { viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });
    try {
      await page.goto('/dashboard');
      await expect(page.getByTestId('home-plan-progress')).toContainText('0 di 9,75');
      const rows = page.getByTestId('home-plan-row').filter({ visible: true });
      await expect(rows).toHaveCount(1);
      const action = page.getByTestId('home-task').first().getByRole('link');
      await expect(action).toBeInViewport({ ratio: 1 });
      const rect = (await action.boundingBox())!;
      expect(rect.y + rect.height).toBeLessThanOrEqual((await page.locator('nav.fixed.bottom-0').boundingBox())!.y);
      const expand = page.getByTestId('home-plan-expand');
      await expand.tap();
      await expect(expand).toHaveAttribute('aria-expanded', 'true');
      await expect(rows).toHaveCount(7);
      await expect(planRow(page, 'Ricetta turno 5').getByTestId('home-plan-register')).toHaveAttribute('href', /&dosi=0\.75#registra$/);
      await expand.tap();
      await expect(rows).toHaveCount(1);
      await rows.first().getByTestId('home-plan-register').tap();
      await page.waitForURL(new RegExp(`/production\\?registra=1&recipe=${world.recipes.crostata}&dosi=3#registra$`));
    } finally {
      await context.close();
    }
  });
});
