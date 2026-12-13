import { describe, expect, it, vi } from 'vitest';
import { addDays, businessToday, businessDayOf } from '../business-calendar';
import { manualSaleAdapter } from '@/modules/sales/adapters';

describe('giorno della pasticceria', () => {
  it.each([
    ['2026-12-31T23:00:00Z', '2027-01-01'],
    ['2026-07-14T22:30:00Z', '2026-07-15'],
    ['2026-07-14T21:59:59Z', '2026-07-14'],
    ['2026-03-29T22:00:00Z', '2026-03-30'],
  ])('%s a Roma', (stamp, day) => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(stamp));
      expect(businessToday()).toBe(day);
      expect(businessDayOf(stamp)).toBe(day);
    } finally { vi.useRealTimers(); }
  });

  it('somma giorni civili anche quando cambia il fuso', () => {
    expect(addDays('2026-03-28', 2)).toBe('2026-03-30');
    expect(addDays('2026-10-24', 2)).toBe('2026-10-26');
  });

  const sale = (soldAt: string) => manualSaleAdapter.toCanonical({
    soldAt, externalSaleId: 'test', lines: [{ externalProductRef: 'pane', quantity: 1 }],
  }).soldAt;

  it('traduce l’ora italiana e conserva gli istanti con fuso esplicito', () => {
    expect(sale('2026-07-15T00:30')).toBe('2026-07-14T22:30:00.000Z');
    expect(sale('2026-12-12T00:30')).toBe('2026-12-11T23:30:00.000Z');
    expect(sale('2026-12-11T23:30:00Z')).toBe('2026-12-11T23:30:00Z');
  });
  it.each(['2026-03-29T02:30', '2026-10-25T02:30', '2026-02-30T09:00'])('rifiuta orari inesistenti o ambigui %s', t => {
    expect(() => sale(t)).toThrow(/ora italiana/);
  });
});
