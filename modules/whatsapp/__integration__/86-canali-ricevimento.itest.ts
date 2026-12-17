// Le foto e il trasporto Telegram sono simulati. Il bot, i servizi web del
// cliente e del fornitore e il database locale eseguono il percorso ordinario.
import { expect, it } from 'vitest';
import { addDays, businessToday } from '@/lib/business-calendar';
import { completeReceipt, getReceipt, receiveOrderInFull, updateLine } from '@/modules/goods-receipts/service';
import { prepareSharedReceipt, sharedReceiptOrder } from '@/modules/marketplace/receiving';
import * as mp from '@/modules/marketplace/service';
import * as ordering from '@/modules/ordering/service';
import { connectSupplierOrg, createWorld, linkTelegramChat, stockOf } from './world';
import { TelegramTestChat, tgText, tgVerb, type TelegramSent } from './telegram-chat';

const labels = (out: TelegramSent[]) => out.flatMap(m => m.buttons.map(b => b.text));
const italianDate = (day: string) => day.split('-').reverse().join('/');
const partialMessage = /ricevimento.*quantità ancora da ricevere/i;

type Photo = {
  kg: number;
  invoice?: boolean;
  days?: number;
  number?: string;
  supplierName?: string;
};

async function start({ withOrder = true, label = 'Burro' } = {}) {
  const w = await createWorld('canali86', { link: false });
  const chatId = 186_000_000 + Math.floor(Math.random() * 900_000);
  await linkTelegramChat(w, chatId);
  const tg = new TelegramTestChat(chatId, w.chat);
  const supplier = await connectSupplierOrg(w, 'Caseificio Alpi', [{ name: label, unit: 'kg', unitPrice: '9.2' }]);
  const place = () => w.site(() => mp.placeOrder({
    connectionId: supplier.connectionId, lines: [{ catalogItemId: supplier.items[label], quantity: '10' }],
  }));
  const orderId = withOrder ? await place() : '';
  const shared = (id = orderId) => w.site(() => sharedReceiptOrder(id));
  const deliveredPending = async () => (await w.site(mp.listDeliveredNotReceived)).map(o => o.orderId);
  const legacy = () => w.site(() => mp.receiveMarketplaceOrderIntoInventory(orderId));
  const deliver = async () => {
    for (const toStatus of ['accepted', 'in_preparation', 'shipped', 'delivered']) {
      await supplier.as(() => mp.changeOrderStatus({ orderId, toStatus }));
    }
  };
  const direct = async (supplierId = w.suppliers.bianchi) => {
    const order = await w.site(() => ordering.createOrder({
      supplierId, orderDate: businessToday(),
      lineItems: [{ ingredientProductId: w.ingredients.burro, quantity: '10', unitSnapshot: 'kg', unitPriceSnapshot: '8.5' }],
    }));
    await w.site(() => ordering.changeOrderStatus(order.id, { status: 'sent' }));
    return order.id;
  };

  const initial = await stockOf(w, w.ingredients.burro);
  expect(initial).not.toBeNull();
  const stock = () => stockOf(w, w.ingredients.burro);
  // Un saldo corretto ottenuto con due carichi e uno storno non deve superare la prova.
  async function checkStock(...loads: number[]) {
    expect(await stock()).toBe(initial! + loads.reduce((a, b) => a + b, 0));
    const { data } = await w.db.from('inventory_movements')
      .select('ingredient_product_id,quantity_delta,unit').eq('organization_id', w.orgId)
      .eq('movement_type', 'purchase_receipt').order('performed_at').throwOnError();
    expect(data).toEqual(loads.map(quantity_delta => ({
      ingredient_product_id: w.ingredients.burro, quantity_delta, unit: 'kg',
    })));
  }

  async function checkOrder(id: string, received: number) {
    const order = await w.site(() => ordering.getOrder(id));
    expect(order.status).toBe(received === 10 ? 'received' : received ? 'partial' : 'sent');
    expect(order.lineItems).toMatchObject([{ ingredientProductId: w.ingredients.burro, quantity: 10, quantityReceived: received }]);
    return order;
  }

  async function checkShared(received: number, status: 'submitted' | 'accepted' | 'delivered') {
    const state = await shared();
    expect(state).toMatchObject({
      status, supplierId: supplier.supplierId,
      purchaseStatus: received === 10 ? 'received' : 'partial', lines: [{ quantity: 10, received }],
    });
    const po = await checkOrder(state.purchaseOrderId!, received);
    expect(po.marketplaceOrderId).toBe(orderId);
    expect(po.supplierId).toBe(supplier.supplierId);
    expect(await deliveredPending()).toEqual(status === 'delivered' && received < 10 ? [orderId] : []);
    return po.id;
  }

  const receipts = async () => (await w.db.from('purchase_receipts')
    .select('id,supplier_id,purchase_order_id,status,source_document_id')
    .eq('organization_id', w.orgId).order('created_at').throwOnError()).data;
  async function tap(out: TelegramSent[], label: string) {
    const button = out.flatMap(m => m.buttons).find(b => b.text === label);
    if (!button) throw new Error(`Manca «${label}». Pulsanti disponibili ${labels(out).join(', ')}\n${tgText(out)}`);
    return tg.tap(button.callback_data);
  }

  async function photo({ kg, days = 0, supplierName = 'CASEIFICIO ALPI', invoice = false, number = '8712' }: Photo) {
    const today = businessToday();
    const day = italianDate(addDays(today, days));
    const expiry = italianDate(addDays(today, 180));
    const amount = (kg * 9.2).toFixed(2).replace('.', ',');
    const media = w.chat.photoMessage({ text: [
      supplierName, `${invoice ? 'FATTURA' : 'Documento di Trasporto'} n. ${number} del ${day}`, '',
      'Codice merce | Descrizione merce o servizio | Colli | U.M. | Quantità | Scadenza | Prezzo | Sconti | Importo | C.I.',
      `BR1 | Burro | 1 | KG | ${kg},00 | ${expiry} | 9,20000 | | ${amount} | 4`,
    ].join('\n'), issues: [] }, null).media!;
    const out = await tg.deliver(tg.message({
      photo: [{ file_id: media.id, width: 1200, height: 980, file_size: 700 }],
      ...(invoice ? { caption: 'archivia la fattura' } : {}),
    }));
    if (!invoice) return tap(out, 'Merce arrivata');
    return tap(await tap(out, 'Archivia fattura'), 'Ricevi merce');
  }

  // Si toccano solo i pulsanti del percorso specificato. Un avviso di doppione
  // interrompe il test, senza confermare automaticamente una seconda consegna.
  async function receive(doc: Photo, route: 'shared' | 'separate' | 'direct' | 'prepared' = 'shared') {
    const before = await stock();
    let out = await photo(doc);
    if (route === 'shared' || route === 'prepared') out = await tap(out, 'Ordine condiviso');
    if (route === 'shared') out = await tap(out, 'Prepara ordine');
    if (route === 'separate') out = await tap(out, 'Altro acquisto');
    if (labels(out).includes('Apri pratica')) out = await tap(out, 'Apri pratica');
    expect(await stock()).toBe(before);
    if (!doc.invoice && (doc.days ?? 0) < 0) {
      expect(labels(out)).toContain('Arrivo effettivo');
      expect(labels(out)).not.toContain('Giacenze iniziali');
      expect(labels(out)).not.toContain('Registra carico');
      out = await tap(out, 'Arrivo effettivo');
      expect(await stock()).toBe(before);
    }
    const done = await tap(out, doc.invoice ? 'Registra arrivo' : 'Registra carico');
    expect(tgText(done)).toMatch(/registrata a magazzino/i);
    const { data } = await w.db.from('commercial_documents')
      .select('storage_path,document_type,document_date').eq('organization_id', w.orgId)
      .eq('document_number', doc.number ?? '8712').single().throwOnError();
    expect(data.storage_path).toBeTruthy();
    expect(data.document_type).toBe(doc.invoice ? 'invoice' : 'delivery_note');
    expect(data.document_date).toBe(addDays(businessToday(), doc.days ?? 0));
  }
  return { w, tg, supplier, orderId, place, shared, deliveredPending, legacy, deliver, direct,
    checkStock, checkOrder, checkShared, receipts, tap, photo, receive };
}

