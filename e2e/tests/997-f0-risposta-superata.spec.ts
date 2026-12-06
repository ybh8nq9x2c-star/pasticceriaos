// =============================================================================
// ADR 018 — risposta «lazy» superata (fermo F0 Produzione → Magazzino), desktop: Chromium 1440×900
// (project audit-desktop). Scenari in e2e/helpers/stale-patch-scenarios.ts; telefono nella spec 60-f0-….
// =============================================================================
import { test } from '@playwright/test';
import { BAKERY_STATE } from '../helpers/accounts';
import { desktopNav } from '../helpers/stale-patch';
import { defineStalePatchTests } from '../helpers/stale-patch-scenarios';

test.describe('ADR 018 · desktop', () => {
  test.use({ storageState: BAKERY_STATE });
  defineStalePatchTests(desktopNav);
});
