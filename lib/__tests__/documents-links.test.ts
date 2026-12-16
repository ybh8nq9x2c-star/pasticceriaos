import { describe, expect, it } from 'vitest';
import { documentDetailHref, documentFilters, documentsHref, documentsReturnHref } from '../documents-links';

describe('Ricerca e ritorno ai documenti', () => {
  it('conserva stato, tipo, fornitore e pagina senza interpretare i caratteri del nome', () => {
    const back = documentsHref(documentFilters({ stato: 'anomaly', tipo: 'invoice', q: '  Caffè & C. + Figli  ', pagina: '3' }));
    expect(back).toBe('/documents?stato=anomaly&tipo=invoice&q=Caff%C3%A8+%26+C.+%2B+Figli&pagina=3');
    const detail = new URL(documentDetailHref('123', back), 'https://example.test');
    expect(detail.pathname).toBe('/documents/123');
    expect(documentsReturnHref(detail.searchParams.get('ritorno')!)).toBe(back);
    expect(documentDetailHref('123', '/documents')).toBe('/documents/123');
  });

  it('scarta percorsi esterni, parametri sconosciuti e azioni', () => {
    for (const raw of [undefined, ['/documents?q=abc'], '//example.test', '/documents/new', '/documents/../orders']) {
      expect(documentsReturnHref(raw)).toBe('/documents');
    }
    expect(documentsReturnHref('/documents?stato=archived&tipo=altro&pagina=-2&delete=true#q')).toBe('/documents?stato=archived');
  });

  it('ignora parametri multipli e pagine fuori intervallo e limita la ricerca', () => {
    expect(documentFilters({ stato: 'no', tipo: ['invoice'], q: ['x', 'y'], pagina: '10001' }))
      .toEqual({ status: null, type: null, page: 1, q: '' });
    expect(documentFilters({ q: 'x'.repeat(90) }).q).toHaveLength(80);
  });
});
