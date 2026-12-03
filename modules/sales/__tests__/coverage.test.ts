import { describe, expect, it } from 'vitest';
import { comparePeriods, coverageDetail, isReliable, isUnknown, previousPeriod, summarizePeriod, type DayCoverage, type SalesDay } from '../coverage';

const day = (d: string, coverage: DayCoverage, over: Partial<SalesDay> = {}): SalesDay => ({
  day: d, receipts: 0, posReceipts: 0, manualReceipts: 0, reversedReceipts: 0, grossAmount: 0, reversedAmount: 0, netAmount: 0,
  amountMissing: 0, unitsLinked: 0, unitsUnlinked: 0, pendingEvents: 0, closureReceipts: null, closureAmount: null, missingReceipts: null,
  coverage, ...over,
});

describe('copertura di un giorno di vendite', () => {
  it('zero è zero solo se la cassa lo ha dichiarato; senza dati non è zero', () => {
    const verifiedZero = day('2026-11-29', 'complete', { closureReceipts: 0, closureAmount: 0, missingReceipts: 0 });
    const noData = day('2026-11-30', 'no_data');
    expect(isUnknown(verifiedZero)).toBe(false);
    expect(isReliable(verifiedZero)).toBe(true);
    expect(coverageDetail(verifiedZero)).toMatch(/zero verificato/);
    expect(isUnknown(noData)).toBe(true);
    expect(isReliable(noData)).toBe(false);
    expect(coverageDetail(noData)).toMatch(/non significa che non si sia venduto/);
  });

  it('incompleto dice perché: scontrini non registrati e scontrini mai arrivati', () => {
    const d = day('2026-12-01', 'incomplete', { receipts: 59, pendingEvents: 1, closureReceipts: 61, missingReceipts: 2 });
    expect(coverageDetail(d)).toBe('Dato parziale: 1 scontrino ricevuto ma non registrato; la cassa ne dichiara 2 in più di quelli ricevuti.');
    // Un giorno incompleto SENZA scontrini registrati non si legge come zero.
    expect(isUnknown(day('2026-12-01', 'incomplete', { pendingEvents: 3 }))).toBe(true);
    expect(isUnknown(d)).toBe(false);
  });

  it('incompleto per il solo importo della chiusura', () => {
    expect(coverageDetail(day('2026-12-01', 'incomplete', { receipts: 10, closureReceipts: 10, missingReceipts: 0 }))).toMatch(/totale della chiusura della cassa non coincide/);
  });
});

describe('riepilogo di un periodo', () => {
  const days = [
    day('2026-11-28', 'complete', { receipts: 60, reversedReceipts: 2, grossAmount: 300.1, reversedAmount: 10.05, netAmount: 290.05, unitsLinked: 140, unitsUnlinked: 3 }),
    day('2026-11-29', 'no_data'),
    day('2026-11-30', 'incomplete', { receipts: 20, grossAmount: 100, netAmount: 100, unitsLinked: 40, pendingEvents: 1 }),
    day('2026-12-01', 'unverified', { receipts: 5, grossAmount: 25.5, netAmount: 25.5, unitsLinked: 9, amountMissing: 1 }),
    day('2026-12-02', 'open', { receipts: 3, grossAmount: 12, netAmount: 12, unitsLinked: 4 }),
  ];
  const s = summarizePeriod(days);

  it('somma l\'intero periodo, importi e quantità separati, senza errori di virgola', () => {
    expect(s).toMatchObject({ from: '2026-11-28', to: '2026-12-02', days: 5, receipts: 88, reversedReceipts: 2, grossAmount: 437.6, reversedAmount: 10.05, netAmount: 427.55, units: 196, amountMissing: 1 });
    expect(s.byCoverage).toEqual({ complete: 1, incomplete: 1, unverified: 1, open: 1, no_data: 1, manual: 0 });
  });

  it('ogni debolezza del dato è un\'avvertenza che accompagna il totale', () => {
    expect(s.caveats).toEqual([
      '1 giorno senza dati dalla cassa: non è contato come zero',
      '1 giorno incompleto (scontrini mancanti o non registrati)',
      '1 giorno non verificato con la chiusura della cassa',
      'la giornata di oggi è ancora in corso',
      '1 scontrino senza importo: non è compreso nel totale',
    ]);
    expect(summarizePeriod([days[0]]).caveats).toEqual([]);
  });

  it('periodo vuoto: nessun totale inventato', () => {
    expect(summarizePeriod([])).toMatchObject({ days: 0, receipts: 0, netAmount: 0, caveats: [] });
  });
});

describe('confronto fra periodi omogenei', () => {
  const full = (from: string, n: number, net: number) => summarizePeriod(Array.from({ length: n }, (_, i) => {
    const d = new Date(`${from}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + i);
    return day(d.toISOString().slice(0, 10), 'complete', { receipts: 10, grossAmount: net / n, netAmount: net / n });
  }));

  it('il periodo precedente ha la stessa lunghezza ed è adiacente', () => {
    expect(previousPeriod('2026-11-26', '2026-12-02')).toEqual({ from: '2026-11-19', to: '2026-11-25' });
    expect(previousPeriod('2026-12-01', '2026-12-01')).toEqual({ from: '2026-11-30', to: '2026-11-30' });
  });

  it('calcola differenza e percentuale solo fra periodi affidabili', () => {
    const c = comparePeriods(full('2026-11-26', 7, 770), full('2026-11-19', 7, 700));
    expect(c).toMatchObject({ deltaAmount: 70, deltaPercent: 10 });
    expect(c.note).toContain('2026-11-19 → 2026-11-25');
  });

  it('con un giorno senza dati o incompleto il confronto non si calcola', () => {
    const weak = summarizePeriod([day('2026-11-19', 'no_data'), day('2026-11-20', 'complete', { receipts: 4, grossAmount: 40, netAmount: 40 })]);
    expect(comparePeriods(full('2026-11-26', 2, 100), weak)).toMatchObject({ deltaAmount: null, deltaPercent: null });
    expect(comparePeriods(weak, full('2026-11-17', 2, 100)).note).toMatch(/non calcolato/);
  });

  it('precedente a zero: differenza sì, percentuale no', () => {
    expect(comparePeriods(full('2026-11-26', 2, 100), full('2026-11-24', 2, 0))).toMatchObject({ deltaAmount: 100, deltaPercent: null });
  });
});
