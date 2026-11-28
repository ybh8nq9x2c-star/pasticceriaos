import { describe, it, expect } from 'vitest';
import { sectionSource, settleSources, sourceStampText } from '../source-status';

const at = '2026-11-27T06:43:00Z'; // 07:43 a Roma

describe('source-status: ogni sezione dice fonte e orario', () => {
  it('tutte ok ⇒ «Dati letti alle hh:mm»', () => {
    const s = sectionSource([{ label: 'ordini', ok: true, at }]);
    expect(s.state).toBe('ok');
    expect(sourceStampText(s)).toBe('Dati letti alle 07:43');
  });

  it('una fonte giù su due ⇒ parziale, con cosa manca e l’orario del tentativo', () => {
    const s = sectionSource([
      { label: 'ordini', ok: true, at },
      { label: 'lotti', ok: false, at },
    ]);
    expect(s).toEqual({ state: 'partial', at, missing: ['lotti'] });
    expect(sourceStampText(s)).toBe('Fonte non disponibile: lotti · tentativo delle 07:43 · il resto è aggiornato');
  });

  it('nessuna fonte ⇒ non disponibile (mai un vuoto che sembra vero)', () => {
    const s = sectionSource([{ label: 'banco di oggi', ok: false, at }]);
    expect(s.state).toBe('unavailable');
    expect(sourceStampText(s)).toBe('Fonte non disponibile: banco di oggi · tentativo delle 07:43');
  });

  it('settleSources: valore undefined e lettura ko per la promessa rifiutata', async () => {
    const r = await settleSources(
      { a: Promise.resolve(1), b: Promise.reject(new Error('down')) },
      { a: 'fonte A', b: 'fonte B' },
      () => new Date(at),
    );
    expect(r.values.a).toBe(1);
    expect(r.values.b).toBeUndefined();
    expect(r.reads.a).toEqual({ label: 'fonte A', ok: true, at: new Date(at).toISOString() });
    expect(r.reads.b.ok).toBe(false);
  });
});
