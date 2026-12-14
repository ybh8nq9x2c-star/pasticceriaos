import { describe, it, expect } from 'vitest';
import {
  collectReferences,
  movementSource,
  referenceKey,
  referenceTarget,
  type ResolvedReference,
} from '../provenance';

const R1 = '11111111-1111-4111-8111-111111111111';
const PO = '22222222-2222-4222-8222-222222222222';
const PL = '33333333-3333-4333-8333-333333333333';
const SL = '44444444-4444-4444-8444-444444444444';
const SA = '55555555-5555-4555-8555-555555555555';
const DOC = '66666666-6666-4666-8666-666666666666';

const receipt: ResolvedReference = {
  type: 'purchase_receipt', id: R1, ddtNumber: '1234', ddtDate: '2026-11-25',
  supplierName: 'Molino Rossi', completedAt: '2026-11-25T07:40:00Z', createdAt: '2026-11-25T07:00:00Z',
  documentId: DOC,
};
const order: ResolvedReference = { type: 'purchase_order', id: PO, orderDate: '2026-11-20', supplierName: 'Caseificio Bianchi' };
const plan: ResolvedReference = { type: 'production_plan', id: PL, planDate: '2026-11-26' };
const sale: ResolvedReference = { type: 'sale_line', id: SL, saleId: SA, soldAt: '2026-11-26T10:15:00Z', productName: 'Cannolo' };

const index = new Map<string, ResolvedReference>([
  [referenceKey('purchase_receipt', R1), receipt],
  [referenceKey('purchase_order', PO), order],
  [referenceKey('production_plan', PL), plan],
  [referenceKey('sale_line', SL), sale],
]);

describe('referenceTarget — referenceType → { label, href | null }', () => {
  it('ricevimento riletto → link alla sessione di ricevimento con DDT, data e fornitore', () => {
    expect(referenceTarget('purchase_receipt', R1, receipt)).toEqual({
      label: 'Ricevimento DDT 1234 del 25/11/2026 (Molino Rossi)', href: `/receipts/${R1}`,
    });
  });

  it('ordine, piano e vendita hanno ognuno la sua pagina', () => {
    expect(referenceTarget('purchase_order', PO, order).href).toBe(`/orders/${PO}`);
    expect(referenceTarget('purchase_order', PO, order).label).toBe('Ordine del 20/11/2026 (Caseificio Bianchi)');
    expect(referenceTarget('production_plan', PL, plan)).toEqual({ label: 'Piano di produzione del 26/11/2026', href: `/production/${PL}` });
    // la vendita punta alla TESTATA (sales/[id]), non alla riga
    expect(referenceTarget('sale_line', SL, sale).href).toBe(`/sales/${SA}`);
  });

  it('manual e tipi sconosciuti: solo etichetta, mai un link', () => {
    expect(referenceTarget('manual', null, undefined)).toEqual({ label: 'Registrazione manuale', href: null });
    expect(referenceTarget('qualcosa', PO, undefined).href).toBeNull();
    expect(referenceTarget(null, null, undefined).href).toBeNull();
  });

  it('riferimento non riletto (altra org, cancellato, lettura fallita) → niente link finto', () => {
    const t = referenceTarget('purchase_order', PO, undefined);
    expect(t.href).toBeNull();
    expect(t.label).toBe('Ordine · riferimento non leggibile');
  });

  it('tipo del riferimento riletto diverso da quello dichiarato → niente link', () => {
    expect(referenceTarget('purchase_order', PL, plan).href).toBeNull();
  });

  it('ricevimento senza DDT: usa la data di completamento', () => {
    const r = { ...receipt, ddtNumber: null, ddtDate: null, supplierName: null };
    expect(referenceTarget('purchase_receipt', R1, r).label).toBe('Ricevimento del 25/11/2026');
  });
});

