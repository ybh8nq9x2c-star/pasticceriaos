// =============================================================================
// FASE C — Flusso fornitore: catalogo, ricezione ordine, pipeline stati,
// invio documento (DDT) al cliente.
// =============================================================================

import { test, expect } from '@playwright/test';
import { SUPPLIER_STATE } from '../helpers/accounts';
import { SUPPLIER_CATALOG } from '../helpers/dataset';
import { gotoTimed, loadState, logFinding, note, saveState, snap } from '../helpers/audit';

test.use({ storageState: SUPPLIER_STATE });
test.describe.configure({ mode: 'serial' });

test('C-prep · catalogo fornitore: aggiunta prodotto da UI (BUG-01)', async ({ page }) => {
  await gotoTimed(page, '/supplier/catalog', 'catalogo fornitore');
  const item = SUPPLIER_CATALOG[0];
  // B4: label associate → selettori per etichetta (il form si individua dal suo campo prezzo).
  const form = page.locator('form').filter({ has: page.locator('input[name="unitPrice"]') }).first();
  await form.getByLabel(/^Nome/).fill(item.name);
  await form.getByLabel(/^Unità/).selectOption(item.unit);
  await form.getByLabel(/^Prezzo per unità/).fill(item.price);
  await form.getByRole('button', { name: 'Aggiungi' }).click();
  await page.waitForTimeout(4000);
  const invalid = await page.getByText('Invalid input').count();
  if (invalid > 0) {
    await snap(page, 'BUG-01-catalogo-invalid-input');
    logFinding({
      id: 'BUG-01', severity: 'Critical', role: 'Supplier', area: 'Marketplace/Catalogo', type: 'bug',
      title: 'Impossibile aggiungere prodotti a catalogo da UI ("Invalid input")',
      steps: ['/supplier/catalog', 'compila Nome/Unità/€-u', 'Aggiungi'],
      expected: 'Prodotto aggiunto al catalogo',
      observed: 'Errore "Invalid input" per qualunque input valido',
      cause: 'Il form non ha il campo sku → upsertCatalogItemAction passa null; catalogItemSchema.sku non accetta null (manca .nullish())',
      fix: "modules/marketplace/schemas.ts: sku → .nullish().or(z.literal('')) oppure coalescenza ?? '' nell'action",
    });
  } else {
    note('BUG-01 non più riproducibile: catalogo aggiunto da UI.');
  }
});

test('C11-13 · ordine ricevuto: righe, quantità, totale, filtri stato', async ({ page }) => {
  await gotoTimed(page, '/supplier/orders', 'ordini clienti');
  await expect(page.getByText(/ordini ricevuti dai clienti/)).toBeVisible();
  await expect(page.getByText(/In attesa \(\d+\)/)).toBeVisible();
  const { mktOrderId } = loadState();
  await page.goto(`/supplier/orders/${mktOrderId}`);
  // «Totale ordine» è nel riepilogo (variante mobile) e nel piede della tabella righe: conta quello visibile.
  await expect(page.getByText('Totale ordine').filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText('Storico stato')).toBeVisible();
  await snap(page, 'C-ordine-ricevuto');
});

test('C14 · pipeline: Accettato → In preparazione → Spedito → Consegna segnata dal fornitore', async ({ page }) => {
  test.setTimeout(180_000);
  const { mktOrderId } = loadState();
  const url = `/supplier/orders/${mktOrderId}`;
  // U1.8: i comandi sono verbi ("Segna come spedito"), lo stato è qualificato
  // dall'attore ("Consegna segnata dal fornitore").
  const steps: [string, string][] = [
    ['Accetta ordine', 'Accettato'],
    ['Metti in preparazione', 'In preparazione'],
    ['Segna come spedito', 'Spedito'],
    ['Segna come consegnato', 'Consegna segnata dal fornitore'],
  ];
  for (const [comando, stato] of steps) {
    await page.goto(url);
    await page.getByRole('button', { name: comando }).click();
    await expect(page.getByText(stato, { exact: true }).first()).toBeVisible({ timeout: 30_000 });
    note(`Transizione OK → ${stato}`);
  }
  await snap(page, 'C-ordine-consegnato');
});

test('C15 · invio DDT al cliente col file originale (P-06 chiuso)', async ({ page }) => {
  const { mktOrderId } = loadState();
  await page.goto(`/supplier/orders/${mktOrderId}`);
  const box = page.getByTestId('supplier-document-upload');
  await box.getByLabel('Tipo').selectOption('delivery_note');
  const ddtNumber = `DDT-2026-${String(Date.now()).slice(-4)}`;
  await box.getByLabel('Numero').fill(ddtNumber);
  await box.getByLabel('Data del documento').fill(new Date().toISOString().slice(0, 10));
  await box.getByLabel(/^File/).setInputFiles({
    name: 'ddt-c15.pdf', mimeType: 'application/pdf',
    buffer: Buffer.from(`%PDF-1.4\n% C15 ${Date.now()}\n%%EOF\n`, 'latin1'),
  });
  await box.getByRole('button', { name: 'Invia il DDT' }).click();
  await expect(box.getByTestId('supplier-document-sent')).toBeVisible({ timeout: 30_000 });
  saveState({ ddtNumber });
  await snap(page, 'C-ddt-inviato');
});

test('C16 · portale token: link non valido gestito; generazione bloccata in prod (BUG-04)', async ({ page }) => {
  // Il portale è token-based e senza auth: testabile senza logout.
  // V7 (UX-25): niente più rimando generico a /portal/expired. La pagina del link
  // dice «non valido» (diverso da scaduto e da disservizio) e non mostra dati.
  await page.goto('/portal/token-non-valido-123/orders');
  await expect(page).toHaveURL(/\/portal\/token-non-valido-123\/orders/);
  await expect(page.getByTestId('portal-access-problem')).toHaveAttribute('data-problem', 'invalid');
  await expect(page.getByRole('heading', { name: 'Link non valido' })).toBeVisible();
  await expect(page.getByTestId('portal-bakery-contact')).toHaveCount(0);
  note('Gestione token invalido OK. Generazione link reale bloccata da SUPPLIER_TOKEN_SECRET mancante in prod (BUG-04, lato bakery).');
});
