// =============================================================================
// FASE H — V7 redesign S3 (collaudo del benchmark §S3):
//   * cinque profili su due organizzazioni sintetiche: titolare, laboratorio,
//     banco, magazzino (viewer), fornitore occasionale dal link; + il titolare
//     di una seconda pasticceria (isolamento);
//   * la stessa persona che cambia contesto (preferenza di vista, non permesso);
//   * interruzione e ripresa a metà compito (riga aperta del ricevimento,
//     conteggio della chiusura banco);
//   * viewport 360 / 768 / 1440 senza scroll orizzontale;
//   * portale (UX-25): azioni prima delle righe, residuo, Scatta foto / Scegli
//     file, link scaduto ≠ non valido ≠ disservizio, contatto della pasticceria.
// Dati: seed locale (scripts/e2e/seed.ts, solo @example.test). Mai contro prod.
// =============================================================================

import { test, expect, type Browser, type Page } from '@playwright/test';
import { createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { BAKERY_STATE, S3_PROFILES } from '../helpers/accounts';
import { gotoTimed, hasHorizontalOverflow, note, snap } from '../helpers/audit';
import { openMarketplaceComposer } from '../helpers/flows';
import { db, homeFixturesAvailable } from '../helpers/home-fixtures';

test.describe.configure({ mode: 'serial' });

/** Id del ricevimento aperto in H4 (la coda di un collega lo identifica per id: il nome della riga è nella riga, non nel titolo). */
let h4ReceiptId = '';

async function loginAs(browser: Browser, who: { email: string; password: string }): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'it-IT', timezoneId: 'Europe/Rome' });
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(who.email);
  await page.getByLabel('Password').fill(who.password);
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 45_000 });
  await expect(page.getByRole('heading', { name: 'Cosa devo fare adesso?' })).toBeVisible({ timeout: 30_000 });
  await page.goto('/dashboard/dettaglio');
  return page;
}

/**
 * Se il banco di oggi è vuoto, registra una produzione fatta (flusso reale, nessun dato iniettato).
 * R4 (ADR 015): `/production/quick` non è più un ingresso a sé. Il vecchio indirizzo porta alla
 * sezione «Registra la produzione» dentro Produzione, e l'esito resta sulla pagina.
 */
async function ensureBancoStock(page: Page): Promise<boolean> {
  await page.goto('/banco/chiusura');
  if ((await page.getByTestId('counter-close-empty').count()) === 0) return true;
  await page.goto('/production/quick');
  await expect(page).toHaveURL(/\/production\?registra=1/);
  const select = page.getByLabel('Ricetta prodotta');
  if ((await select.locator('option').count()) < 2) return false;
  await select.selectOption({ index: 1 });
  await page.waitForURL(/recipe=/);
  await page.getByTestId('produced-submit').click();
  await expect(page.getByTestId('produced-outcome')).toBeVisible({ timeout: 45_000 });
  await page.goto('/banco/chiusura');
  return (await page.getByTestId('counter-close-empty').count()) === 0;
}

async function switchContext(page: Page, to: 'laboratorio' | 'banco' | 'titolare') {
  await page.getByTestId('context-switcher').click();
  await expect(page.getByTestId('context-sheet')).toBeVisible();
  await page.getByTestId(`context-option-${to}`).click();
  await expect(page.getByTestId('context-switcher')).toHaveAttribute('data-context', to, { timeout: 30_000 });
}

