// Più lotti sulla stessa riga del DDT, quantità consegnata oltre il residuo dell'ordine (100). Dalla foto in
// Telegram: restano 2 kg di zucchero, il DDT 5912 ne porta 5 (1 kg lotto LZA + 4 kg lotto LZB, scadenze diverse).
// La quantità sull'ordine riempie i lotti nell'ordine del DDT: LZA 1 + LZB 1 sull'ordine, LZB 3 fuori ordine.
// Sullo stesso ricevimento resta la bozza di farina del DDT 5911. Motore, registro, servizi, RPC e database veri;
// trascrittore finto; documenti SINTETICI.
import { beforeAll, describe, expect, it } from 'vitest';
import * as ordering from '@/modules/ordering/service';
import * as goodsReceipts from '@/modules/goods-receipts/service';
import { loadPractice, practiceClosed as practiceClosedOf } from '@/modules/goods-receipts/practice-state';
import { columnsDeliveredToday } from '../__tests__/ddt-columns.fixture';
import { TelegramTestChat, tgText, tgVerb, type TelegramSent } from './telegram-chat';
import { addMember, body, createWorld, linkTelegramChat, png, stockOf, verbId, type Member, type MimoScript, type World } from './world';

const DUMP = false; // true: stampa i dialoghi
const CHAT = 39_000_000 + Math.floor(Math.random() * 900_000);
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
const HEAD = 'Codice | Descrizione | Colli | U.M. | Quantità | Lotto | Scadenza';
const note = (number: string, rows: string[]): MimoScript => ({ text: columnsDeliveredToday({ number, rows, header: HEAD, total: null }), issues: [] });
const ARRIVED = 'è arrivato tutto come da ddt';

let w: World;
let tg: TelegramTestChat;
let colleague: Member;
const show = (label: string, out: TelegramSent[]) => {
  if (DUMP) console.info(`\n── ${label} ──\n${tgText(out)}\n[${out.flatMap((m) => m.buttons).map((b) => b.text).join(' | ')}]`);
  return tgText(out);
};
const labels = (out: TelegramSent[]) => out.flatMap((m) => m.buttons).map((b) => b.text);
const button = (out: TelegramSent[], label: string) => {
  const found = [...out].reverse().flatMap((m) => m.buttons).find((b) => b.text.toLowerCase().startsWith(label.toLowerCase()));
  if (!found) throw new Error(`Nessun pulsante «${label}» in: ${tgText(out)} [${labels(out).join(' | ')}]`);
  return found.callback_data;
};
/** Tocca «Salva» (e «Collega») finché arriva una domanda o il riepilogo «Registra carico». */
const settle = async (out: TelegramSent[]) => {
  for (let i = 0; i < 30 && (labels(out).includes('Salva') || labels(out).includes('Collega')); i++) out = await tg.tap(tgVerb(out, 'confirm'));
  return out;
};
/** Va avanti con i tocchi di chi riceve («Sì, sono quelli», «Lascia aperta», «Salva») finché compare `until`. */
const drive = async (out: TelegramSent[], until: RegExp) => {
  for (let i = 0; i < 12 && !until.test(tgText(out)); i++) {
    const next = ['Sì, sono quelli', 'Lascia aperta', 'Salva', 'Collega'].find((x) => labels(out).includes(x));
    if (!next) break;
    out = next === 'Salva' || next === 'Collega' ? await tg.tap(tgVerb(out, 'confirm')) : await tg.tap(button(out, next));
    show(`«${next}»`, out);
  }
  return out;
};
const photo = async (number: string, rows: string[], seed: number) => {
  const bytes = png(seed);
  const media = w.chat.photoMessage(note(number, rows), null, bytes).media!;
  const preview = await tg.deliver(tg.message({ photo: [{ file_id: media.id, width: 1280, height: 960, file_size: bytes.length }], caption: ARRIVED }));
  expect(tgText(preview)).toContain('Apri la pratica');
  return tg.tap(button(preview, 'Apri pratica'));
};

