// Il riepilogo prima della conferma legge il residuo EFFETTIVO dell'ordine (ordinato − già arrivato in tutte
// le sessioni), non l'atteso salvato sulla riga: con 8 kg ancora da ricevere e 10 consegnati la persona legge
// «Ricevuti 10 kg, 2 kg oltre il residuo dell'ordine» prima del tap, perché il database rifiuta il carico (P0046).
import { describe, expect, it } from 'vitest';
import type { UnitOfMeasure } from '@/lib/database.types';
import { orderLineResidual, overResidualLines, overResidualText, type OrderLineFacts } from '../review';

type Line = Parameters<typeof overResidualLines>[0][number];
const line = (over: Partial<Line> = {}): Line => ({
  id: 'l1', orderLineItemId: 'o1', productName: 'Farina 00', rawProductName: 'FARINA 00 SACCO 25', qtyReceived: 0, qtyPosted: 0, unit: 'kg', ...over,
});
const order = (ordered: number, received: number, unit: UnitOfMeasure = 'kg'): Record<string, OrderLineFacts> => ({ o1: { ordered, received, unit } });
const texts = (lines: Line[], orders: Record<string, OrderLineFacts>) => overResidualLines(lines, orders).map((o) => `${o.name} · ${overResidualText(o)}`);

describe('riepilogo prima della conferma: oltre il residuo dell\'ordine', () => {
  it('stesso ricevimento dopo un parziale (20 ordinati, 12 già a magazzino, ne scrive 22): la consegna è 10, non 22', () => {
    const out = overResidualLines([line({ qtyReceived: 22, qtyPosted: 12 })], order(20, 12));
    expect(out).toEqual([{ orderLineItemId: 'o1', lineId: 'l1', name: 'Farina 00', received: 10, over: 2, unit: 'kg' }]);
    expect(overResidualText(out[0])).toBe('Ricevuti 10 kg, 2 kg oltre il residuo dell\'ordine');
  });

  it('ricevimento nuovo dopo un parziale chiuso (atteso 8 dalla riga d\'ordine): stessa frase', () => {
    expect(texts([line({ qtyReceived: 10 })], order(20, 12))).toEqual(['Farina 00 · Ricevuti 10 kg, 2 kg oltre il residuo dell\'ordine']);
  });

  it('l\'atteso della riga non conta: è il residuo dell\'ordine a decidere', () => {
    // La riga non porta l'atteso: anche un atteso di allora (20) non nasconde i 2 kg oltre gli 8 ancora attesi.
    expect(texts([{ ...line({ qtyReceived: 10 }), qtyExpected: 20 } as Line], order(20, 12))).toHaveLength(1);
  });

  it('8 su 8, nei due modi: nessuna frase, la riga d\'ordine si chiude', () => {
    expect(overResidualLines([line({ qtyReceived: 20, qtyPosted: 12 })], order(20, 12))).toEqual([]);
    expect(overResidualLines([line({ qtyReceived: 8 })], order(20, 12))).toEqual([]);
    expect(orderLineResidual(order(20, 12).o1, [line({ qtyReceived: 8 })])).toMatchObject({ inDraft: 8, stillToReceive: 0, overResidual: 0 });
  });

  it('meno del residuo: nessuna frase, il resto resta atteso', () => {
    expect(overResidualLines([line({ qtyReceived: 5 })], order(20, 12))).toEqual([]);
    expect(orderLineResidual(order(20, 12).o1, [line({ qtyReceived: 5 })])).toMatchObject({ stillToReceive: 3, overResidual: 0 });
  });

  it('due lotti della stessa riga d\'ordine si sommano (6 kg + 4000 g su 8): una frase, sulla prima riga', () => {
    const out = overResidualLines([
      line({ id: 'a', qtyReceived: 6 }),
      line({ id: 'b', qtyReceived: 4000, unit: 'g', productName: null, rawProductName: 'Farina lotto B' }),
    ], order(20, 12));
    expect(out).toEqual([{ orderLineItemId: 'o1', lineId: 'a', name: 'Farina 00', received: 10, over: 2, unit: 'kg' }]);
  });

  it('riga in grammi, ordine in chili: la frase è nell\'unità dell\'ordine', () => {
    expect(texts([line({ qtyReceived: 10_000, unit: 'g' })], order(20, 12))).toEqual(['Farina 00 · Ricevuti 10 kg, 2 kg oltre il residuo dell\'ordine']);
  });

  it('i decimali del DDT: 2,5 kg di mandorle su 2 ordinati', () => {
    expect(texts([line({ productName: 'Mandorle pelate', qtyReceived: 2.5 })], order(2, 0))).toEqual(['Mandorle pelate · Ricevuti 2,5 kg, 0,5 kg oltre il residuo dell\'ordine']);
  });

  it('unità non convertibile: nessuna cifra inventata, nessuna frase', () => {
    expect(overResidualLines([line({ qtyReceived: 3, unit: 'pz' })], order(20, 12))).toEqual([]);
  });

  it('entro la tolleranza del database (0,0001) non è oltre', () => {
    expect(overResidualLines([line({ qtyReceived: 8.0001 })], order(20, 12))).toEqual([]);
    expect(overResidualLines([line({ qtyReceived: 8.0002 })], order(20, 12))).toHaveLength(1);
  });

  it('righe senza riga d\'ordine o con una riga d\'ordine sconosciuta restano fuori', () => {
    expect(overResidualLines([line({ orderLineItemId: null, qtyReceived: 30 })], order(20, 12))).toEqual([]);
    expect(overResidualLines([line({ orderLineItemId: 'altro', qtyReceived: 30 })], order(20, 12))).toEqual([]);
  });

  it('nome dal prodotto, altrimenti dalla riga; unità brevi', () => {
    expect(overResidualLines([line({ productName: null, qtyReceived: 10 })], order(20, 12))[0].name).toBe('FARINA 00 SACCO 25');
    expect(overResidualText({ received: 12, over: 2, unit: 'bustina' })).toBe('Ricevuti 12 bust., 2 bust. oltre il residuo dell\'ordine');
  });
});
