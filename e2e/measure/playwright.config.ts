// =============================================================================
// e2e/measure/playwright.config.ts — misure dei percorsi della home (non è la suite).
// Lanciato da `scripts/e2e/local.sh measure before|after`: stesso stack locale,
// stesse fixture (e2e/helpers/home-fixtures.ts), due profili: telefono e desktop.
// =============================================================================
import { defineConfig, devices } from '@playwright/test';

const BASE_URL = process.env.BAKERYOS_E2E_BASE_URL?.trim();
if (!BASE_URL) throw new Error('[measure] BAKERYOS_E2E_BASE_URL mancante: si lancia da scripts/e2e/local.sh measure');

const { defaultBrowserType: _ignored, ...phone } = devices['iPhone 14'];

export default defineConfig({
  testDir: '.',
  outputDir: '../artifacts/measure-results',
  timeout: 240_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    locale: 'it-IT',
    timezoneId: 'Europe/Rome',
    actionTimeout: 20_000,
    navigationTimeout: 45_000,
  },
  projects: [
    { name: 'telefono', use: { ...phone, browserName: 'chromium' } },
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
  ],
});
