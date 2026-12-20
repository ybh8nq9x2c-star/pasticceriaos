import { describe, expect, it } from 'vitest';
import { addDays, businessDayOf, romeLocalInstant } from '@/lib/business-calendar';
import { PERIOD_REFERENCE, queryPeriod } from '../query-period';

const today = '2026-12-20';
const windowOf = (from: string, to: string = from) => ({ from, to });

describe('Calendario delle consultazioni', () => {
  it.each([
    ['Vendite del 15/08/2026?', '2026-08-15'],
    ['Il 07.11.26 quante fatture?', '2026-11-07'],
    ['Saldo zucchero al 1° febbraio del 2024', '2024-02-01'],
    ['Fatturato del ventinove febbraio 2024', '2024-02-29'],
    ['Vendite di sabato 12 dicembre', '2026-12-12'],
    ['Giacenza al 31-10-25', '2025-10-31'],
    ['Resi al 2025-01-03', '2025-01-03'],
    ['a fine febbraio 2024', '2024-02-29'],
    ['alla fine di novembre', '2026-11-30'],
    ['a inizio marzo 2024', '2024-03-01'],
    ['ordini del 2024/03/31', '2024-03-31'],
    ['tra 3 giorni', '2026-12-23'],
    ['oggi', today], ['l’altro ieri', '2026-12-18'], ['due giorni fa', '2026-12-18'],
    ['sabato scorso', '2026-12-19'], ['lunedì prossimo', '2026-12-21'],
  ])('riconosce una data in «%s»', (t, d) => {
    expect(queryPeriod(t, today)).toEqual({ explicit: true, periods: [windowOf(d)] });
  });

  it.each([
    ['Vendite di giugno', '2026-06-01', '2026-06-30'],
    ['tra il 25/01/2025 e il 28/02/2025', '2025-01-25', '2025-02-28'],
    ['dal 13 maggio', '2026-05-13', today],
    ['dal 7 maggio a fine ottobre 2025', '2025-05-07', '2025-10-31'],
    ['nei prossimi 7 giorni', '2026-12-21', '2026-12-27'],
    ['entro due settimane', today, '2027-01-03'],
    ['gennaio dell’anno scorso', '2025-01-01', '2025-01-31'],
    ['tra gennaio e marzo di quest’anno', '2026-01-01', '2026-03-31'],
    ['gli ultimi 3 giorni di marzo 2024', '2024-03-29', '2024-03-31'],
    ['nel mese di aprile 2024', '2024-04-01', '2024-04-30'],
    ['da giugno ad agosto 2025', '2025-06-01', '2025-08-31'],
    ['Dal 1º giugno al 30 novembre 2026', '2026-06-01', '2026-11-30'],
    ['tra il 2 e il 17 maggio 2025', '2025-05-02', '2025-05-17'],
    ['dal 5 al 17 aprile', '2026-04-05', '2026-04-17'],
    ['fra marzo e maggio 2026, quanti ordini?', '2026-03-01', '2026-05-31'],
    ['dicembre–febbraio 2025', '2024-12-01', '2025-02-28'],
    ['01/07/2026 - 03/09/2026', '2026-07-01', '2026-09-03'],
    ['dal 30 dicembre 2025 al 2 gennaio', '2025-12-30', '2026-01-02'],
    ['nel 2024', '2024-01-01', '2024-12-31'],
    ['quest’anno', '2026-01-01', today],
    ['anno scorso', '2025-01-01', '2025-12-31'],
    ['vendite del 02/2024', '2024-02-01', '2024-02-29'],
    ['nel secondo semestre del 2025', '2025-07-01', '2025-12-31'],
    ['nello scorso trimestre', '2026-07-01', '2026-09-30'],
    ['secondo trimestre 2024', '2024-04-01', '2024-06-30'],
    ['T2 2026', '2026-04-01', '2026-06-30'],
    ['questo trimestre', '2026-10-01', today],
    ['primo semestre 2025', '2025-01-01', '2025-06-30'],
    ['nel semestre giugno–novembre 2026', '2026-06-01', '2026-11-30'],
    ['nei sei mesi fino a novembre 2026', '2026-06-01', '2026-11-30'],
    ['nel semestre fino al 30 novembre 2025', '2025-06-01', '2025-11-30'],
    ['ultimi sei mesi', '2026-07-01', today],
    ['ultimi sei mesi completi', '2026-06-01', '2026-11-30'],
    ['ultimi 12 giorni', '2026-12-09', today],
    ['ultime tre settimane', '2026-11-30', today],
    ['ultime due settimane complete', '2026-11-30', '2026-12-13'],
    ['nella settimana 53 del 2020', '2020-12-28', '2021-01-03'],
    ['questa settimana', '2026-12-14', today],
    ['la settimana scorsa', '2026-12-07', '2026-12-13'],
    ['il weekend scorso', '2026-12-12', '2026-12-13'],
    ['il mese scorso', '2026-11-01', '2026-11-30'],
    ['Produzione dei primi sette giorni di maggio', '2026-05-01', '2026-05-07'],
  ])('risolve «%s» in estremi inclusivi', (t, start, end) => {
    expect(queryPeriod(t, today)).toEqual({ explicit: true, periods: [windowOf(start, end)] });
  });

  it('mantiene l’ordine dei confronti e raggruppa intervalli coordinati', () => {
    expect(queryPeriod('Primo e secondo trimestre 2024', today).periods).toEqual([
      windowOf('2024-01-01', '2024-03-31'), windowOf('2024-04-01', '2024-06-30'),
    ]);
    expect(queryPeriod('Ottobre e settembre 2025, confronta le consegne', today).periods).toEqual([
      windowOf('2025-10-01', '2025-10-31'), windowOf('2025-09-01', '2025-09-30'),
    ]);
    expect(queryPeriod('Da giugno ad agosto e da settembre a novembre 2024. Differenza in punti?', today).periods).toEqual([
      windowOf('2024-06-01', '2024-08-31'), windowOf('2024-09-01', '2024-11-30'),
    ]);
    expect(queryPeriod('Differenza tra il 31 agosto e il 30 settembre?', today).periods).toEqual([
      windowOf('2026-08-31'), windowOf('2026-09-30'),
    ]);
    expect(queryPeriod('Quanto è aumentato il costo da marzo a luglio?', today).periods).toEqual([
      windowOf('2026-03-01', '2026-03-31'), windowOf('2026-07-01', '2026-07-31'),
    ]);
    expect(queryPeriod('Da agosto a novembre quali aperture dal martedì al venerdì?', today).periods)
      .toEqual([windowOf('2026-08-01', '2026-11-30')]);
    expect(queryPeriod('Saldo al 31 agosto e scadenze nei primi quattro giorni di settembre?', today).periods)
      .toEqual([windowOf('2026-08-31'), windowOf('2026-09-01', '2026-09-04')]);
  });

  it('solo un rinvio può essere completato con il contesto', () => {
    expect(queryPeriod('Nello stesso mese?', today).issue).toBe(PERIOD_REFERENCE);
    for (const body of ['Gli stessi prodotti, ma a novvembre', 'Lo stesso trimestre dell’anno scorso', 'Nel semestre']) {
      const result = queryPeriod(body, today);
      expect(result.issue).toBeTruthy();
      expect(result.issue).not.toBe(PERIOD_REFERENCE);
    }
  });

  it.each(['31/02/2024', '39 marzo', '29 febbraio 2025', 'vendite ottobre e 31/09/26', '30/13', '0 marzo', '2025-00-15',
    'dal 20/11/26 al 10/11/26', 'stesso mese', 'nel semestre', 'ultimi giorni', 'settimana 2 del 0001', 'vendite di novvembre', 'quel giorno', 'settimana 53 del 2021',
    'ultimi 0 giorni', 'nei tre mesi', 'terzo semestre', 'nello stesso periodo'])('chiede conferma per «%s»', body => {
    expect(queryPeriod(body, today)).toEqual({ explicit: true, periods: [], issue: expect.any(String) });
  });
  it.each(['2 kg di farina 00', 'Confronta la fattura FT-2026-0031 con l’ordine', 'lotto 07/26', 'DDT 1287/2026',
    'il 15% di 2025 euro', 'venduti 2026 pezzi', 'Debic 6x2', 'solo i fine settimana', 'settimana tipo',
    '3.500 g di burro', 'Confronta il fatturato nelle giornate di apertura'])('ignora codici, filtri o quantità in «%s»', body => {
    expect(queryPeriod(body, today)).toEqual({ explicit: false, periods: [] });
  });

  it.each([['2026-03-29', 23], ['2026-10-25', 25]] as const)('usa la data civile anche al cambio d’ora del %s', (day, length) => {
    const start = Date.parse(romeLocalInstant(day + 'T00:00')!);
    const end = Date.parse(romeLocalInstant(addDays(day, 1) + 'T00:00')!);
    expect((end - start) / 3_600_000).toBe(length);
    expect(queryPeriod('ieri', businessDayOf(new Date(end))).periods).toEqual([windowOf(day)]);
    expect(queryPeriod('oggi', businessDayOf(new Date(end - 1))).periods).toEqual([windowOf(day)]);
  });
  it('gestisce il confine d’anno e la durata dei mesi', () => {
    expect(queryPeriod('questo mese', businessDayOf('2026-12-31T23:00:00Z')).periods).toEqual([windowOf('2027-01-01')]);
    expect(queryPeriod('dicembre', '2027-01-15').periods).toEqual([windowOf('2026-12-01', '2026-12-31')]);
    expect(queryPeriod('un mese fa', '2024-03-31').periods).toEqual([windowOf('2024-02-29')]);
  });
});
