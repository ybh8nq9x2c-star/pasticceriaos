// Reduction System R3 — viste interne di Magazzino e filtri ricordati.
import { describe, expect, it } from 'vitest';
import { WAREHOUSE_VIEWS, filterCookieName, filtersQuery, rememberedQuery, viewHref } from '@/lib/warehouse-views';

describe('viste di Magazzino', () => {
  it('sono cinque, riconoscibili, ognuna con il suo indirizzo', () => {
    expect(WAREHOUSE_VIEWS.map((v) => [v.label, v.href])).toEqual([
      ['Scorte', '/inventory'], ['Ordini', '/orders'], ['Ricevimenti', '/receipts'], ['Documenti', '/documents'], ['Movimenti', '/inventory/movements'],
    ]);
  });

  it('il filtro corrente tiene solo le chiavi della vista e i valori ben formati', () => {
    expect(filtersQuery('documenti', { stato: 'anomaly', q: 'Molino Rossi', pagina: '3', tipo: '' })).toBe('stato=anomaly&q=Molino+Rossi');
    expect(filtersQuery('ricevimenti', { tab: 'aperti', supplier: '0b0f3c1e-0000-4000-8000-000000000000' })).toBe('tab=aperti&supplier=0b0f3c1e-0000-4000-8000-000000000000');
    // Il prodotto non è un filtro della vista Movimenti: è il contesto di una scheda.
    expect(filtersQuery('movimenti', { ingredient: '0b0f3c1e-0000-4000-8000-000000000000', tipo: 'waste', dal: '2026-11-01' })).toBe('tipo=waste&dal=2026-11-01');
    expect(filtersQuery('ordini', { q: ['burro', 'farina'] })).toBe('q=burro');
  });

  it('un valore che non è un filtro non viene ricordato', () => {
    expect(filtersQuery('documenti', { q: 'x'.repeat(81) })).toBe('');
    expect(filtersQuery('documenti', { q: '<script>alert(1)</script>' })).toBe('');
    expect(filtersQuery('documenti', { q: 'a&stato=archived' })).toBe('');
    expect(filtersQuery('documenti', { stato: 'https://esempio.test/?a=1' })).toBe('');
  });

  it('il cookie si rilegge con le stesse regole: un cookie manomesso non diventa un indirizzo', () => {
    expect(rememberedQuery('documenti', encodeURIComponent('stato=anomaly&q=Molino+Rossi'))).toBe('stato=anomaly&q=Molino+Rossi');
    expect(rememberedQuery('documenti', encodeURIComponent('stato=anomaly&redirect=//evil.test'))).toBe('stato=anomaly');
    expect(rememberedQuery('documenti', '%E0%A4%A')).toBe('');
    expect(rememberedQuery('documenti', 'x'.repeat(500))).toBe('');
    expect(rememberedQuery('documenti', undefined)).toBe('');
  });

  it('le altre viste riaprono con il filtro ricordato; la vista attiva torna pulita', () => {
    expect(viewHref('documenti', 'stato=anomaly', false)).toBe('/documents?stato=anomaly');
    expect(viewHref('documenti', 'stato=anomaly', true)).toBe('/documents');
    expect(viewHref('scorte', '', false)).toBe('/inventory');
  });

  it('un cookie per vista', () => {
    expect(new Set(WAREHOUSE_VIEWS.map((v) => filterCookieName(v.key))).size).toBe(5);
  });
});