it('A — consegna segnata dal fornitore, due conferme dal sito e un solo carico', async () => {
  const { legacy, deliveredPending, deliver, orderId, checkStock, checkShared, tg } = await start();
  await expect(legacy()).rejects.toThrow(/delivered/);
  await deliver();
  expect(await deliveredPending()).toEqual([orderId]);
  expect(labels(await tg.say('Sono arrivati 10 kg di burro'))).toContain('Ordine condiviso');
  await checkStock();
  const po = await legacy();
  expect(await legacy()).toBe(po);
  expect(await checkShared(10, 'delivered')).toBe(po);
  await checkStock(10);
});

it('B — ordine esterno, 7 kg in chat e i 3 residui dal sito', async () => {
  const { w, direct, tg, checkOrder, checkStock } = await start({ withOrder: false });
  const id = await direct();
  const out = await tg.say('Di burro ne aspettavo 10 kg, ne sono arrivati 7, gli altri venerdì');
  await checkStock();
  expect(tgText(await tg.tap(tgVerb(out, 'confirm')))).toContain('3 kg');
  await checkOrder(id, 7);
  await checkStock(7);
  await w.site(() => receiveOrderInFull(id));
  await checkOrder(id, 10);
  await checkStock(7, 3);
});

for (const [id, invoice] of [['C', false], ['M', true]] as const) {
  it(`${id} — acquisto telefonico da fornitore collegato, ${invoice ? 'fattura' : 'DDT'} senza ordine`, async () => {
    const { supplier, direct, receive, checkStock, receipts, w } = await start({ withOrder: false });
    if (!invoice) await expect(direct(supplier.supplierId)).rejects.toThrow(/ordine condiviso/i);
    await receive({ kg: 7, invoice }, 'direct');
    expect(await receipts()).toMatchObject([{
      supplier_id: supplier.supplierId, purchase_order_id: null, status: 'completed', source_document_id: expect.any(String),
    }]);
    expect((await w.db.from('purchase_orders').select('id').eq('organization_id', w.orgId).throwOnError()).data).toEqual([]);
    await checkStock(7);
  });
}

