// =============================================================================
// e2e/design/playwright.config.ts — schermate del redesign (non è la suite).
// Lanciato da `scripts/e2e/local.sh design before|after`: stesso stack locale,
// stessi account del seed. Un solo browser; viewport e tema li sceglie lo spec.
// =============================================================================
import { defineConfig, devices } from '@playwright/test';

const BASE_URL = process.env.BAKERYOS_E2E_BASE_URL?.trim();
if (!BASE_URL) throw new Error('[design] BAKERYOS_E2E_BASE_URL mancante: si lancia da scripts/e2e/local.sh design');

export default defineConfig({
  testDir: '.',
  outputDir: '../artifacts/design-results',
  timeout: 1_200_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: BASE_URL,
    locale: 'it-IT',
    timezoneId: 'Europe/Rome',
    actionTimeout: 20_000,
    navigationTimeout: 45_000,
  },
});