// ── 1. Stessa persona, contesti diversi (titolare) ─────────────────────────────
test.describe('H · titolare', () => {
  test.use({ storageState: BAKERY_STATE });

  test('H1 · cambio contesto = vista iniziale ricordata sul dispositivo, ogni sezione con fonte e orario', async ({ page }) => {
    await gotoTimed(page, '/dashboard/dettaglio', 'oggi titolare');
    await expect(page.getByTestId('today-view')).toContainText('Vista Titolare');
    await expect(page.getByTestId('today-agenda')).toBeVisible();
    // nota vincolante 2: ogni sezione con dati ha l'indicatore
    const stamps = page.getByTestId('source-stamp').filter({ visible: true });
    expect(await stamps.count()).toBeGreaterThanOrEqual(5);
    await expect(stamps.first()).toHaveText(/Dati letti alle \d{2}:\d{2}|Fonte non disponibile: .* · tentativo delle \d{2}:\d{2}/);

    await switchContext(page, 'banco');
    await page.reload();
    await expect(page.getByTestId('today-view')).toContainText('Vista Banco');
    await expect(page.getByRole('heading', { name: 'Vendita rapida' })).toBeVisible();
    await snap(page, 'H1-oggi-banco');

    await switchContext(page, 'laboratorio');
    await expect(page.getByTestId('today-view')).toContainText('Vista Laboratorio');
    await switchContext(page, 'titolare');
    await expect(page.getByTestId('today-view')).toContainText('Vista Titolare');
  });

  test('H2 · Magazzino distingue le rettifiche delle materie prime dai conteggi del banco', async ({ page }) => {
    await gotoTimed(page, '/inventory', 'magazzino materie');
    await expect(page.getByTestId('inventory-section-toggle')).toBeVisible();
    await expect(page.getByTestId('today-counts').locator('summary')).toContainText('Rettifiche di oggi');
    await expect(page.getByTestId('today-counts').getByTestId('source-stamp')).toBeVisible();
    await page.getByTestId('inventory-section-toggle').getByRole('link', { name: 'Banco' }).click();
    await expect(page).toHaveURL(/sezione=banco/);
    await expect(page.getByTestId('inventory-banco')).toBeVisible();
    await page.getByTestId('today-counts').locator('summary').click();
    await expect(page.getByTestId('today-counts')).toContainText('chiusura');
    await snap(page, 'H2-magazzino-banco');
  });

  // P8 (Chiusura P0, round 2): ogni SEZIONE ha il suo indicatore (data-section), con fonte e orario.
  // Prima bastava un numero minimo di indicatori sulla pagina, senza sapere di quale sezione fossero.
  test('H2b · fonte e orario per sezione: Banco, chiusura, Magazzino (Materie e Banco), Oggi nei tre contesti', async ({ page }) => {
    const stampRe = /^(Dati letti alle \d{2}:\d{2}|Fonte non disponibile: .* · tentativo delle \d{2}:\d{2}.*)$/;
    const expectSections = async (where: string, sections: readonly string[]) => {
      for (const sec of sections) {
        const st = page.locator(`[data-testid="source-stamp"][data-section="${sec}"]`).filter({ visible: true });
        await expect(st.first(), `indicatore della sezione «${sec}» su ${where}`).toBeVisible();
      }
      // round 3: TUTTI gli indicatori visibili hanno fonte e orario e dichiarano la sezione
      // (non solo il primo di ogni sezione elencata: niente indicatori in più senza controllo)
      const visible = page.locator('[data-testid="source-stamp"]').filter({ visible: true });
      const n = await visible.count();
      expect(n, `indicatori su ${where}`).toBeGreaterThanOrEqual(sections.length);
      for (let i = 0; i < n; i++) {
        const st = visible.nth(i);
        expect(await st.getAttribute('data-section'), `indicatore ${i + 1} senza sezione su ${where}`).toBeTruthy();
        expect((await st.textContent())?.trim(), `formato dell'indicatore ${i + 1} su ${where}`).toMatch(stampRe);
      }
      // sezioni che compaiono solo con dati: se ci sono, hanno il loro indicatore
      for (const [heading, sec] of [['Azioni suggerite', 'suggerite'], ['Appena completato', 'completato']] as const) {
        const h = page.getByRole('heading', { name: heading }).filter({ visible: true });
        if (await h.count()) {
          await expect(page.locator(`[data-testid="source-stamp"][data-section="${sec}"]`).filter({ visible: true }).first(),
            `«${heading}» visibile su ${where} senza indicatore`).toBeVisible();
        }
      }
    };
    const pages = [
      ['/banco', ['chiusura', 'vendita-rapida', 'ritiri']],
      ['/dashboard', ['prossima-cosa', 'banco-riepilogo']],
      ['/banco/chiusura', ['chiusura']],
      ['/inventory?sezione=banco', ['banco', 'contati-oggi']],
      ['/inventory', ['scorte', 'contati-oggi']],
    ] as const;
    for (const [url, sections] of pages) {
      await gotoTimed(page, url, `fonte e orario · ${url}`);
      await expectSections(url, sections);
    }
    // Oggi: le sezioni sempre presenti in ogni contesto
    await page.goto('/dashboard/dettaglio');
    await switchContext(page, 'titolare');
    await expectSections('Oggi · titolare', ['da-riprendere', 'agenda', 'kpi', 'attenzione', 'attivita', 'situazione', 'ordini', 'scorte', 'rimanenze']);
    await switchContext(page, 'banco');
    await expectSections('Oggi · banco', ['da-riprendere', 'vendita-rapida', 'rimanenze', 'agenda']);
    await switchContext(page, 'laboratorio');
    await expectSections('Oggi · laboratorio', ['da-riprendere', 'situazione', 'attenzione', 'ordini', 'scorte', 'rimanenze', 'kpi']);
    await switchContext(page, 'titolare');
  });

  test('H3 · chiusura banco multi-prodotto: una conferma, esito per riga; interruzione e ripresa del conteggio', async ({ page }) => {
    const stocked = await ensureBancoStock(page);
    test.skip(!stocked, 'nessuna ricetta per una produzione rapida: banco vuoto');
    await gotoTimed(page, '/banco/chiusura', 'chiusura banco');
    await expect(page.getByTestId('counter-close')).toBeVisible();

    const rows = page.getByTestId('counter-row');
    const n = await rows.count();
    expect(n).toBeGreaterThan(0);
    await expect(page.getByTestId('counter-close-summary')).toContainText(`${n} prodott`);

    // interruzione: correggo il primo conteggio, esco, rientro → «Riparti dalla bozza»
    const first = rows.first();
    const input = first.getByLabel('Contati', { exact: true });
    const registered = Number(await input.inputValue());
    const counted = Math.max(0, registered - 1);
    await input.fill(String(counted));
    await page.waitForTimeout(700); // salvataggio della bozza (debounce 400 ms)
    await page.goto('/dashboard/dettaglio');
    await page.goto('/banco/chiusura');
    await expect(page.getByTestId('draft-resume')).toBeVisible();
    await page.getByTestId('draft-resume').getByRole('button', { name: /Riparti/ }).click();
    await expect(page.getByTestId('counter-row').first().getByLabel('Contati', { exact: true })).toHaveValue(String(counted));

    await page.getByTestId('counter-close-submit').click();
    const outcomes = page.getByTestId('counter-row-outcome');
    await expect(outcomes).toHaveCount(n, { timeout: 45_000 });
    for (let i = 0; i < n; i++) {
      await expect(outcomes.nth(i)).toHaveAttribute('data-status', /recorded|none|replayed/);
    }
    await expect(page.getByTestId('counter-close-done')).toBeVisible();
    await snap(page, 'H3-chiusura-esito');

    // il banco ha recepito: la rimanenza registrata è scesa e il conteggio compare in «Contati oggi»
    await page.goto('/inventory?sezione=banco');
    await page.getByTestId('today-counts').locator('summary').click();
    await expect(page.getByTestId('today-counts')).toContainText('Chiusura banco');
    await expect(page.getByTestId('today-counts').getByText('Chiusura banco', { exact: true }).first()).toBeVisible();
  });

  test('H4 · «Da riprendere»: bozza di ricevimento con proprietario e riga aperta, ripresa dalla riga', async ({ page }) => {
    await gotoTimed(page, '/receipts/new', 'ricevimento per la coda');
    await page.getByRole('button', { name: 'Crea ricevimento' }).click();
    await page.waitForURL(/\/receipts\/[0-9a-f-]+/, { timeout: 45_000 });
    const receiptUrl = page.url().split('#')[0].split('?')[0];
    h4ReceiptId = receiptUrl.split('/').pop() ?? '';
    await expect(page.getByTestId('receipt-owner')).toContainText('Aperta da te');
    await page.getByLabel(/Descrizione \(fuori catalogo\)/).fill('Burro coda E2E');
    await page.getByLabel(/^Quantità$/).fill('3');
    await page.getByRole('button', { name: 'Aggiungi', exact: true }).click();
    await expect(page.getByText('Burro coda E2E').first()).toBeVisible({ timeout: 30_000 });
    // interruzione a metà: scrivo il lotto (la riga diventa «aperta») ed esco
    const lot = page.getByLabel('Lotto').first();
    await lot.fill('L-E2E-CODA');
    await lot.blur();
    await page.waitForTimeout(800);
    await page.goto('/dashboard/dettaglio');
    const item = page.getByTestId('resume-item').filter({ hasText: 'Riga aperta: Burro coda E2E' });
    await expect(item).toBeVisible();
    await expect(item).toHaveAttribute('data-owner', 'me');
    await expect(item).toContainText('Aperto da te');
    // ADR 011 D4: la riga viene dal server (nessuna copia locale)
    await expect(item).not.toContainText('su questo dispositivo');
    await item.getByRole('link', { name: 'Riprendi dalla riga' }).click();
    await page.waitForURL(new RegExp(`${receiptUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}#receipt-line-`));
    await expect(page.locator(':focus')).toContainText('Burro coda E2E');
    await expect(page.getByLabel('Lotto').first()).toHaveValue('L-E2E-CODA');
    await snap(page, 'H4-ripresa-dalla-riga');
  });

  test('H4b · ADR 011: bozza del piano sul server, ripresa da un secondo browser dello stesso utente', async ({ page, browser }) => {
    await gotoTimed(page, '/production/new', 'piano · bozza server');
    const banner = page.getByTestId('draft-resume');
    if (await banner.count()) {
      await banner.getByRole('button', { name: 'Scarta' }).click();
      await page.getByRole('button', { name: 'Sì, scarta' }).click();
    }
    await page.getByLabel(/^Note/).fill('Bozza server E2E');
    await expect(page.getByTestId('draft-saved-note')).toContainText('Bozza salvata', { timeout: 15_000 });
    await expect(page.getByTestId('draft-saved-note')).not.toContainText('questo dispositivo');

    // secondo «dispositivo»: contesto nuovo, localStorage vuoto, stessa persona
    const other = await browser.newContext({ storageState: BAKERY_STATE, viewport: { width: 390, height: 844 } });
    const p2 = await other.newPage();
    await p2.goto('/production/new');
    const b2 = p2.getByTestId('draft-resume');
    await expect(b2).toContainText('Tua bozza salvata');
    await expect(b2).toContainText('i colleghi la vedono');
    await b2.getByRole('button', { name: 'Riparti dalla bozza' }).click();
    await expect(p2.getByLabel(/^Note/)).toHaveValue('Bozza server E2E');
    await p2.goto('/dashboard/dettaglio');
    const mine = p2.locator('[data-testid="resume-item"][data-kind="plan"]');
    await expect(mine).toHaveAttribute('data-owner', 'me');
    await expect(mine.getByRole('link', { name: 'Riprendi' })).toBeVisible();
    await snap(p2, 'H4b-bozza-piano-secondo-dispositivo');
    await other.close();
  });

  // ── V5 «prima modifica»: UNA sola modifica, senza cambio di focus su una riga,
  //    deve bastare a salvare la bozza del dispositivo (prima andava persa).
  test('H4c · V5 carrello: una sola modifica (note), ricarica, la bozza c’è', async ({ page }) => {
    await gotoTimed(page, '/marketplace/orders/new', 'carrello · prima modifica');
    await openMarketplaceComposer(page);
    await expect(page.getByTestId('draft-resume')).toHaveCount(0);
    await page.getByLabel(/Note/).fill('Prima modifica E2E');
    await expect(page.getByTestId('draft-saved-note')).toBeVisible({ timeout: 5_000 });
    await page.reload();
    const banner = page.getByTestId('draft-resume');
    await expect(banner).toContainText('Bozza su questo dispositivo');
    await banner.getByRole('button', { name: 'Riparti dalla bozza' }).click();
    await expect(page.getByLabel(/Note/)).toHaveValue('Prima modifica E2E');
    // pulizia
    await page.reload();
    await page.getByTestId('draft-resume').getByRole('button', { name: 'Scarta' }).click();
    await page.getByRole('button', { name: 'Sì, scarta' }).click();
    await expect(page.getByTestId('draft-resume')).toHaveCount(0);
  });

  test('H4d · V5 vendita: una sola modifica (note), ricarica, la bozza c’è', async ({ page }) => {
    await gotoTimed(page, '/sales/new', 'vendita · prima modifica');
    await expect(page.getByTestId('draft-resume')).toHaveCount(0);
    await page.getByLabel('Note', { exact: true }).fill('Prima modifica vendita E2E');
    await expect(page.getByTestId('draft-saved-note')).toBeVisible({ timeout: 5_000 });
    await page.reload();
    await expect(page.getByTestId('draft-resume')).toContainText('Bozza su questo dispositivo');
    await page.getByTestId('draft-resume').getByRole('button', { name: 'Scarta' }).click();
    await page.getByRole('button', { name: 'Sì, scarta' }).click();
    await expect(page.getByTestId('draft-resume')).toHaveCount(0);
  });

  test('H4e · V5 chiusura banco: un solo conteggio corretto, ricarica, la bozza c’è', async ({ page }) => {
    const stocked = await ensureBancoStock(page);
    test.skip(!stocked, 'nessuna ricetta per una produzione rapida: banco vuoto');
    await page.goto('/banco/chiusura');
    await expect(page.getByTestId('draft-resume')).toHaveCount(0);
    const input = page.getByTestId('counter-row').first().getByLabel('Contati', { exact: true });
    const v = Number(await input.inputValue());
    await input.fill(String(v + 1));
    await expect(page.getByText('Conteggio salvato su questo dispositivo')).toBeVisible();
    await page.waitForTimeout(700); // debounce 400 ms
    await page.reload();
    const banner = page.getByTestId('draft-resume');
    await expect(banner).toBeVisible();
    await banner.getByRole('button', { name: 'Riparti dalla bozza' }).click();
    await expect(page.getByTestId('counter-row').first().getByLabel('Contati', { exact: true })).toHaveValue(String(v + 1));
    await page.reload();
    await page.getByTestId('draft-resume').getByRole('button', { name: 'Scarta' }).click();
    await page.getByRole('button', { name: 'Sì, scarta' }).click();
    await expect(page.getByTestId('draft-resume')).toHaveCount(0);
  });

  test('H4e2 · P5 r2: bozza della chiusura ripresa dopo un movimento → riga da rivedere, la conferma non parte', async ({ page }) => {
    const stocked = await ensureBancoStock(page);
    test.skip(!stocked, 'nessuna ricetta per una produzione rapida: banco vuoto');
    await page.goto('/banco/chiusura');
    const row = page.getByTestId('counter-row').first();
    const recipe = (await row.getAttribute('data-recipe'))!;
    const input = row.getByLabel('Contati', { exact: true });
    const v = Number(await input.inputValue());
    await input.fill(String(Math.max(0, v - 1)));
    await expect(page.getByText('Conteggio salvato su questo dispositivo')).toBeVisible();
    await page.waitForTimeout(700); // debounce 400 ms

    // il banco cambia dopo il conteggio salvato: un'altra infornata dello stesso prodotto
    // (il vecchio indirizzo della rapida porta alla sezione di Produzione, con la ricetta conservata)
    await page.goto(`/production/quick?recipe=${recipe}`);
    await expect(page).toHaveURL(new RegExp(`/production\\?registra=1&recipe=${recipe}`));
    await page.getByTestId('produced-submit').click();
    await expect(page.getByTestId('produced-outcome')).toBeVisible({ timeout: 45_000 });

    await page.goto('/banco/chiusura');
    await page.getByTestId('draft-resume').getByRole('button', { name: 'Riparti dalla bozza' }).click();
    const same = page.locator(`[data-testid="counter-row"][data-recipe="${recipe}"]`);
    await expect(same.getByLabel('Contati', { exact: true })).toHaveValue(String(Math.max(0, v - 1)));
    await expect(same.getByTestId('counter-row-stale')).toBeVisible();
    // la conferma non parte con il saldo vecchio né con quello nuovo senza revisione
    await page.getByTestId('counter-close-submit').click();
    await expect(page.getByRole('alert').filter({ hasText: 'Ricontrolla prima' })).toBeVisible();
    await expect(page.getByTestId('counter-row-outcome')).toHaveCount(0);
    // revisione esplicita: la riga torna confermabile
    await same.getByRole('button', { name: 'Ho ricontrollato: il conteggio è giusto' }).click();
    await expect(same.getByTestId('counter-row-stale')).toHaveCount(0);
    // pulizia senza scaricare: il banco serve ai test successivi
    await page.reload();
    await page.getByTestId('draft-resume').getByRole('button', { name: 'Scarta' }).click();
    await page.getByRole('button', { name: 'Sì, scarta' }).click();
    await expect(page.getByTestId('draft-resume')).toHaveCount(0);
  });
});


