// =============================================================================
// 9991 · Un solo agente operativo: «Chiedi all'agente» nel sito è lo stesso agente di Telegram.
//
// Gira per ultimo, sul secondo titolare del seed, in una pasticceria NUOVA (i registri sono append-only). A fine
// spec il titolare torna alla sua. Solo stack locale, dati sintetici. La lettura di foto e vocali è simulata dal
// finto OpenCode locale (:4792) a cui l'app dello stack è già puntata; tutto il resto è vero: sessione, azioni
// del server, motore, registro, RLS, storage.
//
//   A1  scheda «Domani»: niente modulo «Cosa riesco a produrre?»; la chat non si carica finché non si apre
//   A2  simulazione libera con il giorno di domani come contesto, richiesta successiva, salvataggio del piano
//   A3  la conversazione sopravvive a chiusura del pannello e ricaricamento
//   A4  annullamento, conferma e doppio tocco: una sola scrittura
//   A5  DDT in PDF: letto dopo, archiviato solo con la sua conferma
//   A6  rete assente e risposta persa: il messaggio resta, «Riprova» non lo duplica
//   A7  la stessa proposta confermata insieme dal pannello e da «Da confermare»: un solo effetto
//   A8  vocale prodotto dal MediaRecorder di Chromium (WebM/Opus) → al motore in Ogg/Opus (il tocco sul microfono no:
//       il browser senza interfaccia non ottiene il microfono su questa macchina)
//   A9  desktop: pannello laterale, tastiera; chi consulta legge e non scrive; nessuno vede la chat di un altro
//   A10 Banco e piano: la domanda della pagina resta, sotto c'è lo stesso campo libero
//   A15 due persone nello stesso browser (due schede): cambiato l'accesso, il pannello rimasto aperto non manda e
//       non mostra nulla della persona di prima; una risposta arrivata dopo il cambio sparisce al ritorno sulla scheda
//   A16 vocale dal pulsante, con un flusso audio SINTETICO al posto del microfono: permesso negato, «Annulla»,
//       chiusura del pannello, microfono scollegato, errore del registratore, permesso arrivato a pannello chiuso,
//       «Ferma e invia», rete assente e ripresa. Il microfono vero e il
//       permesso del telefono NON sono provati qui (docs/agent-web-operations.md §4).
// =============================================================================
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { chromium, expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { S3_PROFILES } from '../helpers/accounts';
import { hasHorizontalOverflow } from '../helpers/audit';
import { login } from '../helpers/flows';
import { db, homeFixturesAvailable } from '../helpers/home-fixtures';

test.describe.configure({ mode: 'serial' });

const shot = (page: Page, name: string) => page.screenshot({ path: path.join(__dirname, '..', 'artifacts', 'screenshots', `${name}.png`) });

const who = S3_PROFILES.titolare2;
const viewer = S3_PROFILES.magazzino;
const HOME_ORG = 'Pasticceria Due E2E';
const orgId = randomUUID();
const supplierId = randomUUID();
const farina = randomUUID();
const burro = randomUUID();
const brioche = randomUUID();
let ownerId = '';
let homeOrgId = '';
let mimoNext = { text: 'quanta farina agente ho', issues: [] as unknown[], status: 'leggibile' };
let mimoCalls = 0;
let opencode: http.Server | null = null;

const TOMORROW = `((now() at time zone 'Europe/Rome')::date + 1)`;
const stock = (ingredient: string) => Number(db(`select coalesce(sum(quantity_delta), 0) from public.inventory_movements where organization_id = '${orgId}' and ingredient_product_id = '${ingredient}'`));
const wasteMoves = () => Number(db(`select count(*) from public.inventory_movements where organization_id = '${orgId}' and movement_type = 'waste'`));
const plansTomorrow = () => db(`select coalesce(string_agg(i.batch_count::text, '+' order by i.sort_order), '') from public.production_plans p join public.production_plan_items i on i.production_plan_id = p.id
  where p.organization_id = '${orgId}' and p.plan_date = ${TOMORROW} and p.status <> 'cancelled'`);
const webLinks = (user: string) => Number(db(`select count(*) from public.whatsapp_links where user_id = '${user}' and organization_id = '${orgId}' and channel = 'web' and status = 'active'`));
const events = () => Number(db(`select count(*) from public.whatsapp_events where organization_id = '${orgId}'`));
const openProposals = () => Number(db(`select count(*) from public.whatsapp_proposals where organization_id = '${orgId}' and status = 'open' and kind = 'write'`));
const documents = () => Number(db(`select count(*) from public.commercial_documents where organization_id = '${orgId}'`));

async function ownerPage(browser: Browser, viewport = { width: 390, height: 844 }): Promise<Page> {
  const ctx = await browser.newContext({ viewport, locale: 'it-IT', timezoneId: 'Europe/Rome', hasTouch: viewport.width < 500, isMobile: viewport.width < 500 });
  const page = await ctx.newPage();
  await login(page, who!.email, who!.password);
  return page;
}

/** Apre «Chiedi all'agente» dalla scheda «Domani» e aspetta la conversazione. */
async function openAgent(page: Page): Promise<Locator> {
  if (!/\/dashboard/u.test(page.url())) await page.goto('/dashboard');
  const card = page.getByTestId('home-tomorrow');
  await card.scrollIntoViewIfNeeded();
  await card.getByTestId('agent-entry').click();
  const panel = page.getByTestId('agent-panel');
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('agent-chat')).toBeVisible();
  await expect(panel.getByText('Apro la conversazione…')).toHaveCount(0);
  return panel;
}
const agentMessages = (panel: Locator) => panel.getByTestId('agent-msg-agent');
/** Scrive e manda; aspetta una risposta nuova dell'agente e la restituisce. */
async function say(panel: Locator, text: string): Promise<Locator> {
  const before = await agentMessages(panel).count();
  await panel.getByTestId('agent-input').fill(text);
  await panel.getByTestId('agent-send').click();
  await expect.poll(() => agentMessages(panel).count(), { timeout: 30_000 }).toBeGreaterThan(before);
  await expect(panel.getByTestId('agent-msg-unsent')).toHaveCount(0);
  return agentMessages(panel).last();
}
async function tapButton(panel: Locator, name: string | RegExp): Promise<Locator> {
  const before = await agentMessages(panel).count();
  await panel.getByTestId('agent-button').filter({ hasText: name }).last().click();
  await expect.poll(() => agentMessages(panel).count(), { timeout: 30_000 }).toBeGreaterThan(before);
  return agentMessages(panel).last();
}

