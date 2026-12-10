// =============================================================================
// PERSONE E ACCESSI — dal sito al canale e ritorno (migration 095).
//
// Percorso intero, nel browser e sulla route del webhook:
//   il titolare invita una persona → lei apre il link, accede con il PROPRIO
//   account e accetta → non vede la gestione del team → collega la PROPRIA chat
//   con un codice generato dalla sua sessione → legge i dati → il titolare la
//   vede con ruolo e collegamento, la declassa, le chiude il collegamento, la
//   rimuove → la chat non riceve più alcun dato, il sito non le mostra più la
//   pasticceria, il vecchio invito non la fa rientrare.
//
// Trasporti SIMULATI: l'invito è il link mostrato al titolare (BakeryOs non
// spedisce email); Telegram e OpenCode sono due server locali finti (:4793,
// :4792). Pasticceria dedicata del seed («Pasticceria Squadra E2E») e una
// persona sintetica senza organizzazione. Nessuna chiamata esce dalla macchina.
// =============================================================================

import { execFileSync } from 'node:child_process';
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { TEAM_NEW, TEAM_OWNER, TELEGRAM_OWNER } from '../helpers/accounts';
import { snap } from '../helpers/audit';
import { login } from '../helpers/flows';
import { TelegramSim, confirmOf, telegramSimAvailable, textOf } from '../helpers/telegram-sim';

const container = process.env.E2E_LOCAL_DB_CONTAINER;
const ORG = 'Pasticceria Squadra E2E';
/** La chat privata della persona invitata: un'identità Telegram diversa da quella del titolare del seed. */
// Una chat nuova a ogni giro: P3 parte da «chat sconosciuta». Con un numero fisso, dopo un giro completo la chat ha
// alle spalle una rimozione (P6) e il primo messaggio riceve «non fai più parte…» invece di «non è collegata»
// (l'avviso è trattenuto dieci minuti in memoria: per questo il difetto compariva solo al primo giro dopo l'avvio dell'app).
const MEMBER_CHAT = 700_000_000_088 + (Math.floor(Date.now() / 1000) % 1_000_000) * 1000;
const QUESTION = 'quanto burro abbiamo?';

