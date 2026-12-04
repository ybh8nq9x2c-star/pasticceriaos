// =============================================================================
// e2e/helpers/accounts.ts
// Account dei due agenti E2E (pasticceria + fornitore). Email e password NON
// stanno nel repo: si leggono dalle env sotto.
// =============================================================================

import * as path from 'node:path';

// =============================================================================
// Credenziali SOLO da variabili d'ambiente (W0, REMEDIATION_REPORT.md).
// Nessun fallback: le vecchie password erano committate e vanno considerate
// compromesse (ruotate). Se una variabile manca la suite si ferma subito con un
// messaggio esplicito, invece di girare con account sbagliati.
//   E2E_BAKERY_EMAIL   / E2E_BAKERY_PASSWORD    account pasticceria (customer)
//   E2E_SUPPLIER_EMAIL / E2E_SUPPLIER_PASSWORD  account fornitore   (supplier)
// =============================================================================

function requireEnv(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) {
    throw new Error(
      `[e2e] variabile d'ambiente ${name} mancante. ` +
        'Le credenziali E2E si forniscono solo via env / secret store (vedi e2e/README o REMEDIATION_REPORT.md W0).',
    );
  }
  return v;
}

export const BAKERY = {
  email: requireEnv('E2E_BAKERY_EMAIL'),
  password: requireEnv('E2E_BAKERY_PASSWORD'),
  home: '/dashboard',
};

export const SUPPLIER = {
  email: requireEnv('E2E_SUPPLIER_EMAIL'),
  password: requireEnv('E2E_SUPPLIER_PASSWORD'),
  home: '/supplier',
};

export const AUTH_DIR = path.resolve(__dirname, '..', '.auth');
export const BAKERY_STATE = path.join(AUTH_DIR, 'bakery.json');
export const SUPPLIER_STATE = path.join(AUTH_DIR, 'supplier.json');

// ── V7 · profili S3 (seed locale: scripts/e2e/seed.ts). Facoltativi: senza le
// variabili la spec 95 si salta con il motivo, non usa account di ripiego.
function optionalProfile(prefix: string) {
  const email = process.env[`E2E_${prefix}_EMAIL`]?.trim();
  const password = process.env[`E2E_${prefix}_PASSWORD`]?.trim();
  return email && password ? { email, password } : null;
}
export const S3_PROFILES = {
  laboratorio: optionalProfile('LAB'),
  banco: optionalProfile('BANCO'),
  magazzino: optionalProfile('VIEWER'),
  titolare2: optionalProfile('OWNER2'),
};

// Canale WhatsApp (spec 85): titolare di una pasticceria dedicata del seed locale.
export const WHATSAPP_OWNER = optionalProfile('WA');

// Telegram come banco di prova (spec 86): titolare della pasticceria dedicata del seed locale.
export const TELEGRAM_OWNER = optionalProfile('TG');

// Home del mattino (spec 87, misure): titolare e sola lettura della pasticceria dedicata del seed locale.
export const HOME_OWNER = optionalProfile('HOME');
export const HOME_VIEWER = optionalProfile('HOME_VIEWER');

// Persone e accessi (spec 88): titolare di una pasticceria a sé e una persona senza organizzazione, dal seed locale.
export const TEAM_OWNER = optionalProfile('TEAM');
export const TEAM_NEW = optionalProfile('TEAM_NEW');
