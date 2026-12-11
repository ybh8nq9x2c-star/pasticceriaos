import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EInvoiceError, decimalToCents, readEInvoice } from '../fatturapa';
import { checkDocumentVat, summaryFromLines, vatIssueText } from '../document-vat';
import { parseXml } from '../xml';

const fx = (name: string) => new Uint8Array(readFileSync(join(__dirname, 'fixtures', name)));
const xml = (s: string) => new TextEncoder().encode(s);

describe('importi', () => {
  it('centesimi esatti dal testo', () => {
    expect(['257.14', '0.1', '2', '-12.345', '18.50000000', '0.005'].map(decimalToCents)).toEqual([25714, 10, 200, -1235, 1850, 1]);
    expect(() => decimalToCents('12,50')).toThrow(EInvoiceError);
  });
});

describe('lettore XML', () => {
  it('rifiuta DOCTYPE ed ENTITY (niente entità esterne)', () => {
    expect(() => parseXml('<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><x>&e;</x>')).toThrow(/DOCTYPE/);
  });
  it('rifiuta entità sconosciute e struttura rotta', () => {
    expect(() => parseXml('<a>&boh;</a>')).toThrow(/non ammessa/);
    expect(() => parseXml('<a><b></a>')).toThrow();
  });
  it('legge testo, attributi, CDATA e prefissi', () => {
    const root = parseXml('<?xml version="1.0"?><p:a v="1 &amp; 2"><b>x &lt; y</b><b><![CDATA[<z>]]></b></p:a>');
    expect([root.name, root.attrs.v, root.children.map((c) => c.text)]).toEqual(['a', '1 & 2', ['x < y', '<z>']]);
  });
});

describe('fattura elettronica', () => {
  const inv = readEInvoice(fx('IT01234567890_FPR01.xml'), 'IT01234567890_FPR01.xml');
  const b = inv.bodies[0];

  it('intestazione: fornitore, cliente, formato', () => {
    expect(inv.format).toBe('FPR12');
    expect(inv.supplier).toMatchObject({ vatCountry: 'IT', vatNumber: '01234567890', name: 'Molino Prova & Figli S.r.l.' });
    expect(inv.customer.vatNumber).toBe('12345678903');
    expect(inv.signed).toBe(false);
  });
  it('documento: tipo, numero, data, totale, DDT, scadenza', () => {
    expect(b).toMatchObject({ docType: 'TD24', number: 'FT-2026-0412', date: '2026-11-30', totalCents: 25714, dueDate: '2026-12-31' });
    expect(b.ddt).toEqual([{ number: 'DDT-881', date: '2026-11-12' }]);
  });
  it('righe con aliquote, natura, sconto e importi COME SCRITTI', () => {
    expect(b.lines.map((l) => [l.vatRate, l.vatNature, l.totalCents, l.quantity, l.unitSaid])).toEqual([
      [4, null, 7400, 4, 'SAC'], [10, null, 11172, 12, 'KG'], [22, null, 4500, 100, 'PZ'], [0, 'N1', 239, null, null],
    ]);
    expect(b.lines[1]).toMatchObject({ unitPrice: 9.8, hasDiscount: true });
    expect(b.lines[0].code).toBe('FAR00-25');
  });
  it('riepilogo IVA per aliquota', () => {
    expect(b.summary.map((s) => [s.vatRate, s.vatNature, s.taxableCents, s.taxCents])).toEqual([
      [4, null, 7400, 296], [10, null, 11172, 1117], [22, null, 4500, 990], [0, 'N1', 239, 0],
    ]);
  });
  it('la quadratura torna', () => {
    const check = checkDocumentVat({ lines: b.lines, summary: b.summary, totalCents: b.totalCents, documentRoundingCents: b.roundingCents });
    expect(check).toMatchObject({ status: 'ok', issues: [], summaryFrom: 'document' });
  });

  it('firmata .p7m: DER, BER a blocchi e Base64 danno lo stesso contenuto', () => {
    for (const name of ['IT01234567890_FPR01.xml.p7m', 'IT01234567890_FPR02_stream.xml.p7m', 'IT01234567890_FPR03_b64.xml.p7m']) {
      const signed = readEInvoice(fx(name), name);
      expect(signed.signed).toBe(true);
      expect(signed.bodies[0]).toEqual(b);
    }
  });

  it('rifiuta ciò che non sa leggere, con un messaggio chiaro', () => {
    expect(() => readEInvoice(xml('<FatturaElettronicaSemplificata versione="FSM10"/>'))).toThrow(/semplificata/);
    expect(() => readEInvoice(xml('<Ordine/>'))).toThrow(/non è una fattura elettronica/);
    expect(() => readEInvoice(xml('non xml'))).toThrow(EInvoiceError);
    expect(() => readEInvoice(new Uint8Array([0x30, 0x03, 0x02, 0x01, 0x01]), 'x.xml.p7m')).toThrow(EInvoiceError);
  });
});

