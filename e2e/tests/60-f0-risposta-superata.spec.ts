// =============================================================================
// ADR 018 — risposta «lazy» superata (fermo F0 Produzione → Magazzino), telefono: iPhone 14 su WebKit
// (project audit-mobile). Scenari in e2e/helpers/stale-patch-scenarios.ts; desktop nella spec 997.
// Prova rossa: la stessa spec su una copia dell'app con il reducer originale
// (`node scripts/patches/next-stale-server-patch.mjs --revert <copia>`), vedi l'ADR.
// =============================================================================
import { test } from '@playwright/test';
import { BAKERY_STATE } from '../helpers/accounts';
import { mobileNav } from '../helpers/stale-patch';
import { defineStalePatchTests } from '../helpers/stale-patch-scenarios';

test.describe('ADR 018 · telefono', () => {
  test.use({ storageState: BAKERY_STATE });
  defineStalePatchTests(mobileNav);
});
