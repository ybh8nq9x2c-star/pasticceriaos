import { describe, expect, it } from 'vitest';
import { describeLeft, matchSharedOrder, type SaidLine, type SharedItem } from '../shared-order';

const said = (name: string, quantity: number, unit: SaidLine['unit'] = 'kg'): SaidLine => ({ ingredientProductId: `ing-${name}`, name, quantity, unit });
const item = (id: string, name: string, unit: SharedItem['unit'], unitPrice: number | null): SharedItem => ({ id, name, unit, unitPrice });

describe('matchSharedOrder — righe dette in chat sul catalogo condiviso del fornitore', () => {
  it('nome uguale: stessa voce, prezzo del fornitore, totale', () => {
    const m = matchSharedOrder([said('Burro', 10), said('Farina 00', 25)], [item('c1', 'burro', 'kg', 8.5), item('c2', 'Farina 00', 'kg', 1.2)]);
    expect(m.left).toEqual([]);
    expect(m.lines.map((l) => [l.catalogItemId, l.quantity, l.unit, l.saidAs])).toEqual([['c1', 10, 'kg', []], ['c2', 25, 'kg', []]]);
    expect(m.total).toBeCloseTo(115);
    expect(m.unpriced).toBe(0);
  });

  it('unità convertibile: la quantità passa nell’unità del catalogo', () => {
    const m = matchSharedOrder([said('Lievito', 500, 'g')], [item('c1', 'Lievito', 'kg', 4)]);
    expect(m.lines[0]).toMatchObject({ quantity: 0.5, unit: 'kg' });
    expect(m.total).toBeCloseTo(2);
  });

  it('stesso nome in due formati: vince la voce nella stessa unità', () => {
    const m = matchSharedOrder([said('Uova', 30, 'pz')], [item('c1', 'Uova', 'kg', 3), item('c2', 'Uova', 'pz', 0.25)]);
    expect(m.lines.map((l) => l.catalogItemId)).toEqual(['c2']);
  });

  it('una sola voce contiene le parole dette: si propone dichiarando la sostituzione', () => {
    const m = matchSharedOrder([said('Burro', 10)], [item('c1', 'Burro 82% panetto', 'kg', 9), item('c2', 'Farina 00', 'kg', 1.2)]);
    expect(m.lines).toHaveLength(1);
    expect(m.lines[0]).toMatchObject({ catalogItemId: 'c1', name: 'Burro 82% panetto', saidAs: ['Burro'] });
  });

  it('più voci possibili: non sceglie, la riga resta fuori con i candidati', () => {
    const m = matchSharedOrder([said('Panna', 5, 'l')], [item('c1', 'Panna 35%', 'l', 4), item('c2', 'Panna vegetale', 'l', 3)]);
    expect(m.lines).toEqual([]);
    expect(m.left).toEqual([{ ingredientProductId: 'ing-Panna', name: 'Panna', reason: 'ambiguous', candidates: ['Panna 35%', 'Panna vegetale'] }]);
    expect(describeLeft(m.left[0])).toBe('Panna (nel suo catalogo ci sono più prodotti: Panna 35%, Panna vegetale)');
    expect(m.total).toBeNull();
  });

  it('parola contenuta in un’altra parola non basta («latte» non è «lattebusche»)', () => {
    const m = matchSharedOrder([said('Latte', 10, 'l')], [item('c1', 'Lattebusche yogurt', 'l', 2)]);
    expect(m.left.map((l) => l.reason)).toEqual(['not_in_catalog']);
  });

  it('assente o in unità non convertibile: fuori dall’ordine, con il motivo', () => {
    const m = matchSharedOrder([said('Zucchero', 10), said('Vaniglia', 2, 'kg')], [item('c1', 'Vaniglia', 'pz', 1.5)]);
    expect(m.left.map((l) => [l.name, l.reason])).toEqual([['Zucchero', 'not_in_catalog'], ['Vaniglia', 'unit_incompatible']]);
    expect(describeLeft(m.left[0])).toBe('Zucchero (non è nel suo catalogo)');
  });

  it('due righe sulla stessa voce si sommano', () => {
    const m = matchSharedOrder([said('Burro', 10), said('Burro', 500, 'g')], [item('c1', 'Burro', 'kg', 8)]);
    expect(m.lines).toHaveLength(1);
    expect(m.lines[0].quantity).toBe(10.5);
    expect(m.total).toBeCloseTo(84);
  });

  it('una riga senza prezzo a listino: nessun totale, mai una somma parziale', () => {
    const m = matchSharedOrder([said('Burro', 10), said('Farina 00', 25)], [item('c1', 'Burro', 'kg', 8.5), item('c2', 'Farina 00', 'kg', null)]);
    expect(m.total).toBeNull();
    expect(m.unpriced).toBe(1);
  });
});
