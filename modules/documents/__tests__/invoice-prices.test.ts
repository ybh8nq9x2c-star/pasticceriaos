import { describe, it, expect } from 'vitest';
import { applyPricesLabel, isPriceProposalEligible, proposeInvoicePrices, type IngredientPriceHead, type InvoiceLineInput } from '../invoice-prices';

const FAR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BUR = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const UOV = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const ingredients = new Map<string, IngredientPriceHead>([
  [FAR, { name: 'Farina 00', unit: 'kg', unitPrice: 0.8 }],
  [BUR, { name: 'Burro', unit: 'g', unitPrice: null }],
  [UOV, { name: 'Uova', unit: 'pz', unitPrice: 0.28 }],
]);
const line = (p: Partial<InvoiceLineInput> & { id: string }): InvoiceLineInput => ({
  ingredientProductId: FAR, description: 'riga', unitPrice: 0.85, unit: 'kg', ...p,
});
const base = { documentType: 'invoice' as const, documentStatus: 'matched' as const, ingredients, appliedLineIds: new Set<string>() };

describe('proposeInvoicePrices — la fattura propone, l\'utente applica (ADR 007)', () => {
  it('solo una fattura verificata propone prezzi', () => {
    expect(isPriceProposalEligible('invoice', 'matched')).toBe(true);
    expect(isPriceProposalEligible('invoice', 'anomaly')).toBe(false);
    expect(isPriceProposalEligible('delivery_note', 'matched')).toBe(false);
    expect(proposeInvoicePrices({ ...base, documentStatus: 'anomaly', lines: [line({ id: 'l1' })] }))
      .toEqual({ eligible: false, rows: [], toApply: 0 });
  });

  it('prima/dopo nell\'unità del prodotto, con conversione (fattura in kg, burro in g)', () => {
    const p = proposeInvoicePrices({
      ...base,
      lines: [line({ id: 'l1' }), line({ id: 'l2', ingredientProductId: BUR, unitPrice: 9.5, unit: 'kg' })],
    });
    expect(p.toApply).toBe(2);
    expect(p.rows[0]).toMatchObject({ ingredientName: 'Farina 00', before: 0.8, after: 0.85, status: 'apply' });
    expect(p.rows[1]).toMatchObject({ before: null, after: 0.0095, productUnit: 'g', invoiceUnit: 'kg', status: 'apply' });
  });

  it('unità non convertibile (kg su un prodotto a pezzi) → non proposta', () => {
    const p = proposeInvoicePrices({ ...base, lines: [line({ id: 'l1', ingredientProductId: UOV, unit: 'kg' })] });
    expect(p.rows[0].status).toBe('unconvertible');
    expect(p.toApply).toBe(0);
  });

  it('stesso prezzo già in anagrafica → «same»; riga già applicata → «applied»', () => {
    const p = proposeInvoicePrices({
      ...base,
      appliedLineIds: new Set(['l2']),
      lines: [line({ id: 'l1', unitPrice: 0.8 }), line({ id: 'l2', ingredientProductId: BUR, unitPrice: 9, unit: 'kg' })],
    });
    expect(p.rows.map((r) => r.status)).toEqual(['same', 'applied']);
    expect(p.toApply).toBe(0);
  });

  it('due righe dello stesso ingrediente → vale l\'ultima, la prima è «superseded»', () => {
    const p = proposeInvoicePrices({ ...base, lines: [line({ id: 'l1', unitPrice: 0.9 }), line({ id: 'l2', unitPrice: 0.95 })] });
    expect(p.rows.map((r) => r.status)).toEqual(['superseded', 'apply']);
    expect(p.toApply).toBe(1);
  });

  it('righe senza prezzo o senza ingrediente collegato non compaiono', () => {
    const p = proposeInvoicePrices({
      ...base,
      lines: [line({ id: 'l1', unitPrice: null }), line({ id: 'l2', ingredientProductId: null }), line({ id: 'l3', ingredientProductId: 'altro' })],
    });
    expect(p).toEqual({ eligible: true, rows: [], toApply: 0 });
  });

  it('etichetta del bottone', () => {
    expect(applyPricesLabel(1)).toBe('Applica il prezzo della fattura');
    expect(applyPricesLabel(3)).toBe('Applica i 3 prezzi della fattura');
  });
});