describe('movementSource — fonte uniforme di un movimento', () => {
  it('ricevimento: link + documento d\'origine + nota della riga', () => {
    const s = movementSource({ movementType: 'purchase_receipt', referenceType: 'purchase_receipt', referenceId: R1, notes: 'riga: Farina 00 · lotto L77' }, index);
    expect(s.kind).toBe('receipt');
    expect(s.href).toBe(`/receipts/${R1}`);
    expect(s.document).toEqual({ label: 'Documento d\'origine', href: `/documents/${DOC}` });
    expect(s.note).toBe('riga: Farina 00 · lotto L77');
    expect(s.unresolved).toBe(false);
  });

  it('un movimento storico senza riga non eredita il DDT di un ricevimento misto o di un allegato successivo', () => {
    const movement = { movementType: 'purchase_receipt', referenceType: 'purchase_receipt', referenceId: R1,
      notes: null, createdAt: '2026-11-24T11:00:00Z' };
    for (const extra of [{ documentsByLine: new Map([['manuale', null]]) }, { documentCreatedAt: '2026-11-25T10:00:00Z' }]) {
      const references = new Map<string, ResolvedReference>([[referenceKey('purchase_receipt', R1), { ...receipt, ...extra }]]);
      const source = movementSource(movement, references);
      expect(source.label).toBe('Ricevimento del 24/11/2026 (Molino Rossi)');
      expect(source.document).toBeNull();
      expect(source.href).toBe('/receipts/' + R1);
    }
  });

  it('carico da ordine marketplace (purchase_receipt → purchase_order) ha come fonte l\'ordine', () => {
    const s = movementSource({ movementType: 'purchase_receipt', referenceType: 'purchase_order', referenceId: PO, notes: 'Ricezione ordine marketplace' }, index);
    expect(s.kind).toBe('order');
    expect(s.href).toBe(`/orders/${PO}`);
  });

  it('produzione (materie prime e finiti) → piano', () => {
    for (const t of ['production_usage', 'production_output']) {
      const s = movementSource({ movementType: t, referenceType: 'production_plan', referenceId: PL, notes: null }, index);
      expect(s.kind).toBe('production');
      expect(s.href).toBe(`/production/${PL}`);
    }
  });

  it('vendita e storno → testata della vendita', () => {
    expect(movementSource({ movementType: 'sale_deduction', referenceType: 'sale_line', referenceId: SL, notes: null }, index).href).toBe(`/sales/${SA}`);
    const r = movementSource({ movementType: 'sale_reversal', referenceType: 'sale_line', referenceId: SL, notes: null }, index);
    expect(r.label.startsWith('Storno · Vendita del')).toBe(true);
  });

  it('rettifica: nessuna pagina, il motivo è la fonte visibile', () => {
    const s = movementSource({ movementType: 'manual_adjustment', referenceType: null, referenceId: null, notes: 'Rettifica inventario: conteggio reale 4 kg (prima 4.5 kg)' }, index);
    expect(s).toMatchObject({ kind: 'adjustment', label: 'Rettifica manuale', href: null });
    expect(s.note).toContain('conteggio reale 4 kg');
  });

  it('rettifica senza nota (dato storico): lo dice invece di tacere', () => {
    expect(movementSource({ movementType: 'manual_adjustment', referenceType: null, referenceId: null, notes: '  ' }, index).note).toBe('nessun motivo registrato');
  });

  it('scarto dei finiti (reference manual, senza id): etichetta + motivo, niente link', () => {
    const s = movementSource({ movementType: 'waste', referenceType: 'manual', referenceId: null, notes: 'Invenduto — fine giornata' }, index);
    expect(s).toMatchObject({ kind: 'waste', label: 'Scarto', href: null, note: 'Invenduto — fine giornata' });
  });

  it('riferimento non riletto: etichetta e flag, mai href', () => {
    const s = movementSource({ movementType: 'production_usage', referenceType: 'production_plan', referenceId: '99999999-9999-4999-8999-999999999999', notes: null }, index);
    expect(s.href).toBeNull();
    expect(s.unresolved).toBe(true);
    expect(s.label).toBe('Piano di produzione · riferimento non leggibile');
  });

  it('id in maiuscolo: stessa chiave dell\'indice', () => {
    const s = movementSource({ movementType: 'production_usage', referenceType: 'production_plan', referenceId: PL.toUpperCase(), notes: null }, index);
    expect(s.href).toBe(`/production/${PL}`);
  });
});

describe('collectReferences', () => {
  it('deduplica per tipo, scarta manual, null e id non UUID', () => {
    const out = collectReferences([
      { referenceType: 'purchase_receipt', referenceId: R1 },
      { referenceType: 'purchase_receipt', referenceId: R1 },
      { referenceType: 'manual', referenceId: null },
      { referenceType: 'production_plan', referenceId: 'non-un-uuid' },
      { referenceType: 'sale_line', referenceId: SL },
      { referenceType: null, referenceId: null },
    ]);
    expect(out).toEqual({ purchase_receipt: [R1], purchase_order: [], production_plan: [], sale_line: [SL] });
  });
});
