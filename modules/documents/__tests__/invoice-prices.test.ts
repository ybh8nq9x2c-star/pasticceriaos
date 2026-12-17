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
      .toEqual({ eligible: false, rows: [], toApply: 0, late: 0 });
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
    expect(p).toEqual({ eligible: true, rows: [], toApply: 0, late: 0 });
  });

  it('etichetta del bottone', () => {
    expect(applyPricesLabel(1)).toBe('Applica il prezzo della fattura');
    expect(applyPricesLabel(3)).toBe('Applica i 3 prezzi della fattura');
  });

  // ── Reduction System R3 (091) ──────────────────────────────────────────────
  it('R3 · precisione del registro (8 decimali): €0,45/kg su un prodotto in grammi è 0,00045 €/g, non 0,0005', () => {
    const heads = new Map<string, IngredientPriceHead>([[BUR, { name: 'Burro', unit: 'g', unitPrice: null }]]);
    const p = proposeInvoicePrices({ ...base, ingredients: heads, lines: [line({ id: 'l1', ingredientProductId: BUR, unitPrice: 0.45, unit: 'kg' })] });
    expect(p.rows[0]).toMatchObject({ after: 0.00045, status: 'apply' });
  });

  it('R3 · variazione piccola (0,45 → 0,46 €/kg su un prodotto in grammi) è una variazione, non «uguale»', () => {
    // Prima della 091 l'anteprima arrotondava a 4 decimali con soglia 0,00005: 0,00045 e 0,00046 risultavano lo stesso prezzo.
    const heads = new Map<string, IngredientPriceHead>([[BUR, { name: 'Burro', unit: 'g', unitPrice: 0.00045 }]]);
    const p = proposeInvoicePrices({ ...base, ingredients: heads, lines: [line({ id: 'l1', ingredientProductId: BUR, unitPrice: 0.46, unit: 'kg' })] });
    expect(p.rows[0]).toMatchObject({ before: 0.00045, after: 0.00046, status: 'apply' });
    expect(p.toApply).toBe(1);
    // …mentre lo stesso prezzo scritto in un'altra unità resta «uguale» (nessun falso cambiamento da virgola mobile).
    const same = proposeInvoicePrices({ ...base, ingredients: heads, lines: [line({ id: 'l1', ingredientProductId: BUR, unitPrice: 0.45, unit: 'kg' })] });
    expect(same.rows[0].status).toBe('same');
  });

  it('R3 · prezzi frazionari: 1,2345 €/kg e 0,333333 €/pz non perdono cifre', () => {
    const heads = new Map<string, IngredientPriceHead>([
      [FAR, { name: 'Farina 00', unit: 'kg', unitPrice: 1.2344 }],
      [UOV, { name: 'Uova', unit: 'pz', unitPrice: 0.33 }],
    ]);
    const p = proposeInvoicePrices({
      ...base, ingredients: heads,
      lines: [line({ id: 'l1', unitPrice: 1.2345 }), line({ id: 'l2', ingredientProductId: UOV, unitPrice: 0.333333, unit: 'pz' })],
    });
    expect(p.rows.map((r) => [r.after, r.status])).toEqual([[1.2345, 'apply'], [0.333333, 'apply']]);
  });

  it('R3 · fattura tardiva: più vecchia del prezzo corrente → «late», non «apply»; stessa data → si applica', () => {
    const headDates = new Map([[FAR, '2026-11-20'], [UOV, '2026-11-10']]);
    const late = proposeInvoicePrices({
      ...base, documentDate: '2026-11-12', headDates,
      lines: [line({ id: 'l1', unitPrice: 0.9 }), line({ id: 'l2', ingredientProductId: UOV, unitPrice: 0.3, unit: 'pz' })],
    });
    // Farina: prezzo corrente del 20/11, fattura del 12/11 → tardiva. Uova: prezzo del 10/11 → la fattura è più recente.
    expect(late.rows.map((r) => [r.status, r.currentPriceDate])).toEqual([['late', '2026-11-20'], ['apply', null]]);
    expect(late).toMatchObject({ toApply: 1, late: 1 });
    const sameDay = proposeInvoicePrices({ ...base, documentDate: '2026-11-20', headDates, lines: [line({ id: 'l1', unitPrice: 0.9 })] });
    expect(sameDay.rows[0].status).toBe('apply');
  });

  it('R3 · una fattura tardiva con lo STESSO prezzo resta «same»; senza prezzo corrente non è mai tardiva', () => {
    const headDates = new Map([[FAR, '2026-11-20']]);
    const same = proposeInvoicePrices({ ...base, documentDate: '2026-11-01', headDates, lines: [line({ id: 'l1', unitPrice: 0.8 })] });
    expect(same.rows[0].status).toBe('same');
    // Il burro non ha un prezzo corrente né una data: la fattura vecchia è comunque l'informazione migliore.
    const first = proposeInvoicePrices({ ...base, documentDate: '2026-01-01', headDates, lines: [line({ id: 'l1', ingredientProductId: BUR, unitPrice: 9, unit: 'kg' })] });
    expect(first.rows[0].status).toBe('apply');
  });
});

it('la fattura verificata può sostituire un prezzo provvisorio anche se l’importo coincide', () => {
  const heads = new Map<string, IngredientPriceHead>([[FAR, { name: 'Farina', unit: 'g', unitPrice: 0.00045, provisional: true }]]);
  const rows = [line({ id: 'f', unitPrice: 0.45, unit: 'kg' })];
  const p = proposeInvoicePrices({ ...base, ingredients: heads, lines: rows });
  expect(p.rows[0]).toMatchObject({ status: 'apply', before: 0.00045, after: 0.00045, beforeProvisional: true });
  const late = proposeInvoicePrices({ ...base, ingredients: heads, lines: rows,
    headDates: new Map([[FAR, '2026-12-01']]), documentDate: '2026-11-30' });
  expect(late.rows[0].status).toBe('late');
});