interface RLine { id: string; qty_received: number; qty_posted: number; document_key: string | null; part_of: string | null; off_order: boolean; order_line_item_id: string | null; lot_number: string | null; expiry_date: string | null; product_id: string | null }
const linesOf = async (receiptId: string): Promise<RLine[]> => {
  const { data, error } = await w.db.from('purchase_receipt_lines')
    .select('id, qty_received, qty_posted, document_key, part_of, off_order, order_line_item_id, lot_number, expiry_date, product_id')
    // Le parti di una stessa riga nascono nella stessa transazione (stesso `created_at`): senza un terzo criterio
    // l'ordine letto è indeterminato e il confronto falliva a intermittenza (1 su 4 l'11 dicembre 2026).
    .eq('receipt_id', receiptId).order('sort_order').order('created_at').order('document_key');
  if (error) throw new Error(error.message);
  return (data as RLine[]).map((l) => ({ ...l, qty_received: Number(l.qty_received), qty_posted: Number(l.qty_posted) }));
};
const movesOf = async (receiptId: string) => {
  const { data, error } = await w.db.from('inventory_movements').select('quantity_delta, notes, ingredient_products(name)')
    .eq('organization_id', w.orgId).eq('reference_type', 'purchase_receipt').eq('reference_id', receiptId).order('created_at').order('quantity_delta');
  if (error) throw new Error(error.message);
  return (data as unknown as { quantity_delta: number; notes: string | null; ingredient_products: { name: string } }[])
    .map((m) => ({ product: m.ingredient_products.name, delta: Number(m.quantity_delta), notes: m.notes }));
};
const batchesOf = async (lineIds: string[]) => {
  const { data, error } = await w.db.from('ingredient_batches').select('receipt_line_id, lot_number, expiry_date, quantity_received').in('receipt_line_id', lineIds);
  if (error) throw new Error(error.message);
  return (data as { receipt_line_id: string; lot_number: string; expiry_date: string; quantity_received: number }[])
    .map((b) => ({ ...b, quantity_received: Number(b.quantity_received) }))
    .sort((a, b) => a.lot_number.localeCompare(b.lot_number) || a.quantity_received - b.quantity_received);
};
const docId = async (number: string) => {
  const { data, error } = await w.db.from('commercial_documents').select('id').eq('organization_id', w.orgId).eq('document_number', number).single();
  if (error) throw new Error(error.message);
  return data.id as string;
};
const orderReceived = async (orderId: string, ingredientId: string) =>
  (await w.site(() => ordering.getOrder(orderId))).lineItems.find((li) => li.ingredientProductId === ingredientId)!.quantityReceived;