test.beforeAll(async () => {
  test.skip(!who, 'secondo titolare non nel seed (E2E_OWNER2_*)');
  test.skip(!homeFixturesAvailable, 'preparazione sintetica solo sullo stack E2E locale');
  ownerId = db(`select id from auth.users where lower(email) = lower('${who!.email}')`);
  homeOrgId = db(`select id from public.organizations where name = '${HOME_ORG}'`);
  expect(ownerId).toMatch(/^[0-9a-f-]{36}$/);
  expect(homeOrgId).toMatch(/^[0-9a-f-]{36}$/);
  db(`insert into public.organizations (id, name, slug, city, account_type) values ('${orgId}', 'Pasticceria Agente E2E', 'e2e-agente-${orgId.slice(0, 8)}', 'Torino', 'customer');
      update public.org_members set organization_id = '${orgId}', role = 'owner' where user_id = '${ownerId}';
      insert into public.suppliers (id, organization_id, name, email) values ('${supplierId}', '${orgId}', 'Molino Agente E2E', 'molino.agente@example.test');
      insert into public.ingredient_products (id, organization_id, supplier_id, name, unit, unit_price) values
        ('${farina}', '${orgId}', '${supplierId}', 'Farina Agente', 'kg', 0.9), ('${burro}', '${orgId}', '${supplierId}', 'Burro Agente', 'kg', 8.5);
      insert into public.inventory_movements (organization_id, ingredient_product_id, movement_type, quantity_delta, unit, notes, performed_by) values
        ('${orgId}', '${farina}', 'initial_stock', 50, 'kg', 'fixture agente', '${ownerId}'), ('${orgId}', '${burro}', 'initial_stock', 12, 'kg', 'fixture agente', '${ownerId}');
      insert into public.recipes (id, organization_id, name, category, base_portions, yield_quantity, yield_unit) values ('${brioche}', '${orgId}', 'Sfogliatella Agente', 'Fixture agente', 20, 20, 'pz');
      insert into public.recipe_ingredients (recipe_id, ingredient_product_id, quantity, unit, sort_order) values ('${brioche}', '${farina}', 1, 'kg', 0), ('${brioche}', '${burro}', 0.5, 'kg', 1);`);
});

test.afterAll(async () => {
  if (ownerId && homeOrgId) db(`update public.org_members set organization_id = '${homeOrgId}', role = 'owner' where user_id = '${ownerId}'`);
  if (opencode) await new Promise<void>((resolve) => opencode!.close(() => resolve()));
});

test('A1 · scheda «Domani»: il modulo non c\'è più, resta «Chiedi all\'agente»; la chat non si carica con la pagina', async ({ browser }) => {
  const page = await ownerPage(browser);
  const actions: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && r.headers()['next-action']) actions.push(r.url()); });
  await page.goto('/dashboard');
  const card = page.getByTestId('home-tomorrow');
  await expect(card).toBeVisible();
  await expect(card.getByRole('heading', { name: /^Domani/u })).toBeVisible();
  // Tolti: etichetta, campo, pulsante «Verifica», modulo verso /production/simula.
  await expect(card.getByTestId('home-question')).toHaveCount(0);
  await expect(card.getByText('Cosa riesco a produrre?')).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Verifica', exact: true })).toHaveCount(0);
  await expect(card.locator('form')).toHaveCount(0);
  await expect(card.locator('input, textarea')).toHaveCount(0);
  // Restano: il giorno, lo stato del piano, l'unica voce conversazionale.
  await expect(card).toContainText('Per domani non c\'è ancora un piano.');
  await expect(card.getByTestId('agent-entry')).toHaveText(/Chiedi all'agente/u);
  expect(await hasHorizontalOverflow(page)).toBe(false);
  await shot(page, 'A1-domani-senza-modulo');
  // Nulla dell'agente prima dell'apertura: nessuna azione del server, nessuna conversazione creata.
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('agent-chat')).toHaveCount(0);
  expect(actions).toEqual([]);
  expect(webLinks(ownerId)).toBe(0);
  expect(events()).toBe(0);
  const panel = await openAgent(page);
  expect(webLinks(ownerId)).toBe(1);
  expect(actions.length).toBeGreaterThan(0);
  // Giorno di riferimento in vista; campo libero e scorciatoia pronti; nessuna scrittura dall'apertura.
  await expect(panel.getByTestId('agent-subject')).toContainText(/^Domani, .+ · Ritiri e piano di domani$/u);
  await expect(panel.getByTestId('agent-input')).toBeVisible();
  await expect(panel.getByTestId('agent-shortcut').first()).toHaveText('Verifica i ritiri di domani');
  await expect(panel.getByTestId('agent-empty')).toBeVisible();
  expect(events()).toBe(0);
  expect(openProposals()).toBe(0);
  await shot(page, 'A1-pannello-aperto-telefono');
  await page.context().close();
});

test('A2 · «riesco a fare 60 sfogliatelle agente?» dalla scheda: simulazione di domani, richiesta successiva, piano salvato', async ({ browser }) => {
  const page = await ownerPage(browser);
  const panel = await openAgent(page);
  // Nessun giorno nella frase: vale quello della pagina, e la risposta lo dice.
  const first = await say(panel, 'riesco a fare 60 sfogliatelle agente?');
  await expect(first).toContainText(/60 sfogliatell/iu);
  await expect(first.getByTestId('agent-button').first()).toHaveText('Salva piano');
  expect(plansTomorrow()).toBe('');
  await shot(page, 'A2-simulazione-domani');
  // Richiesta successiva sulla stessa simulazione.
  await tapButton(panel, 'Modifica quantità');
  const revised = await say(panel, 'sono 80');
  await expect(revised).toContainText(/80 sfogliatell/iu);
  expect(plansTomorrow()).toBe('');
  const saved = await tapButton(panel, 'Salva piano');
  await expect(saved).toContainText(/domani/iu);
  expect(plansTomorrow()).toBe('4');
  // Una richiesta che con domani non c'entra, dalla stessa conversazione.
  await expect(await say(panel, 'quanta farina agente ho?')).toContainText(/Farina Agente: 50 kg/u);
  // La scorciatoia parte come un messaggio scritto.
  const before = await agentMessages(panel).count();
  await panel.getByTestId('agent-shortcut').first().click();
  await expect.poll(() => agentMessages(panel).count(), { timeout: 30_000 }).toBeGreaterThan(before);
  await expect(panel.getByTestId('agent-msg-me').last()).toContainText('Ho coperto tutti i ritiri di domani?');
  await shot(page, 'A2-piano-salvato');
  await page.context().close();
});

test('A3 · la conversazione resta: pannello chiuso, pagina ricaricata, altro dispositivo', async ({ browser }) => {
  const page = await ownerPage(browser);
  let panel = await openAgent(page);
  await expect(panel.getByTestId('agent-msg-me').first()).toContainText('riesco a fare 60 sfogliatelle agente?');
  const count = await panel.getByTestId('agent-msg-agent').count();
  expect(count).toBeGreaterThanOrEqual(5);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('agent-panel')).toBeHidden();
  await page.reload();
  panel = await openAgent(page);
  await expect(panel.getByTestId('agent-msg-agent')).toHaveCount(count);
  // In Oggi la scheda mostra il piano salvato dalla chat.
  await expect(page.getByTestId('home-tomorrow-plan')).toContainText('Sfogliatella Agente 4 dosi');
  const desk = await ownerPage(browser, { width: 1280, height: 860 });
  const side = await openAgent(desk);
  await expect(side.getByTestId('agent-msg-agent')).toHaveCount(count);
  await desk.context().close();
  await page.context().close();
});

