// =============================================================================
// FASE E — Produzione: completamento piano, scarico ingredienti (FEFO),
// food cost e analytics aggiornati.
// =============================================================================

import { test, expect, type Page } from '@playwright/test';
import { BAKERY_STATE } from '../helpers/accounts';
import { gotoTimed, loadState, note, snap } from '../helpers/audit';

test.use({ storageState: BAKERY_STATE });
test.describe.configure({ mode: 'serial' });

// Il burro compare sia nella consegna della fase D sia nel piano appena prodotto.
async function butterHistory(page: Page) {
  await page.goto('/inventory/cerca?q=Burro&elenco=1&pannello=movimenti');
  const product = page.getByTestId('stock-search-results').getByRole('link', { name: /Burro 82% m\.g\./ }).first();
  const url = new URL((await product.getAttribute('href'))!, page.url());
  expect(isProductHistory(url)).toBe(true);
  return url;
}

function isProductHistory(url: URL) {
  return /^\/inventory\/scheda\/materia\/[0-9a-f-]{36}$/.test(url.pathname)
    && url.searchParams.get('pannello') === 'movimenti' && url.hash === '#movimenti';
}

test('E25-26 · completa piano: scarico magazzino con avviso prima del saldo negativo', async ({ page }) => {
  const { planUrl } = loadState();
  await page.goto(planUrl);
  const shortagePrima = await page.getByTestId('plan-block-atto').getByText(/Mancan[oa] \d+ ingredient/).textContent().catch(() => null);
  // V5: il dialog mostra il preflight (consumi per ingrediente, lotti, eccezioni)
  // e il bottone dichiara la scelta («Sì, ho prodotto questo» / «Conferma con N
  // righe saltate» / «Conferma anche sotto zero»).
  await page.getByTestId('complete-production').first().click();
  const preflight = page.getByTestId('production-preflight');
  await expect(preflight).toBeVisible();
  if (shortagePrima && Number(shortagePrima.match(/\d+/)?.[0]) > 0) {
    await expect(preflight).toContainText('il saldo andrà a −');
    await expect(page.getByRole('button', { name: 'Conferma anche sotto zero' })).toBeVisible();
  }
  await page.getByRole('button', { name: /Sì, ho prodotto questo|Conferma con \d+ rigà?|Conferma con \d+ righe saltate|Conferma anche sotto zero/ }).click();
  await expect(page.getByText('Completato', { exact: true })).toBeVisible({ timeout: 45_000 });
  // V5: ricevuta di passaggio dell'esito (chi, cosa, residuo, prossima azione)
  await expect(page.locator('[data-testid="passage-receipt"][data-kind="plan_outcome"]')).toBeVisible();
  await expect(page.getByTestId('passage-residual')).toBeVisible();
  await snap(page, 'E-piano-completato');
});

test('E26-27 · movimenti production_usage e lotti scalati (FEFO)', async ({ page }) => {
  const history = await butterHistory(page);
  await gotoTimed(page, history.href, 'movimenti del burro');
  await expect(page.locator('#movimenti').getByRole('cell', { name: 'Produzione', exact: true }).first()).toBeVisible();
  await snap(page, 'E-movimenti-produzione');
  await page.goto('/inventory/batches');
  await snap(page, 'E-lotti-residui');
  note('Verificare a campione: residuo lotto = ricevuto − consumato dal piano.');
});

test('E28-29 · dashboard e analytics riflettono la giornata', async ({ page }) => {
  await gotoTimed(page, '/dashboard/dettaglio', 'dashboard post-produzione');
  // I KPI sono renderizzati due volte (dietro <details> su mobile, griglia su desktop): conta quello visibile.
  await expect(page.getByText('SPESA MESE CORRENTE').filter({ visible: true })).toBeVisible();
  await expect(page.getByText('FOOD COST MEDIO').filter({ visible: true })).toBeVisible();
  await snap(page, 'E-dashboard');
  await gotoTimed(page, '/analytics?vista=conti', 'analytics');
  await expect(page.getByText('Spesa mensile')).toBeVisible();
  const detail = page.getByTestId('analytics-block-dettaglio');
  await detail.locator(':scope > summary').click();
  const foodCost = detail.getByText('Food cost per ricetta', { exact: true });
  await expect(foodCost).toBeVisible();
  await foodCost.click();
  await expect(detail.getByTestId('analytics-recipe-detail').locator('a[href^="/recipes/"]').first()).toBeVisible();
  await detail.getByText('Ingredienti che pesano', { exact: true }).click();
  await expect(page.getByText(/TOP INGREDIENTI PER SPESA/i)).toBeVisible();
  await snap(page, 'E-analytics');
});

// ── V3 · «Quanto ho adesso?» (T12) — selettori aggiunti in V3, non ancora eseguiti ──

