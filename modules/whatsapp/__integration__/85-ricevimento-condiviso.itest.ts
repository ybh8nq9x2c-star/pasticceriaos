// Telegram simulato, servizi e database locali. Il fornitore lascia l’ordine
// nello stato iniziale anche dopo la consegna fisica.
import { expect, it } from 'vitest';
import { listSharedReceiptOrders, sharedReceiptOrder, prepareSharedReceipt } from '@/modules/marketplace/receiving';
import { createOrder, changeOrderStatus, getOrder } from '@/modules/ordering/service';
import { getDocument, getDocumentLinks } from '@/modules/documents/service';
import { completeReceipt, getReceipt, receiveOrderInFull } from '@/modules/goods-receipts/service';
import { practiceDeliveredToday } from '../__tests__/ddt-practice.fixture';
import { TelegramTestChat, tgText, tgVerb, type TelegramSent } from './telegram-chat';
import { connectSupplierOrg, createWorld, linkTelegramChat, stockOf } from './world';

function button(out: TelegramSent[], label: string) {
  const keys = out.flatMap(m => m.buttons);
  const found = keys.find(b => b.text === label);
  if (!found) throw new Error('Pulsante mancante ' + label + ' ' + JSON.stringify(keys) + '\n' + tgText(out));
  return found.callback_data;
}

async function start() {
  const w = await createWorld('arrivo85', { link: false });
  const supplier = await connectSupplierOrg(w, 'Caseificio Alpi', [{ name: 'Burro', unit: 'kg', unitPrice: '9.2' }]);
  const chatId = 185_000_000 + Math.floor(Math.random() * 900_000);
  await linkTelegramChat(w, chatId);
  const tg = new TelegramTestChat(chatId, w.chat);
  const tap = (out: TelegramSent[], label: string) => tg.tap(button(out, label));
  const order = await tg.say('Ordina 10 kg di burro al Caseificio Alpi');
  await tg.tap(tgVerb(order, 'confirm'));
  const [shared] = await w.site(listSharedReceiptOrders);
  expect(shared).toMatchObject({ status: 'submitted', purchaseOrderId: null, supplierId: supplier.supplierId });
  const status = () => w.site(() => sharedReceiptOrder(shared.id));
  const stock = () => stockOf(w, w.ingredients.burro);
  const before = await stock() ?? 0;
  const photo = async (text: string, caption?: string) => {
    const media = w.chat.photoMessage({ text, issues: [] }, null).media!;
    return tg.deliver(tg.message({ photo: [{ file_id: media.id, width: 1200, height: 980, file_size: 700 }], caption }));
  };
  return { w, tg, tap, before, status, stock, photo, supplier };
}

it('un ordine esterno non nasconde quello condiviso. Dopo una ricezione parziale «Altro acquisto» lascia il residuo intatto', async () => {
  const { w, tg, before, stock, tap, status, supplier } = await start();
  const ext = await w.site(async () => {
    const order = await createOrder({ supplierId: w.suppliers.bianchi, orderDate: '2026-12-01',
      lineItems: [{ ingredientProductId: w.ingredients.burro, quantity: '3', unitSnapshot: 'kg', unitPriceSnapshot: '8' }] });
    await changeOrderStatus(order.id, { status: 'sent' });
    return order.id;
  });
  const offered = await tg.say('Arrivati 6 kg di burro');
  expect(tgText(offered)).toMatch(/Bianchi Latticini.*3 kg/);
  const prep = await tap(offered, 'Ordine condiviso');
  const summary = await tap(prep, 'Prepara ordine');
  expect(await stock()).toBe(before);
  expect(tgText(summary)).toContain('Arrivati adesso: 6 kg');
  const load = tgVerb(summary, 'confirm');
  await tg.tap(load);
  await tg.tap(load);
  expect(await stock()).toBe(before + 6);
  expect((await status()).lines[0].received).toBe(6);
  expect(tgText(await tg.say('A che punto sono gli ordini?'))).toContain('Burro 4 kg');
  const other = await tg.say('Arrivati 2 kg di burro da Caseificio Alpi');
  const loose = await tap(other, 'Altro acquisto');
  expect(tgText(loose)).toContain(supplier.name);
  await tg.tap(tgVerb(loose, 'confirm'));
  expect(await stock()).toBe(before + 8);
  expect((await status()).lines[0].received).toBe(6);
  expect((await w.site(() => getOrder(ext))).lineItems[0].quantityReceived).toBe(0);
});