test('A4 · annulla, conferma, doppio tocco: una sola scrittura; il pulsante già usato non la ripete', async ({ browser }) => {
  const page = await ownerPage(browser);
  const panel = await openAgent(page);
  const proposal = await say(panel, 'buttati 1 kg di farina agente');
  await expect(proposal).toContainText('Scarto di Farina Agente');
  await expect(proposal).toContainText('Dopo: 49 kg');
  await expect(await tapButton(panel, 'Annulla')).toContainText('non faccio nulla');
  expect(stock(farina)).toBe(50);
  expect(wasteMoves()).toBe(0);
  const again = await say(panel, 'buttati 2 kg di farina agente');
  await expect(again).toContainText('Dopo: 48 kg');
  await again.getByTestId('agent-button').filter({ hasText: 'Scarta 2 kg' }).dblclick();
  await expect(panel.getByTestId('agent-msg-agent').last()).toContainText(/scarto di 2 kg salvato|Già fatto|Sto già eseguendo/u, { timeout: 30_000 });
  await expect.poll(() => stock(farina)).toBe(48);
  // Il vecchio pulsante resta in conversazione: toccarlo di nuovo non scrive.
  await panel.getByTestId('agent-button').filter({ hasText: 'Scarta 2 kg' }).first().click();
  await expect(panel.getByTestId('agent-msg-agent').last()).toContainText('Già fatto, non lo ripeto', { timeout: 30_000 });
  expect(stock(farina)).toBe(48);
  expect(wasteMoves()).toBe(1);
  await shot(page, 'A4-conferma-una-volta');
  await page.context().close();
});

test('A5 · DDT in PDF: riconoscibile in conversazione, letto dopo, archiviato solo con la sua conferma', async ({ browser }) => {
  const page = await ownerPage(browser);
  const panel = await openAgent(page);
  const before = { documents: documents(), farina: stock(farina), agent: await agentMessages(panel).count() };
  await panel.getByTestId('agent-input').fill('archivia');
  await panel.getByTestId('agent-file').setInputFiles(path.resolve(__dirname, '..', 'artifacts', 'DDT-2026-0142.pdf'));
  // Subito in conversazione, con il nome del file; la lettura arriva dopo (il pannello rilegge da solo).
  await expect(panel.getByTestId('agent-attachment').last()).toContainText('DDT-2026-0142.pdf', { timeout: 30_000 });
  // La lettura arriva da sola: il fornitore stampato non è a catalogo e l'agente lo chiede, senza nominare un altro canale.
  const read = panel.getByTestId('agent-msg-agent').filter({ hasText: 'non è tra i tuoi fornitori' }).last();
  await expect(read).toBeVisible({ timeout: 60_000 });
  await expect(read).toContainText('Da questa chat non si possono aggiungere nuovi fornitori');
  await expect(read).not.toContainText('WhatsApp');
  await expect(panel.locator('[data-testid="agent-msg-agent"][data-state="pending"]')).toHaveCount(0);
  expect(await agentMessages(panel).count()).toBeGreaterThan(before.agent);
  const named = await say(panel, 'Molino Agente E2E');
  await expect(named).toContainText(/Molino Agente E2E/u);
  // Nessuna scrittura dalla sola lettura.
  expect(documents()).toBe(before.documents);
  expect(stock(farina)).toBe(before.farina);
  await shot(page, 'A5-ddt-letto');
  const confirm = panel.getByTestId('agent-button').filter({ hasText: /Archivia/iu }).last();
  await expect(confirm).toBeVisible();
  await confirm.click();
  await expect.poll(() => documents(), { timeout: 30_000 }).toBe(before.documents + 1);
  expect(stock(farina)).toBe(before.farina);
  // Il file archiviato è quello caricato dal sito.
  expect(db(`select count(*) from public.commercial_documents where organization_id = '${orgId}' and storage_path is not null`)).toBe(String(before.documents + 1));
  await shot(page, 'A5-ddt-archiviato');
  await page.context().close();
});

test('A6 · rete assente e risposta persa: il messaggio non sparisce e «Riprova» non lo duplica', async ({ browser }) => {
  const page = await ownerPage(browser);
  let panel = await openAgent(page);
  // 1) Rete assente: resta nel pannello come non inviato, e nel dispositivo dopo un ricaricamento.
  const before = events();
  await page.context().setOffline(true);
  await panel.getByTestId('agent-input').fill('quanto burro agente ho?');
  await panel.getByTestId('agent-send').click();
  const unsent = panel.getByTestId('agent-msg-unsent');
  await expect(unsent).toHaveAttribute('data-state', 'error', { timeout: 30_000 });
  await expect(unsent).toContainText('quanto burro agente ho?');
  expect(events()).toBe(before);
  await shot(page, 'A6-non-inviato');
  await page.context().setOffline(false);
  await page.reload();
  panel = await openAgent(page);
  await expect(panel.getByTestId('agent-msg-unsent')).toContainText('quanto burro agente ho?');
  await panel.getByTestId('agent-retry').click();
  await expect(panel.getByTestId('agent-msg-agent').last()).toContainText('Burro Agente: 12 kg', { timeout: 30_000 });
  await expect(panel.getByTestId('agent-msg-unsent')).toHaveCount(0);
  expect(events()).toBe(before + 1);

  // 2) Risposta persa: il server ha acquisito ed elaborato, il browser non lo sa. Riprova con la stessa chiave.
  const proposals = openProposals();
  let dropped = 0;
  await page.route('**/dashboard', async (route) => {
    if (route.request().method() === 'POST' && route.request().headers()['next-action'] && dropped === 0) {
      dropped++;
      await route.fetch();
      await route.abort('connectionreset');
      return;
    }
    await route.continue();
  });
  await panel.getByTestId('agent-input').fill('buttati 3 kg di burro agente');
  await panel.getByTestId('agent-send').click();
  await expect(panel.getByTestId('agent-msg-unsent')).toHaveAttribute('data-state', 'error', { timeout: 30_000 });
  expect(dropped).toBe(1);
  expect(events()).toBe(before + 2);
  expect(openProposals()).toBe(proposals + 1);
  await panel.getByTestId('agent-retry').click();
  await expect(panel.getByTestId('agent-msg-unsent')).toHaveCount(0, { timeout: 30_000 });
  await expect(panel.getByTestId('agent-msg-me').filter({ hasText: 'buttati 3 kg di burro agente' })).toHaveCount(1);
  await expect(panel.getByTestId('agent-msg-agent').last()).toContainText('Scarto di Burro Agente');
  expect(events()).toBe(before + 2);
  expect(openProposals()).toBe(proposals + 1);
  await page.unroute('**/dashboard');
  await tapButton(panel, 'Annulla');
  expect(stock(burro)).toBe(12);
  await page.context().close();
});

