// Solo chat, foto e dati sintetici. RPC e riletture usano il database locale.
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { getDocument, matchDocumentToOrder } from '@/modules/documents/service';
import { receiveDeliveryNote } from '@/modules/goods-receipts/document-receiving';
import { getReceipt, listReceipts, receiveOrderInFull } from '@/modules/goods-receipts/service';
import { createOrder, changeOrderStatus } from '@/modules/ordering/service';
import { loadCatalog } from '../catalog';
import { previewWrite } from '../registry';
import { TelegramTestChat, tgText, tgVerb, type TelegramSent } from './telegram-chat';
import { count, createWorld, linkTelegramChat, stockOf, type World } from './world';

function button(out: TelegramSent[], label: string) {
  const keys = out.flatMap(m => m.buttons);
  const found = keys.find(b => b.text === label);
  if (!found) throw new Error('Pulsante mancante ' + label + ' ' + JSON.stringify(keys) + '\n' + tgText(out));
  return found.callback_data;
}

const flour = 'FAR00 | Farina 00 | 1 | KG | 4,00 | 30/05/2028 | 1,00000 | | 4,00 | 4';

async function setup(number: string, lines = [flour], emptyCatalog = false, reference = '') {
  const w = await createWorld('fattura82', { link: false, emptyCatalog });
  const chatId = 85_000_000 + Math.floor(Math.random() * 900_000);
  await linkTelegramChat(w, chatId);
  const tg = new TelegramTestChat(chatId, w.chat);
  const media = w.chat.photoMessage({ text: [
    'MOLINO VERDI',
    'FATTURA n. ' + number + ' del 01/12/2026',
    reference,
    'Codice merce | Descrizione merce o servizio | Colli | U.M. | Quantità | Scadenza | Prezzo | Sconti | Importo | C.I.',
    ...lines,
  ].join('\n'), issues: [] }, null).media!;
  let out = await tg.deliver(tg.message({ photo: [{ file_id: media.id, width: 1200, height: 980, file_size: 700 }], caption: 'archivia la fattura' }));
  if (out.some(m => m.buttons.some(b => b.text === 'Usa e ricorda'))) out = await tg.tap(button(out, 'Usa e ricorda'));
  const saved = await tg.tap(tgVerb(out, 'confirm'));
  const doc = await w.db.from('commercial_documents').select('id').eq('organization_id', w.orgId).eq('document_number', number).single().throwOnError();
  const id = doc.data!.id as string;
  return { w, tg, saved, id };
}

async function orderOf(w: World) {
  return w.site(async () => {
    const order = await createOrder({ supplierId: w.suppliers.molino, orderDate: '2026-12-01',
      lineItems: [{ ingredientProductId: w.ingredients.farina, quantity: '4', unitSnapshot: 'kg', unitPriceSnapshot: '1' }] });
    await changeOrderStatus(order.id, { status: 'sent' });
    return order.id;
  });
}

it('21 righe con prodotti nuovi, confezioni e scadenza. La conferma del catalogo non carica e il secondo tap non duplica', async () => {
  const { w, tg, saved, id } = await setup('SIM-821', [
    'T001 | DECORAZIONI PZ 50 | 2 | CFZ | 2,00 | 03/09/2028 | 15,00000 | | 30,00 | 22',
    ...Array.from({ length: 20 }, (_, i) =>
      'F' + (100 + i) + ' | MISCELA DI PROVA ' + (i + 1) + ' | 1 | KG | 1,00 | | 4,00000 | | 4,00 | 4'),
  ], true);
  const next = await tg.tap(button(saved, 'Ricevi merce'));
  expect(tgText(next)).toContain('21 righe');
  const link = button(next, 'Salva collegamenti');
  expect(await count(w, 'ingredient_products')).toBe(0);
  const linked = await tg.tap(link);
  await tg.tap(link);
  expect(await count(w, 'ingredient_products')).toBe(21);
  expect(await count(w, 'supplier_item_links')).toBe(21);
  expect(await count(w, 'inventory_movements')).toBe(0);
  expect(await count(w, 'purchase_receipts')).toBe(0);
  expect((await w.site(() => getDocument(id))).lines.every(l => l.ingredientProductId)).toBe(true);
  const preview = await tg.tap(button(linked, 'Ricevi merce'));
  expect(tgText(preview)).toMatch(/100 pz.*2 CFZ.*03\/09\/2028/u);
  const confirm = button(preview, 'Registra arrivo');
  expect(await count(w, 'inventory_movements')).toBe(0);
  const result = await tg.tap(confirm);
  expect(tgText(result)).toContain('merce registrata a magazzino');
  expect(tgText(await tg.tap(confirm))).toMatch(/già fatto/iu);
  expect(await count(w, 'purchase_receipts')).toBe(1);
  expect(await count(w, 'inventory_movements')).toBe(21);
  expect(await count(w, 'ingredient_price_events')).toBe(0);
  expect(await count(w, 'commercial_documents')).toBe(1);
  const r = await w.db.from('purchase_receipts').select('id,ddt_number').eq('source_document_id', id).single().throwOnError();
  expect(r.data!.ddt_number).toBeNull();
  const found = await w.site(() => listReceipts({ search: 'sim-821' }));
  expect(found).toMatchObject([{ id: r.data!.id, invoiceNumber: 'SIM-821', ddtNumber: null }]);
  expect(await w.site(() => listReceipts({ search: 'sim-999' }))).toHaveLength(0);
  expect((await w.site(() => getReceipt(r.data!.id))).sourceDocument).toMatchObject({ id, documentType: 'invoice' });
  const rows = await w.db.from('purchase_receipt_lines').select('product_id,qty_posted,qty_documented,document_unit,expiry_date,expiry_basis').eq('receipt_id', r.data!.id).eq('document_position', 1).single().throwOnError();
  expect(rows.data).toMatchObject({ qty_posted: 100, qty_documented: 2, document_unit: 'CFZ', expiry_date: '2028-09-03', expiry_basis: 'read' });
  expect(await stockOf(w, rows.data!.product_id)).toBe(100);
  const docLines = await w.db.from('document_line_items').select('receipt_line_id').eq('document_id', id).throwOnError();
  expect(new Set(docLines.data!.map(l => l.receipt_line_id)).size).toBe(21);
  expect(docLines.data!.every(l => l.receipt_line_id)).toBe(true);
  expect((await w.site(() => getDocument(id))).vatSummary).toHaveLength(0);
  const reopen = await tg.say('Apri fattura SIM-821');
  expect(tgText(reopen)).toContain('già un ricevimento');
  expect(tgText(reopen)).toContain('/receipts/' + r.data!.id);
  expect(reopen.flatMap(m => m.buttons.map(b => b.text))).not.toContain('Ricevi merce');
  expect(await count(w, 'inventory_movements')).toBe(21);
  expect(w.chat.mimoCalls).toBe(1);
});

