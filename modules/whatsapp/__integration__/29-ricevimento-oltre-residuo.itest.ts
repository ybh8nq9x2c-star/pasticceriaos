// DDT · il riepilogo prima della conferma sul residuo EFFETTIVO dell'ordine, anche dopo un ricevimento parziale.
// Servizi, RPC complete_purchase_receipt, RLS e trigger veri sullo stack Supabase locale; solo dati @example.test.
// Il riepilogo è quello del riquadro sopra «Conferma e aggiorna magazzino» (review.overResidualLines sul ricevimento
// riletto dal servizio, come la pagina):
//  · stesso ricevimento: 12 kg di 20 confermati (parziale vero), poi la seconda consegna di 10 kg con 8 ancora attesi:
//    «Ricevuti 10 kg, 2 kg oltre il residuo dell'ordine»; la conferma è rifiutata (P0046) e movimenti, ordine, riga,
//    giacenza e stati restano quelli del parziale; poi 8 kg su 8: nessuna frase, la conferma chiude la riga;
//  · ricevimento nuovo dopo un parziale chiuso con una discrepanza (atteso 8 dalla riga d'ordine): stessa frase,
//    stesso rifiuto senza effetti, poi 8 su 8.
import { beforeAll, describe, expect, it } from 'vitest';
import { overResidualLines, overResidualText } from '@/modules/goods-receipts/review';
import * as goodsReceipts from '@/modules/goods-receipts/service';
import { computeReceiptStatus } from '@/modules/goods-receipts/types';
import * as ordering from '@/modules/ordering/service';
import { createWorld, stockOf, type World } from './world';

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
const OVER_10_ON_8 = 'Farina 00 · Ricevuti 10 kg, 2 kg oltre il residuo dell\'ordine';

let w: World;
beforeAll(async () => {
  w = await createWorld('residuo', { link: false });
}, 120_000);

async function sentOrder(quantity: number): Promise<{ orderId: string; orderLineId: string }> {
  const orderId = await w.site(async () => {
    const order = await ordering.createOrder({
      supplierId: w.suppliers.molino, orderDate: today(),
      lineItems: [{ ingredientProductId: w.ingredients.farina, quantity: String(quantity), unitSnapshot: 'kg', unitPriceSnapshot: '1' }],
    });
    await ordering.changeOrderStatus(order.id, { status: 'sent' });
    return order.id;
  });
  const { data, error } = await w.db.from('order_line_items').select('id').eq('purchase_order_id', orderId).single();
  if (error) throw new Error(error.message);
  return { orderId, orderLineId: (data as { id: string }).id };
}

const openReceipt = (orderId: string) => w.site(() => goodsReceipts.createReceipt({ mode: 'bakery', supplierId: '', purchaseOrderId: orderId }));
const setReceived = (lineId: string, qtyReceived: number, discrepancyReason?: string) =>
  w.site(() => goodsReceipts.updateLine({ lineId, qtyReceived, ...(discrepancyReason ? { discrepancyReason } : {}) }));
const confirm = (receiptId: string) => w.site(() => goodsReceipts.completeReceipt(receiptId));

/** Ciò che il riquadro legge prima del tap, dal ricevimento riletto come lo rilegge la pagina. */
async function summary(receiptId: string) {
  const detail = await w.site(() => goodsReceipts.getReceipt(receiptId));
  return {
    lineId: detail.lines[0].id,
    expected: detail.lines[0].qtyExpected,
    over: overResidualLines(detail.lines, detail.orderLines).map((o) => `${o.name} · ${overResidualText(o)}`),
    preview: computeReceiptStatus(detail.lines),
  };
}