// ── 2. Altri profili della stessa pasticceria e seconda organizzazione ─────────
test.describe('H · profili', () => {
  test('H5 · laboratorio (baker): parte dal Laboratorio e vede la bozza del titolare come «di un altro utente»', async ({ browser }) => {
    const who = S3_PROFILES.laboratorio;
    test.skip(!who, 'profilo laboratorio non nel seed (E2E_LAB_*)');
    const page = await loginAs(browser, who!);
    await expect(page.getByTestId('today-view')).toContainText('Vista Laboratorio');
    test.skip(!h4ReceiptId, 'H4 non ha aperto il ricevimento');
    // la coda mostra le prime 3: le mie prima, poi le altre per recenza (H4 è la più recente)
    const other = page.locator(`[data-testid="resume-item"][data-receipt-id="${h4ReceiptId}"]`);
    await expect(other).toBeVisible();
    await expect(other).toHaveAttribute('data-owner', 'other');
    await expect(other).toContainText('Aperto da un altro utente dell’organizzazione');
    // ADR 011 D4: la riga aperta è sul server, il collega riprende dalla stessa riga
    await expect(other).toContainText('Riga aperta: Burro coda E2E');
    await expect(other.getByRole('link', { name: 'Riprendi dalla riga' })).toHaveAttribute('href', /#receipt-line-/);
    // ADR 011 D2/D3: la bozza del piano del titolare si vede, ma solo lui la riprende
    const plan = page.locator('[data-testid="resume-item"][data-kind="plan"]');
    await expect(plan).toHaveAttribute('data-owner', 'other');
    await expect(plan).toContainText('Solo chi l’ha aperta può riprenderla');
    await expect(plan.getByRole('link', { name: 'Riprendi' })).toHaveCount(0);
    // e aprendo il form, il collega non trova la bozza del titolare
    await page.goto('/production/new');
    await expect(page.getByTestId('draft-resume')).toHaveCount(0);
    await snap(page, 'H5-oggi-laboratorio');
    await page.context().close();
  });

  test('H6 · banco (baker): vendita rapida a tap con una conferma (T1)', async ({ browser }) => {
    const who = S3_PROFILES.banco;
    test.skip(!who, 'profilo banco non nel seed (E2E_BANCO_*)');
    const page = await loginAs(browser, who!);
    await ensureBancoStock(page);
    await page.goto('/dashboard/dettaglio');
    await switchContext(page, 'banco');
    await page.goto('/banco');
    const tiles = page.getByTestId('quick-sale-tile');
    await expect(tiles.first()).toBeVisible();
    // T1: tap sui prodotti + una conferma; l'esito resta anche se il banco si svuota
    await expect(tiles).toHaveCount(1);
    await tiles.first().click();
    const gestures = page.locator('.f0b-page').locator(':is(a[href], button:not([disabled]), summary):visible');
    expect(await gestures.count()).toBeLessThanOrEqual(6);
    await page.getByTestId('quick-sale-submit').click();
    await expect(page.getByTestId('quick-sale-outcome')).toContainText('Vendita registrata', { timeout: 45_000 });
    await page.context().close();
  });

  test('H7 · magazzino (viewer): vista di consultazione, gesti di banco non disponibili', async ({ browser }) => {
    const who = S3_PROFILES.magazzino;
    test.skip(!who, 'profilo viewer non nel seed (E2E_VIEWER_*)');
    const page = await loginAs(browser, who!);
    await expect(page.getByTestId('today-view')).toContainText('Vista Titolare');
    // il contesto non è un permesso: anche scegliendo «Banco» i gesti restano chiusi
    await switchContext(page, 'banco');
    await page.goto('/banco/chiusura');
    const submit = page.getByTestId('counter-close-submit');
    if (await submit.count()) await expect(submit).toBeDisabled();
    await page.goto('/banco');
    const sale = page.getByTestId('quick-sale-submit');
    if (await sale.count()) await expect(sale).toBeDisabled();
    await page.goto('/inventory');
    await expect(page.getByTestId('inventory-section-toggle')).toBeVisible();
    await page.context().close();
  });

  test('H8 · seconda pasticceria: niente dati della prima (coda, fornitori)', async ({ browser }) => {
    const who = S3_PROFILES.titolare2;
    test.skip(!who, 'seconda organizzazione non nel seed (E2E_OWNER2_*)');
    const page = await loginAs(browser, who!);
    await expect(page.getByText('Pasticceria Due E2E').first()).toBeVisible();
    await expect(page.locator(`[data-testid="resume-item"][data-receipt-id="${h4ReceiptId}"]`)).toHaveCount(0);
    // ADR 011: la bozza del piano della prima pasticceria non esiste per la seconda
    await expect(page.locator('[data-testid="resume-item"][data-kind="plan"]')).toHaveCount(0);
    await page.goto('/production/new');
    await expect(page.getByTestId('draft-resume')).toHaveCount(0);
    await page.goto('/suppliers');
    await expect(page.getByText('Molino Esterno E2E')).toHaveCount(0);
    await page.goto('/banco');
    await expect(page.getByTestId('quick-sale-tile')).toHaveCount(0);
    await page.context().close();
  });

  test('H8b · il titolare scarta la propria bozza del piano: sparisce dalla coda', async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: BAKERY_STATE });
    const page = await ctx.newPage();
    await page.goto('/production/new');
    const banner = page.getByTestId('draft-resume');
    await expect(banner).toBeVisible();
    await banner.getByRole('button', { name: 'Scarta' }).click();
    await page.getByRole('button', { name: 'Sì, scarta' }).click();
    await expect(banner).toHaveCount(0);
    await page.goto('/dashboard/dettaglio');
    await expect(page.locator('[data-testid="resume-item"][data-kind="plan"]')).toHaveCount(0);
    await ctx.close();
  });
});