const db = (sql: string) => execFileSync(
  'docker', ['exec', container!, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt', '-c', sql],
  { encoding: 'utf8' },
).trim();

test.describe.configure({ mode: 'serial' });

test.describe('Persone e accessi — invito, collegamento, uso, revoca', () => {
  test.skip(
    // Qualunque stack locale di local.sh (anche uno isolato con E2E_PROJECT_ID), mai un database remoto.
    !TEAM_OWNER || !TEAM_NEW || !TELEGRAM_OWNER || !telegramSimAvailable || !container?.startsWith('supabase_db_bakeryos'),
    'persone e accessi: solo sullo stack locale (scripts/e2e/local.sh), con seed e Telegram simulato',
  );

  const sim = new TelegramSim(MEMBER_CHAT);
  let invitePath = '';
  let memberContext: BrowserContext;
  let member: Page;
  const memberRow = (page: Page) => page.locator(`[data-testid="team-member"][data-email="${TEAM_NEW!.email}"]`);

  test.beforeAll(async ({ browser }) => {
    // Ripartenza pulita anche dopo un giro interrotto: la persona non appartiene a nessuna pasticceria
    // (la rimozione chiude da sola collegamenti e proposte) e non ha inviti in sospeso.
    const email = TEAM_NEW!.email.replace(/'/g, '');
    db(`delete from public.org_members where user_id = (select id from auth.users where email = '${email}');
        delete from public.org_invites where email = '${email}';
        update public.whatsapp_links set status = 'revoked', revoked_at = now(), code_hash = null, revoked_reason = 'self'
         where status <> 'revoked' and user_id = (select id from auth.users where email = '${email}');`);
    await sim.start();
    memberContext = await browser.newContext();
    member = await memberContext.newPage();
  });
  test.afterAll(async () => {
    await sim.stop();
    await memberContext?.close();
  });

  test('P1 · il titolare invita una persona: il link si vede una volta sola, l\'invito resta in attesa', async ({ page }) => {
    await login(page, TEAM_OWNER!.email, TEAM_OWNER!.password);
    await page.goto('/settings');
    const card = page.getByTestId('team-card');
    await expect(card).toBeVisible();
    await expect(card.getByTestId('team-member')).toHaveCount(1);
    const self = card.getByTestId('team-member').first();
    await expect(self).toContainText('(tu)');
    await expect(self).toContainText('Titolare');
    // Sulla propria riga non ci sono comandi: l'ultimo titolare non si declassa e non si rimuove.
    await expect(self.getByRole('button', { name: 'Rimuovi' })).toHaveCount(0);
    await expect(self.getByRole('button', { name: 'Cambia ruolo' })).toHaveCount(0);
    await expect(card.getByTestId('team-invites-empty')).toBeVisible();

    await card.getByLabel('Email della persona').fill(TEAM_NEW!.email);
    await card.getByLabel('Ruolo', { exact: true }).selectOption('baker');
    await card.getByRole('button', { name: 'Crea invito' }).click();
    const link = card.getByTestId('team-invite-link');
    await expect(link).toBeVisible();
    invitePath = new URL((await link.innerText()).trim()).pathname;
    expect(invitePath).toMatch(/^\/invite\/[A-Za-z0-9_-]{43}$/);
    await expect(card.getByTestId('team-invite-created')).toContainText('BakeryOs non lo spedisce');
    await expect(card.locator(`[data-testid="team-invite"][data-email="${TEAM_NEW!.email}"]`)).toContainText('Responsabile laboratorio');
    await snap(page, 'P1-invito-creato');

    // Ricaricando, il link non si rivede: resta solo l'invito in attesa.
    await page.reload();
    await expect(page.getByTestId('team-invite-link')).toHaveCount(0);
    await expect(page.locator(`[data-testid="team-invite"][data-email="${TEAM_NEW!.email}"]`)).toBeVisible();
    expect(await page.content()).not.toContain(invitePath);
  });

  test('P2 · senza sessione il link chiede di accedere; un altro account non vede nulla; la persona invitata accetta con il proprio', async ({ browser }) => {
    // Un altro account (titolare di un'altra pasticceria): nessun dettaglio dell'invito.
    const wrongContext = await browser.newContext();
    const wrong = await wrongContext.newPage();
    await login(wrong, TELEGRAM_OWNER!.email, TELEGRAM_OWNER!.password);
    await wrong.goto(invitePath);
    await expect(wrong.getByTestId('invite-status')).toHaveAttribute('data-status', 'wrong_account');
    await expect(wrong.getByTestId('invite-page')).not.toContainText(ORG);
    await expect(wrong.getByRole('button', { name: 'Accetta l\'invito' })).toHaveCount(0);
    await wrongContext.close();

    // Senza sessione: nessun dettaglio, solo «accedi o crea il tuo account».
    await member.goto(invitePath);
    await expect(member.getByTestId('invite-page')).toContainText('Hai ricevuto un invito');
    await expect(member.getByTestId('invite-page')).not.toContainText(ORG);
    await expect(member.getByTestId('invite-signup')).toBeVisible();
    await member.getByTestId('invite-login').click();
    await expect(member.getByTestId('login-invite-note')).toBeVisible();
    await member.getByLabel('Email').fill(TEAM_NEW!.email);
    await member.getByLabel('Password').fill(TEAM_NEW!.password);
    await member.getByRole('button', { name: 'Accedi' }).click();
    await member.waitForURL((u) => u.pathname === invitePath, { timeout: 45_000 });

    // Chi è stato invitato non deve finire a creare una pasticceria propria: l'onboarding ripropone l'invito.
    await member.goto('/onboarding');
    await expect(member.getByTestId('onboarding-invite')).toBeVisible();
    await member.getByRole('link', { name: /Apri l'invito/ }).click();
    await member.waitForURL((u) => u.pathname === invitePath);

    await expect(member.getByTestId('invite-page')).toContainText(ORG);
    await expect(member.getByTestId('invite-status')).toContainText('Responsabile laboratorio');
    await expect(member.getByTestId('invite-status')).toContainText(TEAM_NEW!.email);
    await snap(member, 'P2-invito-da-accettare');
    await member.getByRole('button', { name: 'Accetta l\'invito' }).click();
    await member.waitForURL(/\/dashboard/, { timeout: 45_000 });

    // Monouso: riaprendo il link non si accetta di nuovo.
    await member.goto(invitePath);
    await expect(member.getByTestId('invite-status')).toHaveAttribute('data-status', 'already_accepted');
    await expect(member.getByRole('button', { name: 'Accetta l\'invito' })).toHaveCount(0);
  });

  test('P3 · la nuova persona non gestisce il team, collega la PROPRIA chat e legge i dati della pasticceria', async ({ request }) => {
    await member.goto('/settings');
    await expect(member.getByText(ORG).first()).toBeVisible();
    await expect(member.getByTestId('team-card')).toHaveCount(0);
    await expect(member.getByRole('heading', { name: 'Persone e accessi' })).toHaveCount(0);

    // Prima del collegamento la chat è una sconosciuta: nessun dato.
    const unknown = await sim.say(request, QUESTION);
    expect(textOf(unknown)).not.toMatch(/Burro|\d\s?kg/);
    if (unknown.length > 0) expect(textOf(unknown)).toContain('non è collegata');
    expect(textOf(await sim.say(request, 'COLLEGA 0000 0000'))).toMatch(/Codice non valido/);

    const card = member.getByTestId('telegram-link-card');
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: 'Collega la mia chat Telegram' }).click();
    const shown = (await member.getByTestId('telegram-link-code-value').innerText()).trim();
    expect(shown).toMatch(/^COLLEGA \d{4} \d{4}$/);
    expect(textOf(await sim.say(request, shown))).toMatch(/Collegamento riuscito/);
    await member.reload();
    await expect(member.getByTestId('telegram-link-active')).toContainText(String(MEMBER_CHAT).slice(-4));
    await expect(member.getByTestId('telegram-link-active')).not.toContainText(String(MEMBER_CHAT));
    await snap(member, 'P3-chat-collegata');

    const answer = await sim.say(request, QUESTION);
    expect(answer.every((m) => m.chat_id === MEMBER_CHAT)).toBe(true);
    expect(textOf(answer)).toMatch(/Burro/);
  });

  test('P4 · il titolare vede persona, ruolo e collegamento; declassata a sola lettura, la chat non registra più', async ({ page, request }) => {
    await login(page, TEAM_OWNER!.email, TEAM_OWNER!.password);
    await page.goto('/settings');
    const row = memberRow(page);
    await expect(row.getByTestId('team-member-role')).toContainText('Responsabile laboratorio');
    // Il canale si riconosce dall'attributo (la stessa etichetta «Telegram» vale in produzione e sul banco).
    await expect(row.getByTestId('team-member-link')).toHaveAttribute('data-channel', 'telegram');
    await expect(row.getByTestId('team-member-link').locator('span').first()).toHaveText('Telegram');
    await expect(row.getByTestId('team-member-link')).toContainText(String(MEMBER_CHAT).slice(-4));
    // Mai l'identità intera del canale.
    await expect(page.getByTestId('team-card')).not.toContainText(String(MEMBER_CHAT));
    await snap(page, 'P4-persone-e-accessi');

    const draft = await sim.say(request, 'ho contato 3 kg di burro');
    await row.getByLabel(`Ruolo di ${TEAM_NEW!.email}`).selectOption('viewer');
    await row.getByRole('button', { name: 'Cambia ruolo' }).click();
    await expect(page.getByTestId('team-notice').filter({ hasText: 'Ruolo aggiornato' })).toBeVisible();
    await expect(row.getByTestId('team-member-role')).toContainText('Operatore (sola lettura)');

    // La proposta aperta prima del declassamento non si applica; una nuova non nasce.
    const confirm = confirmOf(draft);
    if (confirm) expect(textOf(await sim.tap(request, confirm.callback_data))).toMatch(/sola lettura/);
    const refused = await sim.say(request, 'ho contato 4 kg di burro');
    expect(textOf(refused)).toMatch(/sola lettura/);
    expect(confirmOf(refused)).toBeUndefined();
    // Le letture restano.
    expect(textOf(await sim.say(request, QUESTION))).toMatch(/Burro/);
  });

  test('P5 · il titolare chiude il collegamento senza poterne aprire uno; la persona si ricollega da sé', async ({ page, request }) => {
    await login(page, TEAM_OWNER!.email, TEAM_OWNER!.password);
    await page.goto('/settings');
    const row = memberRow(page);
    await row.getByTestId('team-member-link').getByRole('button', { name: 'Scollega' }).click();
    await expect(page.getByTestId('team-notice').filter({ hasText: 'Collegamento chiuso' })).toBeVisible();
    await expect(row.getByTestId('team-member-nolink')).toBeVisible();
    // Nella riga della persona non esiste un comando per collegarla al posto suo.
    await expect(row.getByRole('button', { name: /Collega/ })).toHaveCount(0);

    const closed = await sim.say(request, QUESTION);
    expect(textOf(closed)).toContain('Il titolare ha chiuso il collegamento');
    expect(textOf(closed)).not.toMatch(/Burro|\d\s?kg/);

    // Si ricollega da sé, con il proprio account.
    await member.goto('/settings');
    await expect(member.getByTestId('telegram-link-active')).toHaveCount(0);
    await member.getByTestId('telegram-link-card').getByRole('button', { name: 'Collega la mia chat Telegram' }).click();
    const shown = (await member.getByTestId('telegram-link-code-value').innerText()).trim();
    expect(textOf(await sim.say(request, shown))).toMatch(/Collegamento riuscito/);
    expect(textOf(await sim.say(request, QUESTION))).toMatch(/Burro/);
  });

  test('P6 · rimossa dal titolare: la chat non riceve più dati, il sito non mostra più la pasticceria, il vecchio invito non riapre', async ({ page, request }) => {
    await login(page, TEAM_OWNER!.email, TEAM_OWNER!.password);
    await page.goto('/settings');
    const row = memberRow(page);
    await row.getByRole('button', { name: 'Rimuovi' }).click();
    await expect(row).toContainText('i messaggi che ha già ricevuto non si possono ritirare');
    await row.getByTestId('team-remove-confirm').click();
    await expect(page.getByTestId('team-notice').filter({ hasText: 'Persona rimossa' })).toBeVisible();
    await expect(memberRow(page)).toHaveCount(0);
    await expect(page.getByTestId('team-card').getByTestId('team-member')).toHaveCount(1);

    const after = await sim.say(request, QUESTION);
    expect(textOf(after)).toContain('non fai più parte della pasticceria');
    expect(textOf(after)).not.toMatch(/Burro|\d\s?kg/);
    expect(textOf(await sim.say(request, QUESTION))).not.toMatch(/Burro|\d\s?kg/);

    // Dal sito: nessuna pasticceria, quindi onboarding. Il vecchio invito è consumato.
    await member.goto('/dashboard');
    await member.waitForURL(/\/onboarding/, { timeout: 45_000 });
    await member.goto(invitePath);
    await expect(member.getByTestId('invite-status')).toHaveAttribute('data-status', 'already_accepted');
    await expect(member.getByRole('button', { name: 'Accetta l\'invito' })).toHaveCount(0);
    await member.goto('/settings');
    await member.waitForURL(/\/onboarding/, { timeout: 45_000 });
  });

  test('P7 · invito annullato dal titolare: il link non vale più', async ({ page }) => {
    await login(page, TEAM_OWNER!.email, TEAM_OWNER!.password);
    await page.goto('/settings');
    const card = page.getByTestId('team-card');
    await card.getByLabel('Email della persona').fill(TEAM_NEW!.email);
    await card.getByLabel('Ruolo', { exact: true }).selectOption('viewer');
    await card.getByRole('button', { name: 'Crea invito' }).click();
    const path = new URL((await card.getByTestId('team-invite-link').innerText()).trim()).pathname;
    expect(path).not.toBe(invitePath);
    const pending = page.locator(`[data-testid="team-invite"][data-email="${TEAM_NEW!.email}"]`);
    await pending.getByRole('button', { name: 'Annulla invito' }).click();
    await expect(page.getByTestId('team-notice').filter({ hasText: 'Invito annullato' })).toBeVisible();
    await expect(pending).toHaveCount(0);

    await member.goto(path);
    await expect(member.getByTestId('invite-status')).toHaveAttribute('data-status', 'revoked');
    await expect(member.getByTestId('invite-page')).not.toContainText(ORG);
    await expect(member.getByRole('button', { name: 'Accetta l\'invito' })).toHaveCount(0);
  });
});
