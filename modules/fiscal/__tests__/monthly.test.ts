import { describe, expect, it } from 'vitest';
import { VAT_ESTIMATE_NOTE, buildMonthlyVat, lastMonths, monthName, monthlyVatText, monthlyVatWarnings, type VatMonthlyRow } from '../monthly';

const row = (r: Partial<VatMonthlyRow> & { side: string }): VatMonthlyRow => ({
  month: '2026-11-01', vatRate: null, vatNature: null, gross: null, taxable: null, tax: null, items: 0, recipeRateGross: 0, ...r,
});

const november: VatMonthlyRow[] = [
  row({ side: 'sales', vatRate: 10, gross: 11000, items: 400, recipeRateGross: 1100 }),
  row({ side: 'sales', vatRate: 4, gross: 1040, items: 90 }),
  row({ side: 'sales', vatRate: 22, gross: 122, items: 10 }),
  row({ side: 'sales_missing', gross: 35.5, items: 7 }),
  row({ side: 'sales_receipts', gross: 12197.5, items: 300 }),
  row({ side: 'purchases', vatRate: 10, taxable: 2000, tax: 200, items: 3 }),
  row({ side: 'purchases', vatRate: 22, taxable: 500, tax: 110, items: 2 }),
  row({ side: 'purchases', vatRate: 0, vatNature: 'N6.9', taxable: 300, tax: 0, items: 1 }),
  row({ side: 'purchases_missing', taxable: 80, items: 2 }),
  row({ side: 'purchases_docs', items: 5 }),
  row({ side: 'purchases_mismatch', items: 1 }),
];

describe('riepilogo IVA mensile', () => {
  it('ordinario: scorporo per aliquota al centesimo, IVA acquisti dai documenti, differenza', () => {
    const [m] = buildMonthlyVat(november, ['2026-11-01'], 'ordinario');
    // 11.000 ÷ 1,10 = 10.000 → IVA 1.000; 1.040 ÷ 1,04 = 1.000 → IVA 40; 122 ÷ 1,22 = 100 → IVA 22
    expect(m.sales.byRate.map((r) => [r.vatRate, r.taxableCents, r.vatCents])).toEqual([[4, 100000, 4000], [10, 1000000, 100000], [22, 10000, 2200]]);
    expect(m.sales.vatCents).toBe(106200);
    expect(m.sales.grossCents).toBe(1216200);
    expect(m.sales.missingLines).toBe(7);
    expect(m.sales.receiptsTotalCents).toBe(1219750);
    expect(m.purchases.vatCents).toBe(31000);
    expect(m.purchases.taxableCents).toBe(280000);
    expect(m.purchases.reverseChargeTaxableCents).toBe(30000);
    expect(m.balanceCents).toBe(106200 - 31000);
  });

  it('scorporo con resto: imponibile e IVA sommano sempre all’incasso', () => {
    const [m] = buildMonthlyVat([row({ side: 'sales', vatRate: 10, gross: 100, items: 1 }), row({ side: 'sales', vatRate: 22, gross: 0.99, items: 1 })], ['2026-11-01'], 'ordinario');
    // 100 ÷ 1,10 = 90,909… → 90,91 e IVA 9,09
    expect(m.sales.byRate[0]).toMatchObject({ taxableCents: 9091, vatCents: 909 });
    for (const r of m.sales.byRate) expect(r.taxableCents + r.vatCents).toBe(r.grossCents);
  });

  it('forfettario: nessuna IVA sulle vendite e nessuna differenza; l’IVA degli acquisti resta', () => {
    const [m] = buildMonthlyVat(november, ['2026-11-01'], 'forfettario');
    expect(m.sales.vatCents).toBe(0);
    expect(m.sales.taxableCents).toBe(m.sales.grossCents);
    expect(m.balanceCents).toBeNull();
    expect(m.purchases.vatCents).toBe(31000);
    const text = monthlyVatText(m, 'forfettario').join('\n');
    expect(text).toContain('le vendite non hanno IVA');
    expect(text).toContain('è un costo');
    expect(text).not.toContain('Differenza');
  });

  it('regime non indicato: nessuna cifra d’IVA sulle vendite viene detta', () => {
    const [m] = buildMonthlyVat(november, ['2026-11-01'], null);
    expect(m.balanceCents).toBeNull();
    const text = monthlyVatText(m, null);
    expect(text).toHaveLength(1);
    expect(text[0]).toContain('regime IVA non è indicato');
  });

  it('nota di credito: imponibile e imposta negativi riducono il mese', () => {
    const [m] = buildMonthlyVat([
      row({ side: 'purchases', vatRate: 10, taxable: 1000, tax: 100, items: 1 }),
      row({ side: 'purchases', vatRate: 10, taxable: -200, tax: -20, items: 1 }),
      row({ side: 'purchases_docs', items: 2 }),
    ], ['2026-11-01'], 'ordinario');
    expect(m.purchases.byRate).toEqual([{ vatRate: 10, vatNature: null, taxableCents: 80000, vatCents: 8000, documents: 2 }]);
    expect(m.balanceCents).toBe(-8000);
    expect(monthlyVatText(m, 'ordinario').join('\n')).toContain('80,00 € in più sugli acquisti');
  });

  it('avvisi: ciò che resta fuori è sempre detto, e la nota di stima chiude il testo', () => {
    const [m] = buildMonthlyVat(november, ['2026-11-01'], 'ordinario');
    const warnings = monthlyVatWarnings(m, 'ordinario').join('\n');
    expect(warnings).toContain('7 righe di scontrino non sono comprese');
    expect(warnings).toContain('aliquota è quella della ricetta');
    expect(warnings).toContain('2 righe di fattura non sono comprese');
    expect(warnings).toContain('1 fattura ha un’IVA che non torna');
    expect(warnings).toContain('inversione contabile');
    const text = monthlyVatText(m, 'ordinario');
    expect(text[0]).toBe('IVA di novembre 2026 (regime ordinario), stima:');
    expect(text.at(-1)).toBe(VAT_ESTIMATE_NOTE);
    expect(text.join('\n')).not.toMatch(/detraibile|da versare|a credito/u);
  });

  it('mesi: senza righe il mese c’è ed è a zero; ultimi mesi a cavallo d’anno', () => {
    const months = lastMonths('2027-01-15', 3);
    expect(months).toEqual(['2026-11-01', '2026-12-01', '2027-01-01']);
    const built = buildMonthlyVat(november, months, 'ordinario');
    expect(built[1]).toMatchObject({ month: '2026-12-01', balanceCents: 0 });
    expect(built[1].sales.receiptsTotalCents).toBeNull();
    expect(monthName('2027-01-01')).toBe('gennaio 2027');
  });
});