// ── P3 (Chiusura P0): bozze legacy, dispositivo condiviso, rete interrotta ──────
// Dopo i profili: H5 usa la bozza del piano del titolare (H4b), H8b la scarta.
test.describe('H · bozze P3', () => {
  test.use({ storageState: BAKERY_STATE });

  /** Org e utente correnti, letti dalla chiave v2 che il form vendita scrive. */
  async function draftOwner(page: Page): Promise<{ org: string; user: string }> {
    await page.goto('/sales/new');
    const banner = page.getByTestId('draft-resume');
    if (await banner.count()) {
      await banner.getByRole('button', { name: 'Scarta' }).click();
      await page.getByRole('button', { name: 'Sì, scarta' }).click();
    }
    await page.getByLabel('Note', { exact: true }).fill('chiave E2E');
    await expect(page.getByTestId('draft-saved-note')).toBeVisible({ timeout: 5_000 });
    const key = await page.evaluate(() => Object.keys(localStorage).find((k) => k.startsWith('bakeryos:draft:v2:sale:')) ?? '');
    const m = /^bakeryos:draft:v2:sale:([^:]+):([^:]+)$/.exec(key);
    expect(m, `chiave v2 della vendita: ${key}`).not.toBeNull();
    await page.evaluate((k) => localStorage.removeItem(k), key);
    return { org: m![1], user: m![2] };
  }

  const legacy = (kind: string, data: unknown) =>
    JSON.stringify({ v: 1, kind, savedAt: new Date().toISOString(), openRow: null, requestKey: null, data });

  test('H4f · bozza V5 senza utente: origine dichiarata; un altro utente dello stesso dispositivo non si vede', async ({ page }) => {
    const { org } = await draftOwner(page);
    await page.evaluate(([o, v1, v2other]) => {
      localStorage.setItem(`bakeryos:draft:v1:sale:${o}`, v1);
      // bozza v2 di un'altra persona sullo stesso browser
      localStorage.setItem(`bakeryos:draft:v2:sale:${o}:00000000-0000-4000-8000-0000000000ff`, v2other);
    }, [org, legacy('sale', { externalSaleId: '', soldAt: '', notes: 'Bozza legacy E2E', lines: [] }),
        legacy('sale', { externalSaleId: '', soldAt: '', notes: 'Bozza di un altro E2E', lines: [] })]);

    // coda di Oggi: la legacy c'è e lo dice; quella dell'altro utente no
    await page.goto('/dashboard/dettaglio');
    const items = page.getByTestId('resume-device-item');
    await expect(items.filter({ hasText: 'Vendita' })).toHaveCount(1);
    await expect(items.filter({ hasText: 'Vendita' })).toHaveAttribute('data-origin', 'legacy');
    await expect(items.filter({ hasText: 'Vendita' })).toContainText('di origine non verificabile');

    // form: banner con l'origine; ripresa → la bozza diventa mia (v2), la v1 sparisce
    await page.goto('/sales/new');
    const banner = page.getByTestId('draft-resume');
    await expect(banner.getByTestId('draft-origin-legacy')).toBeVisible();
    await banner.getByRole('button', { name: 'Riparti dalla bozza' }).click();
    await expect(page.getByLabel('Note', { exact: true })).toHaveValue('Bozza legacy E2E');
    const keys = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('bakeryos:draft:')));
    expect(keys.some((k) => k.startsWith(`bakeryos:draft:v1:sale:${org}`))).toBe(false);
    expect(keys.some((k) => /^bakeryos:draft:v2:sale:[^:]+:(?!00000000-0000-4000-8000-0000000000ff)[^:]+$/.test(k))).toBe(true);
    // pulizia
    await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('bakeryos:draft:')).forEach((k) => localStorage.removeItem(k)));
  });

  test('H4g · piano: rete interrotta durante la migrazione al server, la copia del dispositivo resta', async ({ page }) => {
    const { org } = await draftOwner(page);
    await page.goto('/production/new');
    const server = page.getByTestId('draft-resume');
    if (await server.count()) {
      await server.getByRole('button', { name: 'Scarta' }).click();
      await page.getByRole('button', { name: 'Sì, scarta' }).click();
    }
    const v1Key = `bakeryos:draft:v1:plan:${org}`;
    await page.evaluate(([k, v]) => localStorage.setItem(k, v), [v1Key,
      legacy('plan', { planDate: '2026-12-20', notes: 'Piano legacy E2E', rows: [{ recipeId: '', batchCount: '1', notes: '' }] })]);
    await page.reload();
    const banner = page.getByTestId('draft-resume');
    await expect(banner.getByTestId('draft-origin-legacy')).toBeVisible();

    // rete interrotta per il salvataggio della bozza (/api/work-drafts): l'esito è dichiarato,
    // la pagina resta (prima, con una server action, finiva nell'error boundary)
    await page.route('**/api/work-drafts**', (route) => route.abort());
    await banner.getByRole('button', { name: 'Riparti dalla bozza' }).click();
    await expect(page.getByTestId('draft-saved-note')).toHaveAttribute('data-state', 'error', { timeout: 15_000 });
    expect(await page.evaluate((k) => localStorage.getItem(k), v1Key)).not.toBeNull();

    // rete tornata: la copia è ancora proposta e alla ripresa passa al server
    await expect(page.getByRole('heading', { name: 'Nuovo piano di produzione' })).toBeVisible();
    await page.unroute('**/api/work-drafts**');
    await page.reload();
    await expect(page.getByTestId('draft-resume').getByTestId('draft-origin-legacy')).toBeVisible();
    await page.getByTestId('draft-resume').getByRole('button', { name: 'Riparti dalla bozza' }).click();
    await expect(page.getByTestId('draft-saved-note')).toContainText('Bozza salvata', { timeout: 15_000 });
    await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), v1Key)).toBeNull();
    // pulizia: la bozza ora è sul server
    await page.reload();
    await page.getByTestId('draft-resume').getByRole('button', { name: 'Scarta' }).click();
    await page.getByRole('button', { name: 'Sì, scarta' }).click();
    await expect(page.getByTestId('draft-resume')).toHaveCount(0);
  });

  /**
   * Apre «Nuovo piano» senza bozza sul server (scarta quella eventuale). Aspetta che la pagina abbia controllato
   * se c'è una bozza (`data-draft-state` ≠ «checking», dopo l'idratazione): prima il banner non c'è ancora anche
   * se la bozza esiste, e un campo compilato subito non arriva allo stato del form. Senza questa attesa H4h e H4l
   * fallivano a intermittenza (residuo 1 della verifica del redesign, riproduzione in e2e/design/checks.spec.ts R1).
   */
  async function freshPlan(page: Page) {
    await page.goto('/production/new');
    await expect(page.locator('form[data-draft-state]')).not.toHaveAttribute('data-draft-state', 'checking');
    const server = page.getByTestId('draft-resume');
    if (await server.count()) {
      await server.getByRole('button', { name: 'Scarta' }).click();
      await page.getByRole('button', { name: 'Sì, scarta' }).click();
      await expect(server).toHaveCount(0, { timeout: 15_000 });
    }
  }

  test('H4h · P3 r2: un autosalvataggio ritardato non sovrascrive quello più recente', async ({ page }) => {
    await draftOwner(page);
    await freshPlan(page);
    // il PRIMO POST della bozza resta fermo nel browser 4 s: arriva al server dopo il secondo
    let posts = 0;
    let firstDone!: () => void;
    const firstArrived = new Promise<void>((r) => { firstDone = r; });
    await page.route('**/api/work-drafts', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      posts++;
      if (posts === 1) {
        await new Promise((r) => setTimeout(r, 4_000));
        await route.continue();
        firstDone();
        return;
      }
      return route.continue();
    });
    const notes = page.locator('#plan-new-notes');
    await notes.fill('H4h prima versione');
    await expect.poll(() => posts, { timeout: 5_000 }).toBe(1);
    await notes.fill('H4h seconda versione');
    await expect.poll(() => posts, { timeout: 5_000 }).toBe(2);
    await firstArrived;
    await page.waitForTimeout(500);
    await page.unroute('**/api/work-drafts');
    // sul server resta la seconda: è quella che si riprende
    await page.reload();
    const banner = page.getByTestId('draft-resume');
    await expect(banner).toBeVisible();
    await banner.getByRole('button', { name: 'Riparti dalla bozza' }).click();
    await expect(notes).toHaveValue('H4h seconda versione');
    await freshPlan(page);
  });

  test('H4i · P3 r2: «Scarta» aspetta il server (DELETE interrotto: la bozza resta) e non tocca una copia v1 distinta', async ({ page }) => {
    const { org } = await draftOwner(page);
    await freshPlan(page);
    const notes = page.locator('#plan-new-notes');
    await notes.fill('H4i bozza sul server');
    await expect(page.getByTestId('draft-saved-note')).toContainText('Bozza salvata', { timeout: 15_000 });
    // una v1 distinta, mai proposta (il server ha la precedenza)
    const v1Key = `bakeryos:draft:v1:plan:${org}`;
    await page.evaluate(([k, v]) => localStorage.setItem(k, v), [v1Key,
      legacy('plan', { planDate: '2026-12-21', notes: 'H4i v1 distinta', rows: [{ recipeId: '', batchCount: '1', notes: '' }] })]);
    await page.reload();
    const banner = page.getByTestId('draft-resume');
    await expect(banner).toBeVisible();
    await expect(banner.getByTestId('draft-origin-legacy')).toHaveCount(0);

    // scarto non confermato (rete giù): il banner resta e lo dice, nessuna copia cancellata
    await page.route('**/api/work-drafts**', (route) => (route.request().method() === 'DELETE' ? route.abort() : route.continue()));
    await banner.getByRole('button', { name: 'Scarta' }).click();
    await page.getByRole('button', { name: 'Sì, scarta' }).click();
    await expect(banner.getByTestId('draft-discard-failed')).toBeVisible({ timeout: 15_000 });
    await expect(banner).toBeVisible();
    expect(await page.evaluate((k) => localStorage.getItem(k), v1Key)).not.toBeNull();
    await page.unroute('**/api/work-drafts**');

    // scarto confermato: il banner sparisce; la v1 distinta resta
    await banner.getByRole('button', { name: 'Scarta' }).click();
    await page.getByRole('button', { name: 'Sì, scarta' }).click();
    await expect(banner).toHaveCount(0, { timeout: 15_000 });
    expect(await page.evaluate((k) => localStorage.getItem(k), v1Key)).not.toBeNull();
    // ricarica: la bozza del server non c'è più, ora si propone la v1 (di origine non verificabile)
    await page.reload();
    await expect(page.getByTestId('draft-resume').getByTestId('draft-origin-legacy')).toBeVisible();
    await page.getByTestId('draft-resume').getByRole('button', { name: 'Scarta' }).click();
    await page.getByRole('button', { name: 'Sì, scarta' }).click();
    await expect(page.getByTestId('draft-resume')).toHaveCount(0);
    expect(await page.evaluate((k) => localStorage.getItem(k), v1Key)).toBeNull();
  });

  test('H4k · P3 r3: import — con una revisione salvata si sceglie prima; scarto non confermato: resta; poi la revisione nuova si salva', async ({ page }) => {
    await draftOwner(page);
    const paste = page.getByLabel('Testo ricette');
    const analyze = (t: string) => paste.fill(t).then(() => page.getByRole('button', { name: 'Continua' }).click());
    // una revisione sul server (saveInitial), poi ricarica: banner al passo 0
    await page.goto('/recipes/import');
    const old = page.getByTestId('draft-resume');
    if (await old.count()) {
      await old.getByRole('button', { name: 'Scarta' }).click();
      await page.getByRole('button', { name: 'Sì, scarta' }).click();
      await expect(old).toHaveCount(0, { timeout: 15_000 });
    }
    await analyze('Torta H4k vecchia\nfarina 500 g\nzucchero 200 g');
    await expect(page.getByTestId('draft-saved-note')).toContainText('Bozza salvata', { timeout: 15_000 });
    await page.reload();
    const banner = page.getByTestId('draft-resume');
    await expect(banner).toContainText('Torta H4k vecchia');

    // residuo 1 del redesign: con la revisione salvata in attesa di scelta non si incolla né si analizza
    // (una nuova analisi la sostituirebbe); prima la scelta. Prima del residuo si poteva analizzare subito e
    // la nuova analisi aspettava lo scarto: quel passaggio dall'interfaccia ora non c'è più.
    await expect(paste).toBeDisabled();
    expect(await editableInLockedArea(page)).toEqual([]);
    // lo scarto non arriva: la revisione resta, il banner lo dice, l'incolla resta bloccato
    await page.route('**/api/work-drafts**', (route) => (route.request().method() === 'DELETE' ? route.abort() : route.continue()));
    await banner.getByRole('button', { name: 'Scarta' }).click();
    await page.getByRole('button', { name: 'Sì, scarta' }).click();
    await expect(banner.getByTestId('draft-discard-failed')).toBeVisible({ timeout: 15_000 });
    await expect(banner).toContainText('Torta H4k vecchia');
    await expect(paste).toBeDisabled();
    expect(await editableInLockedArea(page)).toEqual([]);
    await page.unroute('**/api/work-drafts**');
    await banner.getByRole('button', { name: 'Scarta' }).click();
    await page.getByRole('button', { name: 'Sì, scarta' }).click();
    await expect(banner).toHaveCount(0, { timeout: 15_000 });
    await expect(paste).toBeEnabled();

    // scarto confermato: revisione nuova, salvata (non solo presa come riferimento)
    await analyze('Crostata H4k nuova\nfarina 300 g\nburro 150 g');
    await expect(page.getByTestId('draft-saved-note')).toContainText('Bozza salvata', { timeout: 15_000 });
    await page.reload();
    await expect(page.getByTestId('draft-resume')).toContainText('Crostata H4k nuova');
    await expect(page.getByTestId('draft-resume')).not.toContainText('Torta H4k vecchia');
    await page.getByTestId('draft-resume').getByRole('button', { name: 'Scarta' }).click();
    await page.getByRole('button', { name: 'Sì, scarta' }).click();
    await expect(page.getByTestId('draft-resume')).toHaveCount(0, { timeout: 15_000 });
  });

  /** Controlli ancora usabili dentro l'area bloccata dalla bozza in attesa: devono essere zero. Conta anche
   *  contenteditable e ruoli interattivi, che il fieldset disabilitato non blocca. */
  async function editableInLockedArea(page: Page) {
    const areas = page.locator('[data-testid="draft-locked-area"]');
    await expect(areas.first()).toBeAttached();
    return areas.evaluateAll((els) => els.flatMap((el) => [...el.querySelectorAll<HTMLElement>(
      'input, select, textarea, button, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="textbox"], [role="combobox"], [role="checkbox"]',
    )].filter((c) => !c.matches(':disabled') && !(c instanceof HTMLInputElement && c.type === 'hidden'))
      .map((c) => `${c.tagName.toLowerCase()}${c.id ? '#' + c.id : ''}${c.getAttribute('aria-label') ? '[' + c.getAttribute('aria-label') + ']' : ''}`)));
  }

  /** Compila un piano valido: data, prima ricetta disponibile, note. Salta se il seed non ha ricette. */
  async function fillPlan(page: Page, date: string, notes: string) {
    await page.getByLabel(/^Data produzione/).fill(date);
    const select = page.getByLabel('Ricetta riga 1', { exact: true });
    test.skip((await select.locator('option').count()) < 2, 'nessuna ricetta nel seed');
    await select.selectOption({ index: 1 });
    await page.locator('#plan-new-notes').fill(notes);
    // la data scritta deve restare (H4l una volta ha creato il piano con la data di oggi: perdita da escludere)
    await expect(page.getByLabel(/^Data produzione/)).toHaveValue(date);
  }
  const planIdOf = (url: string) => /\/production\/([0-9a-f-]{36})/.exec(url)?.[1] ?? '';
  // Una data del 2027 senza piani: production_plans è unico su (organizzazione, data), quindi una data a caso già usata
  // da un test precedente farebbe fallire «Crea piano». H4l e H4p sono stati rossi una volta ciascuno con una data a
  // caso: la collisione è un'ipotesi, non provata (H4l mostrava la data tornata a oggi; fillPlan ora la controlla).
  // Senza DB locale si torna alla data a caso.
  const randomDate = () => `2027-${String(1 + Math.floor(Math.random() * 12)).padStart(2, '0')}-${String(1 + Math.floor(Math.random() * 28)).padStart(2, '0')}`;
  const uniqueDate = () => {
    if (!homeFixturesAvailable) return randomDate();
    try {
      return db(`select to_char(d, 'YYYY-MM-DD') from generate_series('2027-01-01'::date, '2027-12-28'::date, '1 day') d
        where not exists (select 1 from production_plans p where p.plan_date = d) order by random() limit 1`) || randomDate();
    } catch { return randomDate(); }
  };

  test('H4l · Fase A: la bozza ripresa crea il suo piano; un piano da zero dopo ha la chiave propria e ne crea un ALTRO', async ({ page }) => {
    await draftOwner(page);
    await freshPlan(page);
    // 1. una bozza completa sul server (data, ricetta, note), poi ricarica: proposta e NON ripresa
    const dOld = uniqueDate();
    await fillPlan(page, dOld, 'H4l bozza indipendente');
    await expect(page.getByTestId('draft-saved-note')).toContainText('Bozza salvata', { timeout: 15_000 });
    await page.reload();
    await expect(page.getByTestId('draft-resume')).toContainText('Piano del');
    // residuo 1 del redesign: con la bozza in attesa non si crea un piano da zero (prima si poteva, e il
    // testo scritto intanto non era salvato); si sceglie prima
    await expect(page.getByRole('button', { name: 'Crea piano' })).toBeDisabled();

    // 2. la bozza ripresa crea il SUO piano, con il suo contenuto
    await page.getByTestId('draft-resume').getByRole('button', { name: 'Riparti dalla bozza' }).click();
    await expect(page.locator('#plan-new-notes')).toHaveValue('H4l bozza indipendente');
    await expect(page.getByLabel(/^Data produzione/), 'la bozza ripresa ha la sua data').toHaveValue(dOld);
    await page.getByRole('button', { name: 'Crea piano' }).click();
    await page.waitForURL(/\/production\/[0-9a-f-]+\?(creato|gia)=1/, { timeout: 30_000 });
    expect(page.url(), 'la bozza ripresa crea un piano nuovo').toContain('creato=1');
    const id1 = planIdOf(page.url());
    await page.getByTestId('plan-block-dettaglio').locator(':scope > summary').click();
    await expect(page.getByText('H4l bozza indipendente')).toBeVisible();

    // 3. a lavoro registrato non resta nessuna bozza; un piano da zero ha la chiave propria e crea un ALTRO piano
    await page.goto('/production/new');
    await expect(page.locator('form[data-draft-state]')).toHaveAttribute('data-draft-state', 'none');
    await expect(page.getByTestId('draft-resume')).toHaveCount(0);
    let dNew = uniqueDate();
    while (dNew === dOld) dNew = uniqueDate();
    await fillPlan(page, dNew, 'H4l piano da zero');
    await page.getByRole('button', { name: 'Crea piano' }).click();
    await page.waitForURL(/\/production\/[0-9a-f-]+\?(creato|gia)=1/, { timeout: 30_000 });
    expect(page.url(), 'il piano da zero è NUOVO, non un ritentativo della bozza ripresa').toContain('creato=1');
    const id2 = planIdOf(page.url());
    expect(id2).not.toBe(id1);
    await page.getByTestId('plan-block-dettaglio').locator(':scope > summary').click();
    await expect(page.getByText('H4l piano da zero')).toBeVisible();
    // il primo piano non è stato toccato dal secondo
    await page.goto(`/production/${id1}`);
    await page.getByTestId('plan-block-dettaglio').locator(':scope > summary').click();
    await expect(page.getByText('H4l bozza indipendente')).toBeVisible();
    await expect(page.getByText('H4l piano da zero')).toHaveCount(0);
    await page.goto('/production/new');
    await expect(page.getByTestId('draft-resume')).toHaveCount(0);
  });

  test('H4m · Fase A: successo con il PRIMO autosalvataggio ancora in volo → nessuna bozza residua', async ({ page }) => {
    await draftOwner(page);
    await freshPlan(page);
    let posts = 0;
    let firstDone!: () => void;
    const firstArrived = new Promise<void>((r) => { firstDone = r; });
    await page.route('**/api/work-drafts', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      posts++;
      if (posts === 1) {
        // risposta trattenuta: il POST arriva al server DOPO la creazione e lo scarto
        await new Promise((r) => setTimeout(r, 6_000));
        await route.continue().catch(() => undefined);
        firstDone();
        return;
      }
      return route.continue();
    });
    await fillPlan(page, uniqueDate(), 'H4m lavoro registrato');
    await expect.poll(() => posts, { timeout: 5_000 }).toBe(1);
    await page.getByRole('button', { name: 'Crea piano' }).click();
    await page.waitForURL(/\/production\/[0-9a-f-]+\?creato=1/, { timeout: 30_000 });
    await firstArrived;
    await page.waitForTimeout(500);
    await page.unroute('**/api/work-drafts');
    await page.goto('/production/new');
    await expect(page.getByTestId('draft-resume'), 'bozza di un lavoro già registrato').toHaveCount(0);
  });

  /** Note della bozza del piano di `user` sul server ('' se non c'è): lettura diretta del DB locale. */
  const serverPlanNotes = (user: string) =>
    db(`select coalesce((select payload->>'notes' from work_drafts where owner_id = '${user}' and kind = 'plan'), '')`);

  /** Bozza del piano salvata dal flusso reale (nota `text`), poi la pagina riaperta con la bozza proposta. */
  async function savedPlanDraft(page: Page, user: string, text: string) {
    await freshPlan(page);
    await page.locator('#plan-new-notes').fill(text);
    await expect(page.getByTestId('draft-saved-note')).toContainText('Bozza salvata', { timeout: 15_000 });
    await expect.poll(() => serverPlanNotes(user)).toBe(text);
    await page.reload();
    await expect(page.locator('form[data-draft-state]')).toHaveAttribute('data-draft-state', 'pending');
  }

  // Residuo 1 del redesign: con una bozza già salvata la pagina non si modifica finché non si sceglie. Prima si
  // poteva scrivere con la scelta in sospeso; il testo non si salvava (avrebbe sostituito la bozza) e si perdeva
  // ricaricando. H4n e H4o falliscono sulla build che lasciava il form modificabile (bd84038).
  test('H4n · bozza già salvata: la pagina non si modifica finché non scegli; ricaricando la bozza resta; «Scarta» sblocca e si salva', async ({ page }) => {
    test.skip(!homeFixturesAvailable, 'serve il DB locale per leggere la bozza sul server');
    const { user } = await draftOwner(page);
    await savedPlanDraft(page, user, 'H4n bozza salvata');
    const notes = page.locator('#plan-new-notes');
    const banner = page.getByTestId('draft-resume');
    let posts = 0;
    page.on('request', (r) => { if (r.url().includes('/api/work-drafts') && r.method() === 'POST') posts++; });
    // nessun campo dove scrivere qualcosa che andrebbe perso; la scelta è spiegata
    await expect(notes).toBeDisabled();
    await expect(page.locator('#plan-new-planDate')).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Crea piano' })).toBeDisabled();
    await expect(banner.getByTestId('draft-choice-first')).toBeVisible();
    expect(await editableInLockedArea(page)).toEqual([]);
    // oltre il debounce (800 ms): con la scelta in sospeso non parte nessun salvataggio che sostituisca la bozza
    await page.waitForTimeout(2_000);
    expect(posts).toBe(0);
    expect(serverPlanNotes(user)).toBe('H4n bozza salvata');
    // ricaricando prima di scegliere: stessa bozza, ancora proposta, pagina ancora bloccata
    await page.reload();
    await expect(page.locator('form[data-draft-state]')).toHaveAttribute('data-draft-state', 'pending');
    await expect(notes).toBeDisabled();
    expect(await editableInLockedArea(page)).toEqual([]);
    expect(serverPlanNotes(user)).toBe('H4n bozza salvata');
    // «Scarta», confermato dal server: la pagina si sblocca e quello che si scrive dopo si salva
    await banner.getByRole('button', { name: 'Scarta' }).click();
    await page.getByRole('button', { name: 'Sì, scarta' }).click();
    await expect(banner).toHaveCount(0, { timeout: 15_000 });
    await expect(notes).toBeEnabled();
    // controprova: sbloccata, la stessa ricerca trova i campi (la verifica sopra non è vuota per costruzione)
    expect(await editableInLockedArea(page)).toEqual(expect.arrayContaining(['textarea#plan-new-notes']));
    await notes.fill('H4n scritto dopo lo scarto');
    await expect.poll(() => serverPlanNotes(user), { timeout: 15_000 }).toBe('H4n scritto dopo lo scarto');
    await freshPlan(page);
  });

  // Residuo 1, POST in volo e ricarica. Prima (anche su 9318c89): scritto il testo, se si ricaricava durante gli 800 ms
  // di attesa o con il salvataggio fermo nel browser, la pagina si riapriva vuota e modificabile, senza avviso e senza
  // bozza sul server: testo perso in silenzio. Ora, finché quello che si è scritto non è confermato dal server, la
  // pagina chiede prima di uscire (beforeunload); restando, il testo c'è ancora e si salva.
  test('H4r · salvataggio fermo nel browser e ricarica: la pagina avvisa; restando il testo resta e si salva', async ({ page }) => {
    test.skip(!homeFixturesAvailable, 'serve il DB locale per leggere la bozza sul server');
    const { user } = await draftOwner(page);
    await savedPlanDraft(page, user, 'H4r bozza vecchia');
    const notes = page.locator('#plan-new-notes');
    const banner = page.getByTestId('draft-resume');
    await banner.getByRole('button', { name: 'Scarta' }).click();
    await page.getByRole('button', { name: 'Sì, scarta' }).click();
    await expect(banner).toHaveCount(0, { timeout: 15_000 });
    // il POST resta fermo nel browser (non arriva al server) finché il test non lo lascia andare
    let release!: () => void;
    const released = new Promise<void>((r) => { release = r; });
    let inFlight!: () => void;
    const sent = new Promise<void>((r) => { inFlight = r; });
    await page.route('**/api/work-drafts', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      inFlight();
      await released;
      await route.continue().catch(() => {});
    });
    await notes.click();
    await page.keyboard.type('H4r testo nuovo');
    await sent;
    expect(serverPlanNotes(user)).toBe('');
    // ricarica chiesta dalla pagina: il browser deve chiedere conferma; si sceglie di restare
    const dialogs: string[] = [];
    page.on('dialog', (d) => { dialogs.push(d.type()); void d.dismiss(); });
    await page.evaluate(() => { setTimeout(() => location.reload(), 0); });
    await expect.poll(() => dialogs, { timeout: 5_000 }).toContain('beforeunload');
    await expect(notes).toHaveValue('H4r testo nuovo');
    release();
    await expect.poll(() => serverPlanNotes(user), { timeout: 15_000 }).toBe('H4r testo nuovo');
    await expect(page.getByTestId('draft-saved-note')).toContainText('Bozza salvata', { timeout: 15_000 });
    // confermato dal server: si esce senza domanda e la pagina riaperta propone il testo, bloccata
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    const before = dialogs.length;
    // stesso modo di ricaricare di sopra: senza domanda la pagina si ricarica (con la domanda, respinta, resterebbe)
    await Promise.all([page.waitForEvent('load'), page.evaluate(() => { setTimeout(() => location.reload(), 0); })]);
    await expect(page.locator('form[data-draft-state]')).toHaveAttribute('data-draft-state', 'pending');
    await expect(notes).toBeDisabled();
    await banner.getByRole('button', { name: 'Riparti dalla bozza' }).click();
    await expect(notes).toHaveValue('H4r testo nuovo');
    expect(dialogs.length).toBe(before);
    // Pulizia. «Riparti dalla bozza» risalva il form (attesa, poi invio) e finché il server non conferma la pagina
    // chiede conferma all'uscita, come deve. Il gestore qui sopra respinge ogni finestra: se la navigazione di
    // pulizia partiva in quella finestra di tempo veniva annullata (net::ERR_ABORTED, H4r instabile del
    // 2026-12-10, visto nella traccia: goto → beforeunload → dismiss). Il testo è già sul server (asserito sopra):
    // qui si esce accettando.
    page.removeAllListeners('dialog');
    page.on('dialog', (d) => { void (d.type() === 'beforeunload' ? d.accept() : d.dismiss()); });
    await freshPlan(page);
  });

  // Caso B: il POST è arrivato al server ma la risposta tarda. Ricaricando (la pagina avvisa: non sa ancora se è
  // salvato; si esce lo stesso) la pagina riaperta propone il testo nuovo, bloccata: niente da perdere né da doppiare.
  test('H4s · salvataggio arrivato al server, risposta in ritardo, ricarica: la bozza nuova è proposta', async ({ page }) => {
    test.skip(!homeFixturesAvailable, 'serve il DB locale per leggere la bozza sul server');
    const { user } = await draftOwner(page);
    await savedPlanDraft(page, user, 'H4s bozza vecchia');
    const notes = page.locator('#plan-new-notes');
    const banner = page.getByTestId('draft-resume');
    await banner.getByRole('button', { name: 'Scarta' }).click();
    await page.getByRole('button', { name: 'Sì, scarta' }).click();
    await expect(banner).toHaveCount(0, { timeout: 15_000 });
    let wrote!: () => void;
    const written = new Promise<void>((r) => { wrote = r; });
    await page.route('**/api/work-drafts', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      const res = await route.fetch(); // arriva al server e viene scritto
      wrote();
      await new Promise((r) => setTimeout(r, 20_000)); // la risposta non torna alla pagina
      await route.fulfill({ response: res }).catch(() => {});
    });
    await notes.click();
    await page.keyboard.type('H4s testo nuovo');
    await written;
    expect(serverPlanNotes(user)).toBe('H4s testo nuovo');
    // la pagina non sa ancora se è salvato: avvisa; si esce lo stesso
    const dialogs: string[] = [];
    page.on('dialog', (d) => { dialogs.push(d.type()); void d.accept(); });
    await page.evaluate(() => { setTimeout(() => location.reload(), 0); });
    await expect.poll(() => dialogs, { timeout: 5_000 }).toContain('beforeunload');
    await expect(page.locator('form[data-draft-state]')).toHaveAttribute('data-draft-state', 'pending', { timeout: 15_000 });
    await expect(notes).toBeDisabled();
    await banner.getByRole('button', { name: 'Riparti dalla bozza' }).click();
    await expect(notes).toHaveValue('H4s testo nuovo');
    expect(serverPlanNotes(user)).toBe('H4s testo nuovo');
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await freshPlan(page);
  });

  test('H4o · bozza già salvata: scarto non confermato → la bozza resta e la pagina resta bloccata; «Riparti» riprende e si salva', async ({ page }) => {
    test.skip(!homeFixturesAvailable, 'serve il DB locale per leggere la bozza sul server');
    const { user } = await draftOwner(page);
    await savedPlanDraft(page, user, 'H4o bozza salvata');
    const notes = page.locator('#plan-new-notes');
    const banner = page.getByTestId('draft-resume');
    // lo scarto non arriva al server: la bozza resta, la pagina resta bloccata, si dice come riprovare
    await page.route('**/api/work-drafts?*', (route) => (route.request().method() === 'DELETE' ? route.fulfill({ status: 500, body: '{}' }) : route.continue()));
    await banner.getByRole('button', { name: 'Scarta' }).click();
    await page.getByRole('button', { name: 'Sì, scarta' }).click();
    await expect(banner.getByTestId('draft-discard-failed')).toBeVisible();
    await expect(notes).toBeDisabled();
    expect(serverPlanNotes(user)).toBe('H4o bozza salvata');
    await page.unroute('**/api/work-drafts?*');
    // «Riparti dalla bozza»: si sblocca con il contenuto salvato; la modifica dopo la ripresa si salva
    await banner.getByRole('button', { name: 'Riparti dalla bozza' }).click();
    await expect(banner).toHaveCount(0);
    await expect(notes).toBeEnabled();
    await expect(notes).toHaveValue('H4o bozza salvata');
    await notes.fill('H4o bozza ripresa e modificata');
    await expect.poll(() => serverPlanNotes(user), { timeout: 15_000 }).toBe('H4o bozza ripresa e modificata');
    await freshPlan(page);
  });

  test('H4p · lettura della bozza fallita: pagina bloccata, bozza intatta; «Continua senza bozza» non la sovrascrive, nemmeno registrando; riprovando torna', async ({ page }) => {
    test.skip(!homeFixturesAvailable, 'serve il DB locale per simulare il guasto della lettura');
    const { user } = await draftOwner(page);
    await savedPlanDraft(page, user, 'H4p bozza salvata');
    const notes = page.locator('#plan-new-notes');
    const gate = page.getByTestId('draft-unavailable');
    let posts = 0;
    page.on('request', (r) => { if (r.url().includes('/api/work-drafts') && r.method() === 'POST') posts++; });
    db('revoke execute on function public.get_my_work_draft(text, text) from authenticated');
    try {
      await page.reload();
      await expect(page.locator('form[data-draft-state]')).toHaveAttribute('data-draft-state', 'unavailable');
      await expect(gate).toBeVisible();
      await expect(notes).toBeDisabled();
      // scelta esplicita: si lavora senza bozza, e niente sostituisce quella che non si è letta
      await gate.getByRole('button', { name: 'Continua senza bozza' }).click();
      await expect(notes).toBeEnabled();
      // l'avviso che quello che si scrive non si salva è sotto il form prima e durante la scrittura
      const note = page.getByTestId('draft-saved-note');
      await expect(note).toHaveAttribute('data-state', 'error');
      await expect(note).toContainText('non viene salvato');
      // una sola modifica senza bozza: ricaricando, il browser chiede prima di perderla; si resta
      await notes.click();
      await page.keyboard.press('H');
      await expect(notes).toHaveValue('H');
      await page.waitForTimeout(500); // l'effetto che registra beforeunload gira dopo il render
      const dialogs: string[] = [];
      const onDialog = (d: import('@playwright/test').Dialog) => { dialogs.push(d.type()); void d.dismiss(); };
      page.on('dialog', onDialog);
      await page.evaluate(() => { setTimeout(() => location.reload(), 0); });
      await expect.poll(() => dialogs, { timeout: 5_000 }).toContain('beforeunload');
      page.off('dialog', onDialog);
      await expect(notes).toHaveValue('H');
      await fillPlan(page, uniqueDate(), 'H4p scritto senza bozza');
      await expect(note).toHaveAttribute('data-state', 'error');
      await expect(note).toContainText('non viene salvato');
      await page.waitForTimeout(2_000);
      expect(posts).toBe(0);
      expect(serverPlanNotes(user)).toBe('H4p bozza salvata');
      // registrare il lavoro fatto senza bozza non tocca la bozza che non si è letta
      await page.getByRole('button', { name: 'Crea piano' }).click();
      await page.waitForURL(/\/production\/[0-9a-f-]+\?creato=1/, { timeout: 30_000 });
      await page.waitForTimeout(1_000);
      expect(serverPlanNotes(user)).toBe('H4p bozza salvata');
    } finally {
      db('grant execute on function public.get_my_work_draft(text, text) to authenticated');
    }
    // «Riprova a leggere la bozza» ricarica la pagina: la bozza di prima è ancora lì
    await page.goto('/production/new');
    await expect(page.locator('form[data-draft-state]')).toHaveAttribute('data-draft-state', 'pending');
    await expect(page.getByTestId('draft-resume')).toContainText('Tua bozza salvata');
    await freshPlan(page);
  });

  test('H4q · bozza ripresa, invio arrivato due volte al server (stessa chiave): un solo piano', async ({ page }) => {
    test.skip(!homeFixturesAvailable, 'serve il DB locale per contare i piani');
    const { user } = await draftOwner(page);
    await freshPlan(page);
    const note = `H4q bozza ${Date.now()}`;
    await fillPlan(page, uniqueDate(), note);
    await expect(page.getByTestId('draft-saved-note')).toContainText('Bozza salvata', { timeout: 15_000 });
    await expect.poll(() => serverPlanNotes(user)).toBe(note);
    await page.reload();
    await page.getByTestId('draft-resume').getByRole('button', { name: 'Riparti dalla bozza' }).click();
    await expect(page.locator('#plan-new-notes')).toHaveValue(note);
    // la richiesta di «Crea piano» parte due volte verso il server (come un ritentativo di rete); al browser
    // torna la SECONDA risposta. Stessa chiave della bozza: il server deve riconoscere il doppione.
    let sent = 0;
    await page.route('**/production/new', async (route) => {
      const req = route.request();
      if (req.method() !== 'POST' || !req.headers()['next-action']) return route.continue();
      sent++;
      await route.fetch();
      const second = await route.fetch();
      await route.fulfill({ response: second });
    });
    await page.getByRole('button', { name: 'Crea piano' }).click();
    await page.waitForURL(/\/production\/[0-9a-f-]+\?(creato|gia)=1/, { timeout: 30_000 });
    await page.unroute('**/production/new');
    expect(sent).toBe(1);
    const id = planIdOf(page.url());
    expect(db(`select count(*) from production_plans where notes = '${note}'`), 'nessun doppio effetto').toBe('1');
    expect(db(`select id from production_plans where notes = '${note}'`)).toBe(id);
    await page.goto('/production/new');
    await expect(page.getByTestId('draft-resume'), 'lavoro registrato: nessuna bozza residua').toHaveCount(0);
  });

  test('H4j · P3 r2: dopo l\'invio del carrello si chiude solo la copia usata (v2), non una v1 distinta', async ({ page }) => {
    const { org, user } = await draftOwner(page);
    await page.goto('/marketplace/orders');
    const link = page.locator('a[href*="/marketplace/orders/"]:not([href$="/new"])').first();
    test.skip((await link.count()) === 0, 'nessun ordine marketplace nel seed');
    const href = (await link.getAttribute('href'))!.split('?')[0];
    const scope = 'h4j-conn';
    const v2 = `bakeryos:draft:v2:cart:${org}:${user}:${scope}`;
    const v1 = `bakeryos:draft:v1:cart:${org}:${scope}`;
    await page.evaluate(([a, b, d]) => { localStorage.setItem(a, d); localStorage.setItem(b, d); }, [v2, v1, legacy('cart', { lines: [] })]);
    await page.goto(`${href}?inviato=${scope}`);
    await expect(page.getByText('Ordine inviato: la bozza del carrello su questo dispositivo è stata chiusa.')).toBeVisible();
    expect(await page.evaluate((k) => localStorage.getItem(k), v2)).toBeNull();
    expect(await page.evaluate((k) => localStorage.getItem(k), v1)).not.toBeNull();
    await page.evaluate((k) => localStorage.removeItem(k), v1);
  });
});

