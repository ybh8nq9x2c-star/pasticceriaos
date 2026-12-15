// Reduction System R3 — confronto ORDINATO · RICEVUTO · DOCUMENTATO (compare.ts).
// Collaudi 8 e 9 della specifica, sul modulo puro: unità, consegne parziali,
// fattura cumulativa, righe copiate dall'ordine, lettura parziale, precisione.
import { describe, expect, it } from 'vitest';
import { compareDocument, formatComparePrice, type CompareDocLine, type CompareInput, type CompareOrderLine } from '../compare';

const FAR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BUR = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const UOV = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const order = (p: Partial<CompareOrderLine> = {}): CompareOrderLine => ({
  id: 'o-far', ingredientProductId: FAR, name: 'Farina 00', ordered: 10, unit: 'kg', unitPrice: 0.8, received: 0, ...p,
});
const doc = (p: Partial<CompareDocLine> = {}): CompareDocLine => ({
  id: 'l1', orderLineItemId: null, ingredientProductId: FAR, description: 'Farina 00', quantity: 10, unit: 'kg', unitPrice: null, source: 'document_read', ...p,
});
const input = (p: Partial<CompareInput>): CompareInput => ({
  documentType: 'delivery_note', coverage: 'complete', totalAmount: null, lines: [doc()], orderLines: [order()],
  otherDocumented: new Map(), receivedOnOwnReceipt: null, ...p,
});
const types = (r: ReturnType<typeof compareDocument>) => r.anomalies.map((a) => a.anomalyType);

describe('unità: le quantità si confrontano nell\'unità della riga d\'ordine', () => {
  it('una confezione in attesa di conversione non diventa né 0 kg né una differenza sul totale', () => {
    const r = compareDocument(input({ totalAmount: 8, lines: [
      doc({ quantity: null, unit: null, docQuantity: 1, docUnit: 'CFZ', unitPrice: 8 }),
    ] }));
    expect(r.anomalies).toMatchObject([{ anomalyType: 'unit_mismatch', actualValue: '1 CFZ' }]);
    expect(r.figures).toEqual([]);
    expect(r.lines[0]).toMatchObject({ matched: false, quantityVariance: null });
  });

  it('una quantità illeggibile resta da verificare anche con unità nota', () => {
    const r = compareDocument(input({ lines: [doc({ quantity: null, docQuantity: null })] }));
    expect(r.anomalies).toMatchObject([{ actualValue: null }]);
    expect(r.figures).toEqual([]);
    expect(r.status).toBe('anomaly');
  });

  it('5 g contro 5 kg NON sono uguali', () => {
    // Prima di R3 il confronto guardava i numeri nudi: 5 = 5, documento «verificato».
    // Ricevuti 5 kg, DDT da 5 g: il documentato (0,005 kg) non è il ricevuto.
    const r = compareDocument(input({ orderLines: [order({ ordered: 5, received: 5 })], lines: [doc({ quantity: 5, unit: 'g' })] }));
    expect(r).toMatchObject({ status: 'unverified', limit: 'received_differs' });
    expect(r.figures[0]).toMatchObject({ ordered: 5, received: 5, documented: 0.005, unit: 'kg' });
    expect(r.lines[0].quantityVariance).toBe(-4.995);
    expect(r.notes.join(' ')).toMatch(/ricevuti 5 kg, i DDT ne documentano 0,005 kg/);
    // Con il ricevimento di QUEL DDT collegato è una differenza del documento, non un'attesa.
    const own = compareDocument(input({ orderLines: [order({ ordered: 5, received: 5 })], lines: [doc({ quantity: 5, unit: 'g' })], receivedOnOwnReceipt: new Map([['o-far', 5]]) }));
    expect(own.status).toBe('anomaly');
    expect(types(own)).toEqual(['received_mismatch']);
  });

  it('5000 g sono 5 kg: stessa quantità scritta in un\'altra unità', () => {
    const r = compareDocument(input({ orderLines: [order({ ordered: 5, received: 5 })], lines: [doc({ quantity: 5000, unit: 'g' })] }));
    expect(r).toMatchObject({ status: 'matched', anomalies: [], notes: [] });
    expect(r.lines[0]).toMatchObject({ matched: true, quantityVariance: 0 });
  });

  it('5 kg in fattura contro 5 g ordinati: fatturato oltre il ricevuto, mai «uguale»', () => {
    const r = compareDocument(input({
      documentType: 'invoice', orderLines: [order({ ordered: 5, unit: 'g', received: 5 })], lines: [doc({ quantity: 5, unit: 'kg' })],
    }));
    expect(r.status).toBe('anomaly');
    expect(types(r)).toEqual(['received_mismatch']);
    expect(r.figures[0].documented).toBe(5000);
  });

  it('kg contro pezzi non si confrontano: anomalia di unità, nessuna quantità sommata', () => {
    const r = compareDocument(input({ orderLines: [order({ id: 'o-uov', ingredientProductId: UOV, name: 'Uova', ordered: 30, unit: 'pz' })], lines: [doc({ ingredientProductId: UOV, description: 'Uova', quantity: 2, unit: 'kg' })] }));
    expect(types(r)).toEqual(['unit_mismatch']);
    expect(r.lines[0]).toMatchObject({ matched: false, quantityVariance: null });
    expect(r.figures).toEqual([]);
  });
});

