// Due canali e una sola conferma. Dati sintetici, database e servizi locali.
import { describe, expect, it } from 'vitest';
import { lineShortage, orderLineResidual, orderResiduals, partitionForReview } from '@/modules/goods-receipts/review';
import { receiptLineFacts } from '@/lib/fact-state';
import * as receipts from '@/modules/goods-receipts/service';
import * as ordering from '@/modules/ordering/service';
import { listMovementsWithSources } from '@/modules/inventory/service';
import { practiceDeliveredToday } from '../__tests__/ddt-practice.fixture';
import { romeDay } from '../language';
import { listMyProposals } from '../site';
import { practicePreview, registerPracticeFromSite } from '../site-practice';
import { TelegramTestChat, tgText, tgVerb } from './telegram-chat';
import { createWorld, linkTelegramChat, stockOf } from './world';

async function scene(tag: string, partial = true) {
  const w = await createWorld(tag, { link: false });
  const chatId = 52_000_000 + Math.floor(Math.random() * 900_000);
  await linkTelegramChat(w, chatId);
  const tg = new TelegramTestChat(chatId, w.chat);
  const stock = () => stockOf(w, w.ingredients.farina);
  const start = (await stock()) ?? 0;
  const { orderId, receiptId, lineId } = await w.site(async () => {
    const order = await ordering.createOrder({
      supplierId: w.suppliers.molino, orderDate: romeDay(new Date()),
      lineItems: [{ ingredientProductId: w.ingredients.farina, quantity: '10', unitSnapshot: 'kg', unitPriceSnapshot: '1' }],
    });
    await ordering.changeOrderStatus(order.id, { status: 'sent' });
    const receiptId = await receipts.createReceipt({ mode: 'bakery', supplierId: '', purchaseOrderId: order.id });
    const lineId = (await receipts.getReceipt(receiptId)).lines[0].id;
    if (partial) {
      await receipts.updateLine({ lineId, qtyReceived: 6, lotNumber: 'LOT-A', expiryDate: '2027-10-12' });
      expect(await receipts.completeReceipt(receiptId)).toBe('partial');
    }
    return { orderId: order.id, receiptId, lineId };
  });
  const detail = () => w.site(() => receipts.getReceipt(receiptId));
  const orderReceived = async () => (await w.site(() => ordering.getOrder(orderId))).lineItems[0].quantityReceived;
  const photo = async (quantity: number) => {
    const text = practiceDeliveredToday({ number: '7752', date: romeDay(new Date()).split('-').reverse().join('/'), supplier: 'MOLINO VERDI S.R.L.', footer: false,
      rows: [`FAR00 | FARINA 00 | 1 | KG | ${quantity}.0 | LF9 | 31/10/2027 | 1.00000 | | ${quantity}.00`] });
    const media = w.chat.photoMessage({ text, issues: [] }, null).media!;
    const opening = await tg.deliver(tg.message({ photo: [{ file_id: media.id, width: 1280, height: 960, file_size: 700 }], caption: 'è arrivato tutto come da ddt' }));
    expect(tgText(opening)).toContain('Apri la pratica · DDT 7752');
    const before = await w.db.from('commercial_documents').select('id').eq('organization_id', w.orgId).eq('document_number', '7752').throwOnError();
    expect(before.data).toHaveLength(0);
    const out = await tg.tap(tgVerb(opening, 'confirm'));
    expect(tgText(out)).toContain('Registra carico · DDT 7752');
    const { data } = await w.db.from('commercial_documents').select('id').eq('organization_id', w.orgId).eq('document_number', '7752').single().throwOnError();
    const documentId = data!.id as string;
    const preview = async () => {
      const p = await w.site(() => practicePreview(receiptId, documentId));
      if (p.outcome !== 'ready') throw new Error(p.message);
      return p.preview;
    };
    const register = (seen: string) => w.site(() => registerPracticeFromSite(receiptId, documentId, seen, crypto.randomUUID()));
    return { out, preview, register, documentId };
  };
  return { w, tg, start, stock, photo, receiptId, lineId, detail, orderReceived };
}

