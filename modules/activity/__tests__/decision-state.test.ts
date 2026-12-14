import { describe, expect, it } from 'vitest';
import type { OrderAccount } from '@/modules/customers/quote-types';
import { decisionState, splitPendingSales } from '../decision-state';

const empty = {
  canWrite: true, proposals: [], work: { questions: [], active: 0 }, sales: [],
  queue: { groups: [], source: { state: 'ok' as const, at: '2026-12-14T08:30:00Z' } },
};

describe('Da confermare · contatore e stato della coda', () => {
  it('conta solo le proposte confermabili qui, tenendo separate le altre decisioni', () => {
    const state = decisionState({
      ...empty, work: { questions: [{}], active: 4 }, sales: [{}],
      proposals: [{ status: 'open' }, { status: 'applying' }, { status: 'open', original: 'Telegram' }],
      queue: { ...empty.queue, groups: [{}, {}] },
    });
    expect(state.ready).toBe(1);
    expect(state.label).toContain('1 proposta pronta qui');
    expect(state.label).toContain('1 risposta richiesta');
    expect(state.label).toContain('2 cause da verificare');
    expect(state.label).toContain('Esito da verificare');
  });
  it('un lettore non ha conferme disponibili', () => {
    const result = decisionState({ ...empty, canWrite: false, proposals: [{ status: 'open' }] });
    expect(result.ready).toBe(0);
    expect(result.label).toContain('sola lettura');
  });
  it('mostra il vuoto solo quando si conoscono tutte le fonti', () => {
    expect(decisionState(empty).label).toBe('Nessuna decisione aperta');
    for (const patch of [{ proposals: null }, { work: null }, { sales: null },
      { queue: { groups: [], source: { state: 'partial' as const, at: '', missing: ['lotti'] } } }]) {
      const result = decisionState({ ...empty, ...patch });
      expect(result.label).not.toContain('Nessuna');
      expect(result.source.state).toBe('partial');
    }
    expect(decisionState({ ...empty, proposals: null }).ready).toBeNull();
    const down = decisionState({ ...empty, proposals: null, sales: null, work: null,
      queue: { groups: [], source: { state: 'unavailable', missing: ['lotti'], at: '' } },
    });
    expect(down.source.state).toBe('unavailable');
    expect(down.label).not.toContain('Nessuna');
  });
  it('se una seconda lettura intercetta una conferma in corso, non presume che sia conclusa', () => {
    const result = decisionState({ ...empty, work: { questions: [], active: 1 } });
    expect(result.ready).toBeNull();
    expect(result.source.state).toBe('partial');
  });
  it('distingue le vendite dei ritiri di oggi, arretrati e futuri', () => {
    const accounts = ['15', '14', '13'].map(day => ({ order: { pickupDate: '2026-12-' + day } }) as OrderAccount);
    expect(splitPendingSales(accounts, '2026-12-14')).toEqual({ today: [accounts[1]], past: [accounts[2]], future: [accounts[0]] });
  });
});
