import { describe, expect, it } from 'vitest';
import { addDays } from '@/lib/business-calendar';
import {
  amountsSchema, labels, monthSchema, parseAmount, quota, splitBill, type Amounts,
} from '@/modules/expenses/model';
import type { SalesDay } from '@/modules/sales/coverage';
import { calculateResult, monthData } from '../economics';

type Month = Parameters<typeof calculateResult>[3][number];
const first = '2026-11-01';
const last = '2026-11-30';

// Le vendite giornaliere arrivano in euro, i dati economici della RPC in centesimi.
function day(date: string, gross: number, patch: Partial<SalesDay> = {}): SalesDay {
  const count = gross === 0 ? 0 : 1;
  return {
    day: date, receipts: count, posReceipts: count, manualReceipts: 0, reversedReceipts: 0,
    grossAmount: gross, reversedAmount: 0, netAmount: gross, amountMissing: 0, unitsLinked: count,
    unitsUnlinked: 0, pendingEvents: 0, closureReceipts: count, closureAmount: gross,
    missingReceipts: 0, coverage: 'complete', ...patch,
  };
}

const zero: Amounts = {
  staff: 0, energy: 0, utilities: 0, rent: 0, packaging: 0, fees: 0, maintenance: 0, other: 0,
  food: null, waste: null,
};
const costs: Amounts = {
  ...zero, staff: 792_000, energy: 108_000, rent: 180_000, utilities: 31_000, maintenance: 39_000,
  packaging: 40_000, fees: 80_000, other: 50_000,
};
const days = Array.from({ length: 30 }, (_, i) => day(addDays(first, i), 880));
function month(patch: Partial<Month> = {}): Month {
  return monthData.parse({
    month: first, amounts: costs, estimated: false, tickets: 30, gross: 2_640_000, problems: 0,
    inferred: false, revenue: 2_400_000, lines: 120, priced: 120, food: 696_000,
    waste: 24_000, discards: 4, ...patch,
  });
}
const november = (patch: Partial<Month>) => calculateResult(first, last, days, [month(patch)]);

describe('Costi inseriti dal titolare', () => {
  it.each([
    ['', null], ['  ', null], ['0', 0], ['0,00', 0], ['0.01', 1], ['2,5', 250],
    [' 19,99 ', 1999], ['999999999.99', 99_999_999_999],
  ] as const)('converte «%s» in centesimi e mantiene vuoto distinto da zero', (text, cents) => {
    expect(parseAmount(text)).toBe(cents);
  });

  it.each(['-2', '1e2', '2,001', '5,', '€15', '1.000,00', '1000000000', 'NaN'])('rifiuta «%s»', text => {
    expect(() => parseAmount(text)).toThrow(/importo/i);
  });

  it('accetta categorie nulle, ma rifiuta importi frazionari, voci estranee, revisioni e mesi non validi', () => {
    const current = { month: '2026-11', revision: 1, estimated: false, regime: 'ordinario', amounts: zero };
    expect(monthSchema.parse(current)).toEqual(current);
    for (const patch of [{ month: '2026-13' }, { revision: -1 }, { regime: 'altro' }]) {
      expect(monthSchema.safeParse({ ...current, ...patch }).success).toBe(false);
    }
    for (const patch of [{ staff: 1.5 }, { staff: -1 }, { other: 100_000_000_000 }, { fees: undefined }, { extra: 1 }]) {
      expect(amountsSchema.safeParse({ ...zero, ...patch }).success).toBe(false);
    }
  });

  it.each([28, 29, 30, 31])('ricompone ogni centesimo di %i giorni anche se il valore è inferiore al numero dei giorni', n => {
    for (const amount of [0, 1, 5, 101, 61_000, 99_999_999_999]) {
      const byDay = Array.from({ length: n }, (_, i) => quota(amount, n, i + 1, i + 1));
      expect(byDay.reduce((a, b) => a + b, 0)).toBe(amount);
      expect(quota(amount, n, 1, 14) + quota(amount, n, 15, n)).toBe(amount);
      expect(Math.max(...byDay) - Math.min(...byDay)).toBeLessThanOrEqual(1);
    }
    expect(quota(61_000, 61, 1, 30)).toBe(30_000);
    expect(quota(61_000, 61, 31, 61)).toBe(31_000);
  });
});