describe('quadratura IVA (tolleranze dei controlli SdI 00421 e 00422)', () => {
  const lines = [
    { totalCents: 10000, vatRate: 10, vatNature: null },
    { totalCents: 5000, vatRate: 22, vatNature: null },
  ];
  it('riepilogo dalle righe quando il documento non lo riporta', () => {
    expect(summaryFromLines(lines)).toEqual([
      { vatRate: 10, vatNature: null, taxableCents: 10000, taxCents: 1000 },
      { vatRate: 22, vatNature: null, taxableCents: 5000, taxCents: 1100 },
    ]);
    expect(checkDocumentVat({ lines, summary: [], totalCents: 17100 })).toMatchObject({ status: 'ok', summaryFrom: 'lines' });
  });
  it('imposta: un centesimo passa, due no', () => {
    const s = (tax: number) => [{ vatRate: 10, vatNature: null, taxableCents: 10000, taxCents: tax }, { vatRate: 22, vatNature: null, taxableCents: 5000, taxCents: 1100 }];
    expect(checkDocumentVat({ lines, summary: s(1001), totalCents: null }).status).toBe('ok');
    const bad = checkDocumentVat({ lines, summary: s(1002), totalCents: null });
    expect(bad.status).toBe('mismatch');
    expect(vatIssueText(bad.issues[0])).toBe('IVA al 10%: l’imposta scritta è 10,02 €, ma sull’imponibile dovrebbe essere 10,00 €.');
  });
  it('imponibile: un euro passa, oltre no', () => {
    const s = (taxable: number) => [{ vatRate: 10, vatNature: null, taxableCents: taxable, taxCents: Math.round(taxable / 10) }, { vatRate: 22, vatNature: null, taxableCents: 5000, taxCents: 1100 }];
    expect(checkDocumentVat({ lines, summary: s(10100), totalCents: null }).status).toBe('ok');
    const bad = checkDocumentVat({ lines, summary: s(13000), totalCents: null });
    expect(bad.issues.map((i) => i.kind)).toEqual(['taxable']);
    expect(vatIssueText(bad.issues[0])).toContain('le righe sommano 100,00 €, ma il riepilogo indica un imponibile di 130,00 €');
  });
  it('aliquota nelle righe ma non nel riepilogo, e totale che non torna', () => {
    const bad = checkDocumentVat({ lines, summary: [{ vatRate: 10, vatNature: null, taxableCents: 10000, taxCents: 1000 }], totalCents: 99900 });
    expect(bad.issues.map((i) => i.kind)).toEqual(['rate_without_summary', 'total']);
  });
  it('riga senza aliquota: incompleto, nessuna aliquota presunta', () => {
    const c = checkDocumentVat({ lines: [...lines, { totalCents: 300, vatRate: null, vatNature: null }], summary: [], totalCents: null });
    expect(c.status).toBe('incomplete');
    expect(vatIssueText(c.issues[0])).toBe('1 riga non ha l’aliquota IVA.');
    expect(c.summary).toHaveLength(2);
  });
  it('l’arrotondamento dichiarato entra nel confronto', () => {
    const c = checkDocumentVat({
      lines: [{ totalCents: 10000, vatRate: 10, vatNature: null }],
      summary: [{ vatRate: 10, vatNature: null, taxableCents: 10250, taxCents: 1025, roundingCents: 250 }], totalCents: 11275,
    });
    expect(c.status).toBe('ok');
  });
});
