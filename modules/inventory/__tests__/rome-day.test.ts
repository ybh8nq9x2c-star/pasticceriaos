import { describe, it, expect } from 'vitest';
import { romeDayStartIso, romeToday } from '../answer';

// V7 «Contati oggi» = da mezzanotte di Roma (stessa funzione dei filtri V4).
describe('inizio di oggi a Roma per «Contati oggi»', () => {
  it('inverno (CET, +1) e a cavallo della mezzanotte', () => {
    expect(romeDayStartIso(romeToday(new Date('2026-11-27T10:00:00Z')))).toBe('2026-11-26T23:00:00.000Z');
    expect(romeDayStartIso(romeToday(new Date('2026-11-27T23:30:00Z')))).toBe('2026-11-27T23:00:00.000Z');
  });
  it('estate (CEST, +2)', () => {
    expect(romeDayStartIso(romeToday(new Date('2026-07-10T08:00:00Z')))).toBe('2026-07-09T22:00:00.000Z');
  });
});