describe('più lotti sulla stessa riga del DDT, oltre il residuo dell\'ordine', () => {
  let orderId: string;
  let session: string;
  let sugar0: number;
  let flour0: number;
  let summary: TelegramSent[];
  const receipts: string[] = [];

  beforeAll(async () => {
    w = await createWorld('lot39', { link: false });
    await linkTelegramChat(w, CHAT);
    tg = new TelegramTestChat(CHAT, w.chat);
    colleague = await addMember(w, 'baker');
    orderId = await w.site(async () => {
      const order = await ordering.createOrder({
        supplierId: w.suppliers.molino, orderDate: today(),
        lineItems: [{ ingredientProductId: w.ingredients.farina, quantity: '10', unitSnapshot: 'kg', unitPriceSnapshot: '0.9' }, { ingredientProductId: w.ingredients.zucchero, quantity: '10', unitSnapshot: 'kg', unitPriceSnapshot: '1.2' }],
      });
      await ordering.changeOrderStatus(order.id, { status: 'sent' });
      return order.id;
    });
    sugar0 = (await stockOf(w, w.ingredients.zucchero)) ?? 0;
    flour0 = (await stockOf(w, w.ingredients.farina)) ?? 0;
  });

  it('5911: zucchero 8 su 10 caricato; la farina resta in bozza (4 kg) dal collega', async () => {
    const asked = await photo('5911', ['FAR1 | FARINA 00 | 4 | CFZ | 4,0 | LF1 | 31/03/2027', 'ZUC1 | ZUCCHERO | 1 | KG | 8,0 | LZ0 | 30/06/2027'], 5_911_501);
    expect(show('5911', asked)).toMatch(/r\.1 Farina 00: sul DDT 4 CFZ/);
    const sum = await settle(await tg.tap(button(asked, 'Lascia aperta')));
    expect(show('5911 riepilogo', sum)).toMatch(/Pronte da caricare \(1\):\n• r\.2 Zucchero · 8 kg/);
    show('5911 carico', await tg.tap(tgVerb(sum, 'confirm')));
    const { data } = await w.db.from('purchase_receipts').select('id').eq('organization_id', w.orgId).eq('purchase_order_id', orderId).neq('status', 'cancelled');
    expect(data).toHaveLength(1);
    session = data![0].id;
    const again = await colleague.chat.say('riprendi DDT 5911');
    expect(body(again)).toMatch(/Farina 00: sul DDT 4 CFZ/);
    let draft = await colleague.chat.say('4 kg');
    for (let i = 0; i < 10 && draft.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.title === 'Salva')); i++) draft = await colleague.chat.tap(verbId(draft, 'confirm'));
    expect(body(draft)).toMatch(/Registra carico · DDT 5911[\s\S]*Farina 00[^\n]*4 kg/);
    expect((await linesOf(session)).find((l) => l.product_id === w.ingredients.farina && !l.part_of)).toMatchObject({ qty_received: 4, qty_posted: 0 });
    expect(await orderReceived(orderId, w.ingredients.zucchero)).toBe(8);
  });

  it('5912 dalla foto: i lotti si dicono una volta, l\'anteprima mostra i 5 kg letti, 2 sull\'ordine e 3 fuori ordine con lotto e scadenza', async () => {
    const moves = (await movesOf(session)).length;
    let out = await photo('5912', ['ZUC1 | ZUCCHERO | 1 | KG | 5,0 | LZA + LZB | 31/03/2027 + 30/09/2027', 'MAN1 | MANDORLE PELATE | 1 | CFZ | 1,0 | LM1 | 30/09/2027'], 5_912_501);
    out = await drive(out, /in 2 lotti/u);
    expect(show('5912 lotti', out)).toMatch(/Zucchero: 5 kg sul DDT in 2 lotti — LZA \(scad\. 31\/03\/2027\) e LZB \(scad\. 30\/09\/2027\)/u);
    out = await tg.say('1 + 4');
    expect(show('lotti 1 + 4', out)).toContain('1 kg lotto LZA (scad. 31/03/2027) + 4 kg lotto LZB (scad. 30/09/2027) = 5 kg');
    out = await drive(await tg.tap(tgVerb(out, 'confirm')), /Registra carico/u);
    summary = out;
    const shown = show('5912 riepilogo', summary);
    expect(shown).toMatch(/Registra carico · DDT 5912/);
    expect(shown).toMatch(/• r\.1 Zucchero · 5 kg sul DDT \(ordinati 10 kg\) \(2 kg sull'ordine \+ 3 kg fuori ordine\)/u);
    expect(shown).toMatch(/\n {3}sull'ordine 2 kg: 1 kg lotto LZA[^\n]*scad\. 31\/03\/2027[^\n]* \+ 1 kg lotto LZB[^\n]*scad\. 30\/09\/2027/u);
    expect(shown).toMatch(/\n {3}3 kg fuori ordine, dalla riga del DDT: 3 kg lotto LZB[^\n]*scad\. 30\/09\/2027/u);
    expect(shown).not.toMatch(/non si legge|si divide dall'app/u);
    expect(shown).toMatch(/• Farina 00 · 4 kg \(DDT 5911\)/u);
    expect(shown).toMatch(/carico a magazzino 3 righe\./u);
    expect((await movesOf(session)).length).toBe(moves);
  });

  it('dall\'app, prima della chat: la conferma di tutto il ricevimento rifiuta (oltre il residuo) e non carica nulla', async () => {
    const moves = (await movesOf(session)).length;
    const lines = await linesOf(session);
    console.info(`bozza prima della conferma dall'app: ${JSON.stringify(lines.filter((l) => l.document_key?.startsWith('5912')).map((l) => [l.document_key, l.qty_received, l.qty_posted, l.lot_number]))}`);
    const err = await w.site(() => goodsReceipts.completeReceipt(session)).then(() => null, (e: unknown) => e as Error);
    console.info(`conferma dall'app: ${err ? err.message : 'riuscita'}`);
    expect(err?.message).toMatch(/oltre il residuo dell'ordine/u);
    expect((await movesOf(session)).length).toBe(moves);
  });

  let parent: RLine;
  it('«Registra carico»: magazzino +5, ordine +2, LZA 1 e LZB 4 con le scadenze, farina in bozza; la ricevuta dice dove sono finiti i 5 kg', async () => {
    const done = await tg.tap(tgVerb(summary, 'confirm'));
    const receipt = show('5912 carico', done);
    receipts.push(receipt);
    expect(receipt).toMatch(/DDT 5912 di Molino Verdi: merce registrata a magazzino\./u);
    expect(receipt).toMatch(/Caricato \(3 righe\):\n• Zucchero: 1 kg \(ripartizione per lotto indicata da te\) · lotto LZA · scad\. 31\/03\/2027 \(letta sul DDT\) · sull'ordine[^\n]*\n• Zucchero: 1 kg \(ripartizione per lotto indicata da te\) · lotto LZB · scad\. 30\/09\/2027 \(letta sul DDT\) · sull'ordine[^\n]*\n• Zucchero: 3 kg \(ripartizione per lotto indicata da te\) · lotto LZB · scad\. 30\/09\/2027 \(letta sul DDT\) · fuori ordine/u);
    expect(receipt).toContain('Dalla stessa riga del DDT, Zucchero 5 kg: 2 kg sull\'ordine (1 kg lotto LZA + 1 kg lotto LZB) + 3 kg fuori ordine (3 kg lotto LZB).');
    expect(receipt).not.toMatch(/Farina/u);
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(sugar0 + 13);
    expect(await stockOf(w, w.ingredients.farina)).toBe(flour0);
    expect(await orderReceived(orderId, w.ingredients.zucchero)).toBe(10);
    expect(await orderReceived(orderId, w.ingredients.farina)).toBe(0);
    const lines = await linesOf(session);
    parent = lines.find((l) => l.document_key === '5912·code:zuc1')!;
    const parts = lines.filter((l) => l.id === parent.id || l.part_of === parent.id);
    expect(parts.map((l) => [l.document_key, l.qty_posted, l.lot_number, l.expiry_date, l.off_order, l.order_line_item_id !== null])).toEqual([
      ['5912·code:zuc1', 1, 'LZA', '2027-03-31', false, true],
      ['5912·code:zuc1#lotto-2', 1, 'LZB', '2027-09-30', false, true],
      ['5912·code:zuc1#lotto-2#fuori-ordine', 3, 'LZB', '2027-09-30', true, false],
    ]);
    // Le due parti di LZB risalgono alla stessa riga del DDT, che il documento punta.
    const { data: links } = await w.db.from('document_line_items').select('position, receipt_line_id').eq('document_id', await docId('5912')).order('position');
    expect(links?.[0]?.receipt_line_id).toBe(parent.id);
    const b = await batchesOf(parts.map((l) => l.id));
    expect(b.map((x) => [x.lot_number, x.expiry_date, x.quantity_received])).toEqual([['LZA', '2027-03-31', 1], ['LZB', '2027-09-30', 1], ['LZB', '2027-09-30', 3]]);
    expect((await movesOf(session)).map((m) => [m.product, m.delta])).toEqual([['Zucchero', 8], ['Zucchero', 1], ['Zucchero', 1], ['Zucchero', 3]]);
    expect((await linesOf(session)).find((l) => l.product_id === w.ingredients.farina && !l.part_of)).toMatchObject({ qty_received: 4, qty_posted: 0 });
    // Dall'app, la pratica mostra entrambi i lotti e la parte fuori ordine, senza foto né lotti da ricopiare.
    const doc5912 = await docId('5912');
    const practice = await w.site(() => loadPractice(session, doc5912));
    const sugar = practice.lines.find((l) => l.id === parent.id)!;
    expect([sugar.lot, sugar.qtyPosted, ...sugar.parts.map((x) => `${x.lot}:${x.quantity}:${x.offOrder ? 'fuori' : 'ordine'}`)]).toEqual(['LZA', 1, 'LZB:1:ordine', 'LZB:3:fuori']);
  });

  it('riaperta la pratica e ripetuta la conferma: i conteggi restano identici; la riga rimasta aperta si carica da sola', async () => {
    const before = { moves: await movesOf(session), sugar: await stockOf(w, w.ingredients.zucchero), order: await orderReceived(orderId, w.ingredients.zucchero) };
    const twice = await tg.tap(tgVerb(summary, 'confirm'));
    expect(show('doppio tocco', twice)).toMatch(/^Già fatto, non lo ripeto\./u);
    let out = await settle(await tg.say('riprendi DDT 5912'));
    show('riprendi 5912', out);
    // Le mandorle (1 CFZ) sono rimaste aperte: la domanda torna, la risposta le carica; lo zucchero non si ricalcola.
    if (/Mandorle[^\n]*CFZ/u.test(tgText(out))) out = await settle(await tg.say('2 kg'));
    out = await drive(out, /Registra carico/u);
    const again = show('5912 di nuovo', out);
    expect(again).toMatch(/Registra carico · DDT 5912/u);
    expect(again).not.toMatch(/Zucchero ·/u);
    const done = show('5912 mandorle', await tg.tap(tgVerb(out, 'confirm')));
    receipts.push(done);
    expect(done).toMatch(/Caricato \(1 riga\):\n• Mandorle[^\n]*2 kg/u);
    expect(done).not.toMatch(/Zucchero/u);
    // Pratica chiusa, riaperta ancora: nessun carico proposto, nessun movimento.
    const closed = show('riprendi 5912 (chiusa)', await tg.say('riprendi DDT 5912'));
    expect(closed).not.toMatch(/Registra carico/u);
    const after = await movesOf(session);
    expect(after).toHaveLength(before.moves.length + 1);
    expect(after.filter((m) => m.product === 'Zucchero')).toEqual(before.moves.filter((m) => m.product === 'Zucchero'));
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(before.sugar);
    expect(await orderReceived(orderId, w.ingredients.zucchero)).toBe(before.order);
    const lines = await linesOf(session);
    expect(lines.filter((l) => l.id === parent.id || l.part_of === parent.id).map((l) => l.qty_posted)).toEqual([1, 1, 3]);
    expect(lines.find((l) => l.product_id === w.ingredients.farina && !l.part_of)).toMatchObject({ qty_received: 4, qty_posted: 0 });
    console.info(`\n── RICEVUTE OSSERVATE (5912) ──\n${receipts.join('\n\n')}\n── MOVIMENTI ──\n${after.map((m) => `${m.product} ${m.delta} · ${m.notes ?? ''}`).join('\n')}\n── fine ──`);
  });
});

describe('residuo già a zero e due lotti: tutto fuori ordine, la riga non si ripropone', () => {
  let orderId: string;
  let session: string;
  let sugar0: number;
  let summary: TelegramSent[];
  beforeAll(async () => {
    w = await createWorld('lot39z', { link: false });
    const chat = 39_000_000 + Math.floor(Math.random() * 900_000);
    await linkTelegramChat(w, chat);
    tg = new TelegramTestChat(chat, w.chat);
    orderId = await w.site(async () => {
      const order = await ordering.createOrder({
        supplierId: w.suppliers.molino, orderDate: today(),
        lineItems: [{ ingredientProductId: w.ingredients.farina, quantity: '10', unitSnapshot: 'kg', unitPriceSnapshot: '0.9' }, { ingredientProductId: w.ingredients.zucchero, quantity: '2', unitSnapshot: 'kg', unitPriceSnapshot: '1.2' }],
      });
      await ordering.changeOrderStatus(order.id, { status: 'sent' });
      return order.id;
    });
    sugar0 = (await stockOf(w, w.ingredients.zucchero)) ?? 0;
  });

  it('5921: lo zucchero chiude il residuo (2 kg), la farina resta aperta', async () => {
    const asked = await photo('5921', ['FAR1 | FARINA 00 | 4 | CFZ | 4,0 | LF1 | 31/03/2027', 'ZUC1 | ZUCCHERO | 1 | KG | 2,0 | LZ0 | 30/06/2027'], 5_921_501);
    const sum = await drive(asked, /Registra carico/u);
    show('5921 carico', await tg.tap(tgVerb(sum, 'confirm')));
    expect(await orderReceived(orderId, w.ingredients.zucchero)).toBe(2);
    const { data } = await w.db.from('purchase_receipts').select('id').eq('organization_id', w.orgId).eq('purchase_order_id', orderId).neq('status', 'cancelled');
    session = data![0].id;
  });

  it('5922 con LZA 1 + LZB 4: anteprima tutta fuori ordine con i lotti, carico 1 + 4, ordine fermo', async () => {
    let out = await drive(await photo('5922', ['ZUC1 | ZUCCHERO | 1 | KG | 5,0 | LZA + LZB | 31/03/2027 + 30/09/2027'], 5_922_501), /in 2 lotti/u);
    out = await drive(await tg.tap(tgVerb(await tg.say('1 + 4'), 'confirm')), /Registra carico/u);
    summary = out;
    const shown = show('5922 riepilogo', out);
    expect(shown).toMatch(/• r\.1 Zucchero · 5 kg sul DDT \(ordinati 2 kg\) \(5 kg fuori ordine: il residuo dell'ordine è già ricevuto\)/u);
    expect(shown).toMatch(/\n {3}5 kg fuori ordine, dalla riga del DDT: 1 kg lotto LZA[^\n]*\+ 4 kg lotto LZB/u);
    expect(shown).not.toMatch(/sull'ordine \d/u);
    expect(shown).toMatch(/carico a magazzino 2 righe\./u);
    const done = show('5922 carico', await tg.tap(tgVerb(out, 'confirm')));
    expect(done).toMatch(/Caricato \(2 righe\):\n• Zucchero: 1 kg \(ripartizione per lotto indicata da te\) · lotto LZA[^\n]*fuori ordine[^\n]*\n• Zucchero: 4 kg \(ripartizione per lotto indicata da te\) · lotto LZB[^\n]*fuori ordine/u);
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(sugar0 + 7);
    expect(await orderReceived(orderId, w.ingredients.zucchero)).toBe(2);
    const lines = (await linesOf(session)).filter((l) => l.document_key?.startsWith('5922'));
    expect(lines.map((l) => [l.document_key, l.qty_received, l.qty_posted, l.lot_number, l.off_order])).toEqual([
      ['5922·code:zuc1', 0, 0, 'LZA', false],
      ['5922·code:zuc1#fuori-ordine', 1, 1, 'LZA', true],
      ['5922·code:zuc1#lotto-2#fuori-ordine', 4, 4, 'LZB', true],
    ]);
  });

  it('ripresa e doppio tocco: la riga (a 0, parti caricate) non si ripropone, nessun movimento', async () => {
    const moves = await movesOf(session);
    expect(show('5922 doppio tocco', await tg.tap(tgVerb(summary, 'confirm')))).toMatch(/^Già fatto, non lo ripeto\./u);
    const again = show('riprendi 5922', await tg.say('riprendi DDT 5922'));
    expect(again).not.toMatch(/Registra carico|Zucchero ·/u);
    expect(await movesOf(session)).toEqual(moves);
    const doc5922 = await docId('5922');
    const practice = await w.site(() => loadPractice(session, doc5922));
    expect(practiceClosedOf(practice)).toBe(true);
  });
});
