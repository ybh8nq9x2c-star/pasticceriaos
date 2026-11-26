import { describe, it, expect } from 'vitest';
import { summarizeBulkSend, type BulkSendItemResult } from '../bulk-send';

const r = (outcome: BulkSendItemResult['outcome']): BulkSendItemResult => ({
  orderId: crypto.randomUUID(),
  outcome,
});

describe('summarizeBulkSend', () => {
  it('conta solo i recapiti attestati come "inviati"', () => {
    const s = summarizeBulkSend([r('delivered'), r('delivered'), r('delivered')]);
    expect(s.delivered).toBe(3);
    expect(s.manual).toBe(0);
    expect(s.errored).toBe(0);
    expect(s.message).toBe('3 email inviate');
  });

  it('NON conta pending/failed/manual tra gli inviati e li tiene distinti (UX-08)', () => {
    const s = summarizeBulkSend([r('delivered'), r('manual'), r('failed'), r('pending')]);
    expect(s.delivered).toBe(1); // solo quello davvero recapitato
    expect(s.failed).toBe(1);    // failed NON si riduce a manual
    expect(s.manual).toBe(1);
    expect(s.pending).toBe(1);
    expect(s.errored).toBe(0);
    expect(s.message).toBe('1 email inviata · 1 invio non riuscito · 1 da inviare a mano · 1 invio da verificare');
  });

  it('riporta gli errori come "non elaborati" (restano bozza)', () => {
    const s = summarizeBulkSend([r('delivered'), r('error'), r('error')]);
    expect(s.delivered).toBe(1);
    expect(s.errored).toBe(2);
    expect(s.message).toBe('1 email inviata · 2 non elaborati');
  });

  it('compone tutte le categorie nel messaggio', () => {
    const s = summarizeBulkSend([r('delivered'), r('manual'), r('error')]);
    expect(s.message).toBe('1 email inviata · 1 da inviare a mano · 1 non elaborato');
  });

  it('usa il singolare per un solo ordine', () => {
    expect(summarizeBulkSend([r('delivered')]).message).toBe('1 email inviata');
    expect(summarizeBulkSend([r('failed'), r('failed')]).message).toBe('2 invii non riusciti');
    expect(summarizeBulkSend([r('error')]).message).toBe('1 non elaborato');
  });

  it('lista vuota → nessuna finzione di successo', () => {
    const s = summarizeBulkSend([]);
    expect(s.delivered).toBe(0);
    expect(s.manual).toBe(0);
    expect(s.failed).toBe(0);
    expect(s.pending).toBe(0);
    expect(s.errored).toBe(0);
    expect(s.message).toBe('Nessun ordine elaborato.');
  });

  it('zero recapitati ma tutti manuali → mai "0 inviati", solo la verità', () => {
    const s = summarizeBulkSend([r('manual'), r('failed')]);
    expect(s.delivered).toBe(0);
    expect(s.message).toBe('1 invio non riuscito · 1 da inviare a mano');
    expect(s.message).not.toContain('inviat');
  });
});
