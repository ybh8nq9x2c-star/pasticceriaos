// Due DDT, un ordine (opzione b, addendum ADR 015): un solo ricevimento per l'ordine (061), una pratica per
// ciascun DDT, e «Registra carico · DDT N» carica SOLO le righe di quel documento (collegamenti persistenti
// `document_line_items.receipt_line_id`, con lotti e parte fuori ordine). Le bozze dell'altro DDT restano bozze.
// Motore, registro, servizi, RPC e database veri; trascrittore finto; documenti SINTETICI.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as goodsReceipts from '@/modules/goods-receipts/service';
import { listMovementsWithSources } from '@/modules/inventory/service';
import * as ordering from '@/modules/ordering/service';
import type { OutMessage } from '../meta';
import { columnsDeliveredToday } from '../__tests__/ddt-columns.fixture';
import { addMember, body, buttonsOf, createWorld, png, stockOf, titleId, verbId, type Member, type MimoScript, type World } from './world';

afterEach(() => { vi.restoreAllMocks(); });

const DUMP = false; // true: stampa i dialoghi
const show = (label: string, out: OutMessage[]) => { if (DUMP) console.info(`\n── ${label} ──\n${body(out)}\n[${titles(out).join(' | ')}]`); return out; };
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
const HEAD = 'Codice | Descrizione | Colli | U.M. | Quantità | Scadenza';
const note = (number: string, rows: string[]): MimoScript => ({ text: columnsDeliveredToday({ number, rows, header: HEAD, total: null }), issues: [] });
const ARRIVED = 'è arrivato tutto come da ddt';
const hasButtons = (m: OutMessage[]) => m.some((x) => x.type === 'buttons');
const titles = (m: OutMessage[]) => (hasButtons(m) ? buttonsOf(m).buttons.map((b) => b.title) : []);
type ChatLike = World['chat'];
/** La didascalia propone l'apertura. La seconda foto di un DDT chiuso può già mostrare la ricevuta. */
async function photo(chat: ChatLike, script: MimoScript, bytes: ReturnType<typeof png>) {
  const out = await chat.photo(script, ARRIVED, bytes);
  if (!titles(out).includes('Apri pratica')) return out;
  expect(body(out)).toContain('Apri la pratica');
  return chat.tap(titleId(out, 'Apri pratica'));
}
/** Tocca «Salva» (e «Collega») finché arriva una domanda o il riepilogo «Registra carico». */
const settle = async (chat: ChatLike, out: OutMessage[]): Promise<OutMessage[]> => {
  for (let i = 0; i < 30 && (titles(out).includes('Salva') || titles(out).includes('Collega')); i++) out = await chat.tap(verbId(out, 'confirm'));
  return out;
};

interface Move { product: string; delta: number; notes: string | null }
const movesOf = async (w: World, receiptId: string): Promise<Move[]> => {
  const { data, error } = await w.db.from('inventory_movements').select('quantity_delta, notes, created_at, ingredient_products(name)')
    .eq('organization_id', w.orgId).eq('reference_type', 'purchase_receipt').eq('reference_id', receiptId).order('created_at').order('quantity_delta');
  if (error) throw new Error(error.message);
  return (data as unknown as { quantity_delta: number; notes: string | null; ingredient_products: { name: string } }[])
    .map((m) => ({ product: m.ingredient_products.name, delta: Number(m.quantity_delta), notes: m.notes }));
};
interface RLine { id: string; raw_product_name: string; product_id: string | null; qty_received: number; qty_posted: number; document_key: string | null; part_of: string | null; off_order: boolean; order_line_item_id: string | null; lot_number: string | null; expiry_date: string | null }
const linesOf = async (w: World, receiptId: string): Promise<RLine[]> => {
  const { data, error } = await w.db.from('purchase_receipt_lines')
    .select('id, raw_product_name, product_id, qty_received, qty_posted, document_key, part_of, off_order, order_line_item_id, lot_number, expiry_date')
    .eq('receipt_id', receiptId).order('sort_order').order('created_at');
  if (error) throw new Error(error.message);
  return (data as RLine[]).map((l) => ({ ...l, qty_received: Number(l.qty_received), qty_posted: Number(l.qty_posted) }));
};
const docOf = async (w: World, number: string) => {
  const { data, error } = await w.db.from('commercial_documents').select('id, storage_path, purchase_order_id').eq('organization_id', w.orgId).eq('document_number', number);
  if (error) throw new Error(error.message);
  return data as { id: string; storage_path: string | null; purchase_order_id: string | null }[];
};
/** Le righe del ricevimento che le righe di un documento puntano, con le loro parti: la provenienza. */
const linesOfDocument = async (w: World, documentId: string, all: RLine[]): Promise<RLine[]> => {
  const { data, error } = await w.db.from('document_line_items').select('receipt_line_id').eq('document_id', documentId);
  if (error) throw new Error(error.message);
  const roots = new Set((data as { receipt_line_id: string | null }[]).map((x) => x.receipt_line_id).filter(Boolean));
  return all.filter((l) => roots.has(l.id) || (l.part_of !== null && roots.has(l.part_of)));
};
const batchesOf = async (w: World, lineIds: string[]) => {
  const { data, error } = await w.db.from('ingredient_batches').select('receipt_line_id, lot_number, expiry_date, quantity_received').in('receipt_line_id', lineIds).order('created_at');
  if (error) throw new Error(error.message);
  return (data as { receipt_line_id: string; lot_number: string | null; expiry_date: string | null; quantity_received: number }[]).map((b) => ({ ...b, quantity_received: Number(b.quantity_received) }));
};
const orderLine = async (w: World, orderId: string, ingredientId: string) => {
  const order = await w.site(() => ordering.getOrder(orderId));
  return order.lineItems.find((li) => li.ingredientProductId === ingredientId)!;
};

