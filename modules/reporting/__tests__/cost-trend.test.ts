import { describe, expect, it } from 'vitest';
import { costTrend, type TrendEvent, type TrendLine } from '../cost-trend';

const SINCE = '2026-11-02T12:00:00.000Z';
const OLD = '2026-10-20T08:00:00.000Z';
const NEW = '2026-12-01T08:00:00.000Z';

const farina: TrendLine = { ingredientProductId: 'f', ingredientName: 'Farina 00', priceUnit: 'kg', unitPrice: 1.2, lineCost: 6 };
const zucchero: TrendLine = { ingredientProductId: 'z', ingredientName: 'Zucchero', priceUnit: 'kg', unitPrice: 1.5, lineCost: 6 };
const event = (id: string, unitPrice: number, recordedAt: string, unit = 'kg'): TrendEvent => ({ ingredientProductId: id, unitPrice, unit, recordedAt });

describe('andamento del costo per porzione: solo con storico confrontabile', () => {
  it('aumento spiegato: ricetta di oggi ai prezzi di allora, con il prezzo che è cambiato', () => {
    const trend = costTrend({
      basePortions: 12, lines: [farina, zucchero], since: SINCE,
      events: [event('f', 1.0, OLD), event('f', 1.2, NEW), event('z', 1.5, OLD)],
    });
    expect(trend).toMatchObject({ kind: 'comparable', direction: 'up', since: SINCE });
    if (trend.kind !== 'comparable') return;
    // Allora: 5 kg × 1,00 + 4 kg × 1,50 = 11,00 € → 0,9167 € a porzione; oggi 12,00 € → 1,00 €.
    expect(trend.previousPerPortion).toBeCloseTo(11 / 12, 10);
    expect(trend.currentPerPortion).toBeCloseTo(1, 10);
    expect(trend.changes).toEqual([{ ingredientProductId: 'f', ingredientName: 'Farina 00', unit: 'kg', from: 1.0, to: 1.2, changedAt: NEW }]);
  });

  it('prezzi invariati nel periodo: «invariato», nessun motivo inventato', () => {
    const trend = costTrend({ basePortions: 12, lines: [farina], since: SINCE, events: [event('f', 1.2, OLD)] });
    expect(trend).toMatchObject({ kind: 'comparable', direction: 'same', changes: [] });
  });

  it('diminuzione: stessa regola, verso opposto', () => {
    const trend = costTrend({ basePortions: 12, lines: [farina], since: SINCE, events: [event('f', 1.5, OLD), event('f', 1.2, NEW)] });
    expect(trend).toMatchObject({ kind: 'comparable', direction: 'down' });
  });

  it('un ingrediente senza prezzo in vigore alla data di riferimento: non confrontabile', () => {
    const trend = costTrend({
      basePortions: 12, lines: [farina, zucchero], since: SINCE,
      events: [event('f', 1.0, OLD), event('f', 1.2, NEW), event('z', 1.5, NEW)],
    });
    expect(trend).toEqual({ kind: 'not_comparable', reason: 'no_history' });
  });

  it('costo di oggi incompleto: nessun confronto', () => {
    const noPrice = { ...zucchero, unitPrice: null, lineCost: null };
    expect(costTrend({ basePortions: 12, lines: [farina, noPrice], since: SINCE, events: [event('f', 1.0, OLD)] }))
      .toEqual({ kind: 'not_comparable', reason: 'cost_incomplete' });
    expect(costTrend({ basePortions: 0, lines: [farina], since: SINCE, events: [event('f', 1.0, OLD)] }).kind).toBe('not_comparable');
  });

  it('unità del prezzo cambiata nel periodo: i due prezzi non si confrontano', () => {
    const trend = costTrend({ basePortions: 12, lines: [farina], since: SINCE, events: [event('f', 0.001, OLD, 'g'), event('f', 1.2, NEW)] });
    expect(trend).toEqual({ kind: 'not_comparable', reason: 'unit_changed' });
  });

  it('una variazione sotto il mezzo centesimo a porzione non si presenta come aumento', () => {
    const trend = costTrend({ basePortions: 1000, lines: [farina], since: SINCE, events: [event('f', 1.19, OLD), event('f', 1.2, NEW)] });
    expect(trend).toMatchObject({ kind: 'comparable', direction: 'same' });
  });
});
