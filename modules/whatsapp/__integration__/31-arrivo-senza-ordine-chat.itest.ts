// Chat · merce arrivata «senza ordine», scritta senza nessuna domanda aperta: un ricevimento senza ordine
// (`receipts.record_without_order`), mai una bozza d'ordine e mai un carico sull'ordine aperto. Motore, registro, servizi,
// RPC e trigger veri sullo stack Supabase locale; solo dati @example.test. Il caso osservato: «registra 2 kg di farina
// senza ordine» diventava una bozza d'ordine, «sono arrivati 2 kg di farina senza ordine» il carico sull'ordine aperto.
//  · ordini INVIATI e non ricevuti di farina e di burro, nessuna domanda aperta: le frasi con «senza ordine» propongono
//    «Arrivo senza ordine · …» con «Carica …»; prima della conferma ordini, ricevimenti e magazzino fermi; la conferma
//    (anche doppia) fa UN movimento e UN ricevimento senza ordine, l'ordine resta inviato e senza arrivi;
//  · un prodotto dal nome di una parola («burro senza ordine» non è un burro diverso), anche senza quantità: «Quanto è
//    arrivato?» e la risposta resta senza ordine;
//  · le altre letture di «ordine» non cambiano: «sono arrivati 2 kg di farina» propone il carico sull'ordine, «da
//    ordinare: 2 kg di farina» la bozza d'ordine, «com'è l'ordine di Molino?» lo stato; «2 kg senza ordine» senza
//    prodotto chiede il prodotto; «sull'ordine» e «senza ordine» nello stesso arrivo: una cosa alla volta. Nessuna proposta;
//  · la riga del sito «oppure registra la merce in più in un ricevimento senza ordine» (arrivo di burro oltre il
//    residuo) seguita alla lettera: sotto la domanda aperta tiene il burro e chiede quanto; a domanda chiusa chiede
//    quanto e prende il prodotto dalla risposta. Ricevimenti senza ordine, mai una bozza d'ordine; l'ordine riceve solo
//    i suoi 4 kg.
import { beforeAll, describe, expect, it } from 'vitest';
import * as goodsReceipts from '@/modules/goods-receipts/service';
import * as ordering from '@/modules/ordering/service';
import { body, buttonsOf, count, createWorld, stockOf, verbId, type World } from './world';

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
/** Il testo intero di una risposta nel registro della prova: è la risposta OSSERVATA, non ricostruita dalle attese. */
const show = (label: string, text: string) => { console.info(`\n── ${label} ──\n${text}\n── fine ──`); };

type Product = 'farina' | 'burro';
interface SentOrder { orderId: string; orderLineId: string }

let w: World;
const orders = {} as Record<Product, SentOrder>;

/** Un ordine INVIATO e non ancora ricevuto: è ciò che un arrivo «sull'ordine» toccherebbe. */
async function sentOrder(product: Product, quantity: number): Promise<SentOrder> {
  const orderId = await w.site(async () => {
    const order = await ordering.createOrder({
      supplierId: product === 'farina' ? w.suppliers.molino : w.suppliers.bianchi, orderDate: today(),
      lineItems: [{ ingredientProductId: w.ingredients[product], quantity: String(quantity), unitSnapshot: 'kg', unitPriceSnapshot: product === 'farina' ? '0.9' : '8.5' }],
    });
    await ordering.changeOrderStatus(order.id, { status: 'sent' });
    return order.id;
  });
  const { data, error } = await w.db.from('order_line_items').select('id').eq('purchase_order_id', orderId).single();
  if (error) throw new Error(error.message);
  return { orderId, orderLineId: (data as { id: string }).id };
}

/** Dal SITO, come un collega: il ricevimento dell'ordine porta la riga a `total` kg e si conferma (parziale vero). */
async function receivedFromSite(orderId: string, total: number): Promise<string> {
  return w.site(async () => {
    const receiptId = await goodsReceipts.createReceipt({ mode: 'bakery', supplierId: '', purchaseOrderId: orderId });
    const detail = await goodsReceipts.getReceipt(receiptId);
    await goodsReceipts.updateLine({ lineId: detail.lines[0].id, qtyReceived: total });
    return goodsReceipts.completeReceipt(receiptId);
  });
}

beforeAll(async () => {
  w = await createWorld('arrivo-senza-ordine');
  orders.farina = await sentOrder('farina', 20);
  orders.burro = await sentOrder('burro', 10);
}, 120_000);

