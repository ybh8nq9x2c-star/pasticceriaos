import { describe, it, expect } from 'vitest';
import {
  ORDER_RECEIPT_CAVEAT, UNKNOWN_LABEL, describePriceEvent, priceHistory, priceOrigin, toProductUnitPrice,
  type PriceEventFact,
} from '../price-origin';

const PO = '22222222-2222-4222-8222-222222222222';
const DOC = '33333333-3333-4333-8333-333333333333';
const LINE = '44444444-4444-4444-8444-444444444444';

// 12:00 UTC = 13:00 a Roma: la data non cambia col fuso.
const ev = (p: Partial<PriceEventFact> = {}): PriceEventFact => ({
  id: 'e1', source: 'manual', sourceId: null, unitPrice: 0.85, unit: 'kg',
  recordedAt: '2026-11-20T12:00:00Z', recordedBy: 'you', notes: null, ...p,
});

describe('priceOrigin — origine letta dal registro prezzi (ADR 007, 069)', () => {
  it('prezzo assente e nessun evento → «Prezzo da inserire»', () => {
    expect(priceOrigin({ unitPrice: null, productUnit: 'kg', lastEvent: null })).toEqual({
      kind: 'missing', label: 'Prezzo da inserire', href: null, note: null,
    });
  });

  it('fattura → «Da fattura n. … del …» con link al documento e chi l\'ha applicata', () => {
    const o = priceOrigin({
      unitPrice: 0.85, productUnit: 'kg',
      lastEvent: ev({ source: 'invoice', sourceId: LINE, recordedBy: 'owner',
        invoice: { documentId: DOC, number: '345', date: '2026-11-12' } }),
    });
    expect(o).toEqual({
      kind: 'invoice',
      label: 'Da fattura n. 345 del 12/11/2026',
      href: `/documents/${DOC}`,
      note: 'Applicato dal titolare il 20/11/2026',
    });
  });

  it('fattura senza numero o non più leggibile → non inventa né numero né link', () => {
    expect(describePriceEvent(ev({ source: 'invoice', invoice: { documentId: DOC, number: null, date: '2026-11-12' } }), 'kg').label)
      .toBe('Da fattura del 12/11/2026');
    const gone = describePriceEvent(ev({ source: 'invoice', invoice: null }), 'kg');
    expect(gone).toMatchObject({ label: 'Da fattura (documento non più leggibile)', href: null });
  });

  it('fattura in kg, prodotto in g → dichiara la conversione', () => {
    const o = describePriceEvent(ev({ source: 'invoice', unitPrice: 8.5, unit: 'kg',
      invoice: { documentId: DOC, number: '1', date: '2026-11-12' } }), 'g');
    expect(o.note).toContain('Registrato a €8,50/kg = €0,0085/g');
  });

  it('a mano → «Inserito a mano da te il …», nessun link', () => {
    expect(priceOrigin({ unitPrice: 0.85, productUnit: 'kg', lastEvent: ev() })).toEqual({
      kind: 'manual', label: 'Inserito a mano da te il 20/11/2026', href: null, note: null,
    });
    expect(describePriceEvent(ev({ recordedBy: 'baker' }), 'kg').label).toBe('Inserito a mano dal responsabile laboratorio il 20/11/2026');
    expect(describePriceEvent(ev({ recordedBy: 'former' }), 'kg').label).toContain('non più nell\'organizzazione');
  });

  it('ricezione ordine → link all\'ordine con avvertenza: non è un prezzo da fattura', () => {
    const o = priceOrigin({
      unitPrice: 0.85, productUnit: 'kg',
      lastEvent: ev({ source: 'order_receipt', sourceId: PO, recordedBy: null,
        order: { orderId: PO, orderDate: '2026-11-18', supplierName: 'Molino Rossi' } }),
    });
    expect(o.kind).toBe('order_receipt');
    expect(o.label).toBe('Da ricezione ordine del 18/11/2026 (Molino Rossi)');
    expect(o.href).toBe(`/orders/${PO}`);
    expect(o.note).toContain(ORDER_RECEIPT_CAVEAT);
  });

  it('backfill `unknown` → «di origine non registrata (prima del registro)», mai «a mano» o «fattura»', () => {
    const o = priceOrigin({ unitPrice: 1.2, productUnit: 'kg', lastEvent: ev({ source: 'unknown', recordedBy: null }) });
    expect(o.kind).toBe('unknown');
    expect(o.label).toBe(UNKNOWN_LABEL);
    expect(o.href).toBeNull();
    expect(o.label).not.toMatch(/fattura|mano/i);
  });

  it('import → «Da import … il …»', () => {
    expect(describePriceEvent(ev({ source: 'import' }), 'kg').label).toBe('Da import da te il 20/11/2026');
  });

  it('registro non leggibile → «non disponibile», non «inserito a mano»', () => {
    expect(priceOrigin({ unitPrice: 1, productUnit: 'kg', lastEvent: undefined }).kind).toBe('unavailable');
    expect(priceOrigin({ unitPrice: null, productUnit: 'kg', lastEvent: undefined }).kind).toBe('missing');
  });

  it('prezzo assente ma ultimo evento in unità non più convertibile → «da inserire» e lo spiega', () => {
    const o = priceOrigin({ unitPrice: null, productUnit: 'pz', lastEvent: ev({ unit: 'kg' }) });
    expect(o.kind).toBe('missing');
    expect(o.note).toContain('non è convertibile in pz');
  });

  it('prezzo senza evento (invariante violato) → dichiarato non registrato, non «a mano»', () => {
    expect(priceOrigin({ unitPrice: 2, productUnit: 'kg', lastEvent: null }).label).toBe(UNKNOWN_LABEL);
  });
});

