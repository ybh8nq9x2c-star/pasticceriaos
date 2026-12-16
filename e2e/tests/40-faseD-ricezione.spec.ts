// =============================================================================
// FASE D — Ritorno bakery: registra carico, magazzino, lotti (BUG-02),
// documenti + matching (BUG-03), listino prezzi.
// =============================================================================

import { test, expect } from '@playwright/test';
import { BAKERY_STATE } from '../helpers/accounts';
import { gotoTimed, loadState, logFinding, note, saveState, snap } from '../helpers/audit';
import { ensureEmailSupplier, ensureIngredient } from '../helpers/flows';
import { MARKETPLACE_ORDER_QTY } from '../helpers/dataset';

test.use({ storageState: BAKERY_STATE });
test.describe.configure({ mode: 'serial' });

test('D17-19 · ordine consegnato visibile + registra carico a magazzino', async ({ page }) => {
  const { mktOrderUrl } = loadState();
  await page.goto(mktOrderUrl);
  await expect(page.getByText('Consegna segnata dal fornitore').first()).toBeVisible();
  await expect(page.getByText('Storico stato')).toBeVisible();
  await page.getByRole('button', { name: 'Apri il ricevimento' }).click();
  await page.waitForURL(/\/receipts\/[0-9a-f-]{36}/u);
  await page.getByRole('button', { name: 'Segna tutto arrivato' }).click();
  await expect(page.locator('#conferma')).toContainText('tutto come atteso');
  await page.getByRole('button', { name: 'Conferma e aggiorna magazzino' }).click();
  await expect(page.locator('[data-testid="passage-receipt"][data-kind="receipt"]')).toBeVisible({ timeout: 45_000 });
  await page.goto(mktOrderUrl);
  await expect(page.getByText('Carico registrato a magazzino')).toBeVisible({ timeout: 45_000 });
  const link = page.getByRole('link', { name: 'Vedi ordine e ricevimenti' });
  const href = await link.getAttribute('href');
  saveState({ poUrl: href });
  await snap(page, 'D-carico-registrato');
});

test('D20 · magazzino: livelli e valore aggiornati', async ({ page }) => {
  await gotoTimed(page, '/inventory?vista=tutti', 'magazzino');
  await expect(page.getByTestId('inventory-block-scorte')).toContainText(/\d+ ingredient[ei]/);
  const burro = page.getByTestId('inventory-row').filter({ hasText: 'Burro 82% m.g.' });
  await expect(burro).toBeVisible();
  await expect(burro.locator('.text-3xl')).toHaveText(MARKETPLACE_ORDER_QTY['Burro 82% m.g.']);
  await expect(burro.getByText('kg', { exact: true })).toBeVisible();
  const card = await burro.getByRole('link', { name: /Burro 82%/ }).getAttribute('href');
  expect(card).toMatch(/^\/inventory\/scheda\/materia\/[0-9a-f-]{36}$/);
  await snap(page, 'D-magazzino');
  await page.goto('/analytics?vista=conti');
  const stockValue = page.getByText('Scorte a listino oggi', { exact: true }).locator('..');
  await expect(stockValue.getByText(/^\d[\d.]*,\d{2}$/)).toBeVisible();
  await page.goto(`${card}?pannello=movimenti#movimenti`);
  await expect(page.getByTestId('stock-answer')).toContainText('Burro 82% m.g.');
  await expect(page.locator('#movimenti').getByRole('cell', { name: 'Ricevimento', exact: true }).first()).toBeVisible();
  await snap(page, 'D-movimenti');
});

