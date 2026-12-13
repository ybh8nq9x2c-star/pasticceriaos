import { describe, expect, it } from 'vitest';
import { manualSaleAdapter } from '../adapters';
import { parsePieces, piecePrice, saleAmount } from '../amounts';

const line = { externalProductRef: 'Panino', quantity: 3, unitPrice: 1.2 };
const sale = { externalSaleId: 's1', lines: [line, { ...line, quantity: 0.125, unitPrice: 1 }] };

describe('Importo della vendita manuale', () => {
  it('somma gli importi delle singole righe al centesimo', () => {
    const result = manualSaleAdapter.toCanonical(sale);
    expect(result.lines.map(l => l.lineAmount)).toEqual([3.6, 0.13]);
    expect(result.totalAmount).toBe(3.73);
  });
  it('conserva il totale esplicito dello scontrino', () => {
    expect(manualSaleAdapter.toCanonical({ ...sale, totalAmount: 3 }).totalAmount).toBe(3);
  });
  it('non inventa un incasso se anche solo una riga è senza prezzo', () => {
    for (const unitPrice of [null, undefined, '']) {
      const result = manualSaleAdapter.toCanonical({ ...sale, lines: [line, { ...line, unitPrice }] });
      expect(result.totalAmount).toBeNull();
      expect(result.lines[1].lineAmount).toBeNull();
    }
    expect(saleAmount([{ quantity: 2, unitPrice: 0 }])).toBe(0);
  });
  it('usa il prezzo per porzione solo quando corrisponde al pezzo', () => {
    expect(piecePrice(1.5, 20, 20)).toBe(1.5);
    expect(piecePrice(1.5, 20, 40)).toBeNull();
    expect(piecePrice(1.005, 20, 20)).toBe(1.01);
    expect(piecePrice(1.5, 20, 20, 'kg')).toBeNull();
    expect(piecePrice(null, 20, 20)).toBeNull();
  });
  it('il tastierino accetta solo quantità intere fino a 100.000', () => {
    expect(['', '0', '50', '100000', '100001', '-1', '1e2', '1,5'].map(parsePieces))
      .toEqual([0, 0, 50, 100000, null, null, null, null]);
  });
});