for (const [id, kg, days, invoice] of [
  ['D', 7, 0, false], ['E', 10, 0, false], ['F', 10, -5, false], ['G', 7, 0, true], ['H', 10, 0, true],
] as const) {
  it(`${id} — ${invoice ? 'fattura' : 'DDT'} da ${kg} kg${days ? ' di cinque giorni prima' : ''}, consegna comunicata dopo il carico`, async () => {
    const { w, receive, legacy, deliver, checkShared, checkStock, receipts } = await start();
    await receive({ kg, days, invoice });
    const po = await checkShared(kg, 'submitted');
    const [receipt] = await receipts();
    expect(receipt).toMatchObject({ purchase_order_id: po, status: kg < 10 ? 'partial' : 'completed' });
    await checkStock(kg);
    await deliver();
    expect(await checkShared(kg, 'delivered')).toBe(po);
    if (kg < 10) {
      await expect(legacy()).rejects.toThrow(partialMessage);
      await checkStock(kg);
      // Il DDT e la fattura hanno scadenze proprie. Il sito chiede la nuova
      // quantità nella riga senza completare alla cieca le righe documentate.
      const [line] = (await w.site(() => getReceipt(receipt.id))).lines;
      expect(line.qtyPosted).toBe(kg);
      await w.site(() => updateLine({ lineId: line.id, qtyArrived: 10 - kg, seenPosted: line.qtyPosted }));
      await checkStock(kg);
      expect(await w.site(() => completeReceipt(receipt.id))).toBe('completed');
    }
    expect(await legacy()).toBe(po);
    expect(await checkShared(10, 'delivered')).toBe(po);
    expect(await receipts()).toMatchObject([{ id: receipt.id, status: 'completed' }]);
    await checkStock(...(kg < 10 ? [kg, 10 - kg] : [kg]));
  });
}

it('I — il nome del fornitore restringe la scelta fra ordine condiviso ed esterno', async () => {
  const { direct, tg, checkOrder, checkStock, shared } = await start();
  const id = await direct();
  const first = await tg.say('Sono arrivati 7 kg di burro');
  expect(labels(first)).toEqual(expect.arrayContaining(['Ordine condiviso', 'Ordine esterno', 'Altro acquisto']));
  const named = await tg.say('Sono arrivati 7 kg di burro dal Caseificio Alpi');
  expect(labels(named)).toContain('Ordine condiviso');
  expect(labels(named)).not.toContain('Ordine esterno');
  expect(await shared()).toMatchObject({ status: 'submitted', purchaseOrderId: null, lines: [{ received: 0 }] });
  await checkOrder(id, 0);
  await checkStock();
});

for (const kg of [7, 10]) {
  it(`J${kg} — dopo il carico dal sito, il DDT da ${kg} kg richiede la verifica di una seconda consegna`, async () => {
    const { legacy, deliver, checkStock, photo, checkShared, receipts } = await start();
    await deliver();
    const po = await legacy();
    const warning = await photo({ kg });
    expect(labels(warning)).toContain('È un’altra consegna');
    expect(labels(warning)).not.toContain('Registra carico');
    expect(await receipts()).toMatchObject([{ purchase_order_id: null, status: 'draft' }]);
    expect(await checkShared(10, 'delivered')).toBe(po);
    await checkStock(10);
  });
}