/** L'ordine aperto del prodotto, la sua giacenza, i ricevimenti senza ordine e gli ordini della pasticceria. */
async function facts(product: Product) {
  const { orderId, orderLineId } = orders[product];
  const line = await w.db.from('order_line_items').select('quantity_received').eq('id', orderLineId).single();
  if (line.error) throw new Error(line.error.message);
  const order = await w.db.from('purchase_orders').select('status').eq('id', orderId).single();
  if (order.error) throw new Error(order.error.message);
  return {
    movements: await count(w, 'inventory_movements'),
    stock: await stockOf(w, w.ingredients[product]),
    orderReceived: Number((line.data as { quantity_received: number | null }).quantity_received ?? 0),
    orderStatus: (order.data as { status: string }).status,
    orderReceipts: await count(w, 'purchase_receipts', (q) => q.eq('purchase_order_id', orderId)),
    looseReceipts: await count(w, 'purchase_receipts', (q) => q.is('purchase_order_id', null)),
    purchaseOrders: await count(w, 'purchase_orders'),
  };
}
/** Proposte di scrittura ancora confermabili (in chat o dalla coda del sito), di un'azione o di tutte. */
const openWrites = (actionId?: string) => count(w, 'whatsapp_proposals', (q) => {
  const open = q.eq('kind', 'write').eq('status', 'open');
  return actionId ? open.eq('action_id', actionId) : open;
});
const hasConfirm = (messages: Awaited<ReturnType<World['chat']['say']>>) =>
  messages.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.id.endsWith(':confirm')));
/** L'ordine come l'ha lasciato il sito: inviato, niente arrivato, nessun ricevimento. */
const untouched = { orderReceived: 0, orderStatus: 'sent', orderReceipts: 0 };

