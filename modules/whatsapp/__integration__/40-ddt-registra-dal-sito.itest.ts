// «Registra questo DDT» dal pannello della pratica (100), il turno dal tablet: una sola foto in Telegram, «1 + 4»
// per i due lotti, poi tutto nell'app. Restano 2 kg di zucchero sull'ordine, il DDT 5932 ne porta 5 (1 kg LZA +
// 4 kg LZB, scadenze diverse): 1 + 1 sull'ordine, 3 di LZB fuori ordine. Sullo stesso ricevimento resta la farina
// del DDT 5931 in bozza. Poi: il vecchio pulsante in chat ritrova l'esito; il residuo cambiato dopo l'anteprima
// non registra nulla; conferme simultanee dal sito e dalla chat caricano una volta sola; la foto resta
// consultabile; nessuna seconda lettura AI. Motore, registro, servizi, RPC e database veri; trascrittore finto;
// documenti SINTETICI.
import { beforeAll, describe, expect, it } from 'vitest';
import { getDocumentSignedUrl } from '@/lib/storage';
import * as receiving from '@/modules/goods-receipts/document-receiving';
import { loadPractice } from '@/modules/goods-receipts/practice-state';
import * as ordering from '@/modules/ordering/service';
import { loadCatalog } from '../catalog';
import { PRACTICE } from '../handlers/practice';
import { romeDay } from '../language';
import { previewWrite } from '../registry';
import { practicePreview, registerPracticeFromSite } from '../site-practice';
import { columnsDeliveredToday } from '../__tests__/ddt-columns.fixture';
import { TelegramTestChat, tgText, tgVerb, type TelegramSent } from './telegram-chat';
import { addMember, aiCalls, createWorld, linkTelegramChat, png, stockOf, verbId, type MimoScript } from './world';

const DUMP = false;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
const HEAD = 'Codice | Descrizione | Colli | U.M. | Quantità | Lotto | Scadenza';
const note = (number: string, rows: string[]): MimoScript => ({ text: columnsDeliveredToday({ number, rows, header: HEAD, total: null }), issues: [] });
const ARRIVED = 'è arrivato tutto come da ddt';
const SUGAR_LOTS = 'ZUC1 | ZUCCHERO | 1 | KG | 5,0 | LZA + LZB | 31/03/2027 + 30/09/2027';
const key = () => crypto.randomUUID();
const show = (label: string, text: string) => { if (DUMP) console.info(`\n── ${label} ──\n${text}`); return text; };
const labels = (out: TelegramSent[]) => out.flatMap((m) => m.buttons).map((b) => b.text);
const button = (out: TelegramSent[], label: string) => {
  const found = [...out].reverse().flatMap((m) => m.buttons).find((b) => b.text.toLowerCase().startsWith(label.toLowerCase()));
  if (!found) throw new Error(`Nessun pulsante «${label}» in: ${tgText(out)} [${labels(out).join(' | ')}]`);
  return found.callback_data;
};

interface RLine { id: string; qty_received: number; qty_posted: number; document_key: string | null; part_of: string | null; off_order: boolean; order_line_item_id: string | null; lot_number: string | null; expiry_date: string | null; product_id: string | null }