describe('Ricevimento in app e in Telegram', () => {
  it('DDT da 7 corretto a 5 in Telegram. La vecchia pagina si ferma, pratica e coda mostrano 5 e la chat ritrova la ricevuta', async () => {
    const s = await scene('ddt52x', false);
    const ddt = await s.photo(7);
    const before = await ddt.preview();
    const corrected = await s.tg.say('Riga 1: 5 kg');
    expect(tgText(corrected)).toContain('Farina 00 · 5 kg');
    const resumed = await s.tg.say('riprendi DDT 7752');
    expect(tgText(resumed)).toContain('Farina 00 · 5 kg');
    const queue = await s.w.site(listMyProposals);
    expect(queue).toHaveLength(1);
    expect(queue[0].lines.join('\n')).toContain('Farina 00 · 5 kg');
    const stale = await ddt.register(before.seen);
    expect(stale.outcome).toBe('changed');
    expect(await s.stock()).toBe(s.start);
    const fresh = await ddt.preview();
    expect(fresh.lines).toEqual(queue[0].lines);
    expect(await s.w.site(() => practicePreview(s.receiptId, null))).toMatchObject({ outcome: 'ready', preview: { seen: fresh.seen } });
    expect(fresh.corrections).toEqual([{ position: 1, quantity: 5, unit: 'kg' }]);
    expect((await ddt.register(fresh.seen)).outcome).toBe('applied');
    expect(tgText(await s.tg.tap(tgVerb(resumed, 'confirm')))).toContain('Già fatto');
    expect(await s.w.site(listMyProposals)).toEqual([]);
    expect(await s.orderReceived()).toBe(5);
    expect(await s.stock()).toBe(s.start + 5);
  });

  it.each([4, 7])('dopo 6 su 10, un DDT da %i kg conserva il primo lotto e completa solo il residuo', async (quantity) => {
    const s = await scene('ddt52p' + quantity);
    const ddt = await s.photo(quantity);
    const fresh = await ddt.preview();
    if (quantity > 4) {
      expect(tgText(ddt.out)).toContain("4 kg sull'ordine + 3 kg fuori ordine");
      expect(fresh.lines.join('\n')).toContain("4 kg sull'ordine + 3 kg fuori ordine");
    }
    expect(await s.stock()).toBe(s.start + 6);
    expect((await ddt.register(fresh.seen)).outcome).toBe('applied');
    expect(tgText(await s.tg.tap(tgVerb(ddt.out, 'confirm')))).toContain('Già fatto');
    expect(await s.stock()).toBe(s.start + 6 + quantity);
    expect(await s.orderReceived()).toBe(10);
    const { lines, orderLines } = await s.detail();
    const first = lines.find((l) => l.id === s.lineId)!;
    expect(first).toMatchObject({ qtyPosted: 6, lotNumber: 'LOT-A', documentKey: null });
    const residuals = orderResiduals(lines, orderLines);
    expect(receiptLineFacts(first, lineShortage(first, residuals.get(first.orderLineItemId!))).received).toBeNull();
    expect(partitionForReview(lines, new Map(), residuals).exceptions.flatMap(e => e.issues)).not.toContain('short');
    expect(lines.find((l) => l.id !== s.lineId && !l.offOrder)).toMatchObject({ qtyPosted: 4, lotNumber: 'LF9' });
    expect(lines.filter((l) => l.offOrder).map((l) => l.qtyPosted)).toEqual(quantity > 4 ? [3] : []);
    const ledger = await s.w.site(() => listMovementsWithSources({ ingredient: s.w.ingredients.farina }));
    expect(ledger.partial).toBe(false);
    const loads = ledger.rows.filter(m => m.referenceId === s.receiptId);
    expect(loads).toHaveLength(quantity > 4 ? 3 : 2);
    expect(loads.find(m => m.quantityDelta === 6)).toMatchObject({ receiptLineId: s.lineId, source: { document: null } });
    expect(loads.find(m => m.quantityDelta === 6)!.source.label).not.toContain('7752');
    for (const m of loads.filter(m => m.quantityDelta !== 6)) {
      expect(m.source.label).toContain('DDT 7752');
      expect(m.source.document?.href).toBe('/documents/' + ddt.documentId);
      expect(m.receiptLineId).toBe(lines.find(l => l.qtyPosted === m.quantityDelta)!.id);
    }
  });

  it('il messaggio vocale successivo non duplica lotto e scadenza del primo arrivo', async () => {
    const s = await scene('ddt52v');
    const out = await s.tg.voice({ text: 'Sono arrivati altri 4 kg di farina 00' });
    expect(tgText(out)).toContain('Arrivati adesso: 4 kg');
    expect(tgText(out)).toContain('non hai indicato lotto e scadenza');
    await s.tg.tap(tgVerb(out, 'confirm'));
    const { lines } = await s.detail();
    expect(lines.find((l) => l.id !== s.lineId)).toMatchObject({ qtyPosted: 4, lotNumber: null, expiryDate: null });
    const { data } = await s.w.db.from('ingredient_batches').select('lot_number,quantity_received').eq('organization_id', s.w.orgId)
      .eq('ingredient_product_id', s.w.ingredients.farina).eq('lot_number', 'LOT-A').throwOnError();
    expect(data?.map((b) => Number(b.quantity_received))).toEqual([6]);
    expect(await s.orderReceived()).toBe(10);
    expect(await s.stock()).toBe(s.start + 10);
  });

  it('la pagina interpreta 7 come una consegna da 7, avvisa dei 3 in più e respinge un salvataggio superato', async () => {
    const s = await scene('ddt52a');
    const save = (qtyArrived: number, seenPosted = 6) => s.w.site(() => receipts.updateLine({ lineId: s.lineId, qtyArrived, seenPosted }));
    await save(7);
    await save(7);
    const { lines, orderLines } = await s.detail();
    expect(lines[0]).toMatchObject({ qtyPosted: 6, qtyReceived: 13, lotNumber: null, expiryDate: null });
    expect(orderLineResidual(orderLines[lines[0].orderLineItemId!], lines)).toMatchObject({ inDraft: 7, overResidual: 3 });
    expect(await s.stock()).toBe(s.start + 6);
    await save(2);
    await s.w.site(() => receipts.completeReceipt(s.receiptId));
    await expect(save(2)).rejects.toThrow('La quantità a magazzino è cambiata');
    expect(await s.stock()).toBe(s.start + 8);
    expect(await s.orderReceived()).toBe(8);
  });
});