test('A7 · stessa proposta confermata insieme dal pannello e da «Da confermare»: un solo effetto', async ({ browser }) => {
  const phone = await ownerPage(browser);
  const panel = await openAgent(phone);
  const proposal = await say(panel, 'buttati 1 kg di burro agente');
  await expect(proposal).toContainText('Dopo: 11 kg');
  const desk = await ownerPage(browser, { width: 1280, height: 860 });
  await desk.goto('/activity?coda=oggi');
  // La stessa riga, non una copia: una sola proposta aperta, visibile in tutte e due le superfici.
  const card = desk.getByTestId('channel-proposal').filter({ hasText: 'Scarto di Burro Agente' });
  await expect(card).toHaveCount(1);
  expect(openProposals()).toBe(1);
  const moves = wasteMoves();
  await Promise.all([
    proposal.getByTestId('agent-button').filter({ hasText: 'Scarta 1 kg' }).click(),
    card.getByRole('button', { name: 'Scarta 1 kg' }).click(),
  ]);
  await expect.poll(() => stock(burro), { timeout: 30_000 }).toBe(11);
  await expect.poll(() => openProposals()).toBe(0);
  await phone.waitForTimeout(1500);
  expect(stock(burro)).toBe(11);
  expect(wasteMoves()).toBe(moves + 1);
  await shot(phone, 'A7-pannello-dopo-conferma-doppia');
  await shot(desk, 'A7-da-confermare-dopo-conferma-doppia');
  await desk.context().close();
  await phone.context().close();
});

test('A8 · vocale del MediaRecorder di Chromium (WebM/Opus) → acquisito in Ogg/Opus e ascoltato come da Telegram', async () => {
  // Finto OpenCode/MiMo sulla porta a cui punta l'app dello stack: restituisce la trascrizione preparata qui.
  // La porta è la stessa per tutti gli stack della macchina: se un altro collaudo la sta usando, il caso si salta.
  const server = http.createServer((req, res) => {
    req.on('data', () => undefined);
    req.on('end', () => {
      mimoCalls++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(mimoNext) } }], usage: { prompt_tokens: 900, completion_tokens: 60 } }));
    });
  });
  const free = await new Promise<boolean>((resolve) => { server.once('error', () => resolve(false)); server.listen(4792, '127.0.0.1', () => resolve(true)); });
  test.skip(!free, 'porta 4792 (finto OpenCode) occupata da un altro collaudo sulla macchina');
  opencode = server;
  const base = process.env.BAKERYOS_E2E_BASE_URL!;
  const recorder = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  try {
    const ctx = await recorder.newContext({ baseURL: base, viewport: { width: 390, height: 844 }, locale: 'it-IT', timezoneId: 'Europe/Rome', permissions: ['microphone'] });
    const page = await ctx.newPage();
    await login(page, who!.email, who!.password);
    const panel = await openAgent(page);
    const record = panel.getByTestId('agent-record');
    await expect(record).toBeVisible();
    const format = await page.evaluate(() => ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus'].find((m) => MediaRecorder.isTypeSupported(m)));
    expect(format).toBe('audio/webm;codecs=opus');
    mimoNext = { text: 'quanta farina agente ho', issues: [], status: 'leggibile' };
    const calls = mimoCalls;
    const before = await agentMessages(panel).count();
    // Su questo Mac il browser senza interfaccia non ottiene il microfono (getUserMedia resta in attesa del permesso
    // di sistema): il tocco sul pulsante NON è provato qui. Si prova tutto il resto con un vocale vero di Chromium:
    // lo stesso MediaRecorder WebM/Opus, alimentato da un oscillatore invece che dal microfono.
    const recorded = await page.evaluate(async () => {
      const audio = new AudioContext();
      const tone = audio.createOscillator();
      const out = audio.createMediaStreamDestination();
      tone.connect(out);
      tone.start();
      const rec = new MediaRecorder(out.stream, { mimeType: 'audio/webm;codecs=opus' });
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
      const stopped = new Promise<void>((resolve) => { rec.onstop = () => resolve(); });
      rec.start();
      await new Promise((resolve) => setTimeout(resolve, 2000));
      rec.stop();
      await stopped;
      const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
      let binary = '';
      for (const b of bytes) binary += String.fromCharCode(b);
      return btoa(binary);
    });
    const voice = Buffer.from(recorded, 'base64');
    expect(voice.subarray(0, 4).toString('hex')).toBe('1a45dfa3');
    await panel.getByTestId('agent-file').setInputFiles({ name: 'vocale.webm', mimeType: 'audio/webm', buffer: voice });
    await expect(panel.getByTestId('agent-attachment').last()).toContainText('vocale', { timeout: 30_000 });
    await expect(panel.locator('[data-testid="agent-msg-agent"][data-state="pending"]')).toHaveCount(0, { timeout: 60_000 });
    await expect.poll(() => agentMessages(panel).count(), { timeout: 60_000 }).toBeGreaterThan(before);
    await expect(panel.getByTestId('agent-msg-agent').last()).toContainText(/Farina Agente: 48 kg/u);
    expect(mimoCalls).toBe(calls + 1);
    // Sul server: evento audio, file in Ogg/Opus nel deposito dell'agente.
    const row = db(`select kind || '|' || media_mime || '|' || status || '|' || media_id from public.whatsapp_events where organization_id = '${orgId}' and kind = 'audio' order by created_at desc limit 1`);
    expect(row).toMatch(new RegExp(`^audio\\|audio/ogg\\|done\\|${orgId}/${ownerId}/[0-9a-f-]{36}\\.ogg$`, 'u'));
    await shot(page, 'A8-vocale');
    await ctx.close();
  } finally {
    await recorder.close();
  }
});

