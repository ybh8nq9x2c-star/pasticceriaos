// =============================================================================
// FASE B — Piano produzione, fabbisogno, suggerimenti d'ordine, ordini reali
// (interno auto-generato + marketplace verso il fornitore connesso).
// =============================================================================

import { test, expect } from '@playwright/test';
import { BAKERY_STATE } from '../helpers/accounts';
import { PRODUCTION_PLAN, MARKETPLACE_ORDER_QTY, ORDER_NOTE } from '../helpers/dataset';
import { gotoTimed, logFinding, note, saveState, snap } from '../helpers/audit';
import { openMarketplaceComposer } from '../helpers/flows';

test.use({ storageState: BAKERY_STATE });
test.describe.configure({ mode: 'serial' });

// Lo stesso piano viene prodotto nella fase E. La 130 impedisce di scaricare
// ingredienti su un giorno futuro. Il blocco sul piano futuro è coperto da D7.
test('B7 · crea piano produzione per oggi', async ({ page }) => {
  await gotoTimed(page, '/production/new', 'nuovo piano');
  // B4: label associate → selettori per etichetta.
  await page.getByLabel(/^Data produzione/).fill(new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome' }).format(new Date()));
  await page.getByLabel(/^Note/).fill('Banco colazione + ordini weekend.');
  for (let i = 1; i < PRODUCTION_PLAN.length; i++) {
    await page.getByRole('button', { name: '+ Aggiungi ricetta' }).click();
  }
  // V5: riga = select «Ricetta riga N» + stepper «infornate di <ricetta>».
  for (let i = 0; i < PRODUCTION_PLAN.length; i++) {
    const { recipe, batches } = PRODUCTION_PLAN[i];
    const select = page.getByLabel(`Ricetta riga ${i + 1}`, { exact: true });
    const options = await select.locator('option').allTextContents();
    const match = options.find((o) => o.includes(recipe));
    await select.selectOption({ label: match! });
    await page.getByRole('spinbutton', { name: `dosi di ${recipe}` }).fill(String(batches));
  }
  await page.getByRole('button', { name: 'Crea piano' }).click();
  // V5: dopo il salvataggio si apre il piano creato (?creato=1), la bozza del
  // dispositivo si chiude.
  await page.waitForURL(/\/production\/[0-9a-f-]+\?(creato|gia)=1/, { timeout: 30_000 });
  await expect(page.getByTestId('plan-saved')).toBeVisible();
  saveState({ planUrl: page.url().split('?')[0] });
  await snap(page, 'B-piano-creato');
});

test('B8-B9 · fabbisogno coerente, shortage e costo riordino', async ({ page }) => {
  const { planUrl } = (await import('../helpers/audit')).loadState();
  await page.goto(planUrl);
  await expect(page.getByTestId('plan-block-atto').getByText(/Mancan[oa] \d+ ingredient/)).toBeVisible();
  const details = page.getByTestId('plan-block-dettaglio');
  await details.locator(':scope > summary').click();
  await details.getByText('Fabbisogno ingredienti', { exact: true }).click();
  await expect(details.getByText(/Da fare/).first()).toBeVisible();
  await expect(page.getByText(/Costo riordino stimato/)).toBeVisible();
  await snap(page, 'B-fabbisogno');
});

test('B10a · bozza ordine interno auto-generata dallo shortage', async ({ page }) => {
  const { planUrl } = (await import('../helpers/audit')).loadState();
  await page.goto(planUrl);
  await page.getByRole('button', { name: /Genera bozze per fornitore/ }).click();
  // Dal fix BUG-05 (0f20a6b) zero bozze non è più un «✓ 0 bozze» ma un errore
  // esplicito con la causa («Nessuna bozza creata: N ingredienti senza fornitore»).
  const result = page.getByText(/bozz[ae] ordine create|Nessuna bozza creata/).first();
  await expect(result).toBeVisible({ timeout: 30_000 });
  const text = await result.textContent();
  note(`Esito generazione bozze: ${text}`);
  if (/^\s*0 bozze/.test(text ?? '')) {
    logFinding({
      id: 'BUG-05b', severity: 'High', role: 'Bakery', area: 'Ordering', type: 'bug',
      title: 'Genera bozze → 0 bozze (ingredienti senza fornitore) con messaggio di successo',
      observed: text ?? '', expected: 'Bozze create o warning chiaro con CTA di fix',
    });
  }
  await snap(page, 'B-bozze-generate');
});

test('B10b · ordine marketplace realistico al fornitore connesso', async ({ page }) => {
  await gotoTimed(page, '/marketplace/orders/new', 'fornitori collegati');
  await openMarketplaceComposer(page);

  // quantità da riordino reale (sacchi/cartoni)
  const rows = page.locator('table tbody tr');
  const n = await rows.count();
  for (let i = 0; i < n; i++) {
    const row = rows.nth(i);
    const name = (await row.locator('td').first().textContent())?.trim() ?? '';
    const key = Object.keys(MARKETPLACE_ORDER_QTY).find((k) => name.startsWith(k));
    if (key) await row.locator('input').fill(MARKETPLACE_ORDER_QTY[key]);
  }
  await page.getByLabel(/Note/).fill(ORDER_NOTE);
  await snap(page, 'B-composer-compilato');
  await page.getByRole('button', { name: 'Invia ordine' }).click();
  // V5: dopo l'invio la pagina dell'ordine apre la ricevuta di passaggio (?inviato=<dispatch>).
  await page.waitForURL(/\/marketplace\/orders\/[0-9a-f-]+(\?inviato=[0-9a-f-]+)?$/, { timeout: 45_000 });
  await expect(page.getByText('Inviato').first()).toBeVisible();
  const orderUrl = new URL(page.url());
  saveState({ mktOrderUrl: orderUrl.pathname, mktOrderId: orderUrl.pathname.split('/').pop() });
  await snap(page, 'B-ordine-marketplace-inviato');
});
