import { describe, expect, it, vi } from 'vitest';
import { manualDdtAdvice, needsManualDdtCheck } from '../manual-ddt';
import type { PracticeLineState, PracticeState } from '../practice-state';

vi.mock('@/lib/supabase/server', () => ({}));
vi.mock('@/modules/identity/service', () => ({}));
vi.mock('@/modules/documents/practice', () => ({}));

const today = '2026-12-17';

function practice(): PracticeState {
  const read: NonNullable<PracticeLineState['read']> = {
    id: 'd1', receiptLineId: 'r1', position: 1, code: null, description: 'Farina', docQuantity: 2, docUnit: 'kg',
    unit: 'kg', quantity: 2, listPrice: null, priceUnit: null, discount: null, lineNet: null, normalized: null,
    normalizedUnit: null, priceStatus: 'unknown', expiryRead: null, expiryUnreadable: false, lotsRead: null,
  };
  return {
    id: 'ricevimento', status: 'draft', supplierId: 'fornitore', supplierName: 'Molino', number: '1',
    date: '2026-12-10', orderId: null, documentId: 'ddt', shared: false, foreignPending: [], updatedAt: today,
    document: {
      id: 'ddt', supplierId: 'fornitore', number: '1', date: '2026-12-10', deliveryDate: null, storagePath: null,
      coverage: 'complete', amounts: { goods: null, vat: null, transport: null, other: null, total: null },
      supplierRead: null, lines: [read],
    },
    lines: [{
      id: 'r1', position: 1, key: 'riga-1', description: 'Farina', code: null, productId: 'farina',
      productName: 'Farina', productUnit: 'g', unit: 'kg', qtyReceived: 2, qtyPosted: 0, qtyExpected: null,
      receivedBasis: null, docQuantity: 2, docUnit: 'kg', lot: null, expiry: null, lotBasis: null,
      expiryBasis: null, packSize: null, packBasis: null, openReason: null, orderLineItemId: null, parts: [],
      state: 'hash', read,
    }],
  };
}

describe('Conferma manuale di un ricevimento con DDT', () => {
  it('limita il controllo alle pratiche lette senza ordine, escludendo allegati, fatture e fornitori', () => {
    const receipt = { mode: 'bakery', purchaseOrderId: null, sourceDocument: { documentType: 'delivery_note' }, lines: [{ documentPosition: 1 }] } as const;
    expect(needsManualDdtCheck(receipt)).toBe(true);
    expect(needsManualDdtCheck({ ...receipt, lines: [{}] })).toBe(false);
    expect(needsManualDdtCheck({ ...receipt, sourceDocument: { documentType: 'invoice' } })).toBe(false);
    expect(needsManualDdtCheck({ ...receipt, mode: 'supplier' })).toBe(false);
    expect(needsManualDdtCheck({ ...receipt, purchaseOrderId: 'ordine' })).toBe(false);
  });

  it('rimanda al conteggio anche con quantità in bozza, salvo consegna di oggi', () => {
    const p = practice();
    expect(manualDdtAdvice(p, today)?.kind).toBe('practice');
    p.document!.deliveryDate = today;
    expect(manualDdtAdvice(p, today)).toBeNull();
    p.lines[0].expiry = '2026-12-16';
    expect(manualDdtAdvice(p, today)).toMatchObject({ kind: 'arrival', message: expect.stringMatching(/scadenze/) });
  });

  it('impone la scelta fra confezione e pezzi anche per una consegna di oggi', () => {
    const p = practice();
    p.document!.deliveryDate = today;
    p.lines[0].unit = 'pz';
    Object.assign(p.lines[0].read!, { docUnit: 'PZ', docQuantity: 1, description: 'Pirottini pz.2000' });
    expect(manualDdtAdvice(p, today)).toMatchObject({ kind: 'practice', message: expect.stringMatching(/confezioni/) });
    p.lines[0].packSize = 1;
    expect(manualDdtAdvice(p, today)).toBeNull();
    p.lines[0].packSize = null;
    p.lines[0].qtyReceived = 0;
    Object.assign(p.lines[0].read!, { docUnit: 'CFZ', description: 'Uova' });
    expect(manualDdtAdvice(p, today)?.kind).toBe('practice');
  });

  it('mantiene il carico manuale come arrivo se la pratica non copre tutte le righe o tutti i lotti', () => {
    const p = practice();
    p.lines[0].read!.lotsRead = [{ lot: 'A', expiry: null }, { lot: 'B', expiry: null }];
    expect(manualDdtAdvice(p, today)).toMatchObject({ kind: 'arrival', message: expect.stringMatching(/nuovo arrivo/) });
    p.lines[0].read!.lotsRead = null;
    p.document!.coverage = 'partial';
    expect(manualDdtAdvice(p, today)?.kind).toBe('arrival');
    p.document!.coverage = 'complete';
    p.lines.push({ ...p.lines[0], read: null });
    expect(manualDdtAdvice(p, today)?.kind).toBe('arrival');
  });
});