test('A9 · desktop: pannello laterale e tastiera; chi consulta legge e non scrive; la chat di un altro non si vede', async ({ browser }) => {
  test.setTimeout(180_000);
  // I casi precedenti hanno scritto molti messaggi in pochi secondi: il limite al minuto del canale vale anche per il
  // sito («Troppi messaggi in un minuto»). Si aspetta che la finestra passi, come farebbe una persona.
  await new Promise((resolve) => setTimeout(resolve, 62_000));
  const desk = await ownerPage(browser, { width: 1280, height: 860 });
  const panel = await openAgent(desk);
  // Non modale: la pagina resta utilizzabile accanto. Invio con Invio, a capo con Maiusc+Invio, chiusura con Esc.
  await expect(panel).toHaveAttribute('aria-label', 'Agente');
  await expect(desk.getByRole('heading', { level: 1 })).toBeVisible();
  const input = panel.getByTestId('agent-input');
  await expect(input).toBeFocused();
  const before = await agentMessages(panel).count();
  await input.pressSequentially('riga uno');
  await input.press('Shift+Enter');
  await input.pressSequentially('riga due');
  await expect(input).toHaveValue('riga uno\nriga due');
  expect(await agentMessages(panel).count()).toBe(before);
  await input.fill('');
  await input.pressSequentially('quanto burro agente ho?');
  await input.press('Enter');
  await expect.poll(() => agentMessages(panel).count(), { timeout: 30_000 }).toBeGreaterThan(before);
  await expect(agentMessages(panel).last()).toContainText('Burro Agente: 11 kg');
  await expect(panel.getByRole('log')).toHaveAttribute('aria-live', 'polite');
  await expect(panel.getByRole('button', { name: 'Allega una foto, un PDF o un vocale' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Invia' })).toBeDisabled();
  await shot(desk, 'A9-desktop-pannello');
  await desk.keyboard.press('Escape');
  await expect(desk.getByTestId('agent-panel')).toHaveCount(0);
  await desk.context().close();

  test.skip(!viewer, 'profilo in sola lettura non nel seed (E2E_VIEWER_*)');
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'it-IT', timezoneId: 'Europe/Rome' });
  const page = await ctx.newPage();
  await login(page, viewer!.email, viewer!.password);
  const theirs = await openAgent(page);
  // Un'altra persona, un'altra pasticceria: nessun messaggio di chi ha scritto prima.
  // (La sua conversazione può avere messaggi suoi di un'esecuzione precedente: resta, per costruzione.)
  await expect(theirs.getByTestId('agent-msg-me').filter({ hasText: /sfogliatelle agente|burro agente/iu })).toHaveCount(0);
  await expect(theirs.getByTestId('agent-msg-agent').filter({ hasText: /Farina Agente: |Burro Agente: |Sfogliatella Agente/u })).toHaveCount(0);
  const answer = await say(theirs, 'buttati 1 kg di farina agente');
  // Né i dati dell'altra pasticceria né un pulsante che scriva.
  await expect(answer).not.toContainText('Farina Agente');
  await expect(theirs.getByTestId('agent-button').filter({ hasText: /Scarta/u })).toHaveCount(0);
  expect(stock(farina)).toBe(48);
  await ctx.close();
});

test('A10 · le altre pagine: in Banco e nel piano la domanda della pagina resta sopra, sotto c\'è lo stesso campo libero', async ({ browser }) => {
  if (ownerId) db(`update public.org_members set organization_id = '${orgId}', role = 'owner' where user_id = '${ownerId}'`);
  const page = await ownerPage(browser);
  // Banco › «Prossimi ritiri»: la risposta strutturata parte da sola all'apertura; la conversazione è la stessa di Oggi.
  await page.goto('/banco');
  await page.getByTestId('agent-entry').click();
  const panel = page.getByTestId('agent-panel');
  await expect(panel.getByTestId('agent-subject')).toContainText('Banco · ritiri dei clienti');
  await expect(panel.getByTestId('agent-answer')).not.toBeEmpty();
  await expect(panel.getByTestId('agent-chat')).toBeVisible();
  await expect(panel.getByTestId('agent-msg-me').first()).toContainText('riesco a fare 60 sfogliatelle agente?');
  await expect(await say(panel, 'quanta farina agente ho?')).toContainText('Farina Agente: 48 kg');
  expect(await hasHorizontalOverflow(page)).toBe(false);
  await shot(page, 'A10-banco-pannello');
  // Piano di domani salvato in A2: «Verifica cosa manca» risponde sopra, il campo libero sotto.
  const planId = db(`select id from public.production_plans where organization_id = '${orgId}' and plan_date = ${TOMORROW} and status <> 'cancelled' limit 1`);
  await page.goto(`/production/${planId}`);
  await page.getByTestId('agent-entry').click();
  await expect(panel.getByTestId('agent-subject')).toContainText('Piano di produzione');
  await panel.getByRole('button', { name: 'Verifica cosa manca' }).click();
  await expect(panel.getByTestId('agent-answer')).toContainText(/sfogliatell/iu, { timeout: 30_000 });
  await expect(panel.getByTestId('agent-input')).toBeVisible();
  await shot(page, 'A10-piano-pannello');
  await page.context().close();
});

test('A11 · pannello chiuso (telefono e desktop): Oggi non carica conversazione, catalogo, file né il codice della chat', async ({ browser }) => {
  // A questo punto la persona ha già una conversazione con messaggi e un PDF: nulla di tutto ciò deve muoversi.
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    const page = await ownerPage(browser, viewport);
    const actions: string[] = [];
    const storage: string[] = [];
    const scripts = new Map<string, Promise<string>>();
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.headers()['next-action']) actions.push(r.url());
      if (/\/storage\/v1\/|agent-media/u.test(r.url())) storage.push(r.url());
    });
    page.on('response', (r) => { if (/\/_next\/static\/.+\.js(\?|$)/u.test(r.url())) scripts.set(r.url(), r.text().catch(() => '')); });
    const eventsBefore = events();
    await page.goto('/dashboard');
    await expect(page.getByTestId('home-tomorrow').getByTestId('agent-entry')).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('agent-chat')).toHaveCount(0);
    await expect(page.getByTestId('agent-thread')).toHaveCount(0);
    expect(actions, `azioni del server a pannello chiuso (${viewport.width}px)`).toEqual([]);
    expect(storage, `richieste allo storage a pannello chiuso (${viewport.width}px)`).toEqual([]);
    // Il codice della chat (riconoscibile dai suoi testid) non è in nessuno script caricato con la pagina.
    const before = new Set(scripts.keys());
    const loaded = await Promise.all([...scripts.values()]);
    expect(before.size).toBeGreaterThan(0);
    expect(loaded.filter((body) => body.includes('agent-thread') || body.includes('bos-agent-outbox')).length).toBe(0);
    expect(events()).toBe(eventsBefore);
    // All'apertura sì: arriva lo script della chat e parte la lettura della conversazione.
    const panel = await openAgent(page);
    await expect(panel.getByTestId('agent-msg-me').first()).toBeVisible();
    const after = await Promise.all([...scripts].filter(([url]) => !before.has(url)).map(([, body]) => body));
    expect(after.some((body) => body.includes('agent-thread'))).toBe(true);
    expect(actions.length).toBeGreaterThan(0);
    await page.context().close();
  }
});

