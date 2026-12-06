import { describe, it, expect } from 'vitest';
import {
  FACT_LABELS,
  documentFact,
  expectedStock,
  expectedStockFact,
  receiptLineFacts,
  recordedStockFact,
  unconfirmedExpectedFact,
  type OpenOrderLine,
} from '../fact-state';

const line = (o: Partial<OpenOrderLine> = {}): OpenOrderLine => ({
  orderId: 'o1',
  orderStatus: 'sent',
  dispatchOutcome: 'delivered',
  quantityOrdered: 10,
  quantityReceived: 0,
  unit: 'kg',
  ...o,
});

describe('FACT_LABELS', () => {
  it('tre etichette, sempre le stesse', () => {
    expect(FACT_LABELS).toEqual({
      recorded: 'Registrato',
      expected: 'Atteso',
      to_verify: 'Da verificare',
    });
  });
});

describe('recordedStockFact', () => {
  it('quantità ≥ 0 → Registrato (anche zero: è un fatto registrato)', () => {
    expect(recordedStockFact(5).label).toBe('Registrato');
    expect(recordedStockFact(0).state).toBe('recorded');
  });
  it('sotto zero → Da verificare', () => {
    const f = recordedStockFact(-1.5);
    expect(f.state).toBe('to_verify');
    expect(f.detail).toContain('sotto zero');
  });
});

describe('expectedStock', () => {
  it('somma i residui degli ordini aperti nella stessa unità', () => {
    const e = expectedStock(
      [
        line({ orderId: 'a', quantityOrdered: 10, quantityReceived: 4 }),
        line({ orderId: 'b', orderStatus: 'partial', quantityOrdered: 5, quantityReceived: null }),
        line({ orderId: 'b', orderStatus: 'partial', quantityOrdered: 2.5, quantityReceived: 0 }),
      ],
      'kg',
    );
    expect(e.quantity).toBe(13.5);
    expect(e.orderCount).toBe(2);
    expect(expectedStockFact(e)).toEqual({ state: 'expected', label: 'Atteso', detail: 'da 2 ordini aperti' });
  });

  it('ignora bozze, ricevuti, annullati e righe già ricevute del tutto', () => {
    const e = expectedStock(
      [
        line({ orderStatus: 'draft' }),
        line({ orderStatus: 'received' }),
        line({ orderStatus: 'cancelled' }),
        line({ quantityOrdered: 3, quantityReceived: 3 }),
      ],
      'kg',
    );
    expect(e.quantity).toBe(0);
    expect(expectedStockFact(e)).toBeNull();
    expect(unconfirmedExpectedFact(e)).toBeNull();
  });

  it('invio non riuscito o da verificare → non è atteso, è da verificare', () => {
    const e = expectedStock(
      [line({ orderId: 'x', dispatchOutcome: 'failed' }), line({ orderId: 'y', dispatchOutcome: 'pending' })],
      'kg',
    );
    expect(e.quantity).toBe(0);
    expect(e.unconfirmedOrderIds.sort()).toEqual(['x', 'y']);
    expect(unconfirmedExpectedFact(e)).toEqual({
      state: 'to_verify',
      label: 'Da verificare',
      detail: '2 ordini con invio non attestato',
    });
  });

  it('invio manuale/legacy e confermato restano attesi', () => {
    const e = expectedStock(
      [line({ orderId: 'm', dispatchOutcome: 'manual' }), line({ orderId: 'l', dispatchOutcome: null }), line({ orderId: 'c', orderStatus: 'confirmed', dispatchOutcome: 'failed' })],
      'kg',
    );
    expect(e.quantity).toBe(30);
    expect(e.unconfirmedOrderIds).toEqual([]);
  });

  it('unità diversa → non sommata (nessuna conversione inventata), segnalata', () => {
    const e = expectedStock([line({ unit: 'pz' })], 'kg');
    expect(e.quantity).toBe(0);
    expect(e.otherUnitLines).toBe(1);
    expect(unconfirmedExpectedFact(e)?.detail).toBe("1 riga d'ordine in un'altra unità");
  });

  it('un solo ordine → singolare', () => {
    expect(expectedStockFact(expectedStock([line()], 'kg'))?.detail).toBe('da 1 ordine aperto');
  });
});

