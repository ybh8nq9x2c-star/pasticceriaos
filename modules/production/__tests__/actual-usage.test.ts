import { describe, expect, it } from 'vitest';
import { parseUsage, substituteOptions, usageFor, usageSchema, versionsSchema, type Alternative } from '../actual-usage';

const original = '03000000-0000-4000-8000-000000000001';
const alt = '03000000-0000-4000-8000-000000000002';
const current = {
  recipeId: '03000000-0000-4000-8000-000000000010', name: 'Pane', output: 20,
  fingerprint: 'a'.repeat(32),
  lines: [{ id: original, name: 'Farina', unit: 'g' as const, stockUnit: 'kg' as const, quantity: 600 }],
};
const row = { current, planned: null, total: 3, posted: 1 };
const planned = { ...current, fingerprint: 'b'.repeat(32), lines: [{ ...current.lines[0], quantity: 500 }] };
const products: Alternative[] = [
  { id: original, name: 'Farina', unit: 'kg', base: false },
  { id: alt, name: 'Semola', unit: 'g', base: false },
  { id: 'cream', name: 'Crema', unit: 'g', base: true },
  { id: 'water', name: 'Acqua', unit: 'l', base: false },
];

describe('Dichiarazioni di consumo', () => {
  it('conserva le dosi residue e lascia stimati i campi vuoti', () => {
    const { usage, error, reduced } = usageFor(row);
    expect(error).toBe('');
    expect(reduced).toBe(false);
    expect(usageSchema.parse(parseUsage(JSON.stringify(usage)))).toEqual({
      recipeId: current.recipeId, seen: current.fingerprint, selected: current.fingerprint, batches: 2, lines: [],
    });
  });
  it('le pesate restano totali anche cambiando la frazione di dose', () => {
    const draft = { entries: { [original]: { amount: '1950' } } };
    const [fraction] = versionsSchema.parse([{ ...row, total: 3.6, posted: 0.1 }]);
    expect(usageSchema.parse(usageFor(fraction, draft).usage)).toMatchObject({ batches: 3.5, lines: [{ quantity: 1950 }] });
    expect(usageFor({ ...row, total: 0.3, posted: 0.1 }).usage.batches).toBe(0.2);
  });
  it('richiede una scelta se il ricettario è cambiato', () => {
    const changed = { ...row, planned };
    expect(usageFor(changed).error).toMatch(/Scegli/);
    const { choice, usage, error } = usageFor(changed, { selected: planned.fingerprint });
    expect(choice.lines[0].quantity).toBe(500);
    expect(error).toBe('');
    expect(usage.selected).toBe(planned.fingerprint);
    expect(usage.seen).toBe(current.fingerprint);
    expect(usageFor(changed, { selected: current.fingerprint }).error).toBe('');
  });
  it('impedisce una versione vuota e permette una versione salvata completa', () => {
    const empty = { ...row, planned, current: { ...current, lines: [] } };
    expect(usageFor(empty, { selected: current.fingerprint }).error).toMatch(/ingredienti/);
    expect(usageFor(empty, { selected: planned.fingerprint }).error).toBe('');
  });
  it('distingue la conferma del totale previsto dalla dose ridotta', () => {
    const run = (amount: string) => usageFor(row, { entries: { [original]: { amount } } });
    expect(run('1200').reduced).toBe(false);
    expect(run('1200').usage.lines).toHaveLength(1);
    expect(run('600,5').reduced).toBe(true);
    expect(run('600,5').usage.lines[0].quantity).toBe(600.5);
    expect(run('600,01').error).toMatch(/quattro decimali/);
  });
  it('considera la precisione del totale e del prodotto effettivo', () => {
    const fine = { ...row, current: { ...current, lines: [{ ...current.lines[0], quantity: 10.05 }] } };
    expect(usageFor(fine).error).toBe('');
    expect(usageFor({ ...fine, posted: 2 }).error).toMatch(/quattro decimali/);
    const result = usageFor(fine, { entries: { [original]: { productId: alt, amount: '10,05' } } }, products);
    expect(result.error).toBe('');
    expect(result.usage.lines).toEqual([{ originalId: original, productId: alt, quantity: 10.05, unit: 'g' }]);
  });
  it('esclude unità incompatibili e basi dal menu dei sostituti', () => {
    expect(substituteOptions(products, current.lines[0]).map(p => p.id)).toEqual([alt]);
    expect(substituteOptions(products, { ...current.lines[0], id: 'cream' })).toEqual([]);
  });
  it.each(['', '0', '-1', 'Infinity', '1e3', '2,5,4', '4000kg'])('rifiuta il sostituto con quantità «%s»', amount => {
    expect(usageFor(row, { entries: { [original]: { productId: alt, amount } } }, products).error).toMatch(/quantità/);
  });
  it('richiede il peso del lotto scelto e verifica il residuo in unità di magazzino', () => {
    const lotId = '03000000-0000-4000-8000-000000000022';
    const lots = [{ id: lotId, number: 'F-B', expiry: '2027-01-01', remaining: 0.4, unit: 'kg' as const }];
    const run = (amount: string) => usageFor(row, { entries: { [original]: { amount, lotId } } }, [{ ...products[0], lots }]);
    expect(run('').error).toMatch(/quantità/);
    expect(run('401').error).toMatch(/lotto/);
    expect(run('400').error).toBe('');
    expect(usageSchema.parse(run('400').usage).lines[0].lotId).toBe(lotId);
  });
  it('rifiuta righe duplicate o un invio corrotto', () => {
    const { usage } = usageFor(row, { entries: { [original]: { amount: '500' } } });
    expect(usageSchema.safeParse({ ...usage, lines: [...usage.lines, ...usage.lines] }).success).toBe(false);
    expect(usageSchema.optional().safeParse(parseUsage('null')).success).toBe(false);
    expect(usageSchema.optional().safeParse(parseUsage('{')).success).toBe(false);
    expect(parseUsage(null)).toBeUndefined();
    expect(versionsSchema.parse([row])).toEqual([row]);
  });
});
