import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionContext } from '../contract';
import type { SharedReceiptOrder } from '@/modules/marketplace/receiving';
import { CATALOG, TODAY } from './fixtures';
import { applyWrite, previewWrite, runRead } from '../registry';
import { checkSharedOrder, orderForDdt, PREPARE_SHARED, routeArrival } from '../handlers/shared-arrival';

vi.mock('server-only', () => ({}));
const data = vi.hoisted(() => ({
  listSharedReceiptOrders: vi.fn(), sharedReceiptOrder: vi.fn(), prepareSharedReceipt: vi.fn(),
  listReceivableOrders: vi.fn(), listReceipts: vi.fn(), listOpenOrderLines: vi.fn(), listOrders: vi.fn(), getOrder: vi.fn(),
  getDocument: vi.fn(), getDocumentLinks: vi.fn(), loadReceivingState: vi.fn(), previewRepeat: vi.fn(), previewOrderRepeat: vi.fn(),
}));
vi.mock('@/modules/marketplace/receiving', () => data);
vi.mock('@/modules/goods-receipts/service', () => data);
vi.mock('@/modules/goods-receipts/document-receiving', () => data);
vi.mock('@/modules/ordering/service', () => data);
vi.mock('@/modules/documents/service', () => data);

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const sharedId = id(1), po = id(2), supplierId = id(3), product = id(4), lineId = id(5);
const ctx: ActionContext = {
  today: TODAY, channel: 'telegram', now: new Date(TODAY), userId: 'u', organizationId: 'o', source: null, requestKey: id(6),
  catalog: {
    ...CATALOG, ingredients: [{ ...CATALOG.ingredients[0], id: product, supplierId }],
    suppliers: [{ ...CATALOG.suppliers[0], id: supplierId, connected: true }],
  },
};
const order: SharedReceiptOrder = {
  id: sharedId, supplierId, supplierName: 'Bianchi Latticini', status: 'submitted', createdAt: TODAY + 'T09:00:00Z',
  purchaseOrderId: null, purchaseStatus: null, priorReceipts: [],
  lines: [{ id: lineId, name: 'Burro', quantity: 10, unit: 'kg', productId: product, received: 0, match: 'verified', sku: null }],
};
const request = {
  orderId: null, supplierId, ingredientProductId: product, receivedQty: 4, unit: 'kg', saidExpected: null,
  lotNumber: 'L123', expiryDate: null, restNote: null,
};
const pending = (o: SharedReceiptOrder) => {
  data.listSharedReceiptOrders.mockResolvedValue([o]);
  data.sharedReceiptOrder.mockResolvedValue(o);
};
const prepared = (received: number) => {
  const status = received ? 'partial' : 'sent';
  const local = { id: po, supplierId, supplierName: order.supplierName, orderDate: TODAY, status, marketplaceOrderId: sharedId };
  pending({ ...order, purchaseOrderId: po, purchaseStatus: status, lines: [{ ...order.lines[0], received }] });
  data.listOrders.mockResolvedValue([local]);
  data.listReceivableOrders.mockResolvedValue([local]);
  data.listOpenOrderLines.mockResolvedValue([{ orderId: po, ingredientProductId: product, quantityOrdered: 10, quantityReceived: received, unit: 'kg' }]);
  data.getOrder.mockResolvedValue({ ...local, lineItems: [{ id: id(7), ingredientProductId: product, ingredientName: 'Burro', quantity: 10, quantityReceived: received, unitSnapshot: 'kg' }] });
};

beforeEach(() => {
  pending(order);
  data.listReceivableOrders.mockResolvedValue([]);
  data.listReceipts.mockResolvedValue([]);
  data.listOrders.mockResolvedValue([]);
  data.listOpenOrderLines.mockResolvedValue([]);
});
afterEach(() => vi.resetAllMocks());

