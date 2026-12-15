import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DocumentAmounts } from '@/components/documents/DocumentAmounts';
import { displayAmount, invoiceEstimate } from '../amounts';
import { referencedDeliveryNote, type ReadingDetail } from '../reading-detail';

it('distingue il numero del DDT richiamato dalla semplice intestazione', () => {
  expect(referencedDeliveryNote('Fattura 27\nRif. D.D.T. n° 82/B del 01/12/26')).toBe('82/B');
  expect(referencedDeliveryNote('Documento di trasporto numero: AB-035')).toBe('AB-035');
  for (const ref of ['DDT: n. 555', 'DDT | N. 555 | 02/12/2026', 'DDT del 02/12/2026 n. 555', 'DDT | 555',
    'DDT nr. 555', 'DDT num. 555', 'DDT n.° 555', 'D.D.T. n. º555', 'DDT nr.555']) {
    expect(referencedDeliveryNote(ref)).toBe('555');
  }
  expect(referencedDeliveryNote('Rif. DDT N-112 del 02/12/2026')).toBe('N-112');
  expect(referencedDeliveryNote('Fattura 27\nRif. DDT | Data | Importo')).toBeUndefined();
});

const detail: ReadingDetail = {
  version: 1, estimateAllowed: true,
  lines: [
    {
      description: 'Sfogliatine', quantity: 1500, unit: 'pz', unitSaid: 'CRT',
      conversion: { count: 15, perPack: 100, via: 'description', remember: true },
      printed: { amount: 423.28, quantity: 15, net: 28.21905 }, vatRate: 10, vatSource: 'code',
      cells: { quantity: '15,0', unit: 'CRT', price: '31,35450', discount: '-10,00', amount: '423,28' },
    },
    {
      description: 'Farina', quantity: 5, unit: 'kg', vatRate: 4, vatSource: 'code',
      printed: { amount: 6.54, quantity: 5, net: 1.3095 },
    },
  ],
};

const invoice = {
  documentType: 'invoice', fromEInvoice: false, totalAmount: null, readingDetail: detail, readingCoverage: 'complete',
  vatSummary: [],
  lines: detail.lines.map(l => ({
    description: l.description, unit: l.unit as 'kg' | 'pz', quantity: l.quantity,
    lineTotal: null, vatRate: null, source: 'document_read',
  })).reverse(),
} satisfies Parameters<typeof invoiceEstimate>[0];

describe('Importi delle fatture fotografate', () => {
  it('mantiene i centesimi stampati anche con conversioni e righe riordinate', () => {
    expect(invoiceEstimate(invoice)).toMatchObject({ taxable: 429.82, tax: 42.59, total: 472.41 });
    expect(displayAmount(invoice)).toEqual({ value: 472.41, source: 'estimated' });
    expect(invoice.totalAmount).toBeNull();
    expect(invoice.lines.every(l => l.lineTotal === null)).toBe(true);
  });

  it('mostra prezzo per cartone, sconto e importo direttamente nella scheda', () => {
    const html = renderToStaticMarkup(createElement(DocumentAmounts, { detail, amount: displayAmount(invoice) }));
    expect(html).toContain('Stima con IVA');
    expect(html).toContain('€472,41');
    expect(html).toContain('15,0 CRT → 1500 pz');
    expect(html).toContain('Prezzo €31,35450/CRT');
    expect(html).not.toContain('€31,35450/pz');
    expect(html).toContain('Sconto -10,00');
    expect(html).toContain('€423,28');
    expect(html).not.toContain('<details');
  });

  it('distingue il totale dichiarato dalla somma del riepilogo salvato', () => {
    const saved = { ...invoice, vatSummary: [{ taxable: 10, tax: 1 }, { taxable: 0.1, tax: 0.01 }] };
    expect(invoiceEstimate(saved)).toBeNull();
    expect(displayAmount(saved)).toEqual({ value: 11.11, source: 'summary' });
    expect(displayAmount({ ...saved, totalAmount: 12 })).toEqual({ value: 12, source: 'declared' });
    expect(invoiceEstimate({ ...invoice, totalAmount: 12 })).toBeNull();
  });

  it('blocca la stima su XML, lettura incompleta o dati discordanti', () => {
    const doc = { ...invoice };
    const [first, second] = doc.lines;
    for (const change of [
      { fromEInvoice: true }, { documentType: 'delivery_note' as const }, { readingCoverage: 'partial' as const },
      { readingCoverage: null }, { readingDetail: { ...detail, estimateAllowed: false } },
      { readingDetail: { ...detail, lines: detail.lines.map(l => ({ ...l, uncertain: true })) } },
      { lines: [] }, { lines: [first, first] }, { lines: [first, { ...second, quantity: 1 }] },
      { lines: [first, { ...second, vatRate: 22 }] }, { lines: [first, { ...second, lineTotal: 423.29 }] },
    ]) expect(displayAmount({ ...doc, ...change })).toBeNull();
  });
});