test('A12 · «Riprova» su un messaggio già acquisito e fallito: riparte lo stesso evento, senza riscrivere', async ({ browser }) => {
  const link = db(`select id from public.whatsapp_links where user_id = '${ownerId}' and organization_id = '${orgId}' and channel = 'web' and status = 'active'`);
  const clientId = randomUUID();
  // Come dopo un errore tecnico nell'elaborazione: evento chiuso `failed`, senza risposta.
  db(`insert into public.whatsapp_events (wamid, link_id, organization_id, kind, status, transcript, processed_at)
      values ('web:${ownerId}:${clientId}', '${link}', '${orgId}', 'text', 'failed', '{"acquired":{"text":"quanta farina agente ho?"}}'::jsonb, now())`);
  const total = events();
  const page = await ownerPage(browser);
  const panel = await openAgent(page);
  const failed = panel.getByTestId('agent-msg-agent').last();
  await expect(failed).toHaveAttribute('data-state', 'failed');
  await expect(panel.getByTestId('agent-msg-me').last()).toContainText('quanta farina agente ho?');
  await shot(page, 'A12-riprova-stesso-evento');
  await failed.getByTestId('agent-retry-event').click();
  await expect(panel.getByTestId('agent-msg-agent').last()).toContainText(/Farina Agente: \d+ kg/u, { timeout: 30_000 });
  await expect(panel.getByTestId('agent-retry-event')).toHaveCount(0);
  expect(events()).toBe(total);
  expect(db(`select status from public.whatsapp_events where wamid = 'web:${ownerId}:${clientId}'`)).toBe('done');
  await page.context().close();
});

test('A13 · dopo un doppio tocco il pannello mostra l\'esito definitivo della stessa proposta', async ({ browser }) => {
  const page = await ownerPage(browser);
  const panel = await openAgent(page);
  const moves = wasteMoves();
  await say(panel, 'buttati 1 kg di farina agente');
  const proposal = db(`select id from public.whatsapp_proposals where organization_id = '${orgId}' and status = 'open' and kind = 'write' order by created_at desc limit 1`);
  // Un'altra conferma è già partita (altro tocco, altra scheda) e non ha ancora finito.
  db(`update public.whatsapp_proposals set status = 'applying' where id = '${proposal}'`);
  const busy = await tapButton(panel, 'Scarta 1 kg');
  await expect(busy).toContainText('Sto già eseguendo questa operazione');
  await expect(busy.getByTestId('agent-outcome')).toHaveAttribute('data-status', 'applying');
  // La prima conferma arriva in fondo, sulla stessa riga: il pannello lo mostra da solo, senza altri messaggi.
  db(`update public.whatsapp_proposals set status = 'applied', applied_at = now(), receipt = '{"lines":["Scarto registrato: 1 kg di Farina Agente."]}'::jsonb where id = '${proposal}'`);
  await expect(busy.getByTestId('agent-outcome')).toHaveAttribute('data-status', 'applied', { timeout: 30_000 });
  await expect(busy.getByTestId('agent-outcome')).toContainText('Esito: fatto, una volta sola.');
  await expect(busy.getByTestId('agent-outcome')).toContainText('Scarto registrato: 1 kg di Farina Agente.');
  await shot(page, 'A13-esito-definitivo');
  // Nessuna scrittura è partita dal secondo tocco.
  expect(wasteMoves()).toBe(moves);
  await page.context().close();
});

test('A14 · un allegato non inviato resta nel dispositivo: dopo il ricaricamento «Riprova» lo manda, una volta', async ({ browser }) => {
  const page = await ownerPage(browser);
  let panel = await openAgent(page);
  const total = events();
  // L'invio non arriva al server (rete caduta): niente evento, niente file salvato.
  let blocked = true;
  await page.route('**/dashboard', async (route) => {
    if (blocked && route.request().method() === 'POST' && route.request().headers()['next-action']) return route.abort('connectionreset');
    await route.continue();
  });
  await panel.getByTestId('agent-file').setInputFiles({ name: 'promemoria-agente.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') });
  const unsent = panel.getByTestId('agent-msg-unsent');
  await expect(unsent).toHaveAttribute('data-state', 'error', { timeout: 30_000 });
  await expect(unsent).toContainText('promemoria-agente.png');
  expect(events()).toBe(total);
  blocked = false;
  await page.unroute('**/dashboard');
  await page.reload();
  panel = await openAgent(page);
  // Dopo il ricaricamento l'allegato è ancora lì, con il suo contenuto: non va scelto di nuovo.
  await expect(panel.getByTestId('agent-msg-unsent')).toContainText('promemoria-agente.png');
  await shot(page, 'A14-allegato-conservato');
  await panel.getByTestId('agent-retry').click();
  await expect(panel.getByTestId('agent-msg-unsent')).toHaveCount(0, { timeout: 30_000 });
  await expect(panel.getByTestId('agent-attachment').last()).toContainText('promemoria-agente.png');
  expect(events()).toBe(total + 1);
  expect(Number(db(`select count(*) from storage.objects where bucket_id = 'agent-media' and name like '${orgId}/${ownerId}/%.png'`))).toBe(1);
  await page.context().close();
});

