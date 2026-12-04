// A quale ingrediente corrisponde una riga del documento di un fornitore (094): un collegamento è
// una scelta, mai una somiglianza. Regole pure di `item-links.ts`.
import { describe, expect, it } from 'vitest';
import { codeKey, documentKeys, itemKey, nameKey, newProductName, proposeLink, readableName, type LinkProduct, type VerifiedLink } from '../item-links';

const MOLINO = 's-molino';
const LATTERIA = 's-latteria';
const CATALOG: LinkProduct[] = [
  { id: 'p-farina', name: 'Farina 00', unit: 'kg', supplierId: MOLINO, sku: 'F00' },
  { id: 'p-burro', name: 'Burro', unit: 'kg', supplierId: LATTERIA, sku: 'BUR-1' },
  { id: 'p-latte', name: 'Latte intero', unit: 'l', supplierId: LATTERIA, sku: null },
  { id: 'p-zucchero', name: 'Zucchero', unit: 'kg', supplierId: MOLINO, sku: null },
];
const item = (description: string, code: string | null = null, unit: 'kg' | 'l' | 'pz' | null = 'kg') => ({ description, code, unit });
const link = (i: ReturnType<typeof item>, supplier = MOLINO, links: VerifiedLink[] = [], catalog = CATALOG) => proposeLink(i, supplier, catalog, links);

describe('somiglianza: candidati da mostrare, mai un collegamento', () => {
  it('«Farina per croissant» e «Farina per biscotteria» non diventano «Farina 00»', () => {
    for (const description of ['FARINA PER CROISSANT 10KG', 'FARINA PER BISCOTTERIA 25KG']) {
      const p = link(item(description, 'X'));
      expect(p.kind).toBe('ambiguous');
      expect(p.kind === 'ambiguous' && p.candidates.map((c) => c.id)).toEqual(['p-farina']);
      expect(p.kind === 'ambiguous' && p.reason).toMatch(/somiglia a «Farina 00», ma non è detto che sia lo stesso prodotto/);
    }
  });
  it('il nome dell\'ingrediente contenuto per intero nella descrizione resta un candidato', () => {
    const p = link(item('BURRO PER PASTICCERIA PANETTO', 'B9'), LATTERIA);
    expect(p).toMatchObject({ kind: 'ambiguous', candidates: [{ id: 'p-burro' }] });
  });
  it('nessun ingrediente simile: prodotto nuovo', () => {
    expect(link(item('CANNELLA IN POLVERE', 'C1'))).toEqual({ kind: 'new' });
  });
});

describe('precedenza: verificato, poi codice, poi nome identico', () => {
  it('collegamento verificato per codice del fornitore: vale anche se la descrizione cambia', () => {
    const links = [{ itemKey: 'code:fc10', productId: 'p-farina' }];
    expect(link(item('FARINA CROISSANT SACCO KG 10', 'FC10'), MOLINO, links)).toMatchObject({ kind: 'existing', via: 'verified', product: { id: 'p-farina' } });
    // Senza codice sulla riga vale la descrizione identica a quella verificata.
    expect(link(item('Farina   tipo UNO'), MOLINO, [{ itemKey: 'name:farina tipo uno', productId: 'p-farina' }])).toMatchObject({ kind: 'existing', via: 'verified' });
  });
  it('collegamento verificato che non vale più: torna da decidere, con il motivo', () => {
    const gone = link(item('FARINA SPECIALE', 'FS1'), MOLINO, [{ itemKey: 'code:fs1', productId: 'p-che-non-esiste' }]);
    expect(gone.kind === 'ambiguous' && gone.reason).toMatch(/non è più a catalogo/);
    const unit = link(item('LATTE IN POLVERE', 'LP1', 'kg'), LATTERIA, [{ itemKey: 'code:lp1', productId: 'p-latte' }]);
    expect(unit.kind === 'ambiguous' && unit.reason).toMatch(/era collegata a «Latte intero», che è gestito in l: il documento è in kg/);
  });
  it('codice articolo = SKU di UN ingrediente dello stesso fornitore', () => {
    expect(link(item('FARINA TIPO 00 RINFORZATA', 'f 00'))).toMatchObject({ kind: 'existing', via: 'code', product: { id: 'p-farina' } });
    // Lo stesso codice presso un ALTRO fornitore non dice nulla.
    expect(link(item('ARTICOLO QUALSIASI', 'F00'), LATTERIA)).toEqual({ kind: 'new' });
  });
  it('due ingredienti dello stesso fornitore con lo stesso codice: non scelgo io', () => {
    const twice = [...CATALOG, { id: 'p-semola', name: 'Semola', unit: 'kg' as const, supplierId: MOLINO, sku: 'F00' }];
    const p = link(item('PRODOTTO', 'F00'), MOLINO, [], twice);
    expect(p.kind === 'ambiguous' && p.reason).toMatch(/più ingredienti di questo fornitore hanno lo stesso codice/);
  });
});