it('«è arrivato tutto» riprende il riepilogo dopo la preparazione e non duplica il carico', async () => {
  const { tg, tap, before, status, stock } = await start();
  const prep = await tap(await tg.say('È arrivato tutto'), 'Ordine condiviso');
  const summary = await tap(prep, 'Prepara ordine');
  expect(tgText(summary)).toContain('Burro: 10 kg');
  const load = button(summary, 'Registra tutto');
  await tg.tap(load);
  await tg.tap(load);
  expect(await stock()).toBe(before + 10);
  expect((await status()).purchaseStatus).toBe('received');
  expect(tgText(await tg.say('A che punto sono gli ordini?'))).not.toContain('Caseificio Alpi');
});

it('il DDT rimane disponibile durante la preparazione. Il carico entra sullo stesso ordine e il documento resta in app', async () => {
  const { w, before, stock, tap, photo, status } = await start();
  const reads = w.chat.mimoCalls;
  const image = await photo(practiceDeliveredToday({ supplier: 'CASEIFICIO ALPI', supplierDetails: [], footer: false, number: '851',
    rows: ['BUR | Burro | 1 | KG | 6.0 | L085 | 15/01/2028 | 9.20000 | | 55.20'] }));
  const choose = await tap(image, 'Merce arrivata');
  const prep = await tap(choose, 'Ordine condiviso');
  const open = await tap(prep, 'Prepara ordine');
  const summary = await tap(open, 'Apri pratica');
  expect(await stock()).toBe(before);
  await tap(summary, 'Registra carico');
  expect(await stock()).toBe(before + 6);
  expect(w.chat.mimoCalls).toBe(reads + 1);
  const current = await status();
  expect(current.lines[0].received).toBe(6);
  const ddt = await w.db.from('commercial_documents').select('id').eq('organization_id', w.orgId).eq('document_number', '851').single().throwOnError();
  const doc = await w.site(() => getDocument(ddt.data!.id));
  expect(doc.storagePath).toBeTruthy();
  expect(doc.purchaseOrderId).toBe(current.purchaseOrderId);
  const second = await photo(practiceDeliveredToday({ supplier: 'CASEIFICIO ALPI', supplierDetails: [], footer: false, number: '853',
    rows: ['BUR | Burro | 1 | KG | 4.0 | L086 | 15/01/2028 | 9.20000 | | 36.80'] }));
  const again = await tap(await tap(second, 'Merce arrivata'), 'Ordine condiviso');
  await tap(again, 'Registra carico');
  expect(await stock()).toBe(before + 10);
  expect((await status()).purchaseStatus).toBe('received');
});

it('la fattura salvata prima della preparazione riceve la merce sullo stesso ordine senza modificare il confronto del documento', async () => {
  const { w, tg, before, stock, tap, status, photo } = await start();
  const image = await photo([
    'CASEIFICIO ALPI', 'FATTURA n. SIM-852 del 01/12/2026',
    'Codice merce | Descrizione merce o servizio | Colli | U.M. | Quantità | Scadenza | Prezzo | Sconti | Importo | C.I.',
    'BUR | Burro | 1 | KG | 4,00 | 30/05/2028 | 9,20000 | | 36,80 | 4',
  ].join('\n'), 'archivia la fattura');
  await tg.tap(tgVerb(image, 'confirm'));
  const menu = await tg.say('Apri fattura SIM-852');
  const choose = await tap(menu, 'Ricevi merce');
  const prep = await tap(choose, 'Ordine condiviso');
  const summary = await tap(prep, 'Prepara ordine');
  expect(tgText(summary)).toContain('residuo dopo il carico 6 kg');
  expect(await stock()).toBe(before);
  await tap(summary, 'Registra arrivo');
  expect(await stock()).toBe(before + 4);
  const current = await status();
  expect(current.lines[0].received).toBe(4);
  const invoice = await w.db.from('commercial_documents').select('id').eq('organization_id', w.orgId).eq('document_number', 'SIM-852').single().throwOnError();
  const doc = await w.site(() => getDocument(invoice.data!.id));
  expect(doc.purchaseOrderId).toBeNull();
  const [receipt] = (await w.site(() => getDocumentLinks(doc.id))).receipts;
  expect((await w.site(() => getReceipt(receipt.id))).purchaseOrderId).toBe(current.purchaseOrderId);
});