test('A15 · due persone nello stesso browser: dopo il cambio di accesso il pannello rimasto aperto non manda e non mostra nulla di chi c\'era prima', async ({ browser }) => {
  test.skip(!viewer, 'seconda persona non nel seed (E2E_VIEWER_*)');
  test.setTimeout(180_000);
  const viewerId = db(`select id from auth.users where lower(email) = lower('${viewer!.email}')`);
  // Y è un utente del seed: la sua conversazione resta fra un giro e l'altro, quindi il suo testo è unico per giro.
  const noteY = `nota riservata di y ${randomUUID().slice(0, 8)}`;
  const eventsOfY = () => Number(db(`select count(*) from public.whatsapp_events where wamid like 'web:${viewerId}:%'`));
  const signOut = async (page: Page) => {
    await page.goto('/dashboard');
    await page.getByRole('button', { name: 'Esci dall\'account' }).first().click();
    await page.waitForURL(/\/login/u, { timeout: 45_000 });
  };
  // Scheda 1: X (titolare) con il pannello aperto, una risposta in vista, un messaggio non inviato e una bozza nel campo.
  const tab1 = await ownerPage(browser, { width: 1280, height: 860 });
  const ctx = tab1.context();
  // Il pannello e la pagina verificano la sessione separatamente. Per provare la scheda
  // rimasta aperta, ritardiamo solo l'aggiornamento della pagina: al cambio di persona
  // Oggi altrimenti smonta il pannello prima che si possa verificare il suo avviso.
  const pulse = '**/api/home/pulse*';
  await tab1.route(pulse, (route) => route.abort());
  const panel = await openAgent(tab1);
  await expect(await say(panel, 'quanto burro agente ho?')).toContainText('Burro Agente:');
  let blocked = true;
  await tab1.route('**/dashboard', async (route) => {
    if (blocked && route.request().method() === 'POST' && route.request().headers()['next-action']) return route.abort('connectionreset');
    await route.continue();
  });
  await panel.getByTestId('agent-input').fill('buttati 4 kg di farina agente');
  await panel.getByTestId('agent-send').click();
  await expect(panel.getByTestId('agent-msg-unsent')).toHaveAttribute('data-state', 'error', { timeout: 30_000 });
  await panel.getByTestId('agent-input').fill('bozza riservata di x');
  blocked = false;
  await tab1.unroute('**/dashboard');
  const xEvents = events();
  const yEvents = eventsOfY();
  const xKeys = await tab1.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('bos-agent-outbox')));
  expect(xKeys).toHaveLength(1);

  // Scheda 2, stesso browser: X esce, entra Y (un'altra persona, un'altra pasticceria).
  const tab2 = await ctx.newPage();
  await signOut(tab2);
  await login(tab2, viewer!.email, viewer!.password);

  // Scheda 1, mai ricaricata: «Riprova» sul messaggio di X parte con la sessione di Y. Il server non acquisisce nulla
  // e il pannello dimentica ciò che aveva di X: non inviati, bozza, conversazione.
  await panel.getByTestId('agent-retry').click();
  await expect(panel.getByTestId('agent-notice')).toContainText('l\'accesso è cambiato', { timeout: 30_000 });
  await expect(panel.getByTestId('agent-msg-unsent')).toHaveCount(0);
  await expect(panel.getByTestId('agent-input')).toHaveValue('');
  await expect(panel.getByText('Apro la conversazione…')).toHaveCount(0);
  // (Y ha la SUA conversazione, con i suoi messaggi dei casi precedenti: si cercano i testi e i dati di X.)
  await expect(panel.getByTestId('agent-thread')).not.toContainText(/quanto burro agente ho|buttati 4 kg|Burro Agente:|Farina Agente:/u);
  expect(events()).toBe(xEvents);
  expect(eventsOfY()).toBe(yEvents);
  // Nel dispositivo: i non inviati di X restano sotto la chiave di X; sotto altre chiavi non c'è il suo testo.
  const stored = await tab1.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('bos-agent-outbox')));
  for (const [key, value] of stored) if (!xKeys.includes(key)) expect(value).not.toMatch(/buttati 4 kg|bozza riservata/u);
  expect(stored.find(([key]) => key === xKeys[0])?.[1]).toContain('buttati 4 kg di farina agente');
  await shot(tab1, 'A15-accesso-cambiato');

  // Ora la scheda 1 è di Y. Y scrive; la risposta resta in volo mentre nell'altra scheda torna X.
  await tab1.reload();
  const panelY = await openAgent(tab1);
  let release = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let held = 0;
  await tab1.route('**/dashboard', async (route) => {
    if (held === 0 && route.request().method() === 'POST' && (route.request().postData() ?? '').includes(noteY)) {
      held++;
      const response = await route.fetch();
      await gate;
      await route.fulfill({ response });
      return;
    }
    await route.continue();
  });
  await panelY.getByTestId('agent-input').fill(noteY);
  await panelY.getByTestId('agent-send').click();
  await expect.poll(() => eventsOfY(), { timeout: 30_000 }).toBe(yEvents + 1);
  await signOut(tab2);
  await login(tab2, who!.email, who!.password);
  release();
  // La risposta era di Y ed è arrivata nella scheda di Y. Al ritorno sulla scheda il pannello rilegge: la sessione è
  // di X, quindi ciò che era di Y sparisce e resta solo la conversazione di X.
  await expect(panelY.getByTestId('agent-msg-me').filter({ hasText: noteY })).toHaveCount(1, { timeout: 30_000 });
  await tab1.unroute('**/dashboard');
  await tab1.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(panelY.getByTestId('agent-notice')).toContainText('l\'accesso è cambiato', { timeout: 30_000 });
  await expect(panelY.getByTestId('agent-thread')).not.toContainText(noteY);
  await expect(panelY.getByTestId('agent-msg-agent').filter({ hasText: 'Burro Agente:' }).first()).toBeVisible();
  // Il messaggio di Y sta solo nella conversazione di Y; in quella di X non ne è nato nessuno.
  expect(events()).toBe(xEvents);
  expect(eventsOfY()).toBe(yEvents + 1);
  // X ritrova il suo non inviato (era rimasto nel dispositivo sotto la sua chiave) e lo toglie.
  await expect(panelY.getByTestId('agent-msg-unsent')).toContainText('buttati 4 kg di farina agente');
  // Ora lasciamo aggiornare anche Oggi, senza simulare la sua risposta. La pagina si
  // riapre per X: pure dopo il rimontaggio il testo di Y resta fuori, il non inviato di X resta suo.
  await tab1.unroute(pulse);
  await tab1.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(panelY).toBeHidden({ timeout: 30_000 });
  await expect(tab1.getByText('Pasticceria Agente E2E', { exact: true }).first()).toBeVisible();
  const back = await openAgent(tab1);
  await expect(back.getByTestId('agent-thread')).not.toContainText(noteY);
  await expect(back.getByTestId('agent-msg-agent').filter({ hasText: 'Burro Agente:' }).first()).toBeVisible();
  await expect(back.getByTestId('agent-msg-unsent')).toContainText('buttati 4 kg di farina agente');
  await back.getByTestId('agent-discard').click();
  await expect(back.getByTestId('agent-msg-unsent')).toHaveCount(0);
  expect(events()).toBe(xEvents);
  expect(eventsOfY()).toBe(yEvents + 1);
  expect(stock(farina)).toBe(48);
  await ctx.close();
});

