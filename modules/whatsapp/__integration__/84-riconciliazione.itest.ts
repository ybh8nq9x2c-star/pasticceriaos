// Consegne già registrate prima di aprire l'ordine condiviso sul sito.
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { businessToday } from '@/lib/business-calendar';
import { receiveDeliveryNote } from '@/modules/goods-receipts/document-receiving';
import { receiveOrderInFull } from '@/modules/goods-receipts/service';
import { prepareSharedReceipt, sharedReceiptOrder } from '@/modules/marketplace/receiving';
import * as mp from '@/modules/marketplace/service';
import { connectSupplierOrg, createWorld, stockOf } from './world';

async function setup() {
  const w = await createWorld('storia84', { link: false });
  const supplier = await connectSupplierOrg(w, 'Alpi', [{ name: 'Burro', unit: 'kg', unitPrice: '9.2' }]);
  const place = () => w.site(() => mp.placeOrder({
    connectionId: supplier.connectionId, lines: [{ catalogItemId: supplier.items.Burro, quantity: '10' }],
  }));
  const id = await place();
  const current = () => w.site(() => sharedReceiptOrder(id));
  const links = { [(await current()).lines[0].id]: w.ingredients.burro };
  const initial = await stockOf(w, w.ingredients.burro);
  const check = async (...quantities: number[]) => {
    expect(await stockOf(w, w.ingredients.burro)).toBe(initial! + quantities.reduce((s,n) => s+n,0));
    const moves = await w.db.from('inventory_movements').select('quantity_delta')
      .eq('organization_id', w.orgId).eq('movement_type', 'purchase_receipt').order('performed_at').throwOnError();
    expect(moves.data?.map(m => m.quantity_delta)).toEqual(quantities);
  };
  const free = (number: string, quantity: number) => w.site(() => receiveDeliveryNote({
    mode: 'receive', supplierId: supplier.supplierId, number, date: businessToday(),
    orderId: null, receiptId: null, incomplete: false,
    lines: [{
      key: number + '·code:bur', description: 'Burro', code: 'BUR',
      link: 'existing', productId: w.ingredients.burro, newName: null, newUnit: null, linkKey: null,
      lineId: null, orderLineId: null, seenPosted: 0, quantity, unit: 'kg', expected: quantity,
      docQuantity: quantity, docUnit: 'KG', basis: 'as_document', openReason: null,
    }],
  }, randomUUID()));
  const link = (prior: { id: string; version: string }) => w.site(() => prepareSharedReceipt(id, links, {
    linkReceiptId: prior.id, versions: { [prior.id]: prior.version },
  }));
  const late = async () => {
    for (const toStatus of ['accepted', 'in_preparation', 'shipped', 'delivered']) {
      await supplier.as(() => mp.changeOrderStatus({ orderId: id, toStatus }));
    }
    return w.site(() => mp.receiveMarketplaceOrderIntoInventory(id));
  };
  return { w, id, links, current, free, check, link, late };
}

it('due DDT liberi da 7 e 3, due richieste contemporanee e una conferma tardiva non producono un terzo movimento', async () => {
  const { current, free, link, check, late } = await setup();
  await free('841', 7);
  await free('842', 3);
  const { priorReceipts } = await current();
  expect(priorReceipts).toHaveLength(2);
  const first = priorReceipts.find(r => r.number === '841')!;
  const second = priorReceipts.find(r => r.number === '842')!;
  await expect(link({ ...first, version: 'superata' })).rejects.toThrow(/cambiato/);
  expect((await current()).purchaseOrderId).toBeNull();
  const [po, again] = await Promise.all([link(first), link(first)]);
  expect(again).toBe(po);
  expect(await current()).toMatchObject({ purchaseStatus: 'partial', lines: [{ received: 7 }],
    priorReceipts: [{ id: second.id, canLink: true }] });
  await check(7,3);
  expect(await link(second)).toBe(po);
  expect(await link(first)).toBe(po);
  expect(await late()).toBe(po);
  expect(await current()).toMatchObject({ purchaseStatus: 'received', lines: [{ received: 10 }], priorReceipts: [] });
  await check(7,3);
});

it('7 kg più un acquisto distinto da 10 kg richiedono la verifica del carico precedente', async () => {
  const { w, id, links, current, free, check, late } = await setup();
  await free('843', 7);
  const [prior] = (await current()).priorReceipts;
  const separate = (version: string) => w.site(() => prepareSharedReceipt(id, links, {
    distinctReceiptIds: [prior.id], versions: { [prior.id]: version },
  }));
  await expect(w.site(() => prepareSharedReceipt(id, links))).rejects.toThrow(/verificare/);
  await expect(separate('superata')).rejects.toThrow(/cambiato/);
  const po = await separate(prior.version);
  await check(7);
  await w.site(() => receiveOrderInFull(po));
  expect(await late()).toBe(po);
  await check(7,10);
});

it('un DDT che supera il residuo non si può collegare per intero', async () => {
  const { current, free, link, check } = await setup();
  await free('844', 11);
  const [prior] = (await current()).priorReceipts;
  expect(prior.canLink).toBe(false);
  await expect(link(prior)).rejects.toThrow(/residuo/);
  expect((await current()).purchaseOrderId).toBeNull();
  await check(11);
});