test('D23 · lotti e scadenze sulla ricezione (BUG-02)', async ({ page }) => {
  const { poUrl } = loadState();
  await page.goto(poUrl!);
  await page.getByTestId('order-block-dettaglio').locator(':scope > summary').click();
  const lots = page.locator('summary').filter({ hasText: 'Lotti e scadenze' });
  await expect(lots).toBeVisible();
  await lots.click();
  const form = page.locator('form').filter({ has: page.locator('input[name="lotNumber"]') }).first();
  await form.locator('input[name="lotNumber"]').fill('BU26-TEST');
  await form.locator('input[name="expiryDate"]').fill(new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10));
  await form.getByRole('button', { name: 'Registra' }).click();
  await page.waitForTimeout(4000);
  if (await page.getByText('Invalid input').count()) {
    await snap(page, 'BUG-02-lotti-invalid-input');
    logFinding({
      id: 'BUG-02', severity: 'High', role: 'Bakery', area: 'Inventory/Lotti', type: 'bug',
      title: 'Registrazione lotto/scadenza sempre rifiutata ("Invalid input")',
      steps: ['ordine ricevuto', 'sezione Lotti e scadenze', 'compila lotto+scadenza', 'Registra'],
      expected: 'Lotto registrato (HACCP/FEFO)',
      observed: '"Invalid input" per qualunque input valido',
      cause: "recordBatchAction passa notes=null (campo assente nel form); createBatchSchema.notes non accetta null",
      fix: "modules/inventory/schemas.ts: notes → .nullish() oppure ?? '' nell'action",
    });
  } else {
    note('BUG-02 non più riproducibile: lotto registrato da UI.');
  }
});

test('D21-24 · documenti: DDT ricevuto e matching con ordine (BUG-03)', async ({ page }) => {
  const { ddtNumber, poUrl } = loadState();
  await gotoTimed(page, ddtNumber ? '/documents?q=' + encodeURIComponent(ddtNumber) : '/documents', 'documenti');
  const ddt = page.getByTestId('document-card').filter({ hasText: ddtNumber || /DDT/ }).first();
  await expect(ddt).toBeVisible();
  await ddt.click();
  await page.waitForURL(/\/documents\/[0-9a-f-]+/);
  await snap(page, 'D-documento');
  // Un altro ordine dello stesso fornitore può avere lo stesso numero di righe.
  const sel = page.locator('select[name="purchaseOrderId"]');
  await expect(sel).toBeVisible();
  const mirrorId = poUrl?.match(/\/orders\/([0-9a-f-]{36})/)?.[1];
  const target = mirrorId || await sel.inputValue();
  if (ddtNumber) expect(target, 'Ordine di acquisto del DDT inviato in C15').toBeTruthy();
  if (target) {
    await sel.selectOption(target);
    await page.getByRole('button', { name: /Associa e verifica|Rifai il confronto/ }).click();
    const esito = page.locator('form').filter({ has: sel }).getByRole('status');
    await expect(esito).toBeVisible({ timeout: 30_000 });
    const testo = await esito.innerText();
    const anomalie = testo.match(/\d+ differenze/)?.[0];
    note(`Esito matching: ${testo}`);
    if (anomalie && parseInt(anomalie) > 0) {
      await snap(page, 'BUG-03-false-anomalie');
      logFinding({
        id: 'BUG-03', severity: 'Critical', role: 'Entrambi', area: 'Documenti/Matching', type: 'bug',
        title: 'Matching documento↔ordine: false anomalie su documento identico all\'ordine',
        steps: ['DDT inviato dal fornitore dallo stesso ordine', '/documents → Apri', 'seleziona ordine specchio', 'Associa e verifica'],
        expected: '0 anomalie (righe identiche per nome, qty e prezzo)',
        observed: testo,
        cause: 'Da verificare sulle righe del DDT e del relativo ordine.',
        fix: 'Controllare le corrispondenze, i prezzi e le quantità ricevute.',
      });
    }
  }
});

