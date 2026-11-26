// =============================================================================
// lib/csv.ts — serializzatore CSV (RFC 4180) con difesa da formula injection.
// PURO e testato (`lib/__tests__/csv.test.ts`).
//
// - separatore `,`, fine riga CRLF, BOM UTF-8 in testa (Excel legge gli accenti);
// - un campo con `,` `"` CR o LF va tra virgolette, con `"` raddoppiate;
// - FORMULA INJECTION (OWASP «CSV Injection»): una cella TESTUALE che inizia con
//   `=` `+` `-` `@` (o TAB / CR, che alcuni fogli di calcolo scartano prima di
//   valutare) viene prefissata con un apostrofo, così il foglio la mostra come
//   testo e non la esegue. I NUMERI non vengono toccati: `-2.5` resta un numero
//   (passarli come `number`, non come stringa).
// =============================================================================

export type CsvCell = string | number | null | undefined;

const FORMULA_START = /^[=+\-@\t\r]/;
const NEEDS_QUOTES = /[",\r\n]/;

export function csvCell(value: CsvCell): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  let s = value;
  if (FORMULA_START.test(s)) s = `'${s}`;
  if (NEEDS_QUOTES.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function csvRow(cells: ReadonlyArray<CsvCell>): string {
  return cells.map(csvCell).join(',');
}

export const CSV_BOM = '﻿';

/** Documento completo: BOM + intestazione + righe, CRLF dopo ogni riga. */
export function toCsv(header: ReadonlyArray<string>, rows: ReadonlyArray<ReadonlyArray<CsvCell>>): string {
  return CSV_BOM + [csvRow(header), ...rows.map(csvRow)].map((l) => `${l}\r\n`).join('');
}