describe('consegne parziali e fattura cumulativa (ordine 10 kg, consegne 6 e 4 kg)', () => {
  it('primo DDT da 6 kg: consegna parziale con il residuo, nessuna anomalia', () => {
    // Prima di R3 un DDT parziale era una «differenza quantità» da chiudere a mano.
    const r = compareDocument(input({ lines: [doc({ quantity: 6 })], receivedOnOwnReceipt: new Map([['o-far', 6]]) }));
    expect(r).toMatchObject({ status: 'matched', anomalies: [] });
    expect(r.notes).toEqual(['Farina 00: consegna parziale, 6 kg di 10 kg. Restano attesi 4 kg.']);
    expect(r.lines[0].quantityVariance).toBe(-4);
  });

  it('secondo DDT da 4 kg (in grammi): con il primo fa 10, ordine completo', () => {
    const r = compareDocument(input({
      lines: [doc({ quantity: 4000, unit: 'g' })], otherDocumented: new Map([['o-far', 6]]), receivedOnOwnReceipt: new Map([['o-far', 4]]),
    }));
    expect(r).toMatchObject({ status: 'matched', anomalies: [], notes: [] });
    expect(r.figures[0]).toMatchObject({ documented: 4, documentedElsewhere: 6, ordered: 10 });
  });

  it('un terzo DDT porterebbe il totale oltre l\'ordinato: anomalia sul TOTALE, con le parti', () => {
    const r = compareDocument(input({ orderLines: [order({ received: 12 })], lines: [doc({ quantity: 2 })], otherDocumented: new Map([['o-far', 10]]) }));
    expect(types(r)).toEqual(['quantity_mismatch']);
    expect(r.anomalies[0]).toMatchObject({ expectedValue: '10 kg', actualValue: '12 kg' });
    expect(r.anomalies[0].description).toMatch(/questo DDT 2 kg, altri DDT 10 kg/);
  });

  it('DDT diverso da ciò che il suo ricevimento ha caricato: «diverso dal ricevuto»', () => {
    const r = compareDocument(input({ lines: [doc({ quantity: 6 })], receivedOnOwnReceipt: new Map([['o-far', 5]]) }));
    expect(types(r)).toEqual(['received_mismatch']);
    expect(r.anomalies[0]).toMatchObject({ expectedValue: 'ricevuti 5 kg', actualValue: 'sul DDT 6 kg' });
  });

  it('fattura cumulativa da 10 kg sulle due consegne (ricevuti 10): verificata', () => {
    const r = compareDocument(input({
      documentType: 'invoice', orderLines: [order({ received: 10 })], lines: [doc({ quantity: 10, unitPrice: 0.8 })], totalAmount: 8,
    }));
    expect(r).toMatchObject({ status: 'matched', anomalies: [], notes: [] });
    expect(r.figures[0]).toMatchObject({ ordered: 10, received: 10, documented: 10 });
  });

  it('fattura della sola prima consegna (6 su 10 ricevuti): resta da fatturare, senza anomalia', () => {
    const r = compareDocument(input({ documentType: 'invoice', orderLines: [order({ received: 10 })], lines: [doc({ quantity: 6 })] }));
    expect(r.status).toBe('matched');
    expect(r.notes).toEqual(['Farina 00: fatturati 6 kg su 10 kg ricevuti. Restano da fatturare 4 kg.']);
  });

  it('seconda fattura che supera il ricevuto (6 + 6 su 10): fatturato più del ricevuto', () => {
    const r = compareDocument(input({
      documentType: 'invoice', orderLines: [order({ received: 10 })], lines: [doc({ quantity: 6 })], otherDocumented: new Map([['o-far', 6]]),
    }));
    expect(types(r)).toEqual(['received_mismatch']);
    expect(r.anomalies[0]).toMatchObject({ expectedValue: 'ricevuti 10 kg', actualValue: 'fatturati 12 kg' });
  });

  it('fattura prima della merce (ricevuti 0): non può dirsi verificata', () => {
    const r = compareDocument(input({ documentType: 'invoice', lines: [doc({ quantity: 10 })] }));
    expect(types(r)).toEqual(['received_mismatch']);
  });

  it('una riga dell\'ordine non in questo DDT è una nota (resto atteso), non una «riga mancante»', () => {
    const r = compareDocument(input({
      orderLines: [order({ received: 10 }), order({ id: 'o-bur', ingredientProductId: BUR, name: 'Burro', ordered: 5 })], lines: [doc()],
    }));
    expect(r.anomalies).toEqual([]);
    expect(r.notes).toEqual(['Burro: non è in questa consegna, restano attesi 5 kg.']);
  });

  it('DDT archiviato prima di registrare l\'arrivo: nessuna anomalia, ma non verificato finché la merce non c\'è', () => {
    const before = compareDocument(input({ lines: [doc({ quantity: 6 })] }));
    expect(before).toMatchObject({ status: 'unverified', limit: 'received_differs', anomalies: [] });
    expect(before.notes.join(' ')).toMatch(/sui DDT 6 kg, a magazzino risultano ricevuti 0 kg/);
    // Registrato l'arrivo (6 kg) lo stesso confronto si chiude da solo.
    const after = compareDocument(input({ orderLines: [order({ received: 6 })], lines: [doc({ quantity: 6 })] }));
    expect(after).toMatchObject({ status: 'matched', limit: null });
  });

  it('due consegne ricevute, un solo DDT archiviato: «manca un DDT?», non un falso verificato', () => {
    const r = compareDocument(input({ orderLines: [order({ received: 10 })], lines: [doc({ quantity: 6 })] }));
    expect(r).toMatchObject({ status: 'unverified', limit: 'received_differs', anomalies: [] });
    expect(r.notes.join(' ')).toMatch(/Manca un DDT\?/);
  });

  it('per una conferma d\'ordine la riga assente resta un\'anomalia', () => {
    const r = compareDocument(input({
      documentType: 'order_confirmation', orderLines: [order(), order({ id: 'o-bur', ingredientProductId: BUR, name: 'Burro', ordered: 5 })], lines: [doc()],
    }));
    expect(types(r)).toEqual(['missing_item']);
  });
});