it('decide tra ingrediente esistente e nuovo, poi permette di correggere la quantità senza riscrivere il foglio', async () => {
  const { w, tg, saved, id } = await setup('SIM-822', [flour.replace('Farina 00', 'Farina 00 per biscotti')]);
  const choose = await tg.tap(button(saved, 'Collega ingredienti'));
  const proposed = await tg.tap(button(choose, 'Farina 00'));
  const before = await stockOf(w, w.ingredients.farina);
  const linked = await tg.tap(button(proposed, 'Salva collegamenti'));
  expect((await w.site(() => getDocument(id))).lines[0].ingredientProductId).toBe(w.ingredients.farina);
  expect(await stockOf(w, w.ingredients.farina)).toBe(before);
  const preview = await tg.tap(button(linked, 'Ricevi merce'));
  const old = button(preview, 'Registra arrivo');
  const fixed = await tg.say('riga 1: 3 kg');
  expect(tgText(fixed)).toContain('3 kg');
  await tg.tap(old);
  expect(await stockOf(w, w.ingredients.farina)).toBe(before);
  const received = await tg.tap(button(fixed, 'Registra arrivo'));
  expect(tgText(received)).toContain('merce registrata a magazzino');
  expect(await stockOf(w, w.ingredients.farina)).toBe(before! + 3);
  expect((await w.site(() => getDocument(id))).lines[0].quantity).toBe(4);
});

it('usa la riga dell’ordine già collegato e rifiuta una seconda conferma indipendente anche a valle della preview', async () => {
  const { w, tg, id } = await setup('SIM-823');
  const order = await orderOf(w);
  await w.site(() => matchDocumentToOrder(id, order));
  const before = await stockOf(w, w.ingredients.farina);
  const menu = await tg.say('Apri fattura SIM-823');
  const preview = await tg.tap(button(menu, 'Ricevi merce'));
  expect(tgText(preview)).toContain('ordine del');
  const command = await w.site(async () => {
    const ctx = { userId: w.ownerId, organizationId: w.orgId, today: '2026-12-15', now: new Date(), catalog: await loadCatalog(), source: null, requestKey: randomUUID() };
    const prepare = (payload: unknown) => previewWrite('receipts.receive_document', payload, 'owner', ctx);
    const start = (await prepare({ invoiceId: id })).result;
    if (start.kind !== 'continue') throw new Error(JSON.stringify(start));
    const ready = (await prepare(start.next.payload)).result;
    if (ready.kind !== 'ready') throw new Error(JSON.stringify(ready));
    return (ready.resolved as { command: unknown }).command;
  });
  const result = await tg.tap(button(preview, 'Registra arrivo'));
  expect(tgText(result)).toContain('merce registrata a magazzino');
  await expect(w.site(() => receiveDeliveryNote(command, randomUUID()))).rejects.toThrow();
  expect(await stockOf(w, w.ingredients.farina)).toBe(before! + 4);
  const ol = await w.db.from('order_line_items').select('quantity_received').eq('purchase_order_id', order).single().throwOnError();
  expect(ol.data!.quantity_received).toBe(4);
  expect(await count(w, 'purchase_receipts')).toBe(1);
});

