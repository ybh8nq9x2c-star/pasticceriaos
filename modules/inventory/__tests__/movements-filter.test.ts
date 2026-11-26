import { describe, it, expect } from 'vitest';
import { lenientMovementsFilter, movementsFilterSchema } from '../schemas';
import { nextIsoDay, romeDayStartIso } from '../answer';

const ING = '11111111-1111-4111-8111-111111111111';

describe('movementsFilterSchema — export (stretto)', () => {
  it('accetta prodotto, tipo e periodo validi', () => {
    expect(movementsFilterSchema.parse({ ingredient: ING, tipo: 'manual_adjustment', dal: '2026-11-01', al: '2026-11-26' }))
      .toEqual({ ingredient: ING, tipo: 'manual_adjustment', dal: '2026-11-01', al: '2026-11-26' });
  });

  it('rifiuta parametri sconosciuti, tipi inventati, date impossibili e periodo rovesciato', () => {
    expect(movementsFilterSchema.safeParse({ limit: '100000' }).success).toBe(false);
    expect(movementsFilterSchema.safeParse({ tipo: 'drop table' }).success).toBe(false);
    expect(movementsFilterSchema.safeParse({ dal: '2026-02-30' }).success).toBe(false);
    expect(movementsFilterSchema.safeParse({ ingredient: 'abc' }).success).toBe(false);
    expect(movementsFilterSchema.safeParse({ dal: '2026-11-26', al: '2026-11-01' }).success).toBe(false);
  });
});

describe('lenientMovementsFilter — pagina (indulgente)', () => {
  it('ignora e segnala il parametro non valido, tiene gli altri', () => {
    const r = lenientMovementsFilter({ ingredient: ING, tipo: 'boh', dal: '2026-11-01' });
    expect(r.filter).toEqual({ ingredient: ING, dal: '2026-11-01' });
    expect(r.ignored).toEqual(['tipo']);
  });

  it('periodo rovesciato: lascia cadere «al»', () => {
    const r = lenientMovementsFilter({ dal: '2026-11-26', al: '2026-11-01' });
    expect(r.filter).toEqual({ dal: '2026-11-26' });
    expect(r.ignored).toEqual(['al']);
  });

  it('valori vuoti del form = filtro assente', () => {
    expect(lenientMovementsFilter({ tipo: '', dal: '' })).toEqual({ filter: {}, ignored: [] });
  });
});

describe('confini di giorno a Roma', () => {
  it('inverno (+1) ed estate (+2)', () => {
    expect(romeDayStartIso('2026-11-26')).toBe('2026-11-25T23:00:00.000Z');
    expect(romeDayStartIso('2026-07-15')).toBe('2026-07-14T22:00:00.000Z');
  });

  it('giorni del cambio d\'ora: mezzanotte locale corretta', () => {
    expect(romeDayStartIso('2026-03-29')).toBe('2026-03-28T23:00:00.000Z'); // ora legale dalle 02:00
    expect(romeDayStartIso('2026-10-25')).toBe('2026-10-24T22:00:00.000Z'); // ora solare dalle 03:00
  });

  it('giorno successivo, anche a fine mese/anno', () => {
    expect(nextIsoDay('2026-11-30')).toBe('2026-12-01');
    expect(nextIsoDay('2026-12-31')).toBe('2027-01-01');
  });
});
