// P7 (Chiusura P0): autorizzazione del job scadenze fail-closed.
import { describe, expect, it } from 'vitest';
import { CRON_SECRET_MIN_LENGTH, checkCronSecret, expiryDedupKey } from '../../supabase/functions/_shared/cron-auth';

const secret = 's'.repeat(CRON_SECRET_MIN_LENGTH);

describe('checkCronSecret', () => {
  it('segreto non configurato o corto ⇒ misconfigured, qualunque header (prima: via libera)', () => {
    expect(checkCronSecret(undefined, null)).toBe('misconfigured');
    expect(checkCronSecret('', 'x')).toBe('misconfigured');
    expect(checkCronSecret('corto', 'corto')).toBe('misconfigured');
  });
  it('header assente o diverso ⇒ unauthorized; uguale ⇒ ok', () => {
    expect(checkCronSecret(secret, null)).toBe('unauthorized');
    expect(checkCronSecret(secret, `${secret}x`)).toBe('unauthorized');
    expect(checkCronSecret(secret, 't'.repeat(CRON_SECRET_MIN_LENGTH))).toBe('unauthorized');
    expect(checkCronSecret(secret, secret)).toBe('ok');
  });
  it('chiave di deduplica per giorno', () => {
    expect(expiryDedupKey('2026-11-28')).toBe('expiry-alerts:2026-11-28');
  });
});