// ─────────────────────────────────────────────────────────────────────────────
describe('due DDT, un ordine: ogni «Registra carico» carica solo il suo documento', () => {
  let o: World;
  let colleague: Member;
  let orderId: string;
  let session: string;
  let flour0: number;
  let sugar0: number;
  const receipts: Record<string, string> = {};
  beforeAll(async () => {
    o = await createWorld('rcv58');
    colleague = await addMember(o, 'baker');
    orderId = await o.site(async () => {
      const order = await ordering.createOrder({
        supplierId: o.suppliers.molino, orderDate: today(),
        lineItems: [{ ingredientProductId: o.ingredients.farina, quantity: '10', unitSnapshot: 'kg', unitPriceSnapshot: '0.9' }, { ingredientProductId: o.ingredients.zucchero, quantity: '10', unitSnapshot: 'kg', unitPriceSnapshot: '1.2' }],
      });
      await ordering.changeOrderStatus(order.id, { status: 'sent' });
      return order.id;
    });
    flour0 = (await stockOf(o, o.ingredients.farina)) ?? 0;
    sugar0 = (await stockOf(o, o.ingredients.zucchero)) ?? 0;
  });

  it('5801: zucchero 8 su 10 caricato; la farina (4 CFZ) resta aperta, poi il collega la salva in bozza: 4 kg', async () => {
    const asked = show('5801', await photo(o.chat, note('5801', ['FAR1 | FARINA 00 | 4 | CFZ | 4,0 | 31/03/2027', 'ZUC1 | ZUCCHERO | 1 | KG | 8,0 | 30/06/2027']), png(5_801_501)));
    expect(body(asked)).toMatch(/r\.1 Farina 00: sul DDT 4 CFZ/);
    const summary = await settle(o.chat, show('lascia aperta', await o.chat.tap(titleId(asked, 'Lascia aperta'))));
    expect(show('5801 riepilogo', summary) && body(summary)).toMatch(/Pronte da caricare \(1\):\n• r\.2 Zucchero · 8 kg/);
    const done = show('5801 carico', await o.chat.tap(verbId(summary, 'confirm')));
    receipts['5801-a'] = body(done);
    const { data } = await o.db.from('purchase_receipts').select('id').eq('organization_id', o.orgId).eq('purchase_order_id', orderId).neq('status', 'cancelled');
    expect(data).toHaveLength(1);
    session = data![0].id;
    expect(await movesOf(o, session)).toEqual([expect.objectContaining({ product: 'Zucchero', delta: 8 })]);

    // Il collega, dalla sua chat: «riprendi DDT 5801» → la domanda sulla farina → «4 kg» (arrivati) → «Salva»: bozza, nessun carico.
    const again = show('collega: riprendi 5801', await colleague.chat.say('riprendi DDT 5801'));
    expect(body(again)).toMatch(/Farina 00: sul DDT 4 CFZ/);
    const draft = await settle(colleague.chat, show('collega: 4 kg', await colleague.chat.say('4 kg')));
    expect(show('collega: riepilogo 5801', draft) && body(draft)).toMatch(/Registra carico · DDT 5801[\s\S]*Farina 00[^\n]*4 kg/);
    const flour = (await linesOf(o, session)).find((l) => l.product_id === o.ingredients.farina && l.document_key?.startsWith('5801'))!;
    expect(flour).toMatchObject({ qty_received: 4, qty_posted: 0 });
    expect(await stockOf(o, o.ingredients.farina)).toBe(flour0);
    expect((await orderLine(o, orderId, o.ingredients.zucchero)).quantityReceived).toBe(8);
  });

  let summary5802: OutMessage[];
  it('5802 (stessa sessione): l\'anteprima mostra 2 kg sull\'ordine + 3 fuori ordine e lascia la farina del 5801 al collega', async () => {
    const moves = (await movesOf(o, session)).length;
    summary5802 = await settle(o.chat, show('5802', await photo(o.chat, note('5802', ['ZUC1 | ZUCCHERO | 1 | KG | 5,0 | 30/06/2027']), png(5_802_501))));
    const shown = body(show('5802 riepilogo', summary5802));
    expect(shown).toMatch(/questo DDT entra nella stessa sessione dell'ordine/);
    expect(shown).toMatch(/Registra carico · DDT 5802/);
    expect(shown).toMatch(/Zucchero · 5 kg[^\n]*2 kg sull'ordine \+ 3 kg fuori ordine/);
    expect(shown).toMatch(/restano in bozza righe di un altro DDT: non le carico, restano da confermare \(1\):\n• Farina 00 · 4 kg \(DDT 5801\)/);
    expect(shown).toMatch(/carico a magazzino 2 righe\./); // 2 kg sull'ordine + 3 kg fuori ordine: due movimenti, come la ricevuta
    expect((await movesOf(o, session)).length).toBe(moves);
  });

  it('«riprendi DDT 5802» con due documenti nella sessione: riprende il 5802, non il 5801', async () => {
    const resumed = show('riprendi 5802', await o.chat.say('riprendi DDT 5802'));
    const shown = body(resumed);
    expect(shown).toMatch(/Registra carico · DDT 5802/);
    expect(shown).not.toMatch(/Registra carico · DDT 5801/);
    summary5802 = resumed;
  });

  it('il collega cambia la farina del 5801 dopo l\'anteprima del 5802: il carico dello zucchero resta valido e non la trascina', async () => {
    const flour = (await linesOf(o, session)).find((l) => l.product_id === o.ingredients.farina && l.document_key?.startsWith('5801') && !l.part_of)!;
    await colleague.site(() => goodsReceipts.updateLine({ lineId: flour.id, lotNumber: 'F-0377', expiryDate: '2027-03-31' }));
    const done = show('5802 carico', await o.chat.tap(verbId(summary5802, 'confirm')));
    receipts['5802'] = body(done);
    expect(body(done)).toMatch(/DDT 5802 di Molino Verdi: merce registrata a magazzino/);
    // La ricevuta: tutti e soli i movimenti della conferma (2 kg sull'ordine + 3 kg fuori ordine), niente farina.
    expect(body(done)).toMatch(/Caricato \(2 righe\):\n• Zucchero: 2 kg[^\n]*\n• Zucchero: 3 kg[^\n]* · fuori ordine/);
    expect(body(done)).not.toMatch(/Farina/);
    const moves = await movesOf(o, session);
    expect(moves.map((m) => [m.product, m.delta])).toEqual([['Zucchero', 8], ['Zucchero', 2], ['Zucchero', 3]]);
    const ledger = await o.site(() => listMovementsWithSources({ ingredient: o.ingredients.zucchero }));
    const loads = ledger.rows.filter(m => m.referenceId === session);
    expect(loads).toHaveLength(3);
    for (const m of loads) {
      const number = m.quantityDelta === 8 ? '5801' : '5802';
      expect(m.source.label).toContain('DDT ' + number);
      expect(m.source.document?.href).toBe('/documents/' + (await docOf(o, number))[0].id);
    }
    expect((await orderLine(o, orderId, o.ingredients.zucchero)).quantityReceived).toBe(10);
    expect((await orderLine(o, orderId, o.ingredients.farina)).quantityReceived).toBe(0);
    expect(await stockOf(o, o.ingredients.zucchero)).toBe(sugar0 + 13);
    expect(await stockOf(o, o.ingredients.farina)).toBe(flour0);
    // La farina resta la bozza del 5801: 4 kg ricevuti, 0 caricati, col lotto messo dal collega.
    const lines = await linesOf(o, session);
    expect(lines.find((l) => l.id === flour.id)).toMatchObject({ qty_received: 4, qty_posted: 0, lot_number: 'F-0377' });
    // Provenienza: le righe del 5802 (con la parte fuori ordine) sono quelle che il documento 5802 punta.
    const [d1] = await docOf(o, '5801');
    const [d2] = await docOf(o, '5802');
    const of2 = await linesOfDocument(o, d2.id, lines);
    expect(of2.map((l) => [l.document_key, l.qty_posted, l.off_order, l.order_line_item_id !== null])).toEqual([
      ['5802·code:zuc1', 2, false, true], ['5802·code:zuc1#fuori-ordine', 3, true, false],
    ]);
    const of1 = await linesOfDocument(o, d1.id, lines);
    expect(of1.map((l) => l.document_key).sort()).toEqual(['5801·code:far1', '5801·code:zuc1']);
    // Lotti: la scadenza dello zucchero vale per tutte e due le parti, anche quella fuori ordine.
    expect((await batchesOf(o, of2.map((l) => l.id))).map((b) => [b.expiry_date, b.quantity_received])).toEqual([['2027-06-30', 2], ['2027-06-30', 3]]);
    const { data: r } = await o.db.from('purchase_receipts').select('status').eq('id', session).single();
    expect(r!.status).toBe('partial');
  });

  it('doppio tocco e seconda foto dello stesso DDT: nessun secondo carico', async () => {
    const moves = (await movesOf(o, session)).length;
    const twice = show('5802 doppio tocco', await o.chat.tap(verbId(summary5802, 'confirm')));
    expect(body(twice)).toMatch(/^Già fatto, non lo ripeto\./);
    const other = show('5802 altra foto', await photo(o.chat, note('5802', ['ZUC1 | ZUCCHERO | 1 | KG | 5,0 | 30/06/2027']), png(5_802_502)));
    expect(body(other)).toMatch(/DDT 5802 di Molino Verdi è già stato ricevuto[^\n]*: non carico nulla una seconda volta\./);
    expect((await movesOf(o, session)).length).toBe(moves);
    expect(await docOf(o, '5802')).toHaveLength(1);
    expect(await stockOf(o, o.ingredients.zucchero)).toBe(sugar0 + 13);
  });

  it('poi il collega conferma il 5801: la farina sale una sola volta (4 kg), la sessione si chiude', async () => {
    const resumed = await settle(colleague.chat, show('collega: riprendi 5801', await colleague.chat.say('riprendi DDT 5801')));
    expect(body(resumed)).toMatch(/Registra carico · DDT 5801/);
    expect(body(resumed)).toMatch(/Farina 00[^\n]*4 kg/);
    const done = show('5801 carico farina', await colleague.chat.tap(verbId(resumed, 'confirm')));
    receipts['5801-b'] = body(done);
    expect(body(done)).toMatch(/Caricato \(1 riga\):\n• Farina 00: 4 kg[^\n]*lotto F-0377/);
    expect(body(done)).not.toMatch(/Zucchero/);
    const again = show('5801 doppio tocco', await colleague.chat.tap(verbId(resumed, 'confirm')));
    expect(body(again)).toMatch(/^Già fatto, non lo ripeto\./);
    const moves = await movesOf(o, session);
    expect(moves.map((m) => [m.product, m.delta])).toEqual([['Zucchero', 8], ['Zucchero', 2], ['Zucchero', 3], ['Farina 00', 4]]);
    expect(await stockOf(o, o.ingredients.farina)).toBe(flour0 + 4);
    expect(await stockOf(o, o.ingredients.zucchero)).toBe(sugar0 + 13);
    expect((await orderLine(o, orderId, o.ingredients.farina)).quantityReceived).toBe(4);
    expect((await orderLine(o, orderId, o.ingredients.zucchero)).quantityReceived).toBe(10);
    const lines = await linesOf(o, session);
    const flour = lines.find((l) => l.product_id === o.ingredients.farina)!;
    expect(await batchesOf(o, [flour.id])).toEqual([expect.objectContaining({ lot_number: 'F-0377', expiry_date: '2027-03-31', quantity_received: 4 })]);
    console.info(`\n── RICEVUTE OSSERVATE ──\n[5801, primo carico]\n${receipts['5801-a']}\n\n[5802]\n${receipts['5802']}\n\n[5801, farina]\n${receipts['5801-b']}\n── MOVIMENTI ──\n${JSON.stringify(moves)}\n── fine ──`);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('residuo della stessa riga d\'ordine cambiato dopo l\'anteprima: serve un riepilogo aggiornato', () => {
  let o: World;
  beforeAll(async () => { o = await createWorld('rcv59'); });

  it('5808 visto con residuo 2; intanto dal sito il 5807 arriva a 10: il tocco non carica, il riepilogo nuovo mette tutto fuori ordine', async () => {
    // L'ordine resta aperto (la farina non è arrivata): il 5808 entra nella sessione anche a zucchero completo.
    const orderId = await o.site(async () => {
      const order = await ordering.createOrder({ supplierId: o.suppliers.molino, orderDate: today(), lineItems: [
        { ingredientProductId: o.ingredients.zucchero, quantity: '10', unitSnapshot: 'kg', unitPriceSnapshot: '1.2' },
        { ingredientProductId: o.ingredients.farina, quantity: '10', unitSnapshot: 'kg', unitPriceSnapshot: '0.9' },
      ] });
      await ordering.changeOrderStatus(order.id, { status: 'sent' });
      return order.id;
    });
    const sugar0 = (await stockOf(o, o.ingredients.zucchero)) ?? 0;
    const first = await settle(o.chat, await photo(o.chat, note('5807', ['ZUC1 | ZUCCHERO | 1 | KG | 8,0']), png(5_807_001)));
    await o.chat.tap(verbId(first, 'confirm'));
    const preview = await settle(o.chat, await photo(o.chat, note('5808', ['ZUC1 | ZUCCHERO | 1 | KG | 5,0']), png(5_808_001)));
    expect(body(preview)).toMatch(/2 kg sull'ordine \+ 3 kg fuori ordine/);
    expect(body(preview)).toMatch(/carico a magazzino 2 righe\./);
    // Dal sito: sul 5807 lo zucchero diventa 10 e si conferma l'intero ricevimento (percorso esplicito, invariato).
    const { data: rs } = await o.db.from('purchase_receipts').select('id').eq('organization_id', o.orgId).eq('purchase_order_id', orderId);
    const session = rs![0].id;
    const sugarLine = (await linesOf(o, session)).find((l) => l.document_key === '5807·code:zuc1')!;
    await o.site(async () => {
      await goodsReceipts.updateLine({ lineId: sugarLine.id, qtyReceived: 10 });
      await goodsReceipts.completeReceipt(session);
    });
    expect((await orderLine(o, orderId, o.ingredients.zucchero)).quantityReceived).toBe(10);
    const moves = (await movesOf(o, session)).length;
    const tapped = show('5808 tocco su anteprima vecchia', await o.chat.tap(verbId(preview, 'confirm')));
    expect(body(tapped)).toMatch(/Dopo il mio riepilogo qualcosa è cambiato nel gestionale: non ho applicato la versione vecchia/);
    expect(body(tapped)).toMatch(/Zucchero · 5 kg[^\n]*\(5 kg fuori ordine: il residuo dell'ordine è già ricevuto\)/);
    expect((await movesOf(o, session)).length).toBe(moves);
    const done = show('5808 carico', await o.chat.tap(verbId(tapped, 'confirm')));
    expect(body(done)).toMatch(/Caricato \(1 riga\):\n• Zucchero: 5 kg[^\n]* · fuori ordine/);
    expect((await orderLine(o, orderId, o.ingredients.zucchero)).quantityReceived).toBe(10);
    expect(await stockOf(o, o.ingredients.zucchero)).toBe(sugar0 + 15);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('in parallelo: due tocchi insieme, e il tocco del 5802 insieme alla conferma intera dal sito', () => {
  let o: World;
  let colleague: Member;

  // Un mondo per caso: un ordine aperto di un caso precedente non deve attirare il DDT del successivo.
  const prepare = async (n1: string, n2: string) => {
    o = await createWorld(`rcv${n1}`);
    colleague = await addMember(o, 'baker');
    const orderId = await o.site(async () => {
      const order = await ordering.createOrder({ supplierId: o.suppliers.molino, orderDate: today(), lineItems: [
        { ingredientProductId: o.ingredients.farina, quantity: '10', unitSnapshot: 'kg', unitPriceSnapshot: '0.9' },
        { ingredientProductId: o.ingredients.zucchero, quantity: '10', unitSnapshot: 'kg', unitPriceSnapshot: '1.2' },
      ] });
      await ordering.changeOrderStatus(order.id, { status: 'sent' });
      return order.id;
    });
    const asked = await photo(o.chat, note(n1, ['FAR1 | FARINA 00 | 4 | CFZ | 4,0', 'ZUC1 | ZUCCHERO | 1 | KG | 8,0']), png(Number(n1) * 10 + 1));
    const first = await settle(o.chat, await o.chat.tap(titleId(asked, 'Lascia aperta')));
    await o.chat.tap(verbId(first, 'confirm'));
    await colleague.chat.say(`riprendi DDT ${n1}`);
    await settle(colleague.chat, await colleague.chat.say('4 kg'));
    const preview = await settle(o.chat, await photo(o.chat, note(n2, ['ZUC1 | ZUCCHERO | 1 | KG | 5,0']), png(Number(n2) * 10 + 1)));
    expect(body(preview)).toMatch(new RegExp(`Registra carico · DDT ${n2}`));
    const { data } = await o.db.from('purchase_receipts').select('id').eq('organization_id', o.orgId).eq('purchase_order_id', orderId).neq('status', 'cancelled');
    expect(data).toHaveLength(1);
    return { orderId, session: data![0].id, preview };
  };

  it('doppio tocco simultaneo sul 5812: un solo carico', async () => {
    const { session, preview } = await prepare('5811', '5812');
    const sugar0 = ((await stockOf(o, o.ingredients.zucchero)) ?? 0) - 8;
    const id = verbId(preview, 'confirm');
    const [a, b] = await Promise.all([o.chat.tap(id), o.chat.tap(id)]);
    const texts = [body(a), body(b)];
    expect(texts.filter((t) => /merce registrata a magazzino/.test(t))).toHaveLength(1);
    const moves = await movesOf(o, session);
    expect(moves.map((m) => [m.product, m.delta])).toEqual([['Zucchero', 8], ['Zucchero', 2], ['Zucchero', 3]]);
    expect(await stockOf(o, o.ingredients.zucchero)).toBe(sugar0 + 13);
  });

  it('il tocco del 5822 insieme alla conferma intera dal sito: ogni quantità entra una volta, nessun blocco', async () => {
    const { orderId, session, preview } = await prepare('5821', '5822');
    const flour0 = (await stockOf(o, o.ingredients.farina)) ?? 0;
    const sugar0 = ((await stockOf(o, o.ingredients.zucchero)) ?? 0) - 8;
    const [chat, site] = await Promise.allSettled([
      o.chat.tap(verbId(preview, 'confirm')),
      colleague.site(() => goodsReceipts.completeReceipt(session)),
    ]);
    expect(chat.status).toBe('fulfilled');
    // Il sito conferma ciò che è salvato nel ricevimento (la farina del 5821); il 5822 lo carica solo il suo tocco.
    // Chi arriva secondo trova lo stato già cambiato: il tocco ripropone il riepilogo, oppure il sito non trova nulla da fare.
    console.info(`\n── parallelo ──\nchat: ${body((chat as PromiseFulfilledResult<OutMessage[]>).value).split('\n')[0]}\nsito: ${site.status === 'fulfilled' ? site.value : (site.reason as Error).message}\n── fine ──`);
    let out = (chat as PromiseFulfilledResult<OutMessage[]>).value;
    if (!/merce registrata a magazzino/.test(body(out))) out = await o.chat.tap(verbId(out, 'confirm'));
    expect(body(out)).toMatch(/merce registrata a magazzino/);
    if (site.status === 'rejected') await colleague.site(() => goodsReceipts.completeReceipt(session));
    const moves = await movesOf(o, session);
    expect(moves.map((m) => [m.product, m.delta]).sort()).toEqual([['Farina 00', 4], ['Zucchero', 2], ['Zucchero', 3], ['Zucchero', 8]]);
    expect(await stockOf(o, o.ingredients.farina)).toBe(flour0 + 4);
    expect(await stockOf(o, o.ingredients.zucchero)).toBe(sugar0 + 13);
    expect((await orderLine(o, orderId, o.ingredients.zucchero)).quantityReceived).toBe(10);
    expect((await orderLine(o, orderId, o.ingredients.farina)).quantityReceived).toBe(4);
  });
});
