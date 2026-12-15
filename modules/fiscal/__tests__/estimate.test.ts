import { describe, expect, it } from 'vitest';
import { estimateInvoiceVat, type InvoiceEstimateLine } from '../estimate';

const line = (vatRate: number, amount: number): InvoiceEstimateLine => ({ vatRate, printed: { amount } });

describe('IVA stimata dalle righe della fattura', () => {
  it('somma i centesimi per aliquota prima di arrotondare l’imposta, indipendentemente dall’ordine', () => {
    const input = [line(22, 18.30), line(4, 211.61), line(10, 0.05), line(10, 1207.61)];
    // 0,05 + 1207,61 → 1207,66. Un arrotondamento per riga darebbe un risultato
    // diverso con due imponibili al confine del mezzo centesimo.
    expect(estimateInvoiceVat(input)).toEqual({
      rows: [
        { vatRate: 4, taxable: 211.61, tax: 8.46 },
        { vatRate: 10, taxable: 1207.66, tax: 120.77 },
        { vatRate: 22, taxable: 18.3, tax: 4.03 },
      ],
      taxable: 1437.57, tax: 133.26, total: 1570.83,
    });
    expect(estimateInvoiceVat([line(10, 0.05), line(10, 0.05)])).toMatchObject({ taxable: 0.10, tax: 0.01, total: 0.11 });
  });
  it('un codice plausibile serve solo per la stima anche se manca la conversione della confezione', () => {
    const input = { ...line(10, 12.35), vatSource: 'code' as const, doubt: 'unit' };
    expect(estimateInvoiceVat([input])).toMatchObject({ taxable: 12.35, tax: 1.24, total: 13.59 });
    expect(input).toEqual({ vatRate: 10, printed: { amount: 12.35 }, vatSource: 'code', doubt: 'unit' });
  });
  it('rifiuta una lettura vuota, parziale, dubbia o con importi non rappresentabili al centesimo', () => {
    expect(estimateInvoiceVat([])).toBeNull();
    const good = line(4, 8.12);
    const invalid: InvoiceEstimateLine[] = [
      { printed: { amount: 4 } }, { vatRate: 4 }, { vatRate: 4, printed: null },
      line(7, 3), line(0, 3), line(4, 0), line(4, -1), line(4, Infinity), line(4, NaN),
      line(4, 1.237), line(4, Number.MAX_SAFE_INTEGER),
      { ...good, vatSource: 'ambiguous' }, { ...good, uncertain: true }, { ...good, doubt: 'alignment' },
      { ...good, doubt: 'arithmetic' }, { ...good, check: { expected: 8.21 } },
      { ...good, doubt: 'unit', arithmetic: { expected: 8.21 } },
    ];
    for (const bad of invalid) expect(estimateInvoiceVat([good, bad])).toBeNull();
  });
});