it('dopo che un collega collega il carico libero nell’app, «Ricontrolla» non ripropone gli stessi chili', async () => {
  const { w, tg, before, stock, tap, status } = await start();
  const loose = await tap(await tg.say('Arrivati 2 kg di burro da Caseificio Alpi'), 'Altro acquisto');
  await tg.tap(tgVerb(loose, 'confirm'));
  const current = await status();
  const [prior] = current.priorReceipts;
  expect(prior.canLink).toBe(true);
  const review = await tap(await tg.say('Arrivati 2 kg di burro da Caseificio Alpi'), 'Ordine condiviso');
  expect(tgText(review)).toContain('carico senza ordine');
  await w.site(() => prepareSharedReceipt(current.id, { [current.lines[0].id]: w.ingredients.burro }, {
    linkReceiptId: prior.id, versions: { [prior.id]: prior.version },
  }));
  const checked = await tap(review, 'Ricontrolla');
  expect(tgText(checked)).toContain('Non ripeto il carico');
  expect(checked.flatMap(m => m.buttons)).toHaveLength(0);
  expect(await stock()).toBe(before + 2);
  expect((await status()).lines[0].received).toBe(2);
});

it('app e Telegram confermano in contemporanea lo stesso DDT parziale da 7 kg. Rimangono 3 kg aperti', async () => {
  const { w, before, stock, tap, photo, status } = await start();
  const image = await photo(practiceDeliveredToday({ supplier: 'CASEIFICIO ALPI', supplierDetails: [], footer: false, number: '854',
    rows: ['BUR | Burro | 1 | KG | 7.0 | L087 | 15/01/2028 | 9.20000 | | 64.40'] }));
  const prep = await tap(await tap(image, 'Merce arrivata'), 'Ordine condiviso');
  const summary = await tap(await tap(prep, 'Prepara ordine'), 'Apri pratica');
  const po = (await status()).purchaseOrderId!;
  const receipt = await w.db.from('purchase_receipts').select('id').eq('purchase_order_id',po).single().throwOnError();
  const id = receipt.data!.id;
  expect(await stock()).toBe(before);
  const [chat, app] = await Promise.allSettled([
    tap(summary, 'Registra carico'), w.site(() => completeReceipt(id)),
  ]);
  expect(chat.status).toBe('fulfilled');
  if (app.status === 'rejected' && chat.status === 'fulfilled') expect(tgText(chat.value)).toContain('registrata a magazzino');
  expect(await stock()).toBe(before + 7);
  expect(await status()).toMatchObject({ purchaseStatus: 'partial', lines: [{ received: 7 }] });
  const moves = await w.db.from('inventory_movements').select('quantity_delta').eq('reference_id',id).throwOnError();
  expect(moves.data).toEqual([{ quantity_delta: 7 }]);
});

it('conferma integrale simultanea dal sito e da Telegram, un solo movimento e nessun residuo', async () => {
  const { w, tg, before, stock, tap, status } = await start();
  const prep = await tap(await tg.say('È arrivato tutto'), 'Ordine condiviso');
  const summary = await tap(prep, 'Prepara ordine');
  const po = (await status()).purchaseOrderId!;
  const [chat, app] = await Promise.allSettled([
    tap(summary, 'Registra tutto'), w.site(() => receiveOrderInFull(po)),
  ]);
  expect(chat.status).toBe('fulfilled');
  if (app.status === 'rejected' && chat.status === 'fulfilled') expect(tgText(chat.value)).toMatch(/ricevut|registrat/i);
  expect(await stock()).toBe(before + 10);
  expect(await status()).toMatchObject({ purchaseStatus: 'received', lines: [{ received: 10 }] });
  const moves = await w.db.from('inventory_movements').select('quantity_delta').eq('organization_id',w.orgId)
    .eq('movement_type','purchase_receipt').throwOnError();
  expect(moves.data).toEqual([{ quantity_delta: 10 }]);
});