describe('prezzi: stessa unità prima di guardare la differenza, precisione conservata', () => {
  it('€0,80/kg in fattura contro 0,0008 €/g ordinati: stesso prezzo', () => {
    const r = compareDocument(input({
      documentType: 'invoice', orderLines: [order({ ordered: 10000, unit: 'g', unitPrice: 0.0008, received: 10000 })], lines: [doc({ quantity: 10, unit: 'kg', unitPrice: 0.8 })],
    }));
    expect(r).toMatchObject({ status: 'matched', anomalies: [] });
    expect(r.lines[0].priceVariance).toBe(0);
  });

  it('€0,45/kg ordinati (0,00045 €/g), fattura a €0,50/kg: differenza vista, e mostrata nell\'unità della fattura', () => {
    // Prima di R3 la differenza per grammo (0,00005) spariva arrotondata a 4 decimali e sotto la soglia di un centesimo.
    const r = compareDocument(input({
      documentType: 'invoice', orderLines: [order({ ordered: 10000, unit: 'g', unitPrice: 0.00045, received: 10000 })], lines: [doc({ quantity: 10, unit: 'kg', unitPrice: 0.5 })],
    }));
    expect(types(r)).toEqual(['price_mismatch']);
    expect(r.anomalies[0]).toMatchObject({ expectedValue: '€0,4500/kg', actualValue: '€0,5000/kg' });
    expect(r.lines[0].priceVariance).toBe(0.00005);
  });

  it('variazione sotto l\'1% e sotto il centesimo: non è un\'anomalia, ma la differenza resta registrata', () => {
    const r = compareDocument(input({ documentType: 'invoice', orderLines: [order({ received: 10, unitPrice: 0.8 })], lines: [doc({ unitPrice: 0.805 })] }));
    expect(r.anomalies).toEqual([]);
    expect(r.lines[0].priceVariance).toBe(0.005);
  });

  it('i prezzi piccoli si leggono per intero', () => {
    expect(formatComparePrice(0.00045, 'g')).toBe('€0,000450/g');
    expect(formatComparePrice(1.2, 'kg')).toBe('€1,2000/kg');
  });

  it('totale dichiarato diverso dalla somma delle righe: anomalia; con lettura parziale non si giudica', () => {
    const base = { documentType: 'invoice' as const, orderLines: [order({ received: 10 })], lines: [doc({ unitPrice: 0.8 })], totalAmount: 9.5 };
    expect(types(compareDocument(input(base)))).toEqual(['total_mismatch']);
    expect(types(compareDocument(input({ ...base, coverage: 'partial' })))).toEqual([]);
  });
});