describe('chat · merce arrivata senza ordine, a domanda chiusa', () => {
  it('«registra 2 kg di farina senza ordine» con un ordine di farina aperto: ricevimento senza ordine, una conferma, l\'ordine resta com\'era', async () => {
    const before = await facts('farina');
    expect(before).toMatchObject(untouched);

    const said = await w.chat.say('registra 2 kg di farina senza ordine');
    show('Chat · «registra 2 kg di farina senza ordine»', body(said));
    expect(body(said)).toContain('Arrivo senza ordine · Farina 00');
    expect(body(said)).toContain('Arrivati: 2 kg · fornitore Molino Verdi');
    expect(body(said)).toContain('È un\'entrata di merce, non un conteggio.');
    // Né la bozza d'ordine di prima, né il carico sull'ordine aperto.
    expect(body(said)).not.toMatch(/Bozza d'ordine|Arrivo di Farina|Ordine a Molino|Registra 2 kg|Crea bozza/);
    expect(buttonsOf(said).buttons[0].title).toBe('Carica 2 kg');
    expect(await openWrites('receipts.record_without_order')).toBe(1);
    expect(await openWrites()).toBe(1);
    expect(await facts('farina')).toEqual(before);

    const confirm = verbId(said, 'confirm');
    const from = w.chat.outbox.length;
    await Promise.all([w.chat.tap(confirm), w.chat.tap(confirm)]);
    const replies = w.chat.outbox.slice(from).map((m) => m.body);
    show('Chat · conferma «Carica 2 kg» (doppio tap)', replies.join('\n---\n'));
    expect(replies.filter((t) => /Sto già eseguendo|Già fatto/.test(t))).toHaveLength(1);
    expect(replies.join('\n')).toMatch(/Farina 00: 2 kg caricati a magazzino \(senza ordine\)\./);
    expect(await facts('farina')).toEqual({
      ...before, movements: before.movements + 1, stock: (before.stock ?? 0) + 2, looseReceipts: before.looseReceipts + 1,
    });
    expect(await openWrites()).toBe(0);
  });

  it('«sono arrivati 2 kg di farina senza ordine»: lo stesso ricevimento senza ordine, mai «Registra» sull\'ordine aperto', async () => {
    const before = await facts('farina');
    expect(before).toMatchObject(untouched);

    const said = await w.chat.say('sono arrivati 2 kg di farina senza ordine');
    show('Chat · «sono arrivati 2 kg di farina senza ordine»', body(said));
    expect(body(said)).toContain('Arrivo senza ordine · Farina 00');
    expect(body(said)).not.toMatch(/Arrivo di Farina|Ordine a Molino|Ordinati: 20 kg|Registra 2 kg/);
    expect(buttonsOf(said).buttons[0].title).toBe('Carica 2 kg');
    expect(await openWrites('receipts.record')).toBe(0);
    expect(await facts('farina')).toEqual(before);

    await w.chat.tap(verbId(said, 'confirm'));
    expect(await facts('farina')).toEqual({
      ...before, movements: before.movements + 1, stock: (before.stock ?? 0) + 2, looseReceipts: before.looseReceipts + 1,
    });
  });

  it('prodotto dal nome di una parola: «burro senza ordine» non è un burro diverso, anche senza quantità', async () => {
    const before = await facts('burro');
    expect(before).toMatchObject(untouched);

    const said = await w.chat.say('sono arrivati 3 kg di burro senza ordine');
    show('Chat · «sono arrivati 3 kg di burro senza ordine»', body(said));
    expect(body(said)).toContain('Arrivo senza ordine · Burro');
    expect(body(said)).not.toMatch(/Hai scritto «burro senza ordine»|Arrivo di Burro|Ordine a Bianchi/);
    expect(buttonsOf(said).buttons[0].title).toBe('Carica 3 kg');
    await w.chat.tap(verbId(said, 'confirm'));
    const loaded = await facts('burro');
    expect(loaded).toEqual({ ...before, movements: before.movements + 1, stock: (before.stock ?? 0) + 3, looseReceipts: before.looseReceipts + 1 });

    // Senza quantità: la domanda dell'arrivo, e la risposta resta senza ordine (il quadro la conserva fra i messaggi).
    const asked = await w.chat.say('il burro è arrivato senza ordine');
    show('Chat · «il burro è arrivato senza ordine»', body(asked));
    expect(body(asked)).toContain('Quanto è arrivato? Scrivi la quantità ricevuta.');
    expect(hasConfirm(asked)).toBe(false);
    expect(await openWrites()).toBe(0);
    const answered = await w.chat.say('1 kg');
    show('Chat · risposta «1 kg»', body(answered));
    expect(body(answered)).toContain('Arrivo senza ordine · Burro');
    expect(body(answered)).not.toMatch(/Arrivo di Burro|Ordine a Bianchi/);
    expect(buttonsOf(answered).buttons[0].title).toBe('Carica 1 kg');
    await w.chat.tap(verbId(answered, 'confirm'));
    expect(await facts('burro')).toEqual({ ...loaded, movements: loaded.movements + 1, stock: (loaded.stock ?? 0) + 1, looseReceipts: loaded.looseReceipts + 1 });
  });

  it('le altre letture di «ordine» non cambiano, e «sull\'ordine» con «senza ordine» non si indovina', async () => {
    const before = await facts('farina');

    // L'arrivo senza «senza ordine» resta sull'ordine aperto (qui annullato: l'ordine non si muove).
    const onOrder = await w.chat.say('sono arrivati 2 kg di farina');
    show('Chat · «sono arrivati 2 kg di farina» (sull\'ordine)', body(onOrder));
    expect(body(onOrder)).toContain('Arrivo di Farina 00');
    expect(body(onOrder)).toContain('Ordinati: 20 kg · già arrivati: 0 kg');
    expect(buttonsOf(onOrder).buttons[0].title).toBe('Registra 2 kg');
    expect(await openWrites('receipts.record')).toBe(1);
    await w.chat.tap(verbId(onOrder, 'cancel'));

    // «da ordinare: …» resta la bozza d'ordine (annullata: nessun ordine nasce).
    const draft = await w.chat.say('da ordinare: 2 kg di farina');
    show('Chat · «da ordinare: 2 kg di farina»', body(draft));
    expect(body(draft)).toContain('Bozza d\'ordine a Molino Verdi');
    expect(buttonsOf(draft).buttons[0].title).toBe('Crea bozza');
    expect(await openWrites('orders.draft_create')).toBe(1);
    await w.chat.tap(verbId(draft, 'cancel'));

    // La domanda sugli ordini resta una lettura.
    const status = await w.chat.say('com\'è l\'ordine di Molino?');
    show('Chat · «com\'è l\'ordine di Molino?»', body(status));
    expect(body(status)).toMatch(/Molino Verdi/);
    expect(hasConfirm(status)).toBe(false);

    // Senza prodotto e senza una domanda aperta: un arrivo senza ordine, ma il prodotto lo chiede l'azione. Nessuna proposta.
    const noProduct = await w.chat.say('2 kg senza ordine');
    show('Chat · «2 kg senza ordine» (nessuna domanda aperta)', body(noProduct));
    expect(body(noProduct)).toBe('Dimmi quale prodotto del tuo catalogo è arrivato.');
    expect(hasConfirm(noProduct)).toBe(false);

    // Sull'ordine e senza ordine nello stesso arrivo: quale quantità va dove? Nessuna proposta, si chiede a parte.
    const mixed = await w.chat.say('sono arrivati 8 kg di farina sull\'ordine e 2 kg senza ordine');
    show('Chat · «sono arrivati 8 kg di farina sull\'ordine e 2 kg senza ordine»', body(mixed));
    expect(body(mixed)).toMatch(/^Una cosa alla volta: scrivimi a parte quello che è arrivato sull'ordine/);
    expect(hasConfirm(mixed)).toBe(false);

    expect(await openWrites()).toBe(0);
    expect(await facts('farina')).toEqual(before);
  });

  it('la riga del sito «registra la merce in più in un ricevimento senza ordine», seguita alla lettera: arrivo senza ordine, mai una bozza d\'ordine', async () => {
    // Burro: 10 kg ordinati, 6 già ricevuti dal sito. «Sono arrivati 7 kg» → 3 kg oltre il residuo, e la riga del sito.
    expect(await receivedFromSite(orders.burro.orderId, 6)).toBe('partial');
    const before = await facts('burro');
    expect(before.orderReceived).toBe(6);

    const over = await w.chat.say('sono arrivati 7 kg di burro');
    show('Chat · burro: 10 kg ordinati, 6 già ricevuti, arrivati 7 kg', body(over));
    expect(body(over)).toContain('Burro · Ricevuti 7 kg, 3 kg oltre il residuo dell\'ordine.');
    expect(body(over)).toContain('Correggi la quantità, oppure registra la merce in più in un ricevimento senza ordine.');
    expect(body(over)).toContain('Quanto registro su quest\'ordine? Al massimo 4 kg.');
    expect(hasConfirm(over)).toBe(false);
    expect(buttonsOf(over).buttons.map((b) => b.title)).toEqual(['4 kg']);

    // Sotto la domanda ancora aperta, la riga ricopiata: il burro resta, fuori dall'ordine; la quantità la chiede la domanda di sempre.
    const underQuestion = await w.chat.say('registra la merce in più in un ricevimento senza ordine');
    show('Chat · sotto la domanda: «registra la merce in più in un ricevimento senza ordine»', body(underQuestion));
    expect(body(underQuestion)).toBe('Quanto è arrivato? Scrivi la quantità ricevuta.');
    expect(hasConfirm(underQuestion)).toBe(false);
    expect(await openWrites()).toBe(0);
    expect(await facts('burro')).toEqual(before);
    const extra = await w.chat.say('3 kg');
    show('Chat · risposta «3 kg»', body(extra));
    expect(body(extra)).toContain('Arrivo senza ordine · Burro');
    expect(body(extra)).not.toMatch(/Bozza d'ordine|Crea bozza|Arrivo di Burro|Ordine a Bianchi|Registra 3 kg/);
    expect(buttonsOf(extra).buttons[0].title).toBe('Carica 3 kg');
    expect(await openWrites('receipts.record_without_order')).toBe(1);
    await w.chat.tap(verbId(extra, 'confirm'));
    const loaded = await facts('burro');
    expect(loaded).toEqual({ ...before, movements: before.movements + 1, stock: (before.stock ?? 0) + 3, looseReceipts: before.looseReceipts + 1 });

    // I 4 kg dell'ordine, a parte: il riepilogo di sempre, la riga si completa.
    const rest = await w.chat.say('sono arrivati 4 kg di burro');
    expect(buttonsOf(rest).buttons[0].title).toBe('Registra 4 kg');
    await w.chat.tap(verbId(rest, 'confirm'));
    const received = await facts('burro');
    expect(received).toMatchObject({ movements: loaded.movements + 1, stock: (loaded.stock ?? 0) + 4, orderReceived: 10, orderStatus: 'received', looseReceipts: loaded.looseReceipts });
    expect(await openWrites()).toBe(0);

    // A domanda chiusa, la stessa riga: la domanda dell'arrivo; il prodotto lo dà la risposta. L'ordine non si muove.
    const closed = await w.chat.say('registra la merce in più in un ricevimento senza ordine');
    show('Chat · a domanda chiusa: «registra la merce in più in un ricevimento senza ordine»', body(closed));
    expect(body(closed)).toBe('Quanto è arrivato? Scrivi la quantità ricevuta.');
    expect(hasConfirm(closed)).toBe(false);
    const answered = await w.chat.say('1 kg di burro');
    show('Chat · risposta «1 kg di burro»', body(answered));
    expect(body(answered)).toContain('Arrivo senza ordine · Burro');
    expect(body(answered)).not.toMatch(/Bozza d'ordine|Crea bozza|Arrivo di Burro|Ordine a Bianchi/);
    expect(buttonsOf(answered).buttons[0].title).toBe('Carica 1 kg');
    await w.chat.tap(verbId(answered, 'confirm'));
    expect(await facts('burro')).toEqual({ ...received, movements: received.movements + 1, stock: (received.stock ?? 0) + 1, looseReceipts: received.looseReceipts + 1 });
    // Nessuna bozza d'ordine è nata in tutto il percorso.
    expect((await facts('burro')).purchaseOrders).toBe(before.purchaseOrders);
    expect(await openWrites()).toBe(0);
  });
});