// ── 3. Viewport 360 / 768 / 1440 ───────────────────────────────────────────────
test.describe('H · viewport', () => {
  test.use({ storageState: BAKERY_STATE });
  const PAGES = ['/dashboard', '/banco', '/banco/chiusura', '/inventory', '/inventory?sezione=banco', '/receipts'];
  for (const width of [360, 768, 1440]) {
    test(`H9 · ${width}px senza scroll orizzontale`, async ({ page }) => {
      await page.setViewportSize({ width, height: width < 768 ? 800 : 1000 });
      for (const ctx of ['titolare', 'laboratorio', 'banco'] as const) {
        await page.goto('/dashboard/dettaglio');
        if ((await page.getByTestId('context-switcher').getAttribute('data-context')) !== ctx) await switchContext(page, ctx);
        expect.soft(await hasHorizontalOverflow(page), `overflow su Oggi (${ctx}) a ${width}px`).toBe(false);
        await snap(page, `H9-${width}-oggi-${ctx}`);
      }
      for (const p of PAGES) {
        await page.goto(p);
        expect.soft(await hasHorizontalOverflow(page), `overflow su ${p} a ${width}px`).toBe(false);
      }
      await page.goto('/dashboard/dettaglio');
      await switchContext(page, 'titolare');
    });
  }
});

