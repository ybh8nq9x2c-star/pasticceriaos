import { describe, expect, it } from 'vitest';
import { decidePulse, type PulseState } from '../home-pulse-decision';

const EVERY = 8000;
const s0: PulseState = { known: 'a', denied: 0, deniedAt: 0 };

describe('decidePulse', () => {
  it('impronta invariata: nessuna rilettura', () => {
    expect(decidePulse(s0, { kind: 'pulse', pulse: 'a' }, 0, EVERY).refresh).toBe(false);
  });

  it('impronta nuova (piano confermato in chat, vendita POS, scrittura dal sito): rilegge una volta', () => {
    const r = decidePulse(s0, { kind: 'pulse', pulse: 'b' }, 0, EVERY);
    expect(r).toEqual({ state: { known: 'b', denied: 0, deniedAt: 0 }, refresh: true });
    expect(decidePulse(r.state, { kind: 'pulse', pulse: 'b' }, EVERY, EVERY).refresh).toBe(false);
  });

  it('pagina senza impronta: la prima risposta la fissa senza rileggere', () => {
    expect(decidePulse({ ...s0, known: null }, { kind: 'pulse', pulse: 'x' }, 0, EVERY)).toEqual({ state: { known: 'x', denied: 0, deniedAt: 0 }, refresh: false });
  });

  it('rete lenta o guasta (503, timeout): niente, e alla ripresa vede il cambiamento perso', () => {
    let st = s0;
    for (let i = 0; i < 5; i++) {
      const r = decidePulse(st, { kind: 'unavailable' }, i * EVERY, EVERY);
      expect(r.refresh).toBe(false);
      st = r.state;
    }
    expect(decidePulse(st, { kind: 'pulse', pulse: 'c' }, 6 * EVERY, EVERY).refresh).toBe(true);
  });

  it('un solo rifiuto (redirect durante un guasto di Auth) non fa uscire nessuno', () => {
    const r1 = decidePulse(s0, { kind: 'denied' }, 0, EVERY);
    expect(r1.refresh).toBe(false);
    const r2 = decidePulse(r1.state, { kind: 'pulse', pulse: 'a' }, EVERY, EVERY);
    expect(r2.refresh).toBe(false);
    expect(r2.state.denied).toBe(0);
    expect(decidePulse(r2.state, { kind: 'denied' }, 2 * EVERY, EVERY).refresh).toBe(false);
  });

  it('due rifiuti di fila (revoca): rilegge, e il guard del layout decide', () => {
    const r1 = decidePulse(s0, { kind: 'denied' }, 0, EVERY);
    expect(decidePulse(r1.state, { kind: 'denied' }, EVERY, EVERY).refresh).toBe(true);
  });

  it('focus e visibilità insieme non contano come due segnali', () => {
    const r1 = decidePulse(s0, { kind: 'denied' }, 0, EVERY);
    const r2 = decidePulse(r1.state, { kind: 'denied' }, 50, EVERY);
    expect(r2.refresh).toBe(false);
    expect(decidePulse(r2.state, { kind: 'denied' }, EVERY / 2, EVERY).refresh).toBe(true);
  });
});