describe('documentFact', () => {
  it('ricevuto → Da verificare (da confrontare)', () => {
    expect(documentFact('received', 0)).toEqual({
      state: 'to_verify', label: 'Da verificare', detail: "da confrontare con l'ordine",
    });
  });
  it('anomalie → Da verificare con il numero di differenze', () => {
    expect(documentFact('anomaly', 2)?.detail).toBe("2 differenze con l'ordine");
    expect(documentFact('anomaly', 1)?.detail).toBe("1 differenza con l'ordine");
    expect(documentFact('anomaly', 0)?.state).toBe('to_verify');
  });
  it('confrontato → Registrato', () => {
    expect(documentFact('matched', 0)?.label).toBe('Registrato');
  });
  it('archiviato → nessuno dei tre stati', () => {
    expect(documentFact('archived', 0)).toBeNull();
  });
});

describe('receiptLineFacts', () => {
  const base = { qtyExpected: 10, qtyReceived: 10, qtyPosted: 0, lineStatus: 'matched' };

  it('ricevuto come atteso → niente da verificare, ancora in bozza', () => {
    const f = receiptLineFacts(base);
    expect(f.expected?.label).toBe('Atteso');
    expect(f.received).toBeNull();
    expect(f.posted).toBeNull();
    expect(f.difference).toBe(0);
    expect(f.pendingPost).toBe(10);
  });

  it('differenza DDT → Da verificare con il segno', () => {
    expect(receiptLineFacts({ ...base, qtyReceived: 8 }).received?.detail).toBe("−2 rispetto all'atteso");
    expect(receiptLineFacts({ ...base, qtyReceived: 10.5 }).received?.detail).toBe("+0,5 rispetto all'atteso");
  });

  it('discrepanza segnalata vince sul calcolo', () => {
    expect(receiptLineFacts({ ...base, lineStatus: 'discrepancy' }).received?.detail).toBe('differenza segnalata');
  });

  it('Registrato solo dopo la conferma (qty_posted)', () => {
    const f = receiptLineFacts({ ...base, qtyPosted: 6 });
    expect(f.posted).toEqual({ state: 'recorded', label: 'Registrato', detail: 'a magazzino' });
    expect(f.pendingPost).toBe(4);
  });

  it('riga senza ordine o non ancora contata → nessuna differenza', () => {
    expect(receiptLineFacts({ ...base, qtyExpected: null }).difference).toBeNull();
    expect(receiptLineFacts({ ...base, qtyExpected: null }).expected).toBeNull();
    expect(receiptLineFacts({ ...base, qtyReceived: 0 }).difference).toBeNull();
  });
});

describe('misure per intero: ordini e ricevimenti hanno 4 decimali', () => {
  it('expectedStock: un residuo di 0,0004 kg resta atteso, non «0»', () => {
    const e = expectedStock([line({ quantityOrdered: 0.0012, quantityReceived: 0.0008 })], 'kg');
    expect(e.quantity).toBe(0.0004);
    expect(expectedStockFact(e)?.detail).toBe('da 1 ordine aperto');
  });

  it('expectedStock: il rumore dei float sparisce (0,1 + 0,2 → 0,3)', () => {
    expect(expectedStock([line({ quantityOrdered: 0.1 }), line({ orderId: 'o2', quantityOrdered: 0.2 })], 'kg').quantity).toBe(0.3);
  });

  it('receiptLineFacts: 0,0004 kg meno dell\'atteso è una differenza, come per la revisione del ricevimento', () => {
    const f = receiptLineFacts({ qtyExpected: 1.0004, qtyReceived: 1, qtyPosted: 0, lineStatus: 'matched' });
    expect(f.difference).toBe(-0.0004);
    expect(f.received?.detail).toBe("−0,0004 rispetto all'atteso");
  });

  it('receiptLineFacts: quanto è ricevuto e non ancora a magazzino, per intero', () => {
    expect(receiptLineFacts({ qtyExpected: 0.0006, qtyReceived: 0.0006, qtyPosted: 0.0002, lineStatus: 'matched' }).pendingPost).toBe(0.0004);
  });
});
