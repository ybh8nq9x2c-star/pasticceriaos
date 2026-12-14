import { describe, expect, it } from 'vitest';
import { legacySalesHref, periodQuery, resolveDay, resolvePeriod, romeToday } from '../period';

const T = '2026-12-02';

describe('periodo di Analytics dai parametri dell\'indirizzo', () => {
  it('predefinito: ultimi 30 giorni, oggi compreso', () => {
    expect(resolvePeriod({}, T)).toEqual({ key: '30g', from: '2026-11-03', to: T, label: 'Ultimi 30 giorni' });
  });
  it('7 giorni, questo mese, mese scorso (anche a gennaio)', () => {
    expect(resolvePeriod({ periodo: '7g' }, T)).toMatchObject({ from: '2026-11-26', to: T });
    expect(resolvePeriod({ periodo: 'mese' }, T)).toMatchObject({ from: '2026-12-01', to: T });
    expect(resolvePeriod({ periodo: 'mese-scorso' }, T)).toMatchObject({ from: '2026-11-01', to: '2026-11-30' });
    expect(resolvePeriod({ periodo: 'mese-scorso' }, '2027-01-05')).toMatchObject({ from: '2026-12-01', to: '2026-12-31' });
  });
  it('periodo scelto a mano; date impossibili, invertite, future o oltre un anno tornano al predefinito', () => {
    expect(resolvePeriod({ dal: '2026-10-01', al: '2026-10-15' }, T)).toMatchObject({ key: 'personalizzato', from: '2026-10-01', to: '2026-10-15' });
    for (const bad of [{ dal: '2026-10-15', al: '2026-10-01' }, { dal: '2026-02-30', al: '2026-03-02' }, { dal: '2026-11-01', al: '2026-12-25' }, { dal: '2025-01-01', al: '2026-12-01' }, { dal: 'x', al: 'y' }]) {
      expect(resolvePeriod(bad, T).key, JSON.stringify(bad)).toBe('30g');
    }
  });
  it('il giorno del dettaglio vale solo dentro il periodo', () => {
    const p = resolvePeriod({ periodo: '7g' }, T);
    expect(resolveDay('2026-11-30', p)).toBe('2026-11-30');
    expect(resolveDay('2026-11-01', p)).toBeNull();
    expect(resolveDay('domani', p)).toBeNull();
    expect(resolveDay(undefined, p)).toBeNull();
  });
  it('l\'indirizzo conserva periodo, giorno e pagina', () => {
    expect(periodQuery(resolvePeriod({}, T))).toBe('');
    expect(periodQuery(resolvePeriod({ periodo: '7g' }, T), { giorno: '2026-11-30', pagina: 2 })).toBe('?periodo=7g&giorno=2026-11-30&pagina=2');
    expect(periodQuery(resolvePeriod({ dal: '2026-10-01', al: '2026-10-15' }, T))).toBe('?dal=2026-10-01&al=2026-10-15');
  });
  it('oggi è il giorno di Roma, non quello UTC', () => {
    expect(romeToday(new Date('2026-12-02T23:30:00Z'))).toBe('2026-12-03');
    expect(romeToday(new Date('2026-07-01T21:59:00Z'))).toBe('2026-07-01');
    expect(romeToday(new Date('2026-07-01T22:00:00Z'))).toBe('2026-07-02');
  });
});

describe('vecchi indirizzi di /sales', () => {
  it('senza parametri: la sezione Vendite di Analytics', () => {
    expect(legacySalesHref({}, T)).toBe('/analytics?vista=conti#vendite');
  });
  it('conserva periodo e giorno', () => {
    expect(legacySalesHref({ periodo: '7g' }, T)).toBe('/analytics?periodo=7g#vendite');
    expect(legacySalesHref({ giorno: '2026-11-30' }, T)).toBe('/analytics?giorno=2026-11-30#giorno');
    // Un giorno fuori dal periodo predefinito si apre da solo, non sparisce.
    expect(legacySalesHref({ giorno: '2026-08-10' }, T)).toBe('/analytics?dal=2026-08-10&al=2026-08-10&giorno=2026-08-10#giorno');
  });
  it('parametri estranei o ostili non finiscono nell\'indirizzo', () => {
    expect(legacySalesHref({ giorno: '//evil.example', next: 'https://evil.example', periodo: ['7g', '30g'] }, T)).toBe('/analytics?vista=conti#vendite');
  });
});
