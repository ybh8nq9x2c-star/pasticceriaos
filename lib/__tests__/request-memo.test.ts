import { describe, expect, it } from 'vitest';
import { oncePerRequest } from '../request-memo';

const keepTruthy = (v: unknown) => v !== null;

describe('oncePerRequest', () => {
  it('stessa richiesta e stessi cookie: una sola verifica, anche per chiamate in parallelo', async () => {
    const store = {};
    let calls = 0;
    const compute = async () => { calls++; return { org: 'a' }; };
    const [a, b] = await Promise.all([oncePerRequest(store, 'k', compute, keepTruthy), oncePerRequest(store, 'k', compute, keepTruthy)]);
    const c = await oncePerRequest(store, 'k', compute, keepTruthy);
    expect(calls).toBe(1);
    expect(a).toBe(b);
    expect(c).toBe(a);
  });

  it('richieste diverse non condividono nulla', async () => {
    let calls = 0;
    const compute = async () => ++calls;
    expect(await oncePerRequest({}, 'k', compute, keepTruthy)).toBe(1);
    expect(await oncePerRequest({}, 'k', compute, keepTruthy)).toBe(2);
  });

  it('senza richiesta (canale, script) si calcola ogni volta', async () => {
    let calls = 0;
    const compute = async () => ++calls;
    await oncePerRequest(null, 'k', compute, keepTruthy);
    await oncePerRequest(null, 'k', compute, keepTruthy);
    expect(calls).toBe(2);
  });

  it('se i cookie della sessione cambiano nella stessa richiesta si verifica di nuovo', async () => {
    const store = {};
    let calls = 0;
    const compute = async () => ++calls;
    await oncePerRequest(store, 'token-1', compute, keepTruthy);
    await oncePerRequest(store, 'token-2', compute, keepTruthy);
    await oncePerRequest(store, 'token-2', compute, keepTruthy);
    expect(calls).toBe(2);
  });

  it('un esito negativo non si conserva: la chiamata dopo verifica di nuovo', async () => {
    const store = {};
    const answers: (string | null)[] = [null, 'org'];
    let calls = 0;
    const compute = async () => answers[calls++];
    expect(await oncePerRequest(store, 'k', compute, keepTruthy)).toBeNull();
    expect(await oncePerRequest(store, 'k', compute, keepTruthy)).toBe('org');
    expect(await oncePerRequest(store, 'k', compute, keepTruthy)).toBe('org');
    expect(calls).toBe(2);
  });

  it('un errore non si conserva', async () => {
    const store = {};
    let calls = 0;
    const compute = async () => { if (calls++ === 0) throw new Error('rete'); return 'ok'; };
    await expect(oncePerRequest(store, 'k', compute, keepTruthy)).rejects.toThrow('rete');
    expect(await oncePerRequest(store, 'k', compute, keepTruthy)).toBe('ok');
  });
});
