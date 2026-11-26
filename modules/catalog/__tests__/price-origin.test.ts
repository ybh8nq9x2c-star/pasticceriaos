import { describe, it, expect } from 'vitest';
import { ORDER_CAVEAT, priceOrigin, toProductUnitPrice, type OrderPriceFact } from '../price-origin';

const PO = '22222222-2222-4222-8222-222222222222';
const SUP = '77777777-7777-4777-8777-777777777777';

const order = (p: Partial<OrderPriceFact> = {}): OrderPriceFact => ({
  orderId: PO, orderDate: '2026-11-20', supplierName: 'Molino Rossi', unitPriceSnapshot: 0.85, lineUnit: 'kg', ...p,
});

describe('priceOrigin — onestà sull\'origine del prezzo', () => {
  it('prezzo assente → «Prezzo da inserire», nessuna origine', () => {
    expect(priceOrigin({ unitPrice: null, productUnit: 'kg', lastOrder: order() })).toMatchObject({ kind: 'missing', href: null });
  });

  it('coincide con lo snapshot dell\'ultimo ordine → «ultimo prezzo registrato da ordine del …» con link', () => {
    const o = priceOrigin({ unitPrice: 0.85, productUnit: 'kg', lastOrder: order() });
    expect(o).toEqual({
      kind: 'order',
      label: 'Ultimo prezzo registrato da ordine del 20/11/2026 (Molino Rossi)',
      href: `/orders/${PO}`,
      note: ORDER_CAVEAT,
    });
    // la coincidenza non viene spacciata per conferma del fornitore
    expect(o.note).toMatch(/non è un prezzo confermato/);
  });

  it('coincide dopo la conversione di unità (riga in kg, prodotto in g)', () => {
    const o = priceOrigin({ unitPrice: 0.0085, productUnit: 'g', lastOrder: order({ unitPriceSnapshot: 8.5 }) });
    expect(o.kind).toBe('order');
  });

  it('non coincide → «inserito a mano o di origine non registrata», con il fatto vicino dichiarato', () => {
    const o = priceOrigin({ unitPrice: 0.9, productUnit: 'kg', lastOrder: order() });
    expect(o.kind).toBe('unrecorded');
    expect(o.label).toBe('Prezzo inserito a mano o di origine non registrata');
    expect(o.href).toBeNull();
    expect(o.note).toBe('L\'ultimo ordine del 20/11/2026 (Molino Rossi) riportava €0,85/kg');
  });

  it('nessun ordine con prezzo → origine non registrata, senza inventare uno storico', () => {
    const o = priceOrigin({ unitPrice: 1.2, productUnit: 'kg', lastOrder: null, priceList: [] });
    expect(o).toEqual({ kind: 'unrecorded', label: 'Prezzo inserito a mano o di origine non registrata', href: null, note: null });
    expect(o.label).not.toMatch(/fattura|storico/i);
  });

  it('coincide con una voce di listino attiva → listino con data di validità', () => {
    const o = priceOrigin({
      unitPrice: 1.2, productUnit: 'kg', lastOrder: null,
      priceList: [{ supplierId: SUP, supplierName: 'Molino Rossi', unitPrice: 1.2, unit: 'kg', validFrom: '2026-10-01' }],
    });
    expect(o).toMatchObject({ kind: 'price_list', href: `/suppliers/${SUP}/price-list` });
    expect(o.label).toBe('Coincide con il listino Molino Rossi valido dal 01/10/2026');
  });

  it('l\'ordine ha la precedenza sul listino', () => {
    const o = priceOrigin({
      unitPrice: 0.85, productUnit: 'kg', lastOrder: order(),
      priceList: [{ supplierId: SUP, supplierName: 'X', unitPrice: 0.85, unit: 'kg', validFrom: '2026-10-01' }],
    });
    expect(o.kind).toBe('order');
  });

  it('lettura ordini fallita → «non disponibile», non «inserito a mano»', () => {
    expect(priceOrigin({ unitPrice: 1, productUnit: 'kg', lastOrder: undefined }).kind).toBe('unavailable');
  });

  it('unità non confrontabile (pz vs kg) → non coincide e lo dice', () => {
    const o = priceOrigin({ unitPrice: 0.85, productUnit: 'kg', lastOrder: order({ lineUnit: 'pz' }) });
    expect(o.kind).toBe('unrecorded');
    expect(o.note).toContain('unità non confrontabile');
  });

  it('nessuna etichetta suggerisce una fattura verificata (serve l\'ADR 007)', () => {
    const all = [
      priceOrigin({ unitPrice: 0.85, productUnit: 'kg', lastOrder: order() }),
      priceOrigin({ unitPrice: 0.9, productUnit: 'kg', lastOrder: order() }),
      priceOrigin({ unitPrice: null, productUnit: 'kg', lastOrder: null }),
    ];
    for (const o of all) expect(o.label).not.toMatch(/fattura/i);
  });
});

describe('toProductUnitPrice', () => {
  it('divide per il fattore di conversione riga → prodotto', () => {
    expect(toProductUnitPrice(8, 'kg', 'g')).toBeCloseTo(0.008);
    expect(toProductUnitPrice(8, 'kg', 'kg')).toBe(8);
    expect(toProductUnitPrice(8, 'pz', 'kg')).toBeNull();
  });
});