test('E30 · T12: da Oggi la ricerca è subito disponibile e risponde con fonte e orario', async ({ page }) => {
  await gotoTimed(page, '/dashboard/dettaglio', 'oggi con ricerca');
  const search = page.getByTestId('stock-search');
  await expect(search).toBeVisible();
  await search.getByRole('searchbox').fill('Burro');
  await search.getByRole('button', { name: 'Cerca' }).click();
  // Un solo risultato apre la scheda; più risultati mostrano l'elenco con la risposta per riga.
  const answer = page.getByTestId('stock-answer');
  const results = page.getByTestId('stock-search-results');
  await expect(answer.or(results)).toBeVisible();
  if (await results.isVisible()) await results.getByRole('link', { name: /Burro/ }).first().click();
  await expect(page.getByTestId('stock-answer')).toContainText('Burro');
  await expect(page.getByTestId('stock-answer-source')).toContainText(/Ultimo movimento .* · .* alle \d{2}:\d{2}/);
  await expect(page.getByRole('heading', { name: 'Ultimi movimenti' })).toBeVisible();
  await page.getByRole('link', { name: 'Arrivi e consumi' }).click();
  // Futuro separato dal saldo.
  await expect(page.getByTestId('stock-answer-future')).toContainText('non sono nel saldo');
  await expect(page.getByTestId('stock-answer-future')).toContainText('In arrivo');
  await expect(page.getByTestId('stock-answer-future')).toContainText('Previsto in uso');
  await snap(page, 'E-quanto-ho-burro');
  await page.getByRole('link', { name: /Movimenti di Burro/ }).click();
  await expect(page).toHaveURL(isProductHistory);
  await expect(page.getByTestId('movements-filter')).toBeVisible();
});

test('E31 · «Quante torte per sabato?» con data esplicita', async ({ page }) => {
  await gotoTimed(page, '/inventory/ritiri', 'ritiri per giorno');
  await expect(page.getByTestId('pickups-date')).toBeVisible();
  await expect(page.getByTestId('pickups-answer')).toContainText(/Ritiri di sabato \d+ \w+/);
  await page.getByRole('link', { name: /^Oggi \d{2}\/\d{2}$/ }).click();
  await expect(page).toHaveURL(/data=\d{4}-\d{2}-\d{2}/);
  await snap(page, 'E-ritiri-giorno');
});

// ── V4 · Provenienza del numero — selettori aggiunti in V4, non ancora eseguiti ──

test('E32 · tre movimenti ricostruibili: ricevimento, produzione, rettifica', async ({ page }) => {
  // 1. Ricevimento → sessione di ricevimento (o ordine, se marketplace) → documento d'origine.
  const history = await butterHistory(page);
  history.searchParams.set('tipo', 'purchase_receipt');
  await gotoTimed(page, history.href, 'movimenti · ricevimenti');
  await expect(page.getByTestId('movements-filter')).toBeVisible();
  const panel = page.locator('#movimenti');
  const receiptLink = panel.getByTestId('movement-source-link').first();
  await expect(receiptLink).toContainText(/Ricevimento|Ordine del/);
  await receiptLink.click();
  await expect(page).toHaveURL(/\/(receipts|orders)\/[0-9a-f-]{36}/);
  await snap(page, 'E-fonte-ricevimento');

  // 2. Produzione: piano completato → movimenti del piano → movimenti dell'ingrediente → di nuovo il piano.
  const { planUrl } = loadState();
  await page.goto(planUrl);
  await page.getByTestId('plan-block-dettaglio').locator(':scope > summary').click();
  await page.getByText('Movimenti del piano', { exact: true }).click();
  const planMovements = page.getByTestId('plan-movements');
  await expect(planMovements).toContainText('Materie prime scaricate');
  await planMovements.getByRole('link', { name: /Burro 82%/ }).first().click();
  await expect(page).toHaveURL(url => isProductHistory(url) && url.pathname === history.pathname);
  await panel.getByTestId('movement-source-link').filter({ hasText: 'Piano di produzione' }).first().click();
  await expect(page).toHaveURL(url => url.pathname === new URL(planUrl).pathname);
  await snap(page, 'E-fonte-produzione');

  // 3. Rettifica: nessuna pagina, il motivo è visibile.
  history.searchParams.set('tipo', 'manual_adjustment');
  await gotoTimed(page, history.href, 'movimenti · rettifiche');
  await expect(panel.getByTestId('movements-count')).toBeVisible();
  const notes = panel.getByTestId('movement-source-note');
  if (await notes.count()) {
    await expect(notes.first()).toContainText(/Motivo: /);
  } else {
    await expect(panel).toContainText('Nessun movimento');
    note('Nessuna rettifica registrata per il burro nella prova E32.');
  }
});