describe('nome identico: basta solo se nulla lo contraddice', () => {
  it('unico, unità convertibile, nessun codice in conflitto: collegato', () => {
    expect(link(item('zucchero'))).toMatchObject({ kind: 'existing', via: 'name', product: { id: 'p-zucchero' } });
    expect(link(item('ZUCCHERO', null, null))).toMatchObject({ kind: 'existing', via: 'name' });
  });
  it('il fornitore abituale dell\'ingrediente non conta: lo stesso zucchero si compra da più fornitori', () => {
    expect(link(item('ZUCCHERO', 'ZUC0055'), LATTERIA)).toMatchObject({ kind: 'existing', via: 'name', product: { id: 'p-zucchero' } });
    // Il codice del burro è della latteria: un codice diverso di un ALTRO fornitore non lo contraddice.
    expect(link(item('BURRO', 'M-777'), MOLINO)).toMatchObject({ kind: 'existing', via: 'name', product: { id: 'p-burro' } });
  });
  it('stesso fornitore, codice diverso: non è detto che sia lo stesso articolo', () => {
    const p = link(item('FARINA 00', 'F99'));
    expect(p.kind === 'ambiguous' && p.reason).toMatch(/«Farina 00» ha lo stesso nome ma un altro codice articolo/);
  });
  it('unità che non si converte: nessun collegamento, e lo dice', () => {
    const p = link(item('LATTE INTERO', 'LAT1', 'kg'), LATTERIA);
    expect(p.kind === 'ambiguous' && p.reason).toMatch(/«Latte intero» ha lo stesso nome ma è gestito in l/);
  });
  it('nomi duplicati a catalogo: non scelgo io', () => {
    const twice = [...CATALOG, { id: 'p-zucchero-2', name: 'ZUCCHERO', unit: 'kg' as const, supplierId: null, sku: null }];
    const p = link(item('Zucchero'), MOLINO, [], twice);
    expect(p).toMatchObject({ kind: 'ambiguous', reason: 'più ingredienti hanno questo nome' });
  });
});

describe('chiavi e nomi', () => {
  it('il codice si prende com\'è scritto (senza spazi né maiuscole), mai corretto', () => {
    expect(codeKey(' Ab 12-3 ')).toBe('code:ab12-3');
    expect(codeKey('')).toBeNull();
    expect(nameKey('  Farìna   “00”  ')).toBe('name:farina 00');
    expect(itemKey({ code: 'F00', description: 'Farina' })).toBe('code:f00');
    expect(itemKey({ code: null, description: 'Farina 00' })).toBe('name:farina 00');
  });
  it('chiave di riga dentro il documento: il codice se è unico, altrimenti la posizione fra le righe uguali', () => {
    expect(documentKeys([{ code: 'A1', description: 'Farina' }, { code: null, description: 'Burro' }])).toEqual(['code:a1', 'name:burro']);
    // Due sacchi della stessa farina sono due righe: nessuna collisione.
    expect(documentKeys([{ code: 'A1', description: 'Farina' }, { code: 'A1', description: 'Farina' }, { code: null, description: 'Sale' }])).toEqual(['code:a1#1', 'code:a1#2', 'name:sale']);
  });
  it('nome di un prodotto nuovo: la descrizione resa leggibile; se il nome è già di un altro ingrediente resta distinto', () => {
    expect(readableName('FARINA PER CROISSANT 10KG')).toBe('Farina per croissant 10kg');
    expect(readableName('Farina Tipo 1')).toBe('Farina Tipo 1');
    expect(newProductName('ZUCCHERO', 'Molino Verdi', 'Z1', new Set())).toBe('Zucchero');
    expect(newProductName('ZUCCHERO', 'Molino Verdi', 'Z1', new Set(['zucchero']))).toBe('Zucchero (Molino Verdi)');
    expect(newProductName('ZUCCHERO', 'Molino Verdi', 'Z1', new Set(['zucchero', 'zucchero (molino verdi)']))).toBe('Zucchero (Molino Verdi Z1)');
  });
});