it('un ordine già ricevuto non genera un altro carico dalla fattura', async () => {
  const { w, tg, id } = await setup('SIM-824');
  const order = await orderOf(w);
  await w.site(() => matchDocumentToOrder(id, order));
  await w.site(() => receiveOrderInFull(order));
  const before = await stockOf(w, w.ingredients.farina);
  const menu = await tg.say('Apri fattura SIM-824');
  const denied = await tg.tap(button(menu, 'Ricevi merce'));
  expect(tgText(denied)).toContain('Nessun nuovo carico');
  expect(denied.flatMap(m => m.buttons).some(b => b.callback_data.endsWith(':confirm'))).toBe(false);
  expect(await stockOf(w, w.ingredients.farina)).toBe(before);
  expect(await count(w, 'purchase_receipts')).toBe(1);
});

it('la fattura richiama un DDT di due settimane prima. Il riferimento rimane anche riaprendo la chat', async () => {
  const { w, tg, saved, id } = await setup('SIM-827', [flour], false, 'Rif. DDT del 17/11/2026 | n. 555');
  expect((await w.site(() => getDocument(id))).readingDetail?.deliveryNoteNumber).toBe('555');
  for (const menu of [saved, await tg.say('Apri fattura SIM-827')]) {
    expect(tgText(menu)).toContain('richiama il DDT 555');
    expect(menu.flatMap(m => m.buttons.map(b => b.text))).not.toContain('Ricevi merce');
  }
  expect(await count(w, 'purchase_receipts')).toBe(0);
});

it('DDT e fattura con numeri diversi, stesso carico. Il controllo si ripete alla conferma', async () => {
  const { w, tg, saved } = await setup('825');
  const possible = await tg.tap(button(saved, 'Ricevi merce'));
  const confirm = button(possible, 'Registra arrivo');
  await w.site(() => receiveDeliveryNote({
    mode: 'receive', supplierId: w.suppliers.molino, number: '555', date: '2026-12-01',
    orderId: null, receiptId: null, incomplete: false,
    lines: [{
      key: '555·code:far00', description: 'Farina 00', code: 'FAR00',
      link: 'existing', productId: w.ingredients.farina, newName: null, newUnit: null, linkKey: null,
      lineId: null, orderLineId: null, seenPosted: 0, quantity: 4, unit: 'kg', expected: 4,
      docQuantity: 4, docUnit: 'KG', basis: 'as_document', openReason: null,
    }],
  }, randomUUID()));
  const before = await stockOf(w, w.ingredients.farina);
  const stale = await tg.tap(confirm);
  expect(tgText(stale)).not.toContain('merce registrata a magazzino');
  const menu = await tg.say('Apri fattura 825');
  const denied = await tg.tap(button(menu, 'Ricevi merce'));
  expect(tgText(denied)).toContain('DDT 555');
  expect(await w.site(() => listReceipts({ search: '555' }))).toMatchObject([{ ddtNumber: '555', invoiceNumber: null }]);
  expect(denied.flatMap(m => m.buttons).some(b => b.callback_data.endsWith(':confirm'))).toBe(false);
  expect(await stockOf(w, w.ingredients.farina)).toBe(before);
  expect(await count(w, 'purchase_receipts')).toBe(1);
});

it('vecchio confronto senza corrispondenze. Il ricevimento della fattura lascia intatto l’ordine estraneo', async () => {
  const { w, tg, id } = await setup('SIM-826');
  const orderId = await w.site(async () => {
    const order = await createOrder({ supplierId: w.suppliers.molino, orderDate: '2026-12-02',
      lineItems: [{ ingredientProductId: w.ingredients.zucchero, quantity: '2', unitSnapshot: 'kg', unitPriceSnapshot: '1' }] });
    await changeOrderStatus(order.id, { status: 'sent' });
    await receiveOrderInFull(order.id);
    return order.id;
  });
  // Stato storico, non più producibile dal nuovo confronto nell'app.
  await w.db.from('commercial_documents').update({ purchase_order_id: orderId, document_status: 'matched' }).eq('id', id).throwOnError();
  const sugar = await stockOf(w, w.ingredients.zucchero);
  const flourBefore = await stockOf(w, w.ingredients.farina);
  const menu = await tg.say('Apri fattura SIM-826');
  const preview = await tg.tap(button(menu, 'Ricevi merce'));
  expect(tgText(preview)).toContain('Nessun prodotto coincide');
  const result = await tg.tap(button(preview, 'Registra arrivo'));
  expect(tgText(result)).toContain('merce registrata a magazzino');
  const r = await w.db.from('purchase_receipts').select('purchase_order_id').eq('source_document_id', id).single().throwOnError();
  expect(r.data!.purchase_order_id).toBeNull();
  expect(await stockOf(w, w.ingredients.zucchero)).toBe(sugar);
  expect(await stockOf(w, w.ingredients.farina)).toBe(flourBefore! + 4);
  expect(await count(w, 'purchase_receipts')).toBe(2);
});