test('E33 · export CSV della vista filtrata', async ({ page }) => {
  const history = await butterHistory(page);
  const ingredient = history.pathname.split('/').at(-1)!;
  // Il parametro del vecchio indirizzo non deve sostituire il prodotto della scheda.
  history.searchParams.set('ingredient', '12345678-1234-4123-a123-123456789012');
  history.searchParams.set('tipo', 'purchase_receipt');
  await gotoTimed(page, history.href, 'movimenti · export');
  await expect(page.locator('#movimenti').getByRole('cell', { name: 'Ricevimento', exact: true }).first()).toBeVisible();
  const href = await page.getByTestId('movements-export').getAttribute('href');
  expect(href).toBe(`/api/inventory/movements/export?ingredient=${ingredient}&tipo=purchase_receipt`);
  const res = await page.request.get(href!);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('text/csv');
  const body = await res.text();
  expect(body.split('\r\n')[0]).toContain('movimento_id,data_ora_utc,tipo,tipo_descrizione,ingrediente_id');
  expect(body).toContain(`,purchase_receipt,Ricevimento,${ingredient},`);
  // filtro non valido → 400, mai un export più largo
  expect((await page.request.get(`/api/inventory/movements/export?ingredient=${ingredient}&tipo=qualsiasi`)).status()).toBe(400);

  const filters = page.getByTestId('movements-filter');
  await filters.getByRole('combobox').selectOption('production_usage');
  await filters.getByRole('button', { name: 'Filtra' }).click();
  const sameCard = (url: URL) => isProductHistory(url) && url.pathname === history.pathname && url.searchParams.get('q') === 'Burro';
  await expect(page).toHaveURL(url => sameCard(url) && url.searchParams.get('tipo') === 'production_usage');
  await expect(page.getByTestId('movements-export')).toHaveAttribute('href',
    `/api/inventory/movements/export?ingredient=${ingredient}&tipo=production_usage`);
  await filters.getByRole('link', { name: 'Azzera' }).click();
  await expect(page).toHaveURL(url => sameCard(url) && !url.searchParams.has('tipo'));
  await expect(page.getByTestId('movements-export')).toHaveAttribute('href',
    `/api/inventory/movements/export?ingredient=${ingredient}`);
});

test('E34 · drill-down analisi → ricetta → ingrediente → origine del prezzo', async ({ page }) => {
  await gotoTimed(page, '/analytics?vista=conti', 'analytics · drill-down');
  const detail = page.getByTestId('analytics-block-dettaglio');
  await detail.locator(':scope > summary').click();
  await detail.getByText('Food cost per ricetta', { exact: true }).click();
  await page.getByRole('link', { name: /porz\.|senza prezzo|non ha ingredienti/ }).first().click();
  await expect(page.getByTestId('recipe-cost-basis')).toContainText('prezzo corrente in anagrafica');
  await page.locator('a[href*="/ingredients/"][href$="#prezzo"]').first().click();
  const origin = page.getByTestId('ingredient-price-origin');
  await expect(origin).toBeVisible();
  // ADR 007 (069): origine = ultimo evento del registro prezzi; storico dagli eventi.
  await expect(origin.getByTestId('price-origin').first()).toContainText(/Da fattura|Inserito a mano|Da ricezione ordine|Da import|origine non registrata|Prezzo da inserire|non disponibile/);
  await expect(origin.getByTestId('price-history').or(origin.getByTestId('price-history-empty')).or(origin.getByTestId('price-history-unavailable'))).toBeVisible();
  await snap(page, 'E-origine-prezzo');
});

test('E35 · V5 preflight: lotti FEFO previsti, lotto scaduto non usato, errore che resta nel dialog', async ({ page }) => {
  // Precondizione dati (seed): un piano in bozza con un ingrediente che ha un
  // lotto scaduto. Senza, il test verifica solo la struttura del preflight.
  await gotoTimed(page, '/production', 'produzione · preflight');
  const draft = page.locator('a[href^="/production/"]').filter({ hasText: /Bozza|In corso/ }).first();
  test.skip((await draft.count()) === 0, 'nessun piano aperto nel seed');
  await draft.click();
  await page.getByTestId('complete-production').first().click();
  const preflight = page.getByTestId('production-preflight');
  await expect(preflight).toBeVisible();
  await expect(preflight).toContainText('Scala dal magazzino');
  await expect(preflight).toContainText('Mette a banco');
  if ((await page.getByTestId('preflight-expired-lot').count()) > 0) {
    await expect(page.getByTestId('preflight-expired-lot').first()).toContainText('lotto scaduto non usato');
  }
  await snap(page, 'E-preflight');
  await page.getByRole('button', { name: 'Annulla' }).click();
});