/** Lo stato che una conferma rifiutata non deve toccare. */
async function facts(orderId: string, orderLineId: string, receiptId: string) {
  const one = async <T,>(q: PromiseLike<{ data: unknown; error: { message: string } | null }>) => {
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return data as T;
  };
  const movements = await w.db.from('inventory_movements').select('id', { count: 'exact', head: true }).eq('organization_id', w.orgId);
  if (movements.error) throw new Error(movements.error.message);
  const orderLine = await one<{ quantity_received: number }>(w.db.from('order_line_items').select('quantity_received').eq('id', orderLineId).single());
  const lines = await one<{ qty_posted: number }[]>(w.db.from('purchase_receipt_lines').select('qty_posted').eq('receipt_id', receiptId));
  const receipt = await one<{ status: string }>(w.db.from('purchase_receipts').select('status').eq('id', receiptId).single());
  const order = await one<{ status: string }>(w.db.from('purchase_orders').select('status').eq('id', orderId).single());
  return {
    movements: movements.count ?? 0,
    orderReceived: Number(orderLine.quantity_received),
    posted: lines.reduce((sum, l) => sum + Number(l.qty_posted), 0),
    stock: await stockOf(w, w.ingredients.farina),
    receiptStatus: receipt.status,
    orderStatus: order.status,
  };
}

describe('DDT · riepilogo prima della conferma sul residuo effettivo dell\'ordine', () => {
  it('stesso ricevimento: 12 di 20 confermati, poi 10 kg con 8 attesi → la frase, un rifiuto che non cambia nulla, poi 8 su 8', async () => {
    const { orderId, orderLineId } = await sentOrder(20);
    const receiptId = await openReceipt(orderId);
    const { lineId } = await summary(receiptId);
    // Parziale VERO: 12 kg confermati dal servizio, come dal sito.
    await setReceived(lineId, 12);
    expect(await confirm(receiptId)).toBe('partial');
    const afterPartial = await facts(orderId, orderLineId, receiptId);
    expect(afterPartial).toMatchObject({ orderReceived: 12, posted: 12, receiptStatus: 'partial' });

    // Seconda consegna: 10 kg. Il campo «Ricevuto» è cumulativo (12 a magazzino + 10 in bozza = 22).
    await setReceived(lineId, 22);
    const before = await summary(receiptId);
    expect(before.over).toEqual([OVER_10_ON_8]);
    // L'atteso della riga è ancora quello dell'apertura: il riepilogo non lo usa.
    expect(before.expected).toBe(20);

    // La conferma è rifiutata dal database (P0046) e non cambia nulla rispetto al parziale.
    await expect(confirm(receiptId)).rejects.toMatchObject({ pgCode: 'P0046' });
    expect(await facts(orderId, orderLineId, receiptId)).toEqual(afterPartial);

    // 8 kg su 8: nessuna frase, «tutto come atteso», la riga d'ordine si chiude.
    await setReceived(lineId, 20);
    const ok = await summary(receiptId);
    expect(ok.over).toEqual([]);
    expect(ok.preview).toBe('completed');
    expect(await confirm(receiptId)).toBe('completed');
    expect(await facts(orderId, orderLineId, receiptId)).toMatchObject({
      movements: afterPartial.movements + 1, orderReceived: 20, posted: 20, stock: (afterPartial.stock ?? 0) + 8,
      receiptStatus: 'completed', orderStatus: 'received',
    });
  });

  it('ricevimento nuovo dopo un parziale chiuso (atteso 8 dalla riga d\'ordine): 10 consegnati → stessa frase e stesso rifiuto, poi 8 su 8', async () => {
    const { orderId, orderLineId } = await sentOrder(20);
    const first = await openReceipt(orderId);
    await setReceived((await summary(first)).lineId, 12, 'collo mancante');
    expect(await confirm(first)).toBe('discrepancy');

    const second = await openReceipt(orderId);
    expect(second).not.toBe(first);
    const opened = await summary(second);
    expect(opened.expected).toBe(8);
    const afterPartial = await facts(orderId, orderLineId, second);
    expect(afterPartial).toMatchObject({ orderReceived: 12, posted: 0 });

    await setReceived(opened.lineId, 10);
    expect((await summary(second)).over).toEqual([OVER_10_ON_8]);
    await expect(confirm(second)).rejects.toMatchObject({ pgCode: 'P0046' });
    expect(await facts(orderId, orderLineId, second)).toEqual(afterPartial);

    await setReceived(opened.lineId, 8);
    expect((await summary(second)).over).toEqual([]);
    expect(await confirm(second)).toBe('completed');
    expect(await facts(orderId, orderLineId, second)).toMatchObject({
      movements: afterPartial.movements + 1, orderReceived: 20, posted: 8, stock: (afterPartial.stock ?? 0) + 8, orderStatus: 'received',
    });
  });
});