describe('priceHistory — solo dagli eventi', () => {
  it('una riga per evento, nell\'unità del prodotto, nessuna riga inventata', () => {
    const rows = priceHistory([
      ev({ id: 'b', source: 'invoice', unitPrice: 9, unit: 'kg', invoice: { documentId: DOC, number: '7', date: '2026-11-25' } }),
      ev({ id: 'a', source: 'unknown', unitPrice: 8, unit: 'kg', recordedBy: null }),
    ], 'g');
    expect(rows.map((r) => r.id)).toEqual(['b', 'a']);
    expect(rows[0].productUnitPrice).toBeCloseTo(0.009);
    expect(rows[0].origin.kind).toBe('invoice');
    expect(rows[1].origin.kind).toBe('unknown');
    expect(priceHistory([], 'kg')).toEqual([]);
  });

  it('evento in unità non convertibile → prezzo nell\'unità dell\'evento (productUnitPrice null)', () => {
    expect(priceHistory([ev({ unit: 'pz' })], 'kg')[0].productUnitPrice).toBeNull();
  });
});

describe('toProductUnitPrice', () => {
  it('divide per il fattore di conversione riga → prodotto', () => {
    expect(toProductUnitPrice(8, 'kg', 'g')).toBeCloseTo(0.008);
    expect(toProductUnitPrice(8, 'kg', 'kg')).toBe(8);
    expect(toProductUnitPrice(8, 'pz', 'kg')).toBeNull();
  });
});

it('un prezzo provvisorio rimanda al DDT e non diventa verificato se il documento manca', () => {
  const ddt = { documentId: DOC, number: '148', date: '2026-11-20' };
  const origin = describePriceEvent(ev({ source: 'ddt_provisional', ddt }), 'kg');
  expect(origin.label).toContain('provvisorio da DDT n. 148');
  expect(origin.href).toBe(`/documents/${DOC}#prezzi-ddt`);
  expect(describePriceEvent(ev({ source: 'ddt_provisional' }), 'kg')).toMatchObject({
    href: null, label: 'Prezzo provvisorio da DDT',
  });
});