describe('Risultato gestionale del periodo', () => {
  it('mantiene il dettaglio delle altre spese senza ricontare energia e personale', () => {
    const r=november({});
    expect(r.expenseDetails).toContainEqual({label:labels.rent,cents:180_000});
    expect(r.expenseDetails).toHaveLength(6);
    expect(r.otherCostsCents).toBe(420_000);
  });
  it('riconcilia il mese del piano con IVA, food cost 29% e risultato 3.600 € dopo tutte le spese', () => {
    const result = november({});
    expect(result).toMatchObject({
      days: 30, verifiedDays: 30, recordedCents: 2_640_000, grossCents: 2_640_000,
      revenueCents: 2_400_000, foodCents: 696_000, foodPct: 29, wasteCents: 24_000,
      staffCents: 792_000, energyCents: 108_000, otherCostsCents: 420_000,
      resultCents: 360_000, resultPct: 15, estimated: true,
    });
    expect(result.months[0]).toMatchObject({ missing: [], partial: false, lines: 120, priced: 120 });
  });

  it('rimuovere la bolletta sospende il risultato. Una bolletta confermata a zero mantiene il calcolo', () => {
    const missing = november({ amounts: { ...costs, energy: null } });
    expect(missing).toMatchObject({ foodPct: 29, energyCents: null, resultCents: null, resultPct: null });
    expect(missing.months[0].missing).toEqual([labels.energy]);
    expect(november({ amounts: { ...costs, energy: 0 } })).toMatchObject({ energyCents: 0, resultCents: 468_000 });
    expect(november({ amounts: null })).toMatchObject({ otherCostsCents: null, staffCents: null, resultCents: null });
  });

  it('conserva il ricavo e sospende il food cost del venduto se una sola riga è senza prezzo', () => {
    const result = november({ priced: 119, food: null });
    expect(result).toMatchObject({ revenueCents: 2_400_000, foodCents: null, foodPct: null, resultCents: null });
    expect(result.months[0].missing).toEqual([labels.food]);
    expect(november({ waste: null })).toMatchObject({ wasteCents: null, foodPct: 29, resultCents: null });
  });

  it('un consuntivo mensile sostituisce le stime di materie e scarti una sola volta, anche per zero', () => {
    const result = november({ amounts: { ...costs, food: 720_000, waste: 0 }, estimated: true });
    expect(result).toMatchObject({ foodCents: 720_000, foodPct: 30, wasteCents: 0, resultCents: 360_000, estimated: true });
    expect(result.months[0]).toMatchObject({ manualFood: true, manualWaste: true, estimated: true });
    expect(result.warnings.join(' ')).toMatch(/provvisori/);
    expect(november({ amounts: { ...zero, food: 0 }, priced: 0, food: null })).toMatchObject({ foodPct: 0 });
  });

  it('se il regime o l’aliquota mancano, conserva gli scontrini ma sospende ricavi netti e percentuali', () => {
    const result = november({ problems: 1, revenue: null });
    expect(result).toMatchObject({
      grossCents: 2_640_000, recordedCents: 2_640_000, revenueCents: null, foodPct: null,
      resultCents: null, resultPct: null,
    });
    expect(result.warnings.join(' ')).toMatch(/IVA/);
    expect(november({ inferred: true }).warnings.join(' ')).toMatch(/ricetta/);
    expect(november({ revenue: 2_640_000 }).resultCents).toBe(600_000); // nessun secondo scorporo
  });

  it('somma i costi prima di calcolare le percentuali e ripartisce solo gli importi mensili fra due mesi', () => {
    const dates = ['2024-02-29', '2024-03-01'];
    const data = [
      month({ month: '2024-02-01', tickets: 1, gross: 11_000, revenue: 10_000, food: 3_000, waste: 40,
        amounts: { ...zero, staff: 2_900, energy: 290 } }),
      month({ month: '2024-03-01', tickets: 1, gross: 33_000, revenue: 30_000, food: 999_999, waste: 80,
        amounts: { ...zero, staff: 6_200, energy: 620, food: 186_000 } }),
    ];
    const result = calculateResult(dates[0], dates[1], [day(dates[0], 110), day(dates[1], 330)], data);
    expect(result).toMatchObject({
      revenueCents: 40_000, foodCents: 9_000, foodPct: 22.5, staffCents: 300, energyCents: 30, wasteCents: 120,
      resultCents: 30_550, resultPct: 76.4,
    });
    expect(result.months.map(m => m.partial)).toEqual([true, true]);
    expect(result.warnings.join(' ')).toMatch(/ripartiti/);
  });

  it('lo storno riduce numero e importo una sola volta', () => {
    const sale = day(first, 150, { receipts: 3, posReceipts: 3, reversedReceipts: 1, reversedAmount: 40,
      netAmount: 110, closureReceipts: 3, closureAmount: 110 });
    const data = month({ amounts: zero, tickets: 2, gross: 11_000, revenue: 10_000, food: 2_000, waste: 0 });
    expect(calculateResult(first, first, [sale], [data])).toMatchObject({
      grossCents: 11_000, revenueCents: 10_000, foodPct: 20, resultCents: 8_000,
    });
  });

  it('distingue la chiusura a zero da un giorno vuoto. Le spese possono produrre una perdita senza percentuale', () => {
    const data = month({ amounts: { ...zero, staff: 3_000 }, tickets: 0, gross: 0, revenue: 0, food: 0,
      waste: 0, lines: 0, priced: 0, discards: 0 });
    expect(calculateResult(first, first, [day(first, 0)], [data])).toMatchObject({
      grossCents: 0, revenueCents: 0, foodPct: null, resultPct: null, resultCents: -100,
    });
    for (const coverage of ['no_data', 'manual', 'open'] as const) {
      expect(calculateResult(first, first, [day(first, 0, { coverage, closureReceipts: null, closureAmount: null })], [data]))
        .toMatchObject({ grossCents: null, recordedCents: null, revenueCents: null, resultCents: null });
    }
  });

  it.each([{ tickets: 29 }, { gross: 2_639_999 }])('rileva una lettura discordante (%j)', patch => {
    const result = november(patch);
    expect(result).toMatchObject({ grossCents: null, revenueCents: null, foodCents: null, resultCents: null });
    expect(result.warnings.join(' ')).toMatch(/cambiate/);
  });

  it.each([{ pendingReturns: 1 }, { missingClosures: 1 }, { pendingEvents: 1 }, { amountMissing: 1 },
    { coverage: 'incomplete' as const }])('non pubblica il risultato se ci sono anomalie di cassa (%j)', patch => {
    const affected = [day(first, 880, patch), ...days.slice(1)];
    expect(calculateResult(first, last, affected, [month()])).toMatchObject({
      revenueCents: null, resultCents: null, resultPct: null,
    });
  });

  it('rifiuta periodi incompleti, importi frazionari e mesi di competenza errati', () => {
    expect(() => calculateResult(first, last, days.slice(1), [month()])).toThrow();
    expect(() => calculateResult(first, last, days, [])).toThrow();
    expect(() => november({ month: '2026-10-01' })).toThrow();
    expect(() => month({ gross: 11.01 })).toThrow();
    expect(() => month({ revenue: Number.MAX_SAFE_INTEGER + 1 })).toThrow();
  });

  it('rileva una giornata duplicata al posto di quella mancante anche con estremi e numero di giorni invariati', () => {
    const duplicate = [...days];
    duplicate[2] = duplicate[1];
    expect(() => calculateResult(first, last, duplicate, [month()])).toThrow(/incompleta/);
  });

  it.each([
    [{ gross: 10_999, tickets: 1 }, { gross: 33_001, tickets: 1 }],
    [{ gross: 11_000, tickets: 2 }, { gross: 33_000, tickets: 0 }],
  ])('intercetta differenze fra mesi che si compensano nel totale del periodo (%j, %j)', (a, b) => {
    const next = '2026-12-01';
    const result = calculateResult(last, next, [day(last, 110), day(next, 330)], [
      month({ ...a, revenue: 10_000 }), month({ ...b, month: next, revenue: 30_000 }),
    ]);
    expect(result).toMatchObject({ recordedCents: 44_000, grossCents: null, revenueCents: null, resultCents: null });
    expect(result.warnings.join(' ')).toMatch(/cambiate/);
  });

  it('distingue la nota sulla provenienza dei costi manuali dalla presenza di importi stimati', () => {
    const result = november({ amounts: { ...costs, food: 696_000, waste: 24_000 }, estimated: false });
    expect(result.warnings.join(' ')).toMatch(/sostituiscono/);
    expect(result).toMatchObject({ estimated: false, resultCents: 360_000 });
  });

  it('la chiusura non trasforma in zero un unico scontrino di importo ignoto', () => {
    const missing = day(first, 0, { receipts: 1, posReceipts: 1, closureReceipts: 1, amountMissing: 1 });
    const result = calculateResult(first, first, [missing], [month({ tickets: 1, gross: 0, problems: 1, revenue: null })]);
    expect(result).toMatchObject({ recordedCents: null, grossCents: null, resultCents: null });
  });
});

it('ripartisce 610 euro tra novembre e dicembre e gestisce gli anni bisestili', () => {
  expect(splitBill(61000,'2026-11-01','2026-12-31')).toEqual([
    {month:'2026-11',days:30,cents:30000},{month:'2026-12',days:31,cents:31000},
  ]);
  expect(splitBill(301,'2024-02-28','2024-03-01').map(p=>p.cents)).toEqual([201,100]);
  expect(()=>splitBill(301,'2025-02-29','2025-03-01')).toThrow();
  expect(()=>splitBill(1,'2024-01-01','2025-01-01')).toThrow();
});
