import { describe, it, expect } from 'vitest';
import { bakeryContactHref, classifyPortalError, PORTAL_PROBLEM_COPY } from '../access';
import { PortalTokenError } from '@/lib/portal-token-error';
import { BusinessRuleError, ConfigurationError, NotFoundError } from '@/lib/errors';

const payload = { supplierId: 's1', organizationId: 'o1', tokenVersion: 2 };

describe('UX-25 · link scaduto ≠ disservizio', () => {
  it('scaduto: firma valida ⇒ si sa di quale pasticceria è', () => {
    expect(classifyPortalError(new PortalTokenError('expired', 'x', payload))).toEqual({ problem: 'expired', payload });
  });
  it('firma, scope, forma sbagliati ⇒ non valido, e nessun payload esce', () => {
    for (const r of ['signature', 'malformed', 'scope', 'payload'] as const) {
      expect(classifyPortalError(new PortalTokenError(r, 'x', payload))).toEqual({ problem: 'invalid', payload: null });
    }
  });
  it('fornitore disattivato o link sostituito ⇒ revocato', () => {
    expect(classifyPortalError(new NotFoundError('Fornitore')).problem).toBe('revoked');
    expect(classifyPortalError(new BusinessRuleError('Link revocato')).problem).toBe('revoked');
  });
  it('configurazione o database giù ⇒ disservizio, non «link scaduto»', () => {
    expect(classifyPortalError(new ConfigurationError('manca il segreto')).problem).toBe('unavailable');
    expect(classifyPortalError(new Error('fetch failed')).problem).toBe('unavailable');
    expect(PORTAL_PROBLEM_COPY.unavailable.body).toContain('Non è un problema del tuo link');
  });
  it('contatto: mailto solo con un’email valida', () => {
    const href = bakeryContactHref('ordini@pasticceria.example.test', 'expired', 'Molino');
    expect(href).toMatch(/^mailto:ordini@pasticceria\.example\.test\?subject=Link%20al%20portale/);
    expect(bakeryContactHref(null, 'expired')).toBeNull();
    expect(bakeryContactHref('non un indirizzo', 'expired')).toBeNull();
    expect(bakeryContactHref('a@b.c"><script>', 'expired')).toBeNull();
  });
});

import { portalLineResidual } from '../residual';
describe('UX-25 · residuo leggibile', () => {
  it('ordinati 25, registrati 20 ⇒ restano 5; mai negativo se arriva di più', () => {
    expect(portalLineResidual({ quantity: 25, received: 20 })).toEqual({ ordered: 25, received: 20, remaining: 5 });
    expect(portalLineResidual({ quantity: 10, received: 12 })).toEqual({ ordered: 10, received: 12, remaining: 0 });
    expect(portalLineResidual({ quantity: 0.3, received: 0.1 }).remaining).toBe(0.2);
  });
});

describe('UX-25 · residuo per intero', () => {
  it('ordinati 1,0004 kg, registrati 1 ⇒ restano 0,0004 (al millesimo la riga risultava chiusa)', () => {
    expect(portalLineResidual({ quantity: 1.0004, received: 1 })).toEqual({ ordered: 1.0004, received: 1, remaining: 0.0004 });
    // Ne manca 0,0001: chiusa, come per il database (c_eps della chiusura dell'ordine).
    expect(portalLineResidual({ quantity: 1, received: 0.9999 }).remaining).toBe(0);
  });
});