it('K — il DDT del fornitore esterno evade solo 7 dei 10 kg ordinati', async () => {
  const { w, direct, receive, checkStock, checkOrder, receipts } = await start({ withOrder: false });
  const id = await direct();
  await receive({ kg: 7, supplierName: 'BIANCHI LATTICINI' }, 'direct');
  await checkOrder(id, 7);
  expect(await receipts()).toMatchObject([{ supplier_id: w.suppliers.bianchi, purchase_order_id: id, status: 'partial' }]);
  await checkStock(7);
});

it('L — Burro professionale 82% viene collegato al burro esistente e riconosciuto all’ordine successivo', async () => {
  const { w, orderId, photo, tap, shared, place, checkShared, checkStock, legacy, deliver } =
    await start({ label: 'Burro professionale 82%' });
  const paused = await tap(await photo({ kg: 10 }), 'Ordine condiviso');
  expect(labels(paused)).toContain('Ricontrolla');
  const current = await shared();
  expect(current.lines[0]).toMatchObject({ match: null, productId: null });
  const links = { [current.lines[0].id]: w.ingredients.burro };
  const po = await w.site(() => prepareSharedReceipt(orderId, links));
  const open = await tap(paused, 'Ricontrolla');
  const summary = await tap(open, 'Apri pratica');
  await checkStock();
  await tap(summary, 'Registra carico');
  await deliver();
  expect(await legacy()).toBe(po);
  expect(await checkShared(10, 'delivered')).toBe(po);
  const next = await shared(await place());
  expect(next).toMatchObject({ purchaseOrderId: null, lines: [{ productId: w.ingredients.burro, match: 'verified', received: 0 }] });
  const { data } = await w.db.from('ingredient_products').select('id,name')
    .eq('organization_id', w.orgId).ilike('name', '%burro%').throwOnError();
  expect(data).toEqual([{ id: w.ingredients.burro, name: 'Burro' }]);
  await checkStock(10);
});

it('N — consegna segnata dal fornitore, Telegram la mostra ancora da ricevere', async () => {
  const { tg, deliver, receive, legacy, checkStock, checkShared } = await start();
  await deliver();
  expect(tgText(await tg.say('A che punto sono gli ordini?'))).toMatch(/Caseificio Alpi[\s\S]*Burro 10 kg/);
  expect(labels(await tg.say('È arrivato tutto'))).toContain('Ordine condiviso');
  await checkStock();
  await receive({ kg: 7 });
  await expect(legacy()).rejects.toThrow(partialMessage);
  await checkShared(7, 'delivered');
  await checkStock(7);
});

it('O — carico parziale dichiarato in chat prima della consegna ufficiale', async () => {
  const { tg, tap, deliver, legacy, checkStock, checkShared } = await start();
  const ask = await tg.say('Sono arrivati 7 kg di burro dal Caseificio Alpi');
  const prepare = await tap(ask, 'Ordine condiviso');
  const summary = await tap(prepare, 'Prepara ordine');
  await checkStock();
  await tg.tap(tgVerb(summary, 'confirm'));
  const po = await checkShared(7, 'submitted');
  await deliver();
  await expect(legacy()).rejects.toThrow(partialMessage);
  expect(await checkShared(7, 'delivered')).toBe(po);
  await checkStock(7);
});

it('P — il cliente non può annullare un ordine dopo il primo carico', async () => {
  const { w, orderId, receive, checkStock, checkShared } = await start();
  await receive({ kg: 7 });
  await expect(w.site(() => mp.changeOrderStatus({ orderId, toStatus: 'cancelled' }))).rejects.toThrow(/annullare/i);
  await checkShared(7, 'submitted');
  await checkStock(7);
});

it('Q — due DDT da 7 e 3 kg sulla stessa consegna comunicata dopo', async () => {
  const { receive, deliver, legacy, checkShared, checkStock, receipts } = await start();
  await receive({ kg: 7 });
  const po = await checkShared(7, 'submitted');
  await checkStock(7);
  await receive({ kg: 3, number: '8713' }, 'prepared');
  await deliver();
  expect(await legacy()).toBe(po);
  expect(await checkShared(10, 'delivered')).toBe(po);
  expect(await receipts()).toMatchObject([{ purchase_order_id: po, status: 'completed' }]);
  await checkStock(7, 3);
});

