import { describe, expect, it } from 'vitest';
import { salesPeriod } from '../sales-period';

// Mercoledì 2 dicembre 2026.
const T = '2026-12-02';

describe('periodo delle vendite detto a parole', () => {
  it('senza periodo è oggi, e lo dichiara', () => {
    expect(salesPeriod('quanto abbiamo venduto', T)).toEqual({ from: T, to: T, label: 'oggi' });
  });
  it('ieri e l\'altro ieri', () => {
    expect(salesPeriod('vendite di ieri', T)).toEqual({ from: '2026-12-01', to: '2026-12-01', label: 'ieri' });
    expect(salesPeriod('vendite dell altro ieri', T)).toMatchObject({ from: '2026-11-30', to: '2026-11-30' });
    expect(salesPeriod('scontrini di ieri l altro', T)).toMatchObject({ from: '2026-11-30', to: '2026-11-30' });
  });
  it('questa settimana parte da lunedì e arriva a oggi; la scorsa è intera', () => {
    expect(salesPeriod('quanto abbiamo venduto questa settimana', T)).toMatchObject({ from: '2026-11-30', to: T });
    expect(salesPeriod('vendite della settimana scorsa', T)).toMatchObject({ from: '2026-11-23', to: '2026-11-29' });
    // Di lunedì «questa settimana» è il solo lunedì; di domenica sono sette giorni.
    expect(salesPeriod('questa settimana', '2026-11-30')).toMatchObject({ from: '2026-11-30', to: '2026-11-30' });
    expect(salesPeriod('questa settimana', '2026-12-06')).toMatchObject({ from: '2026-11-30', to: '2026-12-06' });
  });
  it('questo mese fino a oggi; il mese scorso intero, anche a cavallo d\'anno', () => {
    expect(salesPeriod('vendite di questo mese', T)).toMatchObject({ from: '2026-12-01', to: T });
    expect(salesPeriod('vendite del mese scorso', T)).toEqual({ from: '2026-11-01', to: '2026-11-30', label: 'novembre 2026' });
    expect(salesPeriod('mese scorso', '2027-01-10')).toEqual({ from: '2026-12-01', to: '2026-12-31', label: 'dicembre 2026' });
    expect(salesPeriod('mese scorso', '2028-03-05')).toMatchObject({ from: '2028-02-01', to: '2028-02-29' });
  });
  it('un mese nominato è il più recente non futuro', () => {
    expect(salesPeriod('vendite di ottobre', T)).toEqual({ from: '2026-10-01', to: '2026-10-31', label: 'ottobre 2026' });
    expect(salesPeriod('vendite di dicembre', T)).toEqual({ from: '2026-12-01', to: T, label: 'dicembre 2026' });
    expect(salesPeriod('vendite di marzo', '2027-01-10')).toMatchObject({ from: '2026-03-01', to: '2026-03-31' });
  });
  it('ultimi N giorni comprendono oggi, con un tetto', () => {
    expect(salesPeriod('vendite degli ultimi 7 giorni', T)).toEqual({ from: '2026-11-26', to: T, label: 'ultimi 7 giorni' });
    expect(salesPeriod('ultimi 999 giorni', T)).toMatchObject({ label: 'ultimi 366 giorni' });
  });
});
