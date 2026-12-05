// e2e/perf/playwright.config.ts — percorsi misurati della sessione prestazioni (non è la suite).
import { defineConfig, devices } from '@playwright/test';

const BASE_URL = process.env.BAKERYOS_E2E_BASE_URL?.trim();
if (!BASE_URL) throw new Error('[perf] BAKERYOS_E2E_BASE_URL mancante: si lancia da e2e/perf/run.sh flows');

export default defineConfig({
  testDir: '.',
  testMatch: /flows\.spec\.ts$/,
  outputDir: '../artifacts/perf-results',
  timeout: 900_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: { baseURL: BASE_URL, locale: 'it-IT', timezoneId: 'Europe/Rome', actionTimeout: 30_000, navigationTimeout: 45_000 },
  projects: [{ name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
});