it('R — «Altro acquisto» lascia aperto l’ordine e la verifica permette due consegne distinte', async () => {
  const { w, orderId, receive, deliver, shared, checkStock, checkShared, receipts, legacy } = await start();
  await receive({ kg: 10 }, 'separate');
  await checkStock(10);
  const [free] = await receipts();
  expect(free).toMatchObject({ purchase_order_id: null, status: 'completed' });
  await deliver();
  const current = await shared();
  expect(current).toMatchObject({
    purchaseOrderId: null, lines: [{ received: 0 }], priorReceipts: [{ id: free.id, canLink: true }],
  });
  const links = { [current.lines[0].id]: w.ingredients.burro };
  await expect(w.site(() => prepareSharedReceipt(orderId, links))).rejects.toThrow(/verificare/i);
  const po = await w.site(() => prepareSharedReceipt(orderId, links, {
    distinctReceiptIds: [free.id], versions: { [free.id]: current.priorReceipts[0].version },
  }));
  expect((await shared()).priorReceipts).toHaveLength(0);
  await checkStock(10);
  await w.site(() => receiveOrderInFull(po));
  expect(await legacy()).toBe(po);
  expect(await checkShared(10, 'delivered')).toBe(po);
  expect(await receipts()).toMatchObject([
    { id: free.id, purchase_order_id: null, status: 'completed' },
    { purchase_order_id: po, status: 'completed' },
  ]);
  await checkStock(10, 10);
});

it('S — il fornitore accetta ma non segna la consegna, il residuo rimane aperto', async () => {
  const { orderId, supplier, receive, legacy, checkShared, checkStock } = await start();
  await supplier.as(() => mp.changeOrderStatus({ orderId, toStatus: 'accepted' }));
  await expect(legacy()).rejects.toThrow(/delivered/);
  await checkStock();
  await receive({ kg: 7 });
  await expect(supplier.as(() => mp.changeOrderStatus({ orderId, toStatus: 'cancelled' }))).rejects.toThrow(/annullare/i);
  await checkShared(7, 'accepted');
  await checkStock(7);
});

it('T — DDT misto, entrano burro e zucchero ma solo il burro evade l’ordine condiviso', async () => {
  const { w, tg, tap, checkShared, checkStock, receipts } = await start();
  const butter = await stockOf(w, w.ingredients.burro);
  const sugar = await stockOf(w, w.ingredients.zucchero);
  const today = italianDate(businessToday());
  const media = w.chat.photoMessage({ text: [
    'CASEIFICIO ALPI', `Documento di Trasporto n. 8714 del ${today}`, '',
    'Codice merce | Descrizione merce o servizio | Colli | U.M. | Quantità | Scadenza | Prezzo | Sconti | Importo | C.I.',
    'BR1 | Burro | 1 | KG | 7,00 | | 9,20000 | | 64,40 | 4',
    'ZUC | Zucchero | 1 | KG | 2,00 | | 1,00000 | | 2,00 | 10',
  ].join('\n'), issues: [] }, null).media!;
  const image = await tg.deliver(tg.message({ photo: [{ file_id: media.id, width: 1200, height: 980, file_size: 700 }] }));
  const choice = await tap(image, 'Merce arrivata');
  const prepare = await tap(choice, 'Ordine condiviso');
  const open = await tap(prepare, 'Prepara ordine');
  const summary = await tap(open, 'Apri pratica');
  expect(tgText(summary)).toContain('Zucchero');
  await checkStock();
  const result = await tap(summary, 'Registra carico');
  expect(tgText(result)).toContain('merce registrata a magazzino');
  const po = await checkShared(7, 'submitted');
  expect(await stockOf(w, w.ingredients.burro)).toBe(butter! + 7);
  expect(await stockOf(w, w.ingredients.zucchero)).toBe(sugar! + 2);
  const [receipt] = await receipts();
  expect(receipt).toMatchObject({ purchase_order_id: po, status: 'partial' });
  const { data } = await w.db.from('purchase_receipt_lines').select('product_id,qty_posted,order_line_item_id')
    .eq('receipt_id', receipt.id).order('sort_order').throwOnError();
  expect(data).toEqual([
    { product_id: w.ingredients.burro, qty_posted: 7, order_line_item_id: expect.any(String) },
    { product_id: w.ingredients.zucchero, qty_posted: 2, order_line_item_id: null },
  ]);
});