test.describe('F0b · layout', () => {
  test.use({ storageState: BAKERY_STATE });
  test('tre blocchi, testo leggibile e reflow a 375/768/1024/1440', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/inventory/cerca?q=Burro');
    const ingredient = page.getByTestId('stock-search-results').getByRole('link', { name: /Burro/ }).first();
    if (await ingredient.isVisible()) await ingredient.click();
    await expect(page.getByTestId('stock-answer')).toContainText('Burro');
    const sheet = new URL(page.url()).pathname;
    for (const width of [375, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      for (const url of ['/dashboard', '/banco', '/banco/chiusura', sheet]) {
        await page.goto(url);
        const content = page.locator('.f0b-page');
        await expect(content.getByRole('heading', { level: 1 })).toBeVisible();
        expect.soft(await hasHorizontalOverflow(page), `${url} a ${width}px`).toBe(false);
        expect.soft(await content.evaluate((el) => el.scrollWidth <= el.clientWidth), `reflow interno ${url} a ${width}px`).toBe(true);
        expect(await content.locator(':scope > section, :scope > details').count()).toBeLessThanOrEqual(3);
        // La home del mattino ha un link per ogni riga dei costi: lì il limite è sulle attività (poche, le più urgenti).
        if (url === '/dashboard') expect(await page.getByTestId('home-task').count()).toBeLessThanOrEqual(3);
        else expect(await content.locator(':is(a[href], button:not([disabled]), summary):visible').count()).toBeLessThanOrEqual(6);
      }
      await page.goto('/dashboard');
      await expect(page.getByTestId('today-performance').getByText('Venduti', { exact: true })).toBeVisible();
      await expect(page.getByTestId('today-performance').getByText('Scarti registrati', { exact: true })).toBeVisible();
      await expect(page.getByTestId('today-performance').getByText('Rimanenza teorica', { exact: true })).toBeVisible();
      await expect(page.getByTestId('today-performance').locator('.tnum').first()).toHaveCSS('font-variant-numeric', 'tabular-nums');
      await page.evaluate(() => document.fonts.ready);
      await expect(page.locator('body')).toHaveCSS('font-size', '17px');
      await expect(page.locator('body')).toHaveCSS('font-family', /atkinson/i);
      expect(await page.evaluate(() => [...document.fonts].some((font) =>
        /^atkinson$/i.test(font.family.replace(/["']/g, '')) && font.status === 'loaded',
      ))).toBe(true);
      const more = page.getByTestId('today-more').locator('summary');
      await page.keyboard.press('Tab');
      await more.focus();
      await expect(more).toHaveCSS('outline-style', 'solid');
      await more.press('Enter');
      await expect(page.getByTestId('today-more')).toHaveJSProperty('open', true);
      expect(Number.parseFloat(await more.locator('svg').evaluate((el) => getComputedStyle(el).transitionDuration))).toBeLessThan(0.001);
    }
  });
});

// ── 4. Fornitore occasionale dal link (UX-25) ──────────────────────────────────
test.describe('H · portale', () => {
  test.use({ storageState: BAKERY_STATE });
  let portalUrl = '';

  test('H10 · il titolare genera il link del fornitore occasionale', async ({ page }) => {
    await gotoTimed(page, '/suppliers', 'fornitori');
    // Desktop: tabella con «Scheda →» nella riga del fornitore (seed: sempre presente).
    const row = page.locator('tr', { hasText: 'Molino Esterno E2E' });
    await expect(row).toBeVisible();
    await row.getByRole('link', { name: /Scheda/ }).click();
    await page.waitForURL(/\/suppliers\/[0-9a-f-]+$/);
    await page.getByRole('button', { name: /Genera link portale/ }).click();
    const open = page.getByRole('link', { name: /Apri/ }).filter({ hasText: '↗' });
    await expect(open).toBeVisible({ timeout: 30_000 });
    portalUrl = (await open.getAttribute('href')) ?? '';
    expect(portalUrl).toMatch(/\/portal\/[^/]+$/);
  });

  test('H11 · dal telefono: azioni prima delle righe, residuo leggibile, Scatta foto / Scegli file', async ({ browser }) => {
    test.skip(!portalUrl, 'link non generato');
    const ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, locale: 'it-IT' });
    const page = await ctx.newPage();
    const path = new URL(portalUrl).pathname;
    await page.goto(`${path}/orders`);
    await page.getByRole('link', { name: /Registrata in parte/ }).first().click();
    await expect(page.getByTestId('portal-residual-summary')).toContainText('Restano da consegnare 1 riga su 1');
    await expect(page.getByTestId('portal-line-residual').first()).toContainText(/Ordinati 25 · registrati 20 · restano 5 kg/);
    // azioni prima delle righe (ordine nel DOM)
    const actionsY = (await page.getByTestId('portal-take-photo').boundingBox())!.y;
    const linesY = (await page.getByRole('heading', { name: /Righe dell.ordine/ }).boundingBox())!.y;
    expect(actionsY).toBeLessThan(linesY);
    await expect(page.getByTestId('portal-choose-file')).toBeVisible();
    // file validato dal contenuto: una PNG minima
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    await page.getByTestId('portal-file-input').setInputFiles({ name: 'ddt.png', mimeType: 'image/png', buffer: png });
    await expect(page.getByTestId('portal-file-name')).toContainText('ddt.png');
    await page.getByLabel('Numero del documento').fill('E2E-PORT-1');
    await page.getByRole('button', { name: 'Invia documento' }).click();
    await expect(page.getByText('Documento inviato alla pasticceria.')).toBeVisible({ timeout: 45_000 });
    expect.soft(await hasHorizontalOverflow(page)).toBe(false);
    await snap(page, 'H11-portale-telefono');
    await ctx.close();
  });

  test('H12 · link scaduto ≠ link non valido: contatto e azione solo con firma valida', async ({ browser }) => {
    test.skip(!portalUrl, 'link non generato');
    const secret = process.env.E2E_PORTAL_SIGNING_SECRET?.trim();
    test.skip(!secret, 'segreto di firma locale non passato (E2E_PORTAL_SIGNING_SECRET)');
    const token = new URL(portalUrl).pathname.split('/').pop()!;
    const [h, b] = token.split('.');
    const payload = JSON.parse(Buffer.from(b, 'base64url').toString('utf8'));
    payload.exp = Math.floor(Date.now() / 1000) - 60;
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = createHmac('sha256', secret!).update(`${h}.${body}`).digest('base64url');
    const ctx = await browser.newContext({ viewport: { width: 360, height: 780 } });
    const page = await ctx.newPage();

    await page.goto(`/portal/${h}.${body}.${sig}/orders`);
    await expect(page.getByTestId('portal-access-problem')).toHaveAttribute('data-problem', 'expired');
    await expect(page.getByRole('heading', { name: 'Il link è scaduto' })).toBeVisible();
    await expect(page.getByTestId('portal-bakery-contact')).toContainText('ordini.e2e@example.test');
    await expect(page.getByRole('link', { name: 'Chiedi un nuovo link' })).toHaveAttribute('href', /^mailto:ordini\.e2e@example\.test\?subject=/);
    await snap(page, 'H12-portale-scaduto');

    // stesso payload, firma sbagliata ⇒ «non valido», nessun dato della pasticceria
    await page.goto(`/portal/${h}.${body}.${sig.slice(0, -2)}xx/orders`);
    await expect(page.getByTestId('portal-access-problem')).toHaveAttribute('data-problem', 'invalid');
    await expect(page.getByTestId('portal-bakery-contact')).toHaveCount(0);
    await ctx.close();
  });
});

// ── P8 round 2: fonti giù VERE sullo stack locale (G11 in piccolo) ─────────────
// Solo con scripts/e2e/local.sh (E2E_LOCAL_DB_CONTAINER): si revoca per pochi secondi la
// lettura di una fonte al ruolo `authenticated` del DB usa-e-getta e la si ripristina.
// Mai contro staging o produzione: senza la variabile il test si salta.
test.describe('H · fonti giù (stack locale)', () => {
  test.use({ storageState: BAKERY_STATE });
  const container = process.env.E2E_LOCAL_DB_CONTAINER;
  const psql = (sql: string) =>
    execFileSync('docker', ['exec', container!, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt', '-c', sql]);

  async function withFault(revoke: string, grant: string, body: () => Promise<void>) {
    psql(revoke);
    try {
      await body();
    } finally {
      psql(grant);
    }
  }

  test('H2c · banco di oggi illeggibile: nessun «Nessuna rimanenza», indicatori in errore sulle sezioni giuste', async ({ page }) => {
    test.skip(!container, 'solo con lo stack locale (scripts/e2e/local.sh)');
    await withFault(
      'revoke select on public.finished_goods_movements from authenticated',
      'grant select on public.finished_goods_movements to authenticated',
      async () => {
        await page.goto('/banco');
        await expect(page.getByText('Nessuna rimanenza registrata a banco.')).toHaveCount(0);
        await expect(page.getByText('Nessun prodotto registrato a banco oggi.')).toHaveCount(0);
        for (const sec of ['chiusura', 'vendita-rapida']) {
          await expect(page.locator(`[data-testid="source-stamp"][data-section="${sec}"]`)).toHaveAttribute('data-state', 'unavailable');
        }
        await expect(page.locator('[data-testid="source-stamp"][data-section="ritiri"]')).toHaveAttribute('data-state', 'ok');
        await page.goto('/banco/chiusura');
        await expect(page.getByTestId('counter-close')).toHaveCount(0);
        await expect(page.locator('[data-testid="source-stamp"][data-section="chiusura"]')).toHaveAttribute('data-state', 'unavailable');
        await page.goto('/dashboard');
        await expect(page.getByText('Tutto sotto controllo')).toHaveCount(0);
        await expect(page.getByTestId('today-performance').getByText('Rimanenza teorica', { exact: true })).toHaveCount(0);
        await expect(page.locator('[data-testid="source-stamp"][data-section="banco-riepilogo"]')).toHaveAttribute('data-state', 'unavailable');
        await expect(page.locator('[data-testid="source-stamp"][data-section="prossima-cosa"]')).toContainText('registro del banco');
      },
    );
  });

  test('H2e · Magazzino: un errore di lettura resta circoscritto alla sua fonte', async ({ page }) => {
    test.skip(!container, 'solo con lo stack locale (scripts/e2e/local.sh)');
    const stamp = (section: string) => page.locator(`[data-testid="source-stamp"][data-section="${section}"]`);
    const list = page.getByTestId('inventory-block-scorte');
    const summary = page.getByTestId('inventory-block-quanto-ho');

    await withFault(
      'revoke select on public.v_inventory_stock_full from authenticated',
      'grant select on public.v_inventory_stock_full to authenticated',
      async () => {
        await page.goto('/inventory');
        await expect(page.getByTestId('inventory-unavailable')).toBeVisible();
        await expect(list).toContainText('Riepilogo non disponibile');
        await expect(summary.getByRole('search')).toBeVisible();
        await expect(list).toContainText('Non posso dire quante scorte ci sono');
        await expect(list.getByText('Nessuna scorta da fare o da verificare')).toHaveCount(0);
        await expect(list.getByTestId('inventory-row')).toHaveCount(0);
        await expect(stamp('scorte')).toHaveAttribute('data-state', 'unavailable');
        await expect(stamp('scorte').getByRole('link', { name: 'Riprova' })).toBeVisible();
      },
    );

    await withFault(
      'revoke select on public.order_line_items from authenticated',
      'grant select on public.order_line_items to authenticated',
      async () => {
        await page.goto('/inventory?vista=tutti');
        await expect(list).toContainText(/\d+ ingredient[ei]/);
        await expect(stamp('scorte')).toHaveAttribute('data-state', 'partial');
        await expect(list.getByText('Atteso non disponibile').first()).toBeVisible();
      },
    );

    await withFault(
      'revoke select on public.inventory_movements from authenticated',
      'grant select on public.inventory_movements to authenticated',
      async () => {
        await page.goto('/inventory');
        await expect(stamp('scorte')).toHaveAttribute('data-state', 'ok');
        await expect(stamp('contati-oggi')).toHaveAttribute('data-state', 'unavailable');
        await expect(list.getByTestId('today-counts').locator('summary')).toHaveText('Rettifiche di oggi · non disponibile');
      },
    );
  });

  test('H2f · Magazzino: sotto una soglia positiva propone il riordino', async ({ page }) => {
    test.skip(!container, 'solo con lo stack locale (scripts/e2e/local.sh)');
    const burro = page.getByTestId('inventory-row').filter({ hasText: 'Burro 82% m.g.' });
    const action = burro.getByTestId('inventory-row-action');
    await page.goto('/inventory?vista=tutti');
    await expect(burro).toHaveAttribute('data-state', 'recorded');
    const id = (await action.getAttribute('href'))?.split('/').at(-1);
    if (!id || !/^[0-9a-f-]{36}$/.test(id)) throw new Error('Ingrediente del seed non trovato');
    const where = `where ingredient_product_id = '${id}'`;
    const [current, originalThreshold] = psql(`select current_quantity, min_threshold from public.inventory_levels ${where}`)
      .toString().trim().split('|').map(Number);
    expect(current).toBeGreaterThan(0);
    expect(Number.isFinite(originalThreshold)).toBe(true);

    psql(`update public.inventory_levels set min_threshold = current_quantity + 1 ${where}`);
    try {
      await page.goto('/inventory');
      await expect(burro).toBeVisible();
      await expect(burro).toHaveAttribute('data-state', 'to_do');
      await expect(burro.getByTestId('inventory-row-state')).toHaveText('Da fare');
      await expect(action).toHaveText('Ordina');
      await expect(action).toHaveAttribute('href', `/orders/new?ingredient=${id}&qty=${Math.round((current + 2) * 1000) / 1000}`);
      const rows = page.getByTestId('inventory-row').filter({ visible: true });
      await expect(rows.first()).toHaveAttribute('data-state', 'to_verify');
      await expect(rows.last()).toHaveAttribute('data-state', 'to_do');
      await expect(page.getByRole('button', { name: 'Prepara le bozze per fornitore' })).toBeVisible();
    } finally {
      psql(`update public.inventory_levels set min_threshold = ${originalThreshold} ${where}`);
    }
  });

  test('H2d · riepilogo del giorno illeggibile: mai «Crea il piano» né «Pianifica», prossima cosa e sezioni dipendenti dichiarate', async ({ page }) => {
    test.skip(!container, 'solo con lo stack locale (scripts/e2e/local.sh)');
    // L'ora (mattino/servizio/sera) è quella del server e qui non si fissa senza un aggancio di
    // test nel codice dell'app: il ramo mattutino è fissato negli unit (today-plan.test.ts, matrice
    // contesto × momento). Qui solo proprietà che valgono a ogni ora.
    // Sezioni che leggono piani o riepilogo: se visibili, il loro indicatore NON è «ok».
    const dependent = ['prossima-cosa', 'agenda', 'situazione', 'kpi', 'attenzione', 'suggerite', 'da-fare', 'completato', 'chiudi-giornata'];
    await withFault(
      'revoke select on public.production_plans from authenticated',
      'grant select on public.production_plans to authenticated',
      async () => {
        for (const ctx of ['laboratorio', 'titolare', 'banco'] as const) {
          await page.goto('/dashboard/dettaglio');
          await switchContext(page, ctx);
          await expect(page.locator('[data-testid="next-thing"][data-kind="create_plan"]')).toHaveCount(0);
          await expect(page.getByText('Crea il piano di oggi')).toHaveCount(0);
          await expect(page.getByText('Nessun piano di produzione per oggi')).toHaveCount(0);
          await expect(page.getByText('Pianifica la produzione')).toHaveCount(0);
          // «Prossima cosa» c'è sempre con una sua fonte giù (proposta o «non so dirti»), mai muta
          const next = page.getByTestId('next-thing');
          await expect(next, `prossima cosa in ${ctx}`).toBeVisible();
          await expect(next.locator('[data-testid="source-stamp"][data-section="prossima-cosa"]')).not.toHaveAttribute('data-state', 'ok');
          for (const sec of dependent) {
            const st = page.locator(`[data-testid="source-stamp"][data-section="${sec}"]`).filter({ visible: true });
            const k = await st.count();
            for (let i = 0; i < k; i++) {
              await expect(st.nth(i), `sezione «${sec}» in ${ctx} con la fonte giù`).not.toHaveAttribute('data-state', 'ok');
            }
          }
          if (ctx === 'titolare') {
            await expect(page.getByText('Niente in agenda per oggi')).toHaveCount(0);
            await expect(page.locator('[data-testid="source-stamp"][data-section="agenda"]')).not.toHaveAttribute('data-state', 'ok');
          }
        }
      },
    );
  });

  test('F0b · fonte ordini giù: la prossima cosa dichiara la lettura incompleta senza un falso tutto sotto controllo', async ({ page }) => {
    test.skip(!container, 'solo con lo stack locale (scripts/e2e/local.sh)');
    await withFault(
      'revoke select on public.v_open_orders from authenticated',
      'grant select on public.v_open_orders to authenticated',
      async () => {
        await page.goto('/dashboard');
        const focus = page.getByTestId('today-focus');
        const stamp = focus.getByTestId('source-stamp');
        await expect(stamp).toHaveAttribute('data-state', 'partial');
        await expect(stamp).toContainText(/Fonte non disponibile: ordini fornitore.*tentativo delle \d{2}:\d{2}/);
        await expect(focus.getByText('Tutto sotto controllo')).toHaveCount(0);
        await expect(focus.getByRole('link', { name: /Registra il carico|Apri l’ordine|Vedi gli ordini|Vedi le consegne/ })).toHaveCount(0);
        await expect(page.getByTestId('today-performance').getByTestId('source-stamp')).toHaveAttribute('data-state', 'ok');
      },
    );
  });

});