describe('la fonte decide se «nessuna differenza» vuol dire «verificato»', () => {
  it('righe copiate dall\'ordine: nessuna differenza, ma NON verificato', () => {
    // Prima di R3 il documento precompilato dall'ordine si «verificava» da solo contro l'ordine da cui era copiato.
    const r = compareDocument(input({ orderLines: [order({ received: 10 })], lines: [doc({ source: 'order_copy' })] }));
    expect(r).toMatchObject({ status: 'unverified', limit: 'order_copy', anomalies: [] });
    expect(r.notes.join(' ')).toMatch(/copiate dall'ordine/);
  });

  it('le stesse righe, controllate dall\'operatore: verificato', () => {
    expect(compareDocument(input({ orderLines: [order({ received: 10 })], lines: [doc({ source: 'operator' })] }))).toMatchObject({ status: 'matched', limit: null });
  });

  it('basta una riga abbinata non copiata perché il limite «copiato» non valga', () => {
    const r = compareDocument(input({
      orderLines: [order({ received: 10 }), order({ id: 'o-bur', ingredientProductId: BUR, name: 'Burro', ordered: 5, received: 5 })],
      lines: [doc({ source: 'order_copy' }), doc({ id: 'l2', ingredientProductId: BUR, description: 'Burro', quantity: 5, source: 'document_read' })],
    }));
    expect(r).toMatchObject({ status: 'matched', limit: null });
  });

  it('lettura parziale (foto tagliata): non verificato, e le righe non lette non sono «mancanti»', () => {
    const r = compareDocument(input({
      coverage: 'partial', orderLines: [order({ received: 10 }), order({ id: 'o-bur', ingredientProductId: BUR, name: 'Burro', ordered: 5 })], lines: [doc()],
    }));
    expect(r).toMatchObject({ status: 'unverified', limit: 'partial_reading', anomalies: [] });
    expect(r.notes.join(' ')).not.toMatch(/Burro/);
  });

  it('una differenza vera prevale sul limite: resta un\'anomalia da guardare', () => {
    const r = compareDocument(input({ orderLines: [order({ received: 12 })], lines: [doc({ source: 'order_copy', quantity: 12 })] }));
    expect(r.status).toBe('anomaly');
    expect(types(r)).toEqual(['quantity_mismatch']);
  });

  it('riga non ordinata: anomalia, e non conta fra le righe abbinate', () => {
    const r = compareDocument(input({ orderLines: [order({ received: 10 })], lines: [doc(), doc({ id: 'l2', ingredientProductId: null, description: 'Lievito madre', quantity: 1 })] }));
    expect(types(r)).toEqual(['extra_item']);
    expect(r.lines.map((l) => l.matched)).toEqual([true, false]);
    expect(r.limit).toBe('unmatched_lines');
  });

  it('un nome identico non cambia un ingrediente scelto con id diverso', () => {
    const r = compareDocument(input({ documentType: 'invoice', lines: [doc({ ingredientProductId: BUR })] }));
    expect(r.limit).toBe('unmatched_lines');
    expect(r.lines[0]).toMatchObject({ ingredientProductId: BUR, matched: false, orderLineItemId: null });
    expect(types(r)).toContain('extra_item');
  });

  it('un documento senza righe resta da verificare', () => {
    const r = compareDocument(input({ documentType: 'invoice', lines: [] }));
    expect(r.limit).toBe('unmatched_lines');
    expect(r.status).not.toBe('matched');
  });
});
