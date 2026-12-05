// e2e/perf/nav.config.ts — misure della navigazione (nav.spec.ts), non è la suite.
import { defineConfig, devices } from '@playwright/test';

const BASE_URL = process.env.BAKERYOS_E2E_BASE_URL?.trim();
if (!BASE_URL) throw new Error('[perf] BAKERYOS_E2E_BASE_URL mancante: si lancia da e2e/perf/run.sh nav');

export default defineConfig({
  testDir: '.',
  testMatch: /nav\.spec\.ts$/,
  outputDir: '../artifacts/perf-results',
  timeout: 3_600_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: { baseURL: BASE_URL, locale: 'it-IT', timezoneId: 'Europe/Rome', actionTimeout: 60_000, navigationTimeout: 60_000, trace: 'off', screenshot: 'off', video: 'off' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    // Emulazione (viewport, tocco, user agent), NON un telefono reale: CPU e rete le rallenta nav.spec.ts.
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
});
