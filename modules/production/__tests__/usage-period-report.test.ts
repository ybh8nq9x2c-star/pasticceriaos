import { describe, expect, it, vi } from 'vitest';
import { parseUsageFilter, usageHistorySchema, usageSummarySchema } from '../usage-period-schemas';
import { readUsageHistory } from '../usage-period-repository';
import { createClient } from '@/lib/supabase/server';

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

const id = 'a0000000-0000-4000-8000-000000000001';
const other = 'a0000000-0000-4000-8000-000000000002';
const now = new Date('2026-03-31T22:15:00Z');

describe('Intervalli dei consumi di produzione', () => {
  it.each([['7', '2026-03-26'], ['30', '2026-03-03'], ['90', '2026-01-02']])(
    '%s giorni compreso oggi a Roma', (giorni, from) => {
      expect(parseUsageFilter({ giorni }, now).period).toEqual({ from, to: '2026-04-01' });
    },
  );

  it('accetta un solo giorno e tutti i 366 giorni di un anno bisestile', () => {
    expect(parseUsageFilter({ dal: '2024-02-29', al: '2024-02-29' }).period?.from).toBe('2024-02-29');
    expect(parseUsageFilter({ dal: '2024-01-01', al: '2024-12-31' }).period?.to).toBe('2024-12-31');
  });

  it.each([
    { dal: '2026-02-29', al: '2026-03-01' }, { dal: '2024-01-01', al: '2025-01-01' },
    { dal: '2026-04-02', al: '2026-04-01' }, { dal: '2026-04-01' },
    { giorni: '1' }, { pagina: '0' }, { plan_id: 'piano' }, { plan_id: id, giorni: '7' },
  ])('rifiuta il filtro ambiguo o non valido %o', raw => expect(() => parseUsageFilter(raw)).toThrow());
});

const summary = { id, name: 'Farina', unit: 'kg', entries: 3, expected: 8, posted: 8 };
describe('Scarti per ingrediente', () => {
  it('distingue la compensazione degli scarti dalle dosi stimate', () => {
    const [row] = usageSummarySchema.parse([{
      ...summary, declared: 2, compared: 5, actual: 5, absolute_difference: 0.6,
    }]);
    expect(row.comparison).toEqual({ expected: 5, actual: 5, net: 0, absolute: 0.6 });
    expect(row.estimated).toBe(3);
  });

  it('senza dichiarazioni lo scarto resta sconosciuto', () => {
    const [row] = usageSummarySchema.parse([{
      ...summary, declared: 0, compared: null, actual: null, absolute_difference: null,
    }]);
    expect(row.comparison).toBeNull();
    expect(row.estimated).toBe(8);
    expect(() => usageSummarySchema.parse([{ ...summary, declared: 1 }])).toThrow();
  });

  it('tiene separati i due prodotti di una sostituzione anche se le unità sono diverse', () => {
    const [original, replacement] = usageSummarySchema.parse([
      { ...summary, posted: 6, declared: 1, compared: 2, actual: 0, absolute_difference: 2 },
      { id: other, name: 'Farina 00', unit: 'g', entries: 1, expected: 0, posted: 1800,
        declared: 1, compared: 0, actual: 1800, absolute_difference: 1800 },
    ]);
    expect(original.comparison?.net).toBe(-2);
    expect(replacement.comparison?.net).toBe(1800);
    expect(replacement.unit).toBe('g');
  });
});

const record = {
  id, posted_at: '2026-03-29T13:00:00+00:00', plan_id: null, batches: 2,
  version_used: {
    name: 'Pane', output: 1, outputUnit: 'pz', fingerprint: '1'.repeat(32),
    lines: [{ id, name: 'Farina', quantity: 0.5, unit: 'kg' }],
  },
  usage_lines: [{
    original_id: id, original_name: 'Farina', original_unit: 'kg', expected: 1,
    product_id: other, product_name: 'Farina 00', unit: 'g', used: 980, measured: true,
  }],
};

function mockHistory(count: number) {
  const query = {
    from: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(), gte: vi.fn().mockReturnThis(), lt: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(), range: vi.fn().mockResolvedValue({ data: Array(count).fill(record), error: null }),
  };
  vi.mocked(createClient).mockResolvedValue(query as unknown as Awaited<ReturnType<typeof createClient>>);
  return query;
}

describe('Storico delle ricette', () => {
  it('mantiene la distinta per dose, il previsto per due dosi e lo scarico dichiarato', () => {
    const [receipt] = usageHistorySchema.parse([record]);
    expect(receipt.version.lines[0]).toMatchObject({ name: 'Farina', quantity: 0.5, unit: 'kg' });
    expect(receipt.version.outputUnit).toBe('pz');
    expect(receipt.lines[0]).toMatchObject({ expected: 1, productName: 'Farina 00', used: 980, unit: 'g', measured: true });
  });

  it('usa i confini di Roma anche nei giorni di 23 ore e segnala la pagina successiva', async () => {
    const query = mockHistory(26);
    const history = await readUsageHistory(id, parseUsageFilter({ dal: '2026-03-29', al: '2026-03-29', pagina: '2' }));
    expect(query.eq).toHaveBeenCalledWith('organization_id', id);
    expect(query.gte).toHaveBeenCalledWith('posted_at', '2026-03-28T23:00:00.000Z');
    expect(query.lt).toHaveBeenCalledWith('posted_at', '2026-03-29T22:00:00.000Z');
    expect(query.order.mock.calls).toEqual([['posted_at', { ascending: false }], ['id', { ascending: false }]]);
    expect(query.range).toHaveBeenCalledWith(25, 50);
    expect(history.rows).toHaveLength(25);
    expect(history.hasNext).toBe(true);
  });

  it('limita la lettura al piano richiesto senza escludere scarichi vecchi', async () => {
    const query = mockHistory(25);
    const result = await readUsageHistory(id, parseUsageFilter({ plan_id: other }));
    expect(query.eq).toHaveBeenCalledWith('plan_id', other);
    expect(query.gte).not.toHaveBeenCalled();
    expect(query.lt).not.toHaveBeenCalled();
    expect(result.hasNext).toBe(false);
  });
});