/** Un mondo con ordine (farina 10 + zucchero 10), lo zucchero 8 caricato dal DDT `first` e la farina in bozza dal collega. */
async function scene(tag: string, chatId: number, first: string, seed: number) {
  const w = await createWorld(tag, { link: false });
  await linkTelegramChat(w, chatId);
  const tg = new TelegramTestChat(chatId, w.chat);
  const colleague = await addMember(w, 'baker');
  const orderId = await w.site(async () => {
    const order = await ordering.createOrder({
      supplierId: w.suppliers.molino, orderDate: today(),
      lineItems: [{ ingredientProductId: w.ingredients.farina, quantity: '10', unitSnapshot: 'kg', unitPriceSnapshot: '0.9' }, { ingredientProductId: w.ingredients.zucchero, quantity: '10', unitSnapshot: 'kg', unitPriceSnapshot: '1.2' }],
    });
    await ordering.changeOrderStatus(order.id, { status: 'sent' });
    return order.id;
  });
  const settle = async (out: TelegramSent[]) => {
    for (let i = 0; i < 30 && (labels(out).includes('Salva') || labels(out).includes('Collega')); i++) out = await tg.tap(tgVerb(out, 'confirm'));
    return out;
  };
  const drive = async (out: TelegramSent[], until: RegExp) => {
    for (let i = 0; i < 12 && !until.test(tgText(out)); i++) {
      const next = ['Sì, sono quelli', 'Lascia aperta', 'Salva', 'Collega'].find((x) => labels(out).includes(x));
      if (!next) break;
      out = next === 'Salva' || next === 'Collega' ? await tg.tap(tgVerb(out, 'confirm')) : await tg.tap(button(out, next));
    }
    return out;
  };
  const photo = async (number: string, rows: string[], s: number) => {
    const bytes = png(s);
    const media = w.chat.photoMessage(note(number, rows), null, bytes).media!;
    const opening = await tg.deliver(tg.message({ photo: [{ file_id: media.id, width: 1280, height: 960, file_size: bytes.length }], caption: ARRIVED }));
    return tg.tap(button(opening, 'Apri pratica'));
  };
  const linesOf = async (receiptId: string): Promise<RLine[]> => {
    const { data, error } = await w.db.from('purchase_receipt_lines')
      .select('id, qty_received, qty_posted, document_key, part_of, off_order, order_line_item_id, lot_number, expiry_date, product_id')
      .eq('receipt_id', receiptId).order('sort_order').order('created_at');
    if (error) throw new Error(error.message);
    return (data as RLine[]).map((l) => ({ ...l, qty_received: Number(l.qty_received), qty_posted: Number(l.qty_posted) }));
  };
  const movesOf = async (receiptId: string) => {
    const { data, error } = await w.db.from('inventory_movements').select('quantity_delta, ingredient_products(name)')
      .eq('organization_id', w.orgId).eq('reference_type', 'purchase_receipt').eq('reference_id', receiptId).order('created_at').order('quantity_delta');
    if (error) throw new Error(error.message);
    return (data as unknown as { quantity_delta: number; ingredient_products: { name: string } }[]).map((m) => [m.ingredient_products.name, Number(m.quantity_delta)] as [string, number]);
  };
  const docId = async (number: string) => {
    const { data, error } = await w.db.from('commercial_documents').select('id, storage_path').eq('organization_id', w.orgId).eq('document_number', number).single();
    if (error) throw new Error(error.message);
    return data as { id: string; storage_path: string | null };
  };
  const orderReceived = async (ingredientId: string) =>
    (await w.site(() => ordering.getOrder(orderId))).lineItems.find((li) => li.ingredientProductId === ingredientId)!.quantityReceived;

  // Primo DDT: zucchero 8 caricato dalla chat, farina lasciata aperta e poi messa in bozza (4 kg) dal collega.
  const asked = await photo(first, ['FAR1 | FARINA 00 | 4 | CFZ | 4,0 | LF1 | 31/03/2027', 'ZUC1 | ZUCCHERO | 1 | KG | 8,0 | LZ0 | 30/06/2027'], seed);
  const sum = await settle(await tg.tap(button(asked, 'Lascia aperta')));
  await tg.tap(tgVerb(sum, 'confirm'));
  const { data } = await w.db.from('purchase_receipts').select('id').eq('organization_id', w.orgId).eq('purchase_order_id', orderId).neq('status', 'cancelled');
  const session = data![0].id as string;
  await colleague.chat.say(`riprendi DDT ${first}`);
  let draft = await colleague.chat.say('4 kg');
  for (let i = 0; i < 10 && draft.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.title === 'Salva')); i++) draft = await colleague.chat.tap(verbId(draft, 'confirm'));
  return { w, tg, colleague, orderId, session, settle, drive, photo, linesOf, movesOf, docId, orderReceived };
}
type Scene = Awaited<ReturnType<typeof scene>>;

/** La foto del secondo DDT con i due lotti, «1 + 4», fino al riepilogo «Registra carico» in chat. */
async function lotsToSummary(s: Scene, number: string, seed: number) {
  let out = await s.photo(number, [SUGAR_LOTS], seed);
  out = await s.drive(out, /in 2 lotti/u);
  out = await s.tg.say('1 + 4');
  return s.drive(await s.tg.tap(tgVerb(out, 'confirm')), /Registra carico/u);
}

