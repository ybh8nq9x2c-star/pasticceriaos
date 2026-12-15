import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
import { findItemTable } from '@/modules/goods-receipts/ddt-table';
import { practiceDocumentSchema } from '@/modules/documents/practice';
import { openPractice, practiceOpenPayload } from '../handlers/practice';
import { normalizeTranscript, readAmounts, readDocument, readVatSummary } from '../reading';
import { estimateInvoiceVat } from '@/modules/fiscal/estimate';

const text = (s: string) => normalizeTranscript(s).split('\n');

describe('riepilogo IVA letto dal piede di una fattura fotografata (106)', () => {
  it('mantiene codice, nome e cifre originali anche sulle confezioni e distingue la stima dal riepilogo stampato', () => {
    const raw = [
      'Fattura n. 12 del 06/12/2026',
      'Codice merce | Descrizione merce o servizio | Colli | U.M. | Quantità | Scadenza | Prezzo | Sconti | Importo | C.I.',
      'F/6 | Farina 00 KG 10 | 1 | KG | 10,00 | | 1,20000 | -10,00 | 10,80 | 4',
      'X3 | Cacao 50% | 1 | CFZ | 1,0 | 01/01/2027 | 17,00000 | | 17,00 | 10',
      'Z4 | Burro | 1 | KG | 1,0 | 12/12/2026 | 10,00000 | | 10,00 | 10',
    ].join('\n');
    const reading = readDocument(raw, [], { recipes: [], ingredients: [], suppliers: [] });
    expect(reading.lines[0]).toMatchObject({ description: 'Farina 00 KG 10', code: 'F/6', vatSource: 'code', vatRate: 4,
      cells: { price: '1,20000', discount: '-10,00', amount: '10,80', packages: '1', vat: '4' } });
    expect(reading.lines[1]).toMatchObject({ doubt: 'unit', unitSaid: 'CFZ', cells: { expiry: '01/01/2027' } });
    expect(estimateInvoiceVat(reading.lines)).toMatchObject({ taxable: 37.8, tax: 3.13, total: 40.93 });
    expect(readVatSummary(raw)).toEqual([]);
  });
  it('righe «IVA 10% imponibile … imposta …»', () => {
    const raw = [
      'FATTURA n. 12 del 30/11/2026',
      '| Descrizione | Q.tà | U.M. | Prezzo | Sconto | Importo |',
      '|---|---|---|---|---|---|',
      '| Farina 00 | 100 | kg | 0,74 | | 74,00 |',
      '| Burro | 12 | kg | 9,80 | 5% | 111,72 |',
      'Riepilogo IVA',
      'IVA 4% imponibile 74,00 imposta 2,96',
      'IVA 10% imponibile 111,72 imposta 11,17',
      'Totale fattura: 199,85',
    ].join('\n');
    expect(readVatSummary(raw)).toEqual([{ vatRate: 4, taxable: 74, tax: 2.96 }, { vatRate: 10, taxable: 111.72, tax: 11.17 }]);
    expect(readAmounts(text(raw)).total).toBe(199.85);
  });
  it('tabellina con intestazione Aliquota / Imponibile / Imposta', () => {
    const raw = [
      '| Descrizione | Q.tà | U.M. | Importo |', '|---|---|---|---|', '| Zucchero | 50 | kg | 45,00 |',
      '| Aliquota | Imponibile | Imposta |', '|---|---|---|', '| 10% | 1.045,00 | 104,50 |', '| 22 | 45,00 | 9,90 |',
    ].join('\n');
    expect(readVatSummary(raw)).toEqual([{ vatRate: 10, taxable: 1045, tax: 104.5 }, { vatRate: 22, taxable: 45, tax: 9.9 }]);
  });
  it('lo sconto di una riga articolo non è un’aliquota; una riga con un solo importo non entra', () => {
    const raw = [
      '| Descrizione | Q.tà | U.M. | Prezzo | Sconto | Importo |', '|---|---|---|---|---|---|',
      '| Burro | 12 | kg | 9,80 | 5% | 111,72 |',
      'IVA 10%: 11,17',
      'Totale documento 122,89',
    ].join('\n');
    expect(readVatSummary(raw)).toEqual([]);
  });
  it('aliquota per riga dalla colonna IVA della tabella: un numero sì, un codice no', () => {
    const table = findItemTable([
      '| Descrizione | Q.tà | U.M. | Prezzo | Importo | IVA |', '|---|---|---|---|---|---|',
      '| Farina 00 | 100 | kg | 0,74 | 74,00 | 4 |', '| Burro | 12 | kg | 9,31 | 111,72 | 10% |', '| Cauzione | 1 | pz | 2,39 | 2,39 | E15 |',
    ]);
    expect(table?.lines.map((l) => l.vatRate ?? null)).toEqual([4, 10, null]);
  });
  it('tabella degli articoli con colonne Imponibile e IVA: le righe degli articoli non diventano riepilogo', () => {
    const raw = [
      '| Descrizione | Q.tà | U.M. | Prezzo | Imponibile | IVA |', '|---|---|---|---|---|---|',
      '| Farina 00 | 100 | kg | 0,74 | 74,00 | 4% |', '| Burro | 12 | kg | 9,31 | 111,72 | 10% |',
      'Totale fattura 199,85',
    ].join('\n');
    expect(readVatSummary(raw)).toEqual([]);
  });
  it('piede su righe separate con una sola aliquota: imponibile e imposta ciascuno dalla sua etichetta', () => {
    const head = ['| Descrizione | Q.tà | U.M. | Prezzo | Importo |', '|---|---|---|---|---|', '| Burro | 10 | kg | 9,90 | 99,00 |'];
    expect(readVatSummary([...head, 'Imponibile 99,00', 'IVA 10% 9,90', 'Totale fattura 108,90'].join('\n'))).toEqual([{ vatRate: 10, taxable: 99, tax: 9.9 }]);
    expect(readVatSummary([...head, 'Totale imponibile: € 1.099,00', 'Totale IVA al 22%: € 241,78', 'Totale documento € 1.340,78'].join('\n'))).toEqual([{ vatRate: 22, taxable: 1099, tax: 241.78 }]);
    // Due aliquote su righe separate: non si sa quale imponibile va con quale imposta → niente.
    expect(readVatSummary([...head, 'Imponibile 99,00', 'IVA 10% 5,00', 'IVA 22% 10,78', 'Totale 114,78'].join('\n'))).toEqual([]);
    // Senza aliquota scritta non la si deduce dal rapporto fra le cifre.
    expect(readVatSummary([...head, 'Imponibile 99,00', 'IVA 9,90', 'Totale 108,90'].join('\n'))).toEqual([]);
  });
  it('pratica del DDT: l’aliquota di riga passa dal foglio al payload e allo schema del documento (strict)', () => {
    const payload = practiceOpenPayload({
      supplierId: null, supplierSaid: 'Molino', number: '12', date: '2026-12-01', numberOpen: false, transportDate: null, coverage: 'complete',
      lines: [
        { code: null, description: 'Farina 00', quantity: 100, unit: 'kg', unitSaid: null, doubt: null, lotNumber: null, lotUnreadable: false, vatRate: 4 },
        { code: null, description: 'Burro', quantity: 12, unit: 'kg', unitSaid: null, doubt: null, lotNumber: null, lotUnreadable: false },
      ],
    });
    expect(payload.lines.map((l) => l.vatRate ?? null)).toEqual([4, null]);
    expect(openPractice.schema.safeParse(payload).success).toBe(true);
    const line = { position: 1, code: null, description: 'Farina 00', docQuantity: 100, docUnit: 'kg', quantity: 100, unit: 'kg', listPrice: null, priceUnit: null, discount: null,
      lineNet: null, normalized: null, normalizedUnit: null, priceStatus: 'unknown', lotsRead: null, expiryRead: null, expiryUnreadable: false, vatRate: 4 };
    const doc = { supplierId: null, number: '12', date: '2026-12-01', deliveryDate: null, amounts: { goods: null, vat: null, transport: null, other: null, total: null }, supplierRead: null, coverage: 'complete', lines: [line] };
    expect(practiceDocumentSchema.parse(doc).lines[0].vatRate).toBe(4);
  });
});
