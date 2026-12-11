import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isServerToServerRoute, SERVER_TO_SERVER_PREFIXES } from '../server-routes';

describe('eccezioni dichiarate al gate di sessione (W5)', () => {
  it('i webhook POS e Telegram sono server-to-server; le API POS di sessione NO', () => {
    expect(isServerToServerRoute('/api/webhooks/mipos')).toBe(true);
    expect(isServerToServerRoute('/api/webhooks/telegram')).toBe(true);
    expect(isServerToServerRoute('/api/pos/dry-run')).toBe(false);
    expect(isServerToServerRoute('/api/pos/replay-event/x')).toBe(false);
    expect(isServerToServerRoute('/dashboard')).toBe(false);
    expect(isServerToServerRoute('/api/webhooksX')).toBe(false);
  });

  it('il matcher statico di middleware.ts esclude ESATTAMENTE le eccezioni dichiarate', () => {
    const src = readFileSync(resolve(__dirname, '../../middleware.ts'), 'utf8');
    const matcher = src.match(/'(\/\(\(\?!.*?\)\.\*\))'/)?.[1];
    expect(matcher).toBeTruthy();
    const re = new RegExp(`^${matcher}$`);
    for (const p of SERVER_TO_SERVER_PREFIXES) {
      expect(re.test(`${p}mipos`)).toBe(false); // escluso dal middleware
      expect(re.test(`${p}telegram`)).toBe(false);
    }
    expect(re.test('/api/pos/dry-run')).toBe(true); // resta sotto il gate
    expect(re.test('/dashboard')).toBe(true);
  });

  it('esclude SOLO /manifest.webmanifest (il manifest PWA di app/manifest.ts), non i percorsi che lo prolungano', () => {
    const src = readFileSync(resolve(__dirname, '../../middleware.ts'), 'utf8');
    // Valore della stringa come lo riceve Next: nel sorgente `\\.` è scritto con la barra raddoppiata.
    const matcher = src.match(/'(\/\(\(\?!.*?\)\.\*\))'/)?.[1]?.replace(/\\\\/g, '\\');
    expect(matcher).toBeTruthy();
    const re = new RegExp(`^${matcher}$`);
    expect(re.test('/manifest.webmanifest')).toBe(false); // escluso dal middleware
    expect(re.test('/manifest.webmanifestx')).toBe(true); // resta sotto il gate
    expect(re.test('/manifest.webmanifest/x')).toBe(true);
  });
});
