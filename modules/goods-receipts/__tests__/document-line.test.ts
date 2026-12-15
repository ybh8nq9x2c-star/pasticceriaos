// La pagina del ricevimento mostra gli stessi fatti del riepilogo in chat (094).
import { describe, expect, it } from 'vitest';
import { documentLineFacts } from '../document-line';

const line = (over: Partial<Parameters<typeof documentLineFacts>[0]> = {}) => ({
  productId: 'p-1', qtyDocumented: null, documentUnit: null, openReason: null, receivedBasis: null, qtyReceived: 0, qtyPosted: 0, ...over,
});

describe('fatti del documento su una riga di ricevimento', () => {
  it('mantiene la provenienza dalla fattura e le confezioni originali dopo la conversione', () => {
    const row = line({ qtyDocumented: 2, documentUnit: 'CFZ', qtyReceived: 3.2, qtyPosted: 3.2, receivedBasis: 'as_document' });
    expect(documentLineFacts(row, true)).toEqual({ documented: 'In fattura 2 CFZ', basis: 'ricevuto come da fattura', open: null, unlinked: false });
    expect(documentLineFacts({ ...row, receivedBasis: 'stated' }, true).basis).toBe('quantità dichiarata da chi ha ricevuto');
  });
  it('quantità del documento nell\'unità scritta sul documento, distinta dal ricevuto', () => {
    expect(documentLineFacts(line({ qtyDocumented: 40, documentUnit: 'KG', qtyReceived: 40, qtyPosted: 40, receivedBasis: 'as_document' })))
      .toEqual({ documented: 'Sul DDT: 40 KG', basis: 'ricevuto come da DDT', open: null, unlinked: false });
    // 1 CFZ sul documento, 0,25 kg dichiarati da chi ha ricevuto: le due cose restano separate.
    expect(documentLineFacts(line({ qtyDocumented: 1, documentUnit: 'CFZ', qtyReceived: 0.25, qtyPosted: 0.25, receivedBasis: 'stated' })))
      .toEqual({ documented: 'Sul DDT: 1 CFZ', basis: 'quantità dichiarata da chi ha ricevuto', open: null, unlinked: false });
  });
  it('riga aperta senza prodotto: «Da collegare», il motivo, e nessuna provenienza finché non c\'è un ricevuto', () => {
    expect(documentLineFacts(line({ productId: null, qtyDocumented: 1, documentUnit: 'CFZ', openReason: ' unità «CFZ» non convertibile ', receivedBasis: 'stated' })))
      .toEqual({ documented: 'Sul DDT: 1 CFZ', basis: null, open: 'unità «CFZ» non convertibile', unlinked: true });
  });
  it('riga nata dal sito (nessun dato di documento): nulla da mostrare', () => {
    expect(documentLineFacts(line({ qtyReceived: 3 }))).toEqual({ documented: null, basis: null, open: null, unlinked: false });
  });
  it('decimali all\'italiana', () => {
    expect(documentLineFacts(line({ qtyDocumented: 12.5, documentUnit: 'kg' })).documented).toBe('Sul DDT: 12,5 kg');
  });
});