test('D22 · listino: importa prezzi dall\'ultimo ordine ricevuto (BUG-09 refresh)', async ({ page }) => {
  await page.goto('/suppliers');
  // entra nella scheda del fornitore marketplace (auto-creato) → listino
  await page.getByRole('link', { name: /Scheda/ }).first().click();
  await page.getByRole('link', { name: /Gestisci listino/ }).click();
  await page.waitForURL(/\/price-list/);
  await page.getByRole('button', { name: /Importa prezzi/ }).click();
  await expect(page.getByText(/prezzi importati/)).toBeVisible({ timeout: 30_000 });
  const vociPrima = await page.getByText(/voci attive/).textContent();
  await page.reload();
  const vociDopo = await page.getByText(/voci attive/).textContent();
  note(`Listino senza reload: "${vociPrima}" / dopo reload: "${vociDopo}"`);
  if (/0 voci/.test(vociPrima ?? '') && !/0 voci/.test(vociDopo ?? '')) {
    logFinding({
      id: 'BUG-09', severity: 'Low', role: 'Bakery', area: 'Listino', type: 'bug',
      title: 'Import listino: successo senza refresh dei dati (serve reload manuale)',
      expected: 'Lista aggiornata subito dopo "✓ N prezzi importati"',
      observed: 'Pagina resta su "Listino vuoto" e bottone su "Operazione in corso…"',
      fix: 'revalidatePath/router.refresh dopo successo dell\'action',
    });
  }
  await snap(page, 'D-listino');
});

// ── D25-27 · Integrazione ordine interno → Goods Receipt Engine ──────────────
// Nuovo flusso: dal dettaglio ordine "Ricevi merce" apre il receipt precompilato.
// Valida: niente CTA legacy, deep-link prefill, NESSUN posting immediato al click
// iniziale, preview editabile, correzione qty (parziale) e conferma esplicita.
// Self-contained (crea il PO interno come fixture) e tollerante (skip se manca un
// fornitore in anagrafica). Dati taggati "[E2E]" per la pulizia post-run.
const E2E_EMAIL_SUPPLIER = { name: 'Molino E2E solo email', email: 'molino.e2e@example.test' };
const E2E_ORDER_ING = {
  name: 'E2E Farina test', unit: 'kg' as const, sku: 'E2E-FAR', unitPrice: '1,00',
};

test('D25-27 · ordine → Ricevi merce → preview editabile → conferma (no posting immediato)', async ({ page }) => {
  test.setTimeout(180_000);

  // Fixture self-contained: ingrediente E2E (idempotente via ensure-*).
  await ensureIngredient(page, E2E_ORDER_ING);

  // 1) Crea un PO interno ricevibile. Serve un fornitore SOLO email: con un fornitore collegato
  //    il form passa (giustamente) al flusso «ordine condiviso» e non mostra le righe.
  await ensureEmailSupplier(page, E2E_EMAIL_SUPPLIER);
  await page.goto('/orders/new');
  await page.getByLabel(/^Fornitore/).selectOption({ label: `${E2E_EMAIL_SUPPLIER.name} — ${E2E_EMAIL_SUPPLIER.email}` });
  await page.getByLabel('Ingrediente riga 1').selectOption({ label: E2E_ORDER_ING.name });
  await page.getByLabel('Quantità riga 1').fill('10');
  // Data e note stanno dietro «Mostra dettagli» (caso standard: oggi, niente note).
  await page.getByRole('button', { name: 'Mostra dettagli' }).click();
  await page.getByLabel(/^Note/).fill('[E2E] ordine test integrazione receipt');
  // Composizione → «Rivedi ordine» → «Crea bozza», che apre la pagina dell'ordine
  // (flash «Bozza creata — ora invia l'ordine»).
  await page.getByRole('button', { name: 'Rivedi ordine' }).click();
  await page.getByRole('button', { name: 'Crea bozza' }).click();
  await page.waitForURL(/\/orders\/[0-9a-f-]{36}/, { timeout: 30_000 });
  const orderUrl = new URL(page.url()).pathname;

  // 2) Invia l'ordine (happy path Bozza → Inviato → Ricevuto: «confermato» non è più un passaggio).
  //    Transizione che NON tocca il magazzino; senza webhook di invio il canale è manuale.
  await page.getByRole('button', { name: 'Invia ordine' }).click();
  await expect(page.getByText('Inviato').first()).toBeVisible({ timeout: 30_000 });

  // 3) La CTA legacy "Segna come ricevuto" NON deve più esistere; la nuova
  //    "Ricevi merce" deve puntare al deep-link del goods receipt engine.
  await expect(page.getByRole('button', { name: 'Segna come ricevuto' })).toHaveCount(0);
  // V2: "Ricevi merce" è un'azione (un tap): apre o riprende la bozza dell'ordine
  //    e atterra sul dettaglio con le righe dal residuo.
  await page.getByRole('button', { name: /Ricevi merce/ }).first().click();
  await page.waitForURL(/\/receipts\/[0-9a-f-]+/, { timeout: 45_000 });
  await expect(page.getByText(/Atteso/).first()).toBeVisible();
  const righe = page.locator('section[aria-label="Righe del ricevimento"] li');
  expect(await righe.count()).toBeGreaterThan(0);
  await snap(page, 'D25-receipt-da-ordine');

  // 5) NESSUN posting immediato: aprire il ricevimento non riceve l'ordine
  //    (lo stock non si muove finché non si completa il ricevimento).
  await page.goto(orderUrl);
  await expect(page.getByText('Inviato').first()).toBeVisible();
  // ancora da ricevere: la CTA «Ricevi merce» resta (sparisce a ricevimento completato)
  await expect(page.getByRole('button', { name: /Ricevi merce/ }).first()).toBeVisible();
  await page.goBack();

  // 6) Correggi il ricevuto reale (7 < 10 atteso = collo mancante) → parziale.
  //    V2: si salva uscendo dal campo; la conferma salva comunque le righe in sospeso.
  await righe.first().getByLabel(/^Ricevuto/).fill('7');
  await righe.first().getByLabel(/^Ricevuto/).blur();
  await expect(page.getByText(/Salvato nella bozza/).first()).toBeVisible({ timeout: 30_000 });

  // 7) Conferma esplicita: SOLO ORA si contabilizza (carico parziale), un tap.
  await page.getByRole('button', { name: /Conferma e aggiorna magazzino/ }).click();
  // V5: l'esito è la ricevuta di passaggio, che dichiara il carico parziale e il residuo.
  const receipt = page.locator('[data-testid="passage-receipt"][data-kind="receipt"]');
  await expect(receipt).toBeVisible({ timeout: 45_000 });
  await expect(receipt).toContainText('carico parziale');
  await expect(receipt.getByTestId('passage-residual')).not.toContainText('niente in sospeso');
  await snap(page, 'D25-carico-parziale-confermato');
});