test('A16 · vocale dal pulsante (flusso audio sintetico): si manda solo con «Ferma e invia»; annulla, chiusura e microfono scollegato lo scartano', async ({ browser }) => {
  test.setTimeout(180_000);
  const page = await ownerPage(browser);
  // Al posto del microfono (che il browser senza interfaccia non ottiene): un oscillatore. Tutto il resto è il
  // codice vero del pannello: MediaRecorder, arresto delle tracce, invio.
  await page.addInitScript(() => {
    const w = window as unknown as { __streams: MediaStream[]; __recorders: MediaRecorder[]; __denyMic: boolean; __slowMic: number; __asked: number };
    w.__streams = []; w.__recorders = []; w.__denyMic = false; w.__slowMic = 0; w.__asked = 0;
    const Real = window.MediaRecorder;
    window.MediaRecorder = class extends Real {
      constructor(stream: MediaStream, options?: MediaRecorderOptions) { super(stream, options); w.__recorders.push(this); }
    };
    navigator.mediaDevices.getUserMedia = async () => {
      w.__asked++;
      if (w.__denyMic) throw new DOMException('Permission denied', 'NotAllowedError');
      // La domanda del permesso resta aperta per un po' (la persona ci pensa).
      if (w.__slowMic > 0) await new Promise((resolve) => setTimeout(resolve, w.__slowMic));
      const audio = new AudioContext();
      const tone = audio.createOscillator();
      const out = audio.createMediaStreamDestination();
      tone.connect(out);
      tone.start();
      w.__streams.push(out.stream);
      return out.stream;
    };
  });
  await page.goto('/dashboard');
  let panel = await openAgent(page);
  const live = () => page.evaluate(() => (window as unknown as { __streams: MediaStream[] }).__streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === 'live').length);
  const audioEvents = () => Number(db(`select count(*) from public.whatsapp_events where organization_id = '${orgId}' and kind = 'audio'`));
  const total = events();
  const audio = audioEvents();
  const record = panel.getByTestId('agent-record');
  await expect(record).toBeVisible();

  // 1) Permesso negato: lo dice, non registra, il campo resta.
  await page.evaluate(() => { (window as unknown as { __denyMic: boolean }).__denyMic = true; });
  await record.click();
  await expect(panel.getByTestId('agent-notice')).toContainText('Non riesco a usare il microfono');
  await expect(panel.getByTestId('agent-recording')).toHaveCount(0);
  await expect(panel.getByTestId('agent-input')).toBeVisible();
  await page.evaluate(() => { (window as unknown as { __denyMic: boolean }).__denyMic = false; });

  // 2) Avvio: due scelte scritte, nessun altro comando. «Annulla» scarta e spegne il microfono.
  await record.click();
  const bar = panel.getByTestId('agent-recording');
  await expect(bar).toContainText('Registro…');
  await expect(bar.getByRole('button', { name: 'Annulla' })).toBeVisible();
  await expect(bar.getByRole('button', { name: 'Ferma e invia' })).toBeVisible();
  await expect(panel.getByTestId('agent-input')).toHaveCount(0);
  await expect(panel.getByTestId('agent-send')).toHaveCount(0);
  expect(await live()).toBe(1);
  await shot(page, 'A16-in-registrazione');
  await page.waitForTimeout(700);
  await bar.getByRole('button', { name: 'Annulla' }).click();
  await expect(panel.getByTestId('agent-notice')).toContainText('Registrazione annullata: il vocale non è stato inviato.');
  await expect(bar).toHaveCount(0);
  await expect(panel.getByTestId('agent-input')).toBeVisible();
  expect(await live()).toBe(0);

  // 3) Pannello chiuso durante la registrazione: microfono spento, nessun invio; alla riapertura è scritto.
  await record.click();
  await expect(bar).toBeVisible();
  await page.waitForTimeout(700);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('agent-panel')).toHaveCount(0);
  await expect.poll(live).toBe(0);
  await page.waitForTimeout(1500);
  expect(events()).toBe(total);
  panel = await openAgent(page);
  await expect(panel.getByTestId('agent-notice')).toContainText('Registrazione interrotta alla chiusura del pannello: il vocale non è stato inviato.');
  await expect(panel.getByTestId('agent-recording')).toHaveCount(0);
  await expect(panel.getByTestId('agent-msg-unsent')).toHaveCount(0);

  // 4) Microfono scollegato a metà: non è un invio.
  await panel.getByTestId('agent-record').click();
  await expect(panel.getByTestId('agent-recording')).toBeVisible();
  await page.waitForTimeout(500);
  await page.evaluate(() => { const s = (window as unknown as { __streams: MediaStream[] }).__streams; s[s.length - 1].getTracks()[0].dispatchEvent(new Event('ended')); });
  await expect(panel.getByTestId('agent-notice')).toContainText('La registrazione si è interrotta: il vocale non è stato inviato.');
  await expect.poll(live).toBe(0);
  await page.waitForTimeout(1000);
  expect(events()).toBe(total);
  expect(audioEvents()).toBe(audio);

  // 4b) Errore del registratore: come sopra, non è un invio.
  await panel.getByTestId('agent-record').click();
  await expect(panel.getByTestId('agent-recording')).toBeVisible();
  await page.waitForTimeout(500);
  await page.evaluate(() => { const r = (window as unknown as { __recorders: MediaRecorder[] }).__recorders; r[r.length - 1].dispatchEvent(new Event('error')); });
  await expect(panel.getByTestId('agent-notice')).toContainText('La registrazione si è interrotta: il vocale non è stato inviato.');
  await expect(panel.getByTestId('agent-recording')).toHaveCount(0);
  await expect.poll(live).toBe(0);

  // 4c) Permesso concesso a pannello ormai chiuso: il microfono si spegne subito, nulla si registra.
  const streams = await page.evaluate(() => (window as unknown as { __streams: MediaStream[] }).__streams.length);
  await page.evaluate(() => { (window as unknown as { __slowMic: number }).__slowMic = 1200; });
  await panel.getByTestId('agent-record').click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('agent-panel')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __streams: MediaStream[] }).__streams.length), { timeout: 10_000 }).toBe(streams + 1);
  await expect.poll(live).toBe(0);
  expect(await page.evaluate(() => (window as unknown as { __recorders: MediaRecorder[] }).__recorders.filter((r) => r.state !== 'inactive').length)).toBe(0);
  await page.evaluate(() => { (window as unknown as { __slowMic: number }).__slowMic = 0; });
  await page.waitForTimeout(1000);
  expect(events()).toBe(total);
  expect(audioEvents()).toBe(audio);
  panel = await openAgent(page);
  await expect(panel.getByTestId('agent-recording')).toHaveCount(0);

  // 5) Rete assente al momento dell'invio: il vocale resta qui; tornata la rete «Riprova» lo manda, una volta.
  await panel.getByTestId('agent-record').click();
  await expect(panel.getByTestId('agent-recording')).toBeVisible();
  await page.waitForTimeout(1500);
  await page.context().setOffline(true);
  await panel.getByTestId('agent-recording').getByRole('button', { name: 'Ferma e invia' }).click();
  const unsent = panel.getByTestId('agent-msg-unsent');
  await expect(unsent).toHaveAttribute('data-state', 'error', { timeout: 30_000 });
  await expect(unsent).toContainText('vocale');
  expect(await live()).toBe(0);
  expect(audioEvents()).toBe(audio);
  await page.context().setOffline(false);
  await panel.getByTestId('agent-retry').click();
  await expect(panel.getByTestId('agent-msg-unsent')).toHaveCount(0, { timeout: 30_000 });
  await expect(panel.getByTestId('agent-attachment').last()).toContainText('vocale');
  expect(audioEvents()).toBe(audio + 1);

  // 6) «Ferma e invia» con la rete: un vocale, un evento.
  await panel.getByTestId('agent-record').click();
  await expect(panel.getByTestId('agent-recording')).toBeVisible();
  await page.waitForTimeout(1500);
  await panel.getByTestId('agent-recording').getByRole('button', { name: 'Ferma e invia' }).click();
  await expect.poll(audioEvents, { timeout: 30_000 }).toBe(audio + 2);
  await expect(panel.getByTestId('agent-recording')).toHaveCount(0);
  expect(await live()).toBe(0);
  expect(await page.evaluate(() => (window as unknown as { __asked: number }).__asked)).toBe(8);
  await shot(page, 'A16-vocale-inviato');
  await page.context().close();
});
