import { expect, it, vi } from 'vitest';
import { loadPractice, type PracticeState } from '@/modules/goods-receipts/practice-state';
import { loadReceivingState, receiveDeliveryNote } from '@/modules/goods-receipts/document-receiving';
import { PRACTICE, practice, practiceAnswer } from '../handlers/practice';
import { previewWrite } from '../registry';
import { CTX } from './fixtures';

vi.mock('server-only', () => ({}));
vi.mock('@/modules/goods-receipts/practice-state', async importOriginal => ({
  ...await importOriginal<typeof import('@/modules/goods-receipts/practice-state')>(), loadPractice: vi.fn(),
}));
vi.mock('@/modules/goods-receipts/document-receiving', () => ({
  loadReceivingState: vi.fn(), receiveDeliveryNote: vi.fn(), previewRepeat: async () => null,
}));

const receiptId = '00000000-0000-4000-8000-000000000147';
const payload = { receiptId, documentId: receiptId };
const context = { ...CTX, now: new Date(CTX.today + 'T09:00:00Z'), userId: 'u', organizationId: 'o', requestKey: receiptId, source: null };
const date = '2026-12-01';
const product = { id: 'i-burro', name: 'Burro', supplierId: 's-bianchi', unit: 'kg' as const, sku: null };
const read = {
  id: 'd', receiptLineId: 'r', position: 1, code: null, description: product.name, docQuantity: 3, docUnit: 'kg',
  quantity: 3, unit: product.unit, listPrice: null, priceUnit: null, discount: null, lineNet: null, normalized: null,
  normalizedUnit: null, priceStatus: 'unknown' as const, lotsRead: [{ lot: 'L1', expiry: CTX.today }], expiryRead: CTX.today, expiryUnreadable: false,
};
const state: PracticeState = {
  id: receiptId, status: 'draft', supplierId: product.supplierId, supplierName: 'Bianchi Latticini', number: '147',
  date, orderId: null, documentId: receiptId, updatedAt: date, shared: false, foreignPending: [],
  document: {
    id: receiptId, supplierId: product.supplierId, number: '147', date, deliveryDate: null, storagePath: null,
    coverage: 'complete', amounts: { goods: null, vat: null, transport: null, other: null, total: null }, supplierRead: null, lines: [read],
  },
  lines: [{
    id: 'r', position: 1, key: 'name:burro', code: null, description: product.name, productId: product.id,
    productName: product.name, productUnit: product.unit, unit: 'kg', qtyReceived: 0, qtyPosted: 0, qtyExpected: null,
    receivedBasis: null, docQuantity: 3, docUnit: 'kg', lot: 'L1', expiry: CTX.today, lotBasis: 'read', expiryBasis: 'read',
    packSize: null, packBasis: null, openReason: null, orderLineItemId: null, parts: [], state: '1', read,
  }],
};

it('su un prodotto collegato il lotto che scade oggi cambia il riepilogo dopo mezzanotte', async () => {
  vi.mocked(loadPractice).mockResolvedValue(state);
  vi.mocked(loadReceivingState).mockResolvedValue({ products: [product], takenNames: ['burro'], links: [], receipt: null });
  const a = await previewWrite(PRACTICE, payload, 'owner', context);
  expect(a.result).toMatchObject({ kind: 'ask', field: 'practice_intake' });
  const answer = practiceAnswer('practice_intake', undefined, 'arrival', payload, CTX.today, null)!;
  const before = await previewWrite(PRACTICE, answer, 'owner', context);
  expect(before.result).toMatchObject({ kind: 'ready', resolved: { command: { lines: [{ quantity: 3, productId: product.id }] } } });
  if (before.result.kind !== 'ready') return;
  expect(before.result.lines.join(' ')).not.toContain('già scaduto');
  const after = await previewWrite(PRACTICE, answer, 'owner', { ...context, today: '2026-12-03', now: new Date('2026-12-02T23:01:00Z') });
  expect(after.result).toMatchObject({ kind: 'ready', lines: expect.arrayContaining([expect.stringContaining('L1 già scaduto')]) });
  expect(after.fingerprint).not.toBe(before.fingerprint);
});

it('se è scaduto solo il secondo lotto avvisa prima del carico e distingue la ripartizione dalle scadenze lette', async () => {
  const second = { id: 's', lot: 'L2', expiry: date, quantity: 2, posted: 0, offOrder: false, lotBasis: 'read', expiryBasis: 'read' } as const;
  const line = { ...state.lines[0], qtyReceived: 1, parts: [second],
    read: { ...read, lotsRead: [...read.lotsRead, { lot: second.lot, expiry: second.expiry }] } };
  vi.mocked(loadPractice).mockResolvedValue({ ...state, lines: [line] });
  vi.mocked(loadReceivingState).mockResolvedValue({ products: [product], takenNames: ['burro'], links: [], receipt: null });
  const summary = await practice.preview({ ...payload, intake: { mode: 'arrival' } }, context);
  expect(summary.kind).toBe('ready');
  if (summary.kind !== 'ready' || summary.resolved.kind !== 'post') return;
  expect(summary.lines.join(' ')).toContain('L2 già scaduto');
  expect(summary.lines.join(' ')).not.toContain('L1 già scaduto');
  const row = { productId: product.id, key: null, name: product.name, unit: product.unit, basis: 'as_document' as const };
  vi.mocked(receiveDeliveryNote).mockResolvedValue({ receipt: null, outcome: {
    mode: 'receive', receiptId, status: 'completed', created: [], reused: [], linked: 1, open: [], replayed: false,
    posted: [
      { ...row, lineId: line.id, quantity: 1, lot: line.lot, expiry: line.expiry },
      { ...row, lineId: second.id, partOf: line.id, quantity: 2, lot: second.lot, expiry: second.expiry },
    ],
  } });
  const receipt = await practice.apply(summary.resolved, context);
  expect(receipt.lines.join('\n')).toMatch(/2 kg \(ripartizione per lotto indicata da te\).*L2.*\(letta sul DDT\)/);
});

it('lo zero esplicito corregge una quantità e conserva i residui delle altre righe', () => {
  const draft = { ...payload, intake: { mode: 'initial', remaining: [{ position: 1, quantity: 2.5 }, { position: 2, quantity: 4 }] } };
  const entry = (s: string) => practiceAnswer('practice_remaining', 2, s, draft, CTX.today, null);
  expect(entry('')).toBeNull();
  expect(entry('-1')).toBeNull();
  expect(entry('0')).toMatchObject({ intake: { remaining: [{ position: 1, quantity: 2.5 }, { position: 2, quantity: 0 }] } });
  expect(entry('0,0001')).toMatchObject({ intake: { remaining: [{ position: 1, quantity: 2.5 }, { position: 2, quantity: 0.0001 }] } });
  expect(entry('0,00001')).toBeNull();
});