// ── D28 · una bozza d'ordine si annulla (D12, migration 086) ──────────────────
// Prima della 086 il vincolo sent_at/status rifiutava draft → cancelled: il
// bottone «Annulla ordine» sulla bozza non faceva nulla. Self-contained.
test('D28 · una bozza d\'ordine si annulla dal dettaglio', async ({ page }) => {
  test.setTimeout(120_000);
  await ensureIngredient(page, E2E_ORDER_ING);
  await ensureEmailSupplier(page, E2E_EMAIL_SUPPLIER);
  await page.goto('/orders/new');
  await page.getByLabel(/^Fornitore/).selectOption({ label: `${E2E_EMAIL_SUPPLIER.name} — ${E2E_EMAIL_SUPPLIER.email}` });
  await page.getByLabel('Ingrediente riga 1').selectOption({ label: E2E_ORDER_ING.name });
  await page.getByLabel('Quantità riga 1').fill('3');
  await page.getByRole('button', { name: 'Mostra dettagli' }).click();
  await page.getByLabel(/^Note/).fill('[E2E] bozza da annullare');
  await page.getByRole('button', { name: 'Rivedi ordine' }).click();
  await page.getByRole('button', { name: 'Crea bozza' }).click();
  await page.waitForURL(/\/orders\/[0-9a-f-]{36}/, { timeout: 30_000 });
  const orderUrl = new URL(page.url()).pathname;

  await page.getByRole('button', { name: 'Annulla ordine' }).click();
  await expect(page.getByText('Questo ordine è stato annullato.')).toBeVisible({ timeout: 30_000 });
  // Regge al ricaricamento (stato sul server) e non offre più invio né annullo.
  await page.goto(orderUrl);
  await expect(page.getByText('Questo ordine è stato annullato.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Invia ordine' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Annulla ordine' })).toHaveCount(0);
  await snap(page, 'D28-bozza-annullata');
});
