import { describe, expect, it } from 'vitest';
import { isPageMarker, matchSuppliers, ordinalOf, senderName, spokenSupplier, supplierKey, usableSupplierName } from '../supplier-names';

const lines = (t: string) => t.split('\n');

describe('mittente dal foglio', () => {
  it.each([
    'Mittente\nMolino Luna Blu\nDestinatario\nNegozio Srl',
    'Mittente\tDestinatario\nMolino Luna Blu\tNegozio Srl',
    'Destinatario | Fornitore\nNegozio Srl | Molino Luna Blu',
  ])('mantiene il mittente senza forma societaria dopo il titolo del DDT · %s', header => {
    expect(senderName(lines('Documento di trasporto\n' + header))).toBe('Molino Luna Blu');
  });
  it('non sposta la colonna del destinatario su un mittente assente', () => {
    expect(senderName(lines('Mittente | Destinatario\nNegozio Srl'))).toBeNull();
  });
  it('«1 di 1» prima della ragione sociale: la ragione sociale', () => {
    expect(senderName(lines('1 di 1\n\nFORNITURE DOLCIARIE ESEMPIO S.r.l.\nVia dei Fornitori 1 - 00000 Città Esempio (XX)\nP.IVA IT00000000000 - Tel. 000 0000000'))).toBe('FORNITURE DOLCIARIE ESEMPIO S.r.l.');
  });
  it('«Pagina 1 di 2» e la ragione sociale sulla stessa riga dell\'indirizzo', () => {
    expect(senderName(lines('Pagina 1 di 2\nDOCUMENTO DI TRASPORTO\nQUALITY SINTETICA S.r.l. - Strada Bassa, 69 - 05035 Narni (TR) - P. IVA 01741800559'))).toBe('QUALITY SINTETICA S.r.l.');
  });
  it('mittente e destinatario affiancati, o il destinatario prima: mai il destinatario', () => {
    expect(senderName(lines('DOLCE FORNITURE SINTETICHE S.R.L.          Spett.le PASTICCERIA DEL COLLAUDO S.R.L.\nVia del Forno 8          Via Roma 1'))).toBe('DOLCE FORNITURE SINTETICHE S.R.L.');
    expect(senderName(lines('Destinatario:\nPASTICCERIA DEL COLLAUDO SRL\nVia Roma 1\nDOLCE FORNITURE SINTETICHE S.R.L.'))).toBe('DOLCE FORNITURE SINTETICHE S.R.L.');
    expect(senderName(lines('Destinatario: PASTICCERIA DEL COLLAUDO S.r.l. - Via Roma 1\nMittente: Dolce Forniture Sintetiche S.r.l.'))).toBe('Dolce Forniture Sintetiche S.r.l.');
  });
  it('solo la P. IVA, o solo il contatore di pagina: nessun nome', () => {
    expect(senderName(lines('Pagina 1 di 1\nP. IVA 01741800559\nDDT n. 55 del 01/12/2026'))).toBeNull();
    expect(senderName(lines('1 di 1\nDOCUMENTO DI TRASPORTO\nNumero 12 del 01/12/2026'))).toBeNull();
  });
  it('contatori di pagina', () => {
    for (const t of ['1 di 1', 'Pagina 1 di 2', 'Pag. 2/3', 'Foglio 1 di 1', 'page 1 of 2']) expect(isPageMarker(t)).toBe(true);
    expect(isPageMarker('Forno 1 di Roma')).toBe(false);
  });
  it('un nome salvato prima della correzione: «1 di 1» e «non leggibile» non sono nomi', () => {
    expect(usableSupplierName('1 di 1')).toBeNull();
    expect(usableSupplierName('non leggibile')).toBeNull();
    expect(usableSupplierName(null)).toBeNull();
    expect(usableSupplierName('FORNITURE DOLCIARIE ESEMPIO S.r.l.')).toBe('FORNITURE DOLCIARIE ESEMPIO S.r.l.');
  });
});

describe('risposte davanti all\'elenco', () => {
  const sup = [
    { id: 'a', name: 'FORNITURE DOLCIARIE ESEMPIO S.r.I.' }, { id: 'b', name: 'Quality Food srl' },
    { id: 'c', name: 'Pasticcerie Gemelle S.r.l.' }, { id: 'd', name: 'PASTICCERIE GEMELLE SRL' }, { id: 'e', name: 'Rossi Angelo' },
  ];
  const ids = (r: { id: string }[]) => r.map((s) => s.id);
  it('maiuscole, punteggiatura, forme societarie e il refuso S.r.I.', () => {
    expect(supplierKey('FORNITURE DOLCIARIE ESEMPIO S.r.l.')).toBe(supplierKey('Forniture Dolciarie Esempio S.r.I.'));
    expect(ids(matchSuppliers('Il fornitore  è FORNITURE DOLCIARIE ESEMPIO S.r.I.', sup).exact)).toEqual(['a']);
    expect(ids(matchSuppliers('È FORNITURE DOLCIARIE ESEMPIO', sup).exact)).toEqual(['a']);
    expect(ids(matchSuppliers('Quality Food srl', sup).exact)).toEqual(['b']);
    expect(ids(matchSuppliers('quality food s.r.l.', sup).exact)).toEqual(['b']);
  });
  it('omonimi: due candidati, nessuna scelta da sola', () => {
    expect(ids(matchSuppliers('Pasticcerie Gemelle', sup).exact)).toEqual(['c', 'd']);
  });
  it('una lettera sbagliata o un nome parziale: indizio, non nome', () => {
    const r = matchSuppliers('forniture dolciare esempio', sup);
    expect(r.exact).toEqual([]);
    expect(ids(r.close)).toEqual(['a']);
    expect(matchSuppliers('Bianchi', sup)).toEqual({ exact: [], close: [] });
  });
  it('parole di contorno', () => {
    expect(spokenSupplier('Il fornitore è ACME S.r.l.')).toBe('ACME S.r.l');
    expect(spokenSupplier('È ACME')).toBe('ACME');
    expect(spokenSupplier('si tratta di «ACME»')).toBe('ACME');
  });
  it('ordinali sull\'elenco mostrato', () => {
    expect(ordinalOf('È il primo')).toBe(0);
    expect(ordinalOf('il secondo')).toBe(1);
    expect(ordinalOf("l'ultimo")).toBe(-1);
    expect(ordinalOf('3')).toBe(2);
    expect(ordinalOf('il primo fornitore')).toBe(0);
    expect(ordinalOf('Il primo DDT di ieri')).toBeNull();
  });
});
