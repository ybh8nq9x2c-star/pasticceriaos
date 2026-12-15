import { describe, expect, it } from 'vitest';
import { fitsResidual, suggestProduct } from '../receipt-matching';

const item = { name_snapshot: 'Burro', sku_snapshot: 'BR 10', unit: 'kg' as const };
const burro = { name: 'Burro', sku: 'br10', supplier_id: 's', unit: 'kg' as const, id: 'b' };
const altro = { ...burro, name: 'Burro 82%', id: 'a', sku: 'B82' };

describe('Scelta dell’ingrediente', () => {
  it('limita il codice al fornitore e riconosce le unità compatibili', () => {
    const changed = { ...burro, name: 'Burro estivo', unit: 'g' as const };
    expect(suggestProduct(item, 's', [changed])).toEqual({ productId: 'b', match: 'sku' });
    expect(suggestProduct(item, 'altro', [changed]).productId).toBeNull();
    expect(suggestProduct(item, 's', [{ ...changed, unit: 'l' }]).productId).toBeNull();
  });
  it('chiede una scelta se un codice contraddice il nome o se due prodotti hanno lo stesso nome', () => {
    expect(suggestProduct(item, 's', [{ ...burro, sku: null }, { ...altro, sku: 'br10' }]).productId).toBeNull();
    expect(suggestProduct(item, 's', [burro, { ...altro, name: burro.name }]).productId).toBeNull();
  });
  it('riusa la scelta esplicita solo se è ancora valida e coerente', () => {
    expect(suggestProduct(item, 's', [burro, altro], 'a')).toEqual({ productId: 'a', match: 'verified' });
    expect(suggestProduct(item, 's', [burro, altro], 'a', 'b').productId).toBeNull();
    expect(suggestProduct(item, 's', [burro], 'a').productId).toBeNull();
  });
});

describe('Collega carico esistente', () => {
  const line = { productId: 'b', received: 7, quantity: 10, unit: 'kg' as const };
  const grams = (qty_posted: number) => ({ product_id: 'b', unit: 'g' as const, qty_posted });
  it('verifica la somma dei lotti convertita in kg senza arrotondare gli eccessi', () => {
    expect(fitsResidual([line], [grams(1000),grams(2000)])).toBe(true);
    expect(fitsResidual([line], [grams(1000),grams(2000.01)])).toBe(false);
    expect(fitsResidual([line], [grams(10.03)])).toBe(false);
    expect(fitsResidual([line], [grams(10.03),grams(9.97)])).toBe(true);
  });
  it('rifiuta il carico intero se una delle righe è ambigua o incompatibile', () => {
    expect(fitsResidual([line, line], [grams(100)])).toBe(false);
    expect(fitsResidual([line], [grams(100), { ...grams(1), unit: 'l' }])).toBe(false);
    expect(fitsResidual([line], [grams(100), { ...grams(1), product_id: null }])).toBe(false);
    expect(fitsResidual([line], [])).toBe(false);
  });
});
