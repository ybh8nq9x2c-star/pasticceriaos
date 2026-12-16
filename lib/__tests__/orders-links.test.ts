import { describe, expect, it } from 'vitest';
import { orderDetailHref, ordersHref, ordersReturnHref } from '../orders-links';

describe('Ritorno dalla scheda ordine', () => {
  it('mantiene ricerca, stato e pagina senza interpretare i caratteri del fornitore', () => {
    const back = ordersHref('bozze', '  Caffè & C. + Figli  ', 3);
    const detail = new URL(orderDetailHref('123', back), 'https://example.test');
    expect(detail.pathname).toBe('/orders/123');
    expect(ordersReturnHref(detail.searchParams.get('ritorno')!)).toBe('/orders?stato=bozze&q=Caff%C3%A8+%26+C.+%2B+Figli&pagina=3');
    expect(orderDetailHref('123', '/orders')).toBe('/orders/123');
  });

  it('accetta le tre pagine indipendenti solo per gli ordini da ricevere', () => {
    const href = '/orders?stato=da-ricevere&q=Latte&pagina=2&pratiche=3&condivisi=5';
    expect(ordersReturnHref(href)).toBe(href);
    expect(ordersReturnHref('/orders?stato=ricevuti&pratiche=2&pagina=0&condivisi=3')).toBe('/orders?stato=ricevuti');
  });

  it('ignora parametri estranei e destinazioni esterne', () => {
    for (const value of [undefined, ['a', 'b'], '//example.test', '/orders/new', '/orders/../login', '/orders?stato=altro&ritorno=https://example.test&pagina=1.5']) {
      expect(ordersReturnHref(value)).toBe('/orders');
    }
    expect(ordersReturnHref('/orders?q=' + 'a'.repeat(100))).toBe('/orders?q=' + 'a'.repeat(80));
  });
});