describe('ricevimento degli ordini condivisi da Telegram', () => {
  it('un arrivo da testo non sceglie da solo un ordine esterno e conserva il lotto durante la preparazione', async () => {
    data.listOrders.mockResolvedValue([{ id: id(11), supplierId, marketplaceOrderId: null }]);
    data.listOpenOrderLines.mockResolvedValue([{ orderId: id(11), ingredientProductId: product, quantityOrdered: 10, quantityReceived: 0, unit: 'kg' }]);
    const offered = (await previewWrite('receipts.record', request, 'owner', ctx)).result;
    if (offered.kind !== 'choose') throw new Error('Manca la scelta');
    expect(offered.options.map(o => o.label)).toEqual(['Ordine condiviso', 'Ordine esterno', 'Altro acquisto']);
    expect(offered.options[2].actionId).toBe('receipts.record_without_order');
    const prep = await previewWrite(PREPARE_SHARED, offered.options[0].payload, 'owner', ctx);
    if (prep.result.kind !== 'ready') throw new Error('Manca la preparazione');
    expect(data.prepareSharedReceipt).not.toHaveBeenCalled();
    data.prepareSharedReceipt.mockResolvedValue(po);
    const done = await applyWrite(PREPARE_SHARED, prep.result.resolved, 'owner', ctx);
    expect(data.prepareSharedReceipt).toHaveBeenCalledWith(sharedId, { [lineId]: product });
    expect(done.next).toMatchObject({ actionId: 'receipts.record', payload: { ...request, arrivalChoice: sharedId } });
    prepared(6);
    const record = (await previewWrite(done.next!.actionId, done.next!.payload, 'owner', ctx)).result;
    expect(record).toMatchObject({ kind: 'ready', resolved: { orderId: po, delivered: 4, receivedBefore: 6, lotNumber: 'L123' } });
  });

  it('«arrivato tutto» include l’ordine appena inviato. Con lo specchio usa solo il residuo e lo mostra una volta', async () => {
    const input = { supplierId: null, orderId: null };
    expect((await previewWrite('receipts.receive_all', input, 'owner', ctx)).result)
      .toMatchObject({ kind: 'choose', options: [{ actionId: PREPARE_SHARED }] });
    prepared(6);
    const all = (await previewWrite('receipts.receive_all', input, 'owner', ctx)).result;
    expect(all).toMatchObject({ kind: 'ready', resolved: { orderId: po, expected: [{ residual: 4 }] } });
    const text = (await runRead('orders.status', { supplierId }, 'owner', ctx)).join('\n');
    expect(text).toContain('Ordini aperti (1)');
    expect(text).toContain('Burro 4 kg');
  });

  it('una foto DDT conserva numero e righe fino alla scelta. Il DDT successivo usa lo stesso ordine parziale', async () => {
    const payload = { number: '345', lines: [{ description: 'Burro' }] };
    const first = await orderForDdt('receipts.practice_open', payload, supplierId, new Set([product]), false, TODAY);
    expect(first.decision).toMatchObject({ kind: 'choose', options: [
      { actionId: PREPARE_SHARED, payload: { back: { actionId: 'receipts.practice_open', payload } } },
      { label: 'Altro acquisto' },
    ] });
    prepared(6);
    const second = await orderForDdt('receipts.practice_open', { ...payload, arrivalChoice: sharedId }, supplierId, new Set([product]), false, TODAY);
    expect(second.order?.id).toBe(po);
    expect(second.order?.lineItems[0].quantityReceived).toBe(6);
  });

  it('la fattura senza ordine può usare quello preparato dopo la foto, si ferma se la merce risulta già arrivata in parte', async () => {
    const invoiceId = id(12);
    const line = { id: id(13), ingredientProductId: product, description: 'Burro', quantity: 4, unit: 'kg', source: 'document_read' };
    data.getDocument.mockResolvedValue({
      id: invoiceId, documentType: 'invoice', supplierId, supplierName: order.supplierName, storagePath: '/foto', documentNumber: '12',
      documentDate: TODAY, purchaseOrderId: null, lines: [line], readingCoverage: 'complete', readingDetail: { lines: [line] },
    });
    data.getDocumentLinks.mockResolvedValue({ receipts: [] });
    data.loadReceivingState.mockResolvedValue({ receipt: null, products: ctx.catalog.ingredients });
    const start = (await previewWrite('receipts.receive_document', { invoiceId }, 'owner', ctx)).result;
    if (start.kind !== 'continue') throw new Error('Manca il riepilogo');
    const read = async (choice?: string) => (await previewWrite(start.next.actionId, { ...start.next.payload, arrivalChoice: choice }, 'owner', ctx)).result;
    expect(await read()).toMatchObject({ kind: 'choose', options: [{ actionId: PREPARE_SHARED }, { label: 'Altro acquisto' }] });
    prepared(0);
    expect(await read(sharedId)).toMatchObject({ kind: 'ready', resolved: { orderId: po, command: { invoiceId, orderId: po } } });
    prepared(6);
    expect(await read(sharedId)).toMatchObject({ kind: 'blocked', message: expect.stringContaining('Nessun nuovo carico') });
  });

  it('un carico libero già registrato richiede una verifica anche dopo la preparazione. Un vecchio pulsante non ripiega su un carico libero', async () => {
    pending({ ...order, purchaseOrderId: po, purchaseStatus: 'sent', priorReceipts: [
      { id: id(22), number: '123', date: TODAY, items: 'Burro 4 kg', canLink: true, version: 'v1' },
    ] });
    expect(await checkSharedOrder(sharedId, po, { actionId: 'receipts.record', payload: request })).toMatchObject({
      kind: 'choose', question: expect.stringContaining('DDT 123'), options: [{ label: 'Ricontrolla', payload: { back: { payload: request } } }],
    });
    data.listSharedReceiptOrders.mockResolvedValue([]);
    const route = await routeArrival({ actionId: 'receipts.record', payload: { ...request, arrivalChoice: sharedId }, supplierId, hasStandard: true, today: TODAY });
    expect(route.decision?.kind).toBe('blocked');
  });
});
