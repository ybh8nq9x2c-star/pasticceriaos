import { describe, it, expect } from 'vitest';
import { CSV_BOM, csvCell, csvRow, toCsv } from '../csv';

describe('csvCell — escaping RFC 4180', () => {
  it('testo semplice invariato, null/undefined vuoti', () => {
    expect(csvCell('Burro')).toBe('Burro');
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
  });

  it('virgole, virgolette e a capo → tra virgolette con "" raddoppiate', () => {
    expect(csvCell('Farina, tipo 00')).toBe('"Farina, tipo 00"');
    expect(csvCell('lotto "A"')).toBe('"lotto ""A"""');
    expect(csvCell('riga 1\nriga 2')).toBe('"riga 1\nriga 2"');
    expect(csvCell('a\r\nb')).toBe('"a\r\nb"');
  });

  it('numeri come numeri, anche negativi; non finiti → vuoto', () => {
    expect(csvCell(-2.5)).toBe('-2.5');
    expect(csvCell(0)).toBe('0');
    expect(csvCell(Number.NaN)).toBe('');
  });
});

describe('csvCell — difesa da formula injection', () => {
  it.each(['=SUM(A1:A9)', '+39 333', '-5 kg tolti', '@cmd', '\t=1', '\r=1'])('%j → prefisso apostrofo', (v) => {
    expect(csvCell(v).replace(/^"/, '').startsWith(`'`)).toBe(true);
  });

  it('formula con virgola: prefisso E virgolette', () => {
    expect(csvCell('=HYPERLINK("http://x","y")')).toBe(`"'=HYPERLINK(""http://x"",""y"")"`);
  });

  it('il segno in mezzo al testo non viene toccato', () => {
    expect(csvCell('conteggio reale 4 kg (prima -1)')).toBe('conteggio reale 4 kg (prima -1)');
  });
});

describe('toCsv', () => {
  it('BOM, intestazione e CRLF dopo ogni riga', () => {
    const out = toCsv(['id', 'note'], [['a', 'x,y'], ['b', null]]);
    expect(out.startsWith(CSV_BOM)).toBe(true);
    expect(out).toBe(`${CSV_BOM}id,note\r\na,"x,y"\r\nb,\r\n`);
  });

  it('csvRow unisce con virgola', () => {
    expect(csvRow(['a', 1, null, '=x'])).toBe(`a,1,,'=x`);
  });
});
