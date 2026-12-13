import { describe, expect, it } from 'vitest';
import { lotsToReview, plansToCheck } from '../lot-review';
import { lotCountHistorySchema, lotReviewRowSchema, reconcileLotsSchema } from '../schemas';

const product = '7eb533fd-2697-49a2-985a-a127de0badcf';
const first = '6eb533fd-2697-49a2-985a-a127de0badcf';
const second = '5eb533fd-2697-49a2-985a-a127de0badcf';

describe('produzioni da controllare prima del conteggio', () => {
  const line = {
    production_plan_id: first, production_plans: { plan_date: '2026-12-10' }, batch_count: 3, posted_batch_count: 3,
  };
  it('esclude i piani già coperti e le giornate senza dosi', () => {
    expect(plansToCheck([line, { ...line, production_plan_id: second }])).toEqual([]);
    expect(plansToCheck([])).toEqual([]);
  });
  it('somma solo le dosi residue delle singole ricette per giornata', () => {
    expect(plansToCheck([
      line, { ...line, posted_batch_count: 1 }, { ...line, posted_batch_count: 2 },
      { ...line, production_plan_id: second, production_plans: { plan_date: '2026-12-13' }, posted_batch_count: 2 },
    ])).toEqual([
      { id: second, date: '2026-12-13', batches: 1 },
      { id: first, date: '2026-12-10', batches: 3 },
    ]);
  });
  it('include il residuo frazionario prima del conteggio lotti', () => {
    expect(plansToCheck([{ ...line, batch_count: 3.5 }])).toEqual([{ id: first, date: '2026-12-10', batches: 0.5 }]);
  });
  it('una riga incompleta rende la fonte non disponibile', () => {
    expect(() => plansToCheck([{ ...line, posted_batch_count: null }])).toThrow();
    expect(() => plansToCheck([{ ...line, production_plans: null }])).toThrow();
  });
});
const input = {
  product, expected: '3', reason: 'Pesata di fine turno', requestKey: '2eb533fd-2697-49a2-985a-a127de0badcf',
  lots: [{ id: first, expected: '5', counted: '2,0004' }, { id: second, expected: '1', counted: '0' }],
};

describe('conteggio dei lotti', () => {
  it('accetta un residuo con la virgola e permette di esaurire un lotto', () => {
    const value = reconcileLotsSchema.parse(input);
    expect(value.lots.map((row) => row.counted)).toEqual([2.0004, 0]);
  });
  it.each(['', '-1', '1kg', '0.00001', '1e2', '1,2.3', '1000000'])('rifiuta il residuo %s', (counted) => {
    expect(reconcileLotsSchema.safeParse({ ...input, lots: [{ ...input.lots[0], counted }] }).success).toBe(false);
  });
  it('richiede un motivo, una chiave e un solo conteggio per lotto', () => {
    expect(reconcileLotsSchema.safeParse({ ...input, reason: ' ' }).success).toBe(false);
    expect(reconcileLotsSchema.safeParse({ ...input, requestKey: '' }).success).toBe(false);
    expect(reconcileLotsSchema.safeParse({ ...input, lots: [...input.lots, input.lots[0]] }).success).toBe(false);
  });
  it('un articolo senza lotti accetta una sola etichetta completa', () => {
    const addition = { lot: 'L1', expiry: '2026-02-28', quantity: '0,3' };
    const empty = { ...input, lots: [] };
    expect(reconcileLotsSchema.safeParse(empty).success).toBe(false);
    expect(reconcileLotsSchema.parse({ ...empty, addition }).addition?.quantity).toBe(0.3);
    for (const bad of [{ expiry: '2026-02-30' }, { quantity: '0' }, { lot: ' ' }]) {
      expect(reconcileLotsSchema.safeParse({ ...empty, addition: { ...addition, ...bad } }).success).toBe(false);
    }
  });
});

const raw = {
  ingredient_product_id: product, name: 'Latte', supplier_name: null, unit: 'l',
  is_preparation: false, incompatible: false, ledger_quantity: 3, lots_quantity: 3, expired_quantity: 0,
  unattributed_quantity: 0, lots_excess_quantity: 0, missing_quantity: 0, missing_count: 0,
  last_missing_at: null, last_count_at: null, last_reason: null,
  batches: [{ id: first, lot: null, expiry: '2027-01-01', remaining: 3, received: 5, unit: 'l', receivedAt: '2026-12-10T12:00:00Z' }],
};

describe('controllo dei lotti', () => {
  it('lo storico distingue una nuova etichetta da una rettifica completa a zero', () => {
    const entry = lotCountHistorySchema.parse({
      id: product, created_at: '2026-12-10T12:00:00Z', created_by: first, reason: 'Pesata',
      balance: 3, unit: 'l', counts: [
        { id: first, lot: null, expiry: '2026-12-11', unit: 'ml', before: 600, after: 0 },
        { id: second, lot: 'L2', expiry: '2026-12-15', unit: 'l', before: null, after: 1.5 },
      ],
    });
    expect(entry.actor).toBe(first);
    expect(entry.counts.map((row) => [row.before, row.after])).toEqual([[600, 0], [null, 1.5]]);
  });
  it('distingue il consumo senza lotto dalla giacenza oggi priva di lotto', () => {
    const ok = lotReviewRowSchema.parse(raw);
    const consumption = lotReviewRowSchema.parse({ ...raw, missing_count: 1, missing_quantity: 0.0004 });
    const expired = { ...ok, expired: 3 };
    const excess = { ...ok, balance: 2, excess: 1 };
    const untracked = { ...ok, balance: 4, untracked: 1 };
    const items = [ok, consumption, expired, untracked, excess];
    expect(lotsToReview(items, false)).toEqual([excess, expired, consumption, untracked]);
    expect(lotsToReview(items, true)).toEqual([excess, expired, consumption, untracked, ok]);
    expect(consumption.missing).toBe(0.0004);
    expect(consumption.untracked).toBe(0);
  });
  it('una fonte incompleta non viene trattata come zero', () => {
    expect(lotReviewRowSchema.safeParse({ ...raw, missing_count: null }).success).toBe(false);
    expect(lotReviewRowSchema.safeParse({ ...raw, batches: null }).success).toBe(false);
  });
});
