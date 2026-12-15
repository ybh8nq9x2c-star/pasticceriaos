import { expect, it } from 'vitest';
import { acquireDocument, getDocument, matchDocumentToOrder, resolveAnomaly } from '@/modules/documents/service';
import { matchProgress } from '@/modules/documents/matching';
import { changeOrderStatus, createOrder } from '@/modules/ordering/service';
import { TelegramTestChat, tgText, tgVerb } from './telegram-chat';
import { count, createWorld, linkTelegramChat } from './world';

async function setup() {
  const w = await createWorld('fattura83', { link: false });
  const chatId = 92_000_000 + Math.floor(Math.random() * 900_000);
  await linkTelegramChat(w, chatId);
  const tg = new TelegramTestChat(chatId, w.chat);
  const supplierId = w.suppliers.molino;
  const orderId = await w.site(async () => {
    const order = await createOrder({ supplierId, orderDate: '2026-12-02',
      lineItems: [{ ingredientProductId: w.ingredients.farina, quantity: '4', unitSnapshot: 'kg', unitPriceSnapshot: '1' }] });
    await changeOrderStatus(order.id, { status: 'sent' });
    return order.id;
  });
  return { w, tg, supplierId, orderId };
}

it('21 prodotti estranei all’unico ordine. Telegram propone di salvare senza ordine e conserva la foto', async () => {
  const { w, tg, orderId } = await setup();
  const movements = await count(w, 'inventory_movements');
  const media = w.chat.photoMessage({ text: [
    'MOLINO VERDI',
    'FATTURA n. SIM-830 del 01/12/2026',
    '',
    'Codice merce | Descrizione merce o servizio | Colli | U.M. | Quantità | Scadenza | Prezzo | Sconti | Importo | C.I.',
    ...Array.from({ length: 21 }, (_, i) =>
      'X' + (100 + i) + ' | MISCELA SPECIALE ' + (i + 1) + ' | 1 | KG | 1,00 | | 4,00000 | | 4,00 | 4'),
  ].join('\n'), issues: [] }, null).media!;
  const out = await tg.deliver(tg.message({ photo: [{ file_id: media.id, width: 1200, height: 980, file_size: 700 }], caption: 'confronta con l’ordine' }));
  expect(tgText(out)).toMatch(/Nessun prodotto/);
  const action = out.flatMap(m => m.buttons).find(b => b.text === 'Salva senza ordine');
  expect(action).toBeDefined();
  const preview = await tg.tap(action!.callback_data);
  expect(tgText(preview)).toMatch(/Archiviare Fattura/);
  expect(await count(w, 'commercial_documents')).toBe(0);
  const saved = await tg.tap(tgVerb(preview, 'confirm'));
  expect(tgText(saved)).toMatch(/archiviata/);
  const { data } = await w.db.from('commercial_documents').select('id').eq('organization_id', w.orgId).single().throwOnError();
  const id = data!.id;
  const doc = await w.site(() => getDocument(id));
  expect(doc.purchaseOrderId).toBeNull();
  expect(doc.storagePath).toBeTruthy();
  expect(doc.lines).toHaveLength(21);
  expect(matchProgress(doc.lines)).toBe('0 righe abbinate su 21');
  await expect(w.site(() => matchDocumentToOrder(id, orderId))).rejects.toThrow(/Nessun prodotto/);
  expect((await w.site(() => getDocument(id))).purchaseOrderId).toBeNull();
  expect(await count(w, 'inventory_movements')).toBe(movements);
});

it('chiudere le differenze lascia in verifica la fattura con una riga abbinata e una estranea', async () => {
  const { w, supplierId, orderId } = await setup();
  const flour = { ingredientProductId: w.ingredients.farina, description: 'Farina 00', unit: 'kg', quantity: '4' };
  const extra = { ingredientProductId: '', description: 'Miscela speciale', unit: 'kg', quantity: '2' };
  const input = { supplierId, purchaseOrderId: orderId, documentType: 'invoice', documentNumber: 'SIM-831', documentDate: '2026-12-01' };
  await expect(w.site(() => acquireDocument({ ...input, lines: [extra] }))).rejects.toThrow(/Nessun prodotto/);
  expect(await count(w, 'commercial_documents')).toBe(0);
  const { documentId } = await w.site(() => acquireDocument({ ...input, lines: [flour, extra] }));
  const read = () => w.site(() => getDocument(documentId));
  const before = await read();
  expect(before.anomalies.some(a => a.anomalyType === 'extra_item')).toBe(true);
  for (const a of before.anomalies) await w.site(() => resolveAnomaly({ anomalyId: a.id }));
  const doc = await read();
  expect(doc.anomalies.every(a => a.resolved)).toBe(true);
  expect(doc).toMatchObject({ documentStatus: 'received', matchedAt: null, comparison: { limit: 'unmatched_lines' } });
  expect(matchProgress(doc.lines)).toBe('1 riga abbinata su 2');
});