describe('turno dal tablet: foto in Telegram, poi «Registra questo DDT» nell\'app', () => {
  let s: Scene;
  let summary: TelegramSent[];
  let doc: { id: string; storage_path: string | null };
  let sugar0: number;
  let flour0: number;
  let ai0: number;
  let seen: string;

  beforeAll(async () => {
    s = await scene('site40', 40_000_000 + Math.floor(Math.random() * 900_000), '5931', 5_931_501);
    summary = await lotsToSummary(s, '5932', 5_932_501);
    doc = await s.docId('5932');
    sugar0 = (await stockOf(s.w, s.w.ingredients.zucchero)) ?? 0;
    flour0 = (await stockOf(s.w, s.w.ingredients.farina)) ?? 0;
    ai0 = await aiCalls(s.w);
  });

  it('prima del tocco il pannello mostra i 5 kg ricevuti, 2 sull\'ordine, 3 fuori ordine, i due lotti e le scadenze', async () => {
    expect(tgText(summary)).toMatch(/Registra carico · DDT 5932/u);
    const out = await s.w.site(() => practicePreview(s.session, doc.id));
    if (out.outcome !== 'ready') throw new Error(out.message);
    const text = show('anteprima dal sito', [out.preview.title, ...out.preview.lines].join('\n'));
    expect(text).toMatch(/Registra carico · DDT 5932/u);
    expect(text).toMatch(/• r\.1 Zucchero · 5 kg sul DDT \(ordinati 10 kg\) \(2 kg sull'ordine \+ 3 kg fuori ordine\)/u);
    expect(text).toMatch(/\n {3}sull'ordine 2 kg: 1 kg lotto LZA[^\n]*scad\. 31\/03\/2027[^\n]* \+ 1 kg lotto LZB[^\n]*scad\. 30\/09\/2027/u);
    expect(text).toMatch(/\n {3}3 kg fuori ordine, dalla riga del DDT: 3 kg lotto LZB[^\n]*scad\. 30\/09\/2027/u);
    expect(text).toMatch(/• Farina 00 · 4 kg \(DDT 5931\)/u);
    // Stessa anteprima della chat: stessa impronta del riepilogo aperto in Telegram.
    const { data } = await s.w.db.from('whatsapp_proposals').select('fingerprint').eq('organization_id', s.w.orgId).eq('action_id', PRACTICE).eq('status', 'open');
    expect(data?.map((x) => x.fingerprint)).toContain(out.preview.seen);
    seen = out.preview.seen;
  });

  it('il residuo cambia dopo l\'anteprima: nessuna scrittura, la ripartizione aggiornata prima di consentire la conferma', async () => {
    const moves = (await s.movesOf(s.session)).length;
    const { data: li } = await s.w.db.from('order_line_items').select('id').eq('purchase_order_id', s.orderId).eq('ingredient_product_id', s.w.ingredients.zucchero).single();
    await s.w.db.from('order_line_items').update({ quantity_ordered: 11 }).eq('id', li!.id);
    const changed = await s.w.site(() => registerPracticeFromSite(s.session, doc.id, seen, key()));
    expect(changed.outcome).toBe('changed');
    if (changed.outcome !== 'changed') return;
    const text = show('ripartizione aggiornata', changed.preview.lines.join('\n'));
    expect(changed.message).toMatch(/non ho registrato nulla/u);
    expect(text).toMatch(/\(3 kg sull'ordine \+ 2 kg fuori ordine\)/u);
    expect(text).toMatch(/\n {3}2 kg fuori ordine, dalla riga del DDT: 2 kg lotto LZB/u);
    expect((await s.movesOf(s.session)).length).toBe(moves);
    // L'ordine torna a 10: la ripartizione torna quella del riepilogo in chat (2 + 3), con un'anteprima nuova.
    await s.w.db.from('order_line_items').update({ quantity_ordered: 10 }).eq('id', li!.id);
    const back = await s.w.site(() => registerPracticeFromSite(s.session, doc.id, changed.preview.seen, key()));
    expect(back.outcome).toBe('changed');
    if (back.outcome === 'changed') expect(back.preview.seen).toBe(seen);
    expect((await s.movesOf(s.session)).length).toBe(moves);
  });

  it('il tocco: magazzino +5, ordine +2, LZA 1 e LZB 4 con le scadenze, farina in bozza; la ricevuta dice dove sono i 5 kg', async () => {
    const page = key();
    const out = await s.w.site(() => registerPracticeFromSite(s.session, doc.id, seen, page));
    if (out.outcome !== 'applied') throw new Error(JSON.stringify(out));
    const receipt = show('ricevuta dal sito', out.lines.join('\n'));
    expect(receipt).toMatch(/DDT 5932 di Molino Verdi: merce registrata a magazzino\./u);
    expect(receipt).toMatch(/Caricato \(3 righe\):\n• Zucchero: 1 kg \(ripartizione per lotto indicata da te\) · lotto LZA · scad\. 31\/03\/2027 \(letta sul DDT\) · sull'ordine[^\n]*\n• Zucchero: 1 kg \(ripartizione per lotto indicata da te\) · lotto LZB · scad\. 30\/09\/2027 \(letta sul DDT\) · sull'ordine[^\n]*\n• Zucchero: 3 kg \(ripartizione per lotto indicata da te\) · lotto LZB · scad\. 30\/09\/2027 \(letta sul DDT\) · fuori ordine/u);
    expect(receipt).toContain('Dalla stessa riga del DDT, Zucchero 5 kg: 2 kg sull\'ordine (1 kg lotto LZA + 1 kg lotto LZB) + 3 kg fuori ordine (3 kg lotto LZB).');
    expect(receipt).not.toMatch(/Farina/u);
    expect(await stockOf(s.w, s.w.ingredients.zucchero)).toBe(sugar0 + 5);
    expect(await stockOf(s.w, s.w.ingredients.farina)).toBe(flour0);
    expect(await s.orderReceived(s.w.ingredients.zucchero)).toBe(10);
    expect(await s.orderReceived(s.w.ingredients.farina)).toBe(0);
    const lines = await s.linesOf(s.session);
    const parent = lines.find((l) => l.document_key === '5932·code:zuc1')!;
    expect(lines.filter((l) => l.id === parent.id || l.part_of === parent.id).map((l) => [l.qty_posted, l.lot_number, l.expiry_date, l.off_order])).toEqual([
      [1, 'LZA', '2027-03-31', false], [1, 'LZB', '2027-09-30', false], [3, 'LZB', '2027-09-30', true],
    ]);
    const { data: links } = await s.w.db.from('document_line_items').select('receipt_line_id').eq('document_id', doc.id).order('position');
    expect(links?.[0]?.receipt_line_id).toBe(parent.id);
    expect(await s.movesOf(s.session)).toEqual([['Zucchero', 8], ['Zucchero', 1], ['Zucchero', 1], ['Zucchero', 3]]);
    expect(lines.find((l) => l.product_id === s.w.ingredients.farina && !l.part_of)).toMatchObject({ qty_received: 4, qty_posted: 0 });
    // Secondo tocco dalla stessa pagina: lo stesso esito, nessun secondo carico.
    const again = await s.w.site(() => registerPracticeFromSite(s.session, doc.id, seen, page));
    // (La conferma è passata dalla riga della chat, stessa impronta: la pagina rilegge e trova il DDT registrato.)
    expect(again.outcome === 'applied' ? again.lines.join('\n') : again.outcome === 'closed' ? again.message : again.outcome).toMatch(/già registrat/u);
    expect((await s.movesOf(s.session)).length).toBe(4);
    console.info(`\n── RICEVUTA DAL SITO (5932) ──\n${receipt}\n── MOVIMENTI ──\n${(await s.movesOf(s.session)).map(([p, d]) => `${p} ${d}`).join('\n')}\n── fine ──`);
  });

  it('il vecchio pulsante in chat restituisce l\'esito già registrato; «riprendi» e il pannello dicono «già registrata»', async () => {
    const old = show('vecchio pulsante', tgText(await s.tg.tap(tgVerb(summary, 'confirm'))));
    expect(old).toMatch(/^Già fatto/u);
    expect(old).toMatch(/Dalla stessa riga del DDT, Zucchero 5 kg/u);
    const resumed = show('riprendi', tgText(await s.tg.say('riprendi DDT 5932')));
    expect(resumed).not.toMatch(/Registra carico/u);
    const panel = await s.w.site(() => practicePreview(s.session, doc.id));
    expect(panel.outcome).toBe('not_ready');
    if (panel.outcome === 'not_ready') expect(panel.message).toMatch(/già registrata/u);
    expect(await s.movesOf(s.session)).toEqual([['Zucchero', 8], ['Zucchero', 1], ['Zucchero', 1], ['Zucchero', 3]]);
  });

  it('la foto resta consultabile e il passaggio all\'app non fa una seconda lettura AI', async () => {
    expect(doc.storage_path).toBeTruthy();
    const url = await s.w.site(() => getDocumentSignedUrl(doc.storage_path!));
    const res = await fetch(url);
    expect(res.status).toBe(200);
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0);
    const practice = await s.w.site(() => loadPractice(s.session, doc.id));
    expect(practice.documentId).toBe(doc.id);
    expect(await aiCalls(s.w)).toBe(ai0);
  });
});

describe('conferme simultanee dello stesso DDT: una dal sito, una dalla chat', () => {
  let s: Scene;
  let summary: TelegramSent[];
  let doc: string;

  beforeAll(async () => {
    s = await scene('race40', 40_900_000 + Math.floor(Math.random() * 90_000), '5941', 5_941_501);
    summary = await lotsToSummary(s, '5942', 5_942_501);
    doc = (await s.docId('5942')).id;
  });

  it('partono insieme: una registra, l\'altra trova l\'esito; i movimenti sono 1 + 1 + 3 una volta sola', async () => {
    const sugar0 = (await stockOf(s.w, s.w.ingredients.zucchero)) ?? 0;
    const pre = await s.w.site(() => practicePreview(s.session, doc));
    if (pre.outcome !== 'ready') throw new Error(pre.message);
    const [chat, site] = await Promise.all([
      s.tg.tap(tgVerb(summary, 'confirm')),
      s.w.site(() => registerPracticeFromSite(s.session, doc, pre.preview.seen, key())),
    ]);
    console.info(`gara sito/chat — chat: ${tgText(chat).split('\n')[0]} | sito: ${site.outcome === 'applied' ? site.lines[0] : site.outcome === 'closed' ? site.message.split('\n')[0] : site.outcome}`);
    expect(await s.movesOf(s.session)).toEqual([['Zucchero', 8], ['Zucchero', 1], ['Zucchero', 1], ['Zucchero', 3]]);
    expect(await stockOf(s.w, s.w.ingredients.zucchero)).toBe(sugar0 + 5);
    expect(await s.orderReceived(s.w.ingredients.zucchero)).toBe(10);
    // Chi arriva secondo non carica: o ha registrato lui, o vede l'esito / la conferma in corso.
    const siteText = site.outcome === 'applied' ? site.lines.join('\n') : site.outcome === 'closed' ? site.message : site.outcome;
    expect(`${tgText(chat)}\n${siteText}`).toMatch(/merce registrata a magazzino/u);
    expect(site.outcome).not.toBe('changed');
  });

  it('due comandi di registrazione con chiavi diverse, insieme: il database ne accetta uno', async () => {
    const t = await scene('race40b', 40_990_000 + Math.floor(Math.random() * 9_000), '5951', 5_951_501);
    await lotsToSummary(t, '5952', 5_952_501);
    const d = (await t.docId('5952')).id;
    const command = await t.w.site(async () => {
      const now = new Date();
      const ctx = { today: romeDay(now), now, userId: t.w.ownerId, organizationId: t.w.orgId, catalog: await loadCatalog(), source: null, requestKey: key() };
      const prepared = await previewWrite(PRACTICE, { receiptId: t.session, documentId: d }, 'owner', ctx);
      if (prepared.result.kind !== 'ready') throw new Error(prepared.result.kind);
      return (prepared.result.resolved as { command: unknown }).command;
    });
    const results = await Promise.allSettled([
      t.w.site(() => receiving.receiveDeliveryNote(command, key())),
      t.w.site(() => receiving.receiveDeliveryNote(command, key())),
    ]);
    console.info(`gara sul database: ${results.map((r) => r.status === 'fulfilled' ? 'accettato' : (r.reason as Error).message).join(' | ')}`);
    expect(await t.movesOf(t.session)).toEqual([['Zucchero', 8], ['Zucchero', 1], ['Zucchero', 1], ['Zucchero', 3]]);
    expect(await t.orderReceived(t.w.ingredients.zucchero)).toBe(10);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')?.reason?.message).toMatch(/modificata dopo il riepilogo/u);
  });
});

