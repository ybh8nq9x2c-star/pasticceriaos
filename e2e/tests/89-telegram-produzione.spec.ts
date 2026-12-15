// =============================================================================
// TELEGRAM IN PRODUZIONE — il collaudo finale del titolare, in locale.
//
// Gira SOLO con l'app in configurazione di produzione di Telegram (TELEGRAM_CHANNEL=
// production, nome del bot, segreto lungo, nessun TELEGRAM_TEST_ENGINE): vedi
// supabase/migrations_v2/PRODUCTION_ROLLOUT.md §34. Con la configurazione normale
// della suite (banco di prova) si salta. Telegram è il finto server locale di
// e2e/helpers/telegram-sim.ts (:4793); nessuna chiamata esce dalla macchina.
//
// Percorso: Impostazioni → Telegram (bot giusto, istruzioni), codice personale,
// chat collegata al PROPRIO account, una lettura dei propri dati, la home che porta
// al bot, la revoca dal sito che chiude la chat.
// =============================================================================

import { test, expect } from '@playwright/test';
import { BAKERY } from '../helpers/accounts';
import { login } from '../helpers/flows';
import { snap } from '../helpers/audit';
import { TelegramSim, textOf } from '../helpers/telegram-sim';

const BOT = process.env.E2E_TELEGRAM_BOT_USERNAME?.trim() ?? '';
const PRODUCTION = process.env.E2E_TELEGRAM_CHANNEL?.trim() === 'production' && BOT !== '';
// Una chat nuova per ogni corsa: in produzione nessun collegamento arriva dal banco.
const CHAT = 870_000_000 + (Date.now() % 9_000_000);

test.describe.configure({ mode: 'serial' });

test.describe('Telegram in produzione — Impostazioni, collegamento personale, lettura', () => {
  test.skip(!PRODUCTION, 'solo con l\'app in configurazione di produzione di Telegram (PRODUCTION_ROLLOUT.md §34)');

  const sim = new TelegramSim(CHAT);
  test.beforeAll(async () => { await sim.start(); });
  test.afterAll(async () => { await sim.stop(); });

  test('TP1 · la chat sconosciuta riceve solo come collegarsi, senza «di prova»', async ({ request }) => {
    const out = await sim.say(request, 'quanto burro abbiamo?');
    expect(out.every((m) => m.chat_id === CHAT)).toBe(true);
    expect(textOf(out)).toContain('apri Impostazioni → Telegram, genera il codice');
    expect(textOf(out)).not.toMatch(/di prova|\d\s?kg/);
  });

  test('TP2 · Impostazioni → Telegram: bot giusto, codice personale, chat collegata, lettura dei propri dati, revoca', async ({ page, request }) => {
    await login(page, BAKERY.email, BAKERY.password);
    await page.goto('/settings');
    // Seconda corsa sullo stesso stack: la chat della corsa precedente si scollega dal sito, come farebbe la persona.
    if (await page.getByTestId('telegram-link-active').count() > 0) {
      await page.getByTestId('telegram-link-card').getByRole('button', { name: 'Scollega la chat' }).click();
      await expect(page.getByTestId('telegram-link-active')).toHaveCount(0);
      await page.reload();
    }
    await expect(page.getByRole('heading', { name: 'Telegram', exact: true })).toBeVisible();
    const card = page.getByTestId('telegram-link-card');
    await expect(card).not.toContainText('di prova');
    await expect(page.getByTestId('telegram-not-configured')).toHaveCount(0);
    const bot = card.getByTestId('telegram-bot-link');
    await expect(bot).toHaveText(`@${BOT}`);
    await expect(bot).toHaveAttribute('href', `https://t.me/${BOT}`);

    await card.getByRole('button', { name: 'Collega la mia chat Telegram' }).click();
    await expect(page.getByTestId('telegram-link-code')).toContainText(`@${BOT}`);
    const shown = (await page.getByTestId('telegram-link-code-value').innerText()).trim();
    expect(shown).toMatch(/^COLLEGA \d{4} \d{4}$/);
    await snap(page, 'TP2-codice-telegram-produzione');

    expect(textOf(await sim.say(request, shown))).toMatch(/Collegamento riuscito/);
    // Il codice si usa una volta sola: da un'altra chat non collega nulla.
    const fromOther = sim.textUpdate(shown) as { message: { chat: { id: number } } };
    fromOther.message.chat.id = CHAT + 1;
    expect(textOf(await sim.deliver(request, fromOther))).toMatch(/Codice non valido/);

    // Una lettura dei PROPRI dati: l'unico ingrediente del catalogo di questa pasticceria nel seed.
    const answer = await sim.say(request, 'quanta farina abbiamo?');
    expect(answer.every((m) => m.chat_id === CHAT)).toBe(true);
    expect(textOf(answer)).toMatch(/Farina portale E2E/);

    await page.reload();
    await expect(page.getByTestId('telegram-link-active')).toContainText(String(CHAT).slice(-4));
    await expect(page.getByTestId('telegram-link-active')).not.toContainText(String(CHAT));

    // A collegamento attivo il bot rimane in Impostazioni, senza richiami in console.
    await page.goto('/dashboard');
    await expect(page.getByRole('link', { name: 'Stato del turno' })).toBeVisible();
    await expect(page.getByTestId('home-channel')).toHaveCount(0);
    await expect(page.getByTestId('nav-channel')).toHaveCount(0);

    // Revoca dal sito: la chat torna sconosciuta, senza dati.
    await page.goto('/settings');
    await page.getByTestId('telegram-link-card').getByRole('button', { name: 'Scollega la chat' }).click();
    await expect(page.getByTestId('telegram-link-active')).toHaveCount(0);
    expect(textOf(await sim.say(request, 'quanta farina abbiamo?'))).not.toMatch(/Farina portale|\d\s?kg/);
  });
});
