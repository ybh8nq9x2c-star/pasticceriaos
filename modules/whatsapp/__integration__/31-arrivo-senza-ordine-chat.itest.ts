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
//    prodotto chiede il prodotto, e una richiesta per conto suo («quanto burro ho?») non ne è la risposta; «sull'ordine» e
//    «senza ordine» nello stesso arrivo: una cosa alla volta. Nessuna proposta;
//  · la riga del sito «oppure registra la merce in più in un ricevimento senza ordine» (arrivo di burro oltre il
//    residuo) seguita alla lettera: sotto la domanda aperta tiene il burro e chiede «Quanti kg di Burro registro senza
//    ordine?»; a domanda chiusa chiede quale prodotto è arrivato. I pulsanti delle domande superate e le risposte dopo un
//    prodotto sconosciuto («registra il pistacchio senza ordine», «3 kg», «3 kg di burro») non caricano mai sull'ordine,
//    anche con due domande sull'ordine aperte (farina e burro oltre il residuo). Lo stesso dopo qualunque frase con un
//    prodotto sconosciuto («da ordinare: 3 kg di pistacchio», «è arrivato il pistacchio») o non capita («pistacchio»),
//    e un altro fornitore («4 kg da Molino») non è la risposta alla domanda sull'ordine a Bianchi;
//  · la prova di accettazione del turno, un solo dialogo nell'ordine del turno: ordine di 10 kg di burro, 6 già
//    ricevuti, ne arrivano 7. Una quantità alla volta, «sull'ordine 4 kg» con il suo riepilogo, la frase del sito a
//    domanda chiusa, i vecchi pulsanti, un prodotto sconosciuto, «3 kg di burro» con il suo riepilogo; poi le due
//    conferme (doppie e ripetute). Il riepilogo senza ordine, preparato prima del carico sull'ordine, non si applica
//    vecchio: si mostra aggiornato e si conferma quello. Ordine chiuso a 10 su 10, giacenza +7, due movimenti nuovi da 4
//    e 3 kg, solo quello da 4 kg collegato all'ordine;
//  · la stessa prova nell'ordine naturale (ogni riepilogo confermato appena mostrato), su un nuovo ordine di burro;
//  · un nome che vale più ingredienti (due cioccolati): si sceglie fra quelli esistenti, sempre senza ordine, a domanda
//    chiusa e sotto la domanda del prodotto, con la quantità detta prima o insieme al nome.
import { beforeEach, describe, expect, it } from 'vitest';
import * as catalog from '@/modules/catalog/service';
import * as goodsReceipts from '@/modules/goods-receipts/service';
import * as ordering from '@/modules/ordering/service';
import { body, buttonsOf, count, createWorld, stockOf, titleId, verbId, type World } from './world';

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

// I carichi uguali di scenari distinti non condividono la cronologia dei doppioni (126).
beforeEach(async () => {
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
/** Domande ancora aperte (una risposta breve le completerebbe). */
const openQuestions = () => count(w, 'whatsapp_proposals', (q) => q.eq('kind', 'question').eq('status', 'open'));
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
    expect(body(asked)).toBe('Quanti kg di Burro registro senza ordine?');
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

    // Senza prodotto e senza una domanda aperta: un arrivo senza ordine, e si chiede quale prodotto. Nessuna proposta.
    const noProduct = await w.chat.say('2 kg senza ordine');
    show('Chat · «2 kg senza ordine» (nessuna domanda aperta)', body(noProduct));
    expect(body(noProduct)).toBe('Quale prodotto è arrivato senza ordine (2 kg)? Scrivimi il nome com\'è nel catalogo.');
    expect(hasConfirm(noProduct)).toBe(false);
    expect(await openWrites()).toBe(0);
    // Una richiesta per conto suo non è la risposta: si serve da sola, la domanda del prodotto resta aperta.
    const aside = await w.chat.say('quanto burro ho?');
    show('Chat · sotto la domanda del prodotto: «quanto burro ho?»', body(aside));
    expect(body(aside)).toMatch(/Burro/);
    expect(body(aside)).not.toMatch(/Arrivo senza ordine|Carica|Quale prodotto/);
    expect(hasConfirm(aside)).toBe(false);
    expect(await openWrites()).toBe(0);
    // Il nome completa la domanda, sempre senza ordine (qui annullato: nulla entra).
    const named = await w.chat.say('farina');
    show('Chat · risposta «farina»', body(named));
    expect(body(named)).toContain('Arrivo senza ordine · Farina 00');
    expect(buttonsOf(named).buttons[0].title).toBe('Carica 2 kg');
    await w.chat.tap(verbId(named, 'cancel'));

    // Sull'ordine e senza ordine nello stesso arrivo: quale quantità va dove? Nessuna proposta, si chiede a parte.
    const mixed = await w.chat.say('sono arrivati 8 kg di farina sull\'ordine e 2 kg senza ordine');
    show('Chat · «sono arrivati 8 kg di farina sull\'ordine e 2 kg senza ordine»', body(mixed));
    expect(body(mixed)).toMatch(/^Una cosa alla volta: scrivimi a parte quello che è arrivato sull'ordine/);
    expect(hasConfirm(mixed)).toBe(false);

    expect(await openWrites()).toBe(0);
    expect(await facts('farina')).toEqual(before);
  });

  it('la riga del sito a domanda aperta, i pulsanti superati e il prodotto sconosciuto: nulla finisce sull\'ordine', async () => {
    // Burro: 10 kg ordinati, 6 già ricevuti dal sito. «Sono arrivati 7 kg» → 3 kg oltre il residuo, e la riga del sito.
    expect(await receivedFromSite(orders.burro.orderId, 6)).toBe('partial');
    const before = await facts('burro');
    expect(before.orderReceived).toBe(6);
    const stale = 'Pulsante superato: usa quelli dell\'ultimo messaggio.';

    const over = await w.chat.say('sono arrivati 7 kg di burro');
    show('Chat · burro: 10 kg ordinati, 6 già ricevuti, arrivati 7 kg', body(over));
    expect(body(over)).toContain('Burro · Ricevuti 7 kg, 3 kg oltre il residuo dell\'ordine.');
    expect(body(over)).toContain('Correggi la quantità, oppure registra la merce in più in un ricevimento senza ordine.');
    expect(body(over)).toContain('Quanto registro su quest\'ordine? Al massimo 4 kg.');
    expect(buttonsOf(over).buttons.map((b) => b.title)).toEqual(['4 kg']);
    const oldButton = titleId(over, '4 kg');

    // Sotto la domanda ancora aperta, la riga ricopiata: il burro resta, fuori dall'ordine, con la domanda esplicita.
    const underQuestion = await w.chat.say('registra la merce in più in un ricevimento senza ordine');
    show('Chat · a domanda aperta: «registra la merce in più in un ricevimento senza ordine»', body(underQuestion));
    expect(body(underQuestion)).toBe('Quanti kg di Burro registro senza ordine?');
    expect(hasConfirm(underQuestion)).toBe(false);
    expect(await openWrites()).toBe(0);
    // Il pulsante «4 kg» della domanda sull'ordine non vale più.
    const tapped = await w.chat.tap(oldButton);
    show('Chat · il vecchio pulsante «4 kg»', body(tapped));
    expect(body(tapped)).toBe(stale);
    expect(await openWrites()).toBe(0);
    expect(await facts('burro')).toEqual(before);
    const extra = await w.chat.say('3 kg');
    show('Chat · risposta «3 kg»', body(extra));
    expect(body(extra)).toContain('Arrivo senza ordine · Burro');
    expect(body(extra)).not.toMatch(/Arrivo di Burro|Ordine a Bianchi|Registra 3 kg/);
    expect(buttonsOf(extra).buttons[0].title).toBe('Carica 3 kg');
    await w.chat.tap(verbId(extra, 'cancel'));

    // La trappola: un prodotto sconosciuto senza ordine sotto la domanda sull'ordine, poi «3 kg», poi «3 kg di burro».
    // Prima «3 kg di burro» finiva sotto la domanda sull'ordine rimasta aperta: «Registra 3 kg» sull'ordine.
    const again = await w.chat.say('sono arrivati 7 kg di burro');
    expect(body(again)).toContain('Quanto registro su quest\'ordine? Al massimo 4 kg.');
    const againButton = titleId(again, '4 kg');
    const unknown = await w.chat.say('registra il pistacchio senza ordine');
    show('Chat · sotto la domanda dell\'ordine: «registra il pistacchio senza ordine»', body(unknown));
    expect(body(unknown)).toBe('Quale prodotto è arrivato senza ordine? Scrivimi il nome com\'è nel catalogo e la quantità.');
    expect(body(await w.chat.tap(againButton))).toBe(stale);
    const three = await w.chat.say('3 kg');
    show('Chat · risposta «3 kg» (dopo il prodotto sconosciuto)', body(three));
    expect(body(three)).toBe('Quale prodotto è arrivato senza ordine (3 kg)? Scrivimi il nome com\'è nel catalogo.');
    const threeButter = await w.chat.say('3 kg di burro');
    show('Chat · risposta «3 kg di burro»', body(threeButter));
    expect(body(threeButter)).toContain('Arrivo senza ordine · Burro');
    expect(body(threeButter)).not.toMatch(/Arrivo di Burro|Ordine a Bianchi|Registra 3 kg/);
    expect(await openWrites('receipts.record')).toBe(0);
    await w.chat.tap(verbId(threeButter, 'cancel'));

    // Un prodotto sconosciuto con la quantità, con DUE domande sull'ordine aperte (farina, 20 kg ordinati e nessuno
    // arrivato, ne arrivano 25; poi il burro): si dice che manca, e si chiudono entrambe. Né «3 kg» né i loro pulsanti
    // caricano merce su un ordine.
    const flourBefore = await facts('farina');
    const flour = await w.chat.say('sono arrivati 25 kg di farina');
    show('Chat · farina: 20 kg ordinati, arrivati 25 kg', body(flour));
    expect(body(flour)).toContain('Quanto registro su quest\'ordine? Al massimo 20 kg.');
    const flourButton = titleId(flour, '20 kg');
    const third = await w.chat.say('sono arrivati 7 kg di burro');
    expect(body(third)).toContain('Quanto registro su quest\'ordine? Al massimo 4 kg.');
    const thirdButton = titleId(third, '4 kg');
    const pistachio = await w.chat.say('3 kg di pistacchio');
    show('Chat · sotto due domande sull\'ordine: «3 kg di pistacchio»', body(pistachio));
    expect(body(pistachio)).toMatch(/^Non trovo «3 kg di pistacchio» tra i prodotti del gestionale\./);
    const after = await w.chat.say('3 kg');
    show('Chat · risposta «3 kg» (dopo «3 kg di pistacchio»)', body(after));
    expect(body(after)).not.toMatch(/Arrivo di Burro|Arrivo di Farina|Registra 3 kg|Arrivo senza ordine/);
    expect(hasConfirm(after)).toBe(false);
    expect(body(await w.chat.tap(thirdButton))).toBe(stale);
    expect(body(await w.chat.tap(flourButton))).toBe(stale);

    // In tutto il percorso: nessun movimento, l'ordine resta a 6, la farina com'era, nessuna proposta aperta.
    expect(await openWrites()).toBe(0);
    expect(await facts('burro')).toEqual(before);
    expect(await facts('farina')).toEqual(flourBefore);
  });

  it('dopo un prodotto sconosciuto in qualunque frase, o un messaggio non capito, nulla va sull\'ordine; un altro fornitore non è la risposta', async () => {
    expect(await receivedFromSite(orders.burro.orderId, 6)).toBe('partial');
    const before = await facts('burro');
    expect(before.orderReceived).toBe(6);
    for (const said of ['da ordinare: 3 kg di pistacchio', 'è arrivato il pistacchio', 'pistacchio']) {
      const asked = await w.chat.say('sono arrivati 7 kg di burro');
      expect(body(asked)).toContain('Quanto registro su quest\'ordine? Al massimo 4 kg.');
      const button = titleId(asked, '4 kg');
      const reply = await w.chat.say(said);
      show(`Chat · sotto la domanda dell'ordine: «${said}»`, body(reply));
      if (said !== 'pistacchio') expect(body(reply), said).toMatch(/^Non trovo «(?:3 kg di )?pistacchio» tra i prodotti del gestionale\./);
      expect(await openQuestions(), said).toBe(0);
      const after = await w.chat.say('3 kg');
      show(`Chat · risposta «3 kg» (dopo «${said}»)`, body(after));
      expect(body(after), said).not.toMatch(/Arrivo di Burro|Registra 3 kg|Ordine a Bianchi/);
      expect(hasConfirm(after), said).toBe(false);
      expect(body(await w.chat.tap(button)), said).toBe(STALE);
      expect(await facts('burro'), said).toEqual(before);
    }

    // La domanda è sull'ordine a Bianchi: «4 kg da Molino» non è la risposta, nulla si prepara su quell'ordine.
    const asked = await w.chat.say('sono arrivati 7 kg di burro');
    const other = await w.chat.say('4 kg da Molino');
    show('Chat · sotto la domanda dell\'ordine a Bianchi: «4 kg da Molino»', body(other));
    expect(body(other)).not.toMatch(/Registra 4 kg|Arrivo di Burro|Ordine a Bianchi/);
    expect(hasConfirm(other)).toBe(false);
    expect(await openWrites()).toBe(0);
    expect(await facts('burro')).toEqual(before);
    // Messaggio non capito: la domanda è chiusa, il suo pulsante non vale più.
    expect(await openQuestions()).toBe(0);
    expect(body(await w.chat.tap(titleId(asked, '4 kg')))).toBe(STALE);
    expect(await facts('burro')).toEqual(before);
  });

  it('prova di accettazione, nell\'ordine del turno: due riepiloghi, poi le due conferme → 4 kg sull\'ordine e 3 kg senza ordine, due movimenti', async () => {
    expect(await receivedFromSite(orders.burro.orderId, 6)).toBe('partial');
    const start = await facts('burro');
    expect(start).toMatchObject({ orderReceived: 6, orderStatus: 'partial', orderReceipts: 1 });
    const known = await butterMovementIds();
    const unchanged = async (step: string, writes = 0) => {
      expect(await facts('burro'), step).toEqual(start);
      expect(await openWrites(), step).toBe(writes);
    };

    const over = await w.chat.say('sono arrivati 7 kg di burro');
    show('Prova · «sono arrivati 7 kg di burro»', body(over));
    expect(body(over)).toContain('Ordinati: 10 kg · già arrivati: 6 kg · restano attesi: 4 kg');
    expect(body(over)).toContain('Quanto registro su quest\'ordine? Al massimo 4 kg.');
    const buttonA = titleId(over, '4 kg');
    await unchanged('domanda sull\'ordine');

    // 1. Una quantità alla volta, con il residuo vero nell'esempio. Nessuna proposta, nessun movimento.
    const split = await w.chat.say('4 kg sull\'ordine e il resto senza ordine');
    show('Prova · «4 kg sull\'ordine e il resto senza ordine»', body(split));
    expect(body(split)).toBe('Una quantità alla volta: quanto registro su quest\'ordine (ad esempio «4 kg»)? La merce in più scrivimela a parte, ad esempio «3 kg senza ordine».');
    expect(hasConfirm(split)).toBe(false);
    const buttonB = titleId(split, '4 kg');
    await unchanged('una quantità alla volta');

    // 2. «sull'ordine 4 kg»: il riepilogo con prodotto, quantità e ordine; il solo testo non muove la giacenza.
    const onOrder = await w.chat.say('sull\'ordine 4 kg');
    show('Prova · «sull\'ordine 4 kg»', body(onOrder));
    expect(body(onOrder)).toContain('Arrivo di Burro');
    expect(body(onOrder)).toMatch(/Ordine a Bianchi Latticini/);
    expect(body(onOrder)).toContain('Ordinati: 10 kg · già arrivati: 6 kg');
    expect(body(onOrder)).toContain('Arrivati adesso: 4 kg');
    expect(buttonsOf(onOrder).buttons.map((b) => b.title)).toEqual(['Registra 4 kg', 'Correggi', 'Annulla']);
    expect(await openWrites('receipts.record')).toBe(1);
    await unchanged('riepilogo sull\'ordine', 1);
    const confirmOrder = verbId(onOrder, 'confirm');

    // 3. La riga del sito a domanda chiusa: il prodotto manca, si chiede quale. Il riepilogo sull'ordine resta com'è.
    const closed = await w.chat.say('registra la merce in più in un ricevimento senza ordine');
    show('Prova · a domanda chiusa: «registra la merce in più in un ricevimento senza ordine»', body(closed));
    expect(body(closed)).toBe('Quale prodotto è arrivato senza ordine? Scrivimi il nome com\'è nel catalogo e la quantità.');
    expect(hasConfirm(closed)).toBe(false);
    // I pulsanti delle domande superate non caricano nulla sull'ordine.
    for (const [name, id] of [['A', buttonA], ['B', buttonB]] as const) {
      const tapped = await w.chat.tap(id);
      show(`Prova · vecchio pulsante «4 kg» (${name})`, body(tapped));
      expect(body(tapped)).toBe(STALE);
    }
    await unchanged('vecchi pulsanti', 1);
    // Un prodotto sconosciuto non è la risposta: si dice, e la domanda resta per il prodotto giusto.
    const pistachio = await w.chat.say('3 kg di pistacchio');
    show('Prova · «3 kg di pistacchio»', body(pistachio));
    expect(body(pistachio)).toMatch(/^Non trovo «3 kg di pistacchio» tra i prodotti del gestionale\./);
    const loose = await w.chat.say('3 kg di burro');
    show('Prova · «3 kg di burro»', body(loose));
    expect(body(loose)).toContain('Arrivo senza ordine · Burro');
    expect(body(loose)).toContain('Arrivati: 3 kg · fornitore Bianchi Latticini');
    expect(body(loose)).not.toMatch(/Arrivo di Burro|Ordine a Bianchi|Registra 3 kg/);
    expect(buttonsOf(loose).buttons.map((b) => b.title)).toEqual(['Carica 3 kg', 'Correggi', 'Annulla']);
    expect(body(loose)).toContain(`Magazzino: prima ${start.stock} kg, dopo ${(start.stock ?? 0) + 3} kg`);
    // Due riepiloghi aperti, nessun movimento: il solo testo non muove nulla.
    expect(await openWrites('receipts.record_without_order')).toBe(1);
    await unchanged('due riepiloghi', 2);
    const confirmLoose = verbId(loose, 'confirm');

    // 4a. La prima conferma, con un doppio tocco: un solo esito, un movimento.
    const orderDone = await confirmTwice(confirmOrder, 'Registra 4 kg');
    expect(orderDone).toMatch(/Burro: 4 kg caricati a magazzino\./);
    expect(orderDone).toMatch(/Ordine a Bianchi Latticini: arrivati 10 kg di 10 kg · riga completa\./);
    const ordered = await facts('burro');
    // Il carico va sul ricevimento dell'ordine già aperto dal sito (nessun ricevimento nuovo dell'ordine).
    expect(ordered).toEqual({ ...start, movements: start.movements + 1, orderReceived: 10, orderStatus: 'received', stock: (start.stock ?? 0) + 4 });

    // 4b. Il riepilogo senza ordine diceva la giacenza di prima del carico: con un doppio tocco non si applica la versione
    // vecchia, si mostra quella aggiornata con un pulsante nuovo. Nessun movimento in questo passaggio.
    const from = w.chat.outbox.length;
    await Promise.all([w.chat.tap(confirmLoose), w.chat.tap(confirmLoose)]);
    const refreshed = w.chat.outbox.slice(from);
    show('Prova · conferma «Carica 3 kg» del riepilogo preparato prima del carico (doppio tocco)', body(refreshed));
    expect(refreshed.filter((m) => /Sto già eseguendo|Pulsante superato|Già fatto/.test(m.body))).toHaveLength(1);
    expect(body(refreshed)).toContain('Dopo il mio riepilogo qualcosa è cambiato nel gestionale: non ho applicato la versione vecchia. Questa è quella aggiornata:');
    expect(body(refreshed)).toContain('Arrivo senza ordine · Burro');
    expect(body(refreshed)).toContain(`Magazzino: prima ${ordered.stock} kg, dopo ${(ordered.stock ?? 0) + 3} kg`);
    expect(buttonsOf(refreshed).buttons.map((b) => b.title)).toEqual(['Carica 3 kg', 'Correggi', 'Annulla']);
    const confirmFresh = verbId(refreshed, 'confirm');
    expect(confirmFresh).not.toBe(confirmLoose);
    expect(await facts('burro')).toEqual(ordered);
    expect(await openWrites()).toBe(1);

    // 4c. La seconda conferma, sul riepilogo aggiornato, con un doppio tocco: un solo esito, un movimento.
    const loaded = await confirmTwice(confirmFresh, 'Carica 3 kg (aggiornato)');
    expect(loaded).toMatch(/Burro: 3 kg caricati a magazzino \(senza ordine\)\./);
    const end = await facts('burro');
    expect(end).toEqual({
      ...start, movements: start.movements + 2, stock: (start.stock ?? 0) + 7, orderReceived: 10, orderStatus: 'received',
      looseReceipts: start.looseReceipts + 1,
    });
    // Le conferme ripetute più tardi: nessun movimento in più.
    for (const [id, label, reply] of [
      [confirmOrder, 'Registra 4 kg', /^Già fatto, non lo ripeto\./],
      // Il riepilogo aggiornato è la stessa proposta: il suo vecchio pulsante risponde con la stessa ricevuta.
      [confirmLoose, 'Carica 3 kg (riepilogo vecchio)', /^Già fatto, non lo ripeto\./],
      [confirmFresh, 'Carica 3 kg (aggiornato)', /^Già fatto, non lo ripeto\./],
    ] as const) {
      const repeated = await w.chat.tap(id);
      show(`Prova · conferma «${label}» ripetuta`, body(repeated));
      expect(body(repeated), label).toMatch(reply);
    }
    expect(await facts('burro')).toEqual(end);
    expect(await openWrites()).toBe(0);

    // I dati: due movimenti nuovi sul burro, 4 kg e 3 kg; solo quello da 4 kg è del ricevimento dell'ordine.
    const rows = await butterMovementsSince(known);
    show('Prova · movimenti nuovi sul burro', JSON.stringify(rows, null, 2));
    const base = start.stock ?? 0;
    expect(rows).toEqual([
      { quantity: 4, type: 'purchase_receipt', reference: 'purchase_receipt', before: base, after: base + 4, order: orders.burro.orderId, orderLine: orders.burro.orderLineId, receipt: 'completed' },
      { quantity: 3, type: 'purchase_receipt', reference: 'purchase_receipt', before: base + 4, after: base + 7, order: null, orderLine: null, receipt: 'completed' },
    ]);
    // Nessuna bozza d'ordine è nata in tutto il percorso.
    expect(end.purchaseOrders).toBe(start.purchaseOrders);
  });

  it('la stessa prova nell\'ordine naturale, su un nuovo ordine di burro: ogni riepilogo confermato appena mostrato', async () => {
    expect(await receivedFromSite(orders.burro.orderId, 6)).toBe('partial');
    const start = await facts('burro');
    expect(start).toMatchObject({ orderReceived: 6, orderStatus: 'partial', orderReceipts: 1 });
    const known = await butterMovementIds();

    const over = await w.chat.say('sono arrivati 7 kg di burro');
    show('Naturale · «sono arrivati 7 kg di burro»', body(over));
    expect(body(over)).toContain('Quanto registro su quest\'ordine? Al massimo 4 kg.');
    const split = await w.chat.say('4 kg sull\'ordine e il resto senza ordine');
    expect(body(split)).toBe('Una quantità alla volta: quanto registro su quest\'ordine (ad esempio «4 kg»)? La merce in più scrivimela a parte, ad esempio «3 kg senza ordine».');
    const onOrder = await w.chat.say('4 kg per l\'ordine');
    show('Naturale · «4 kg per l\'ordine»', body(onOrder));
    expect(body(onOrder)).toContain('Arrivati adesso: 4 kg');
    expect(buttonsOf(onOrder).buttons.map((b) => b.title)).toEqual(['Registra 4 kg', 'Correggi', 'Annulla']);
    expect(await facts('burro')).toEqual(start);
    const orderDone = await confirmTwice(verbId(onOrder, 'confirm'), 'Registra 4 kg (naturale)');
    expect(orderDone).toMatch(/Ordine a Bianchi Latticini: arrivati 10 kg di 10 kg · riga completa\./);
    const ordered = await facts('burro');
    expect(ordered).toEqual({ ...start, movements: start.movements + 1, orderReceived: 10, orderStatus: 'received', stock: (start.stock ?? 0) + 4 });

    const closed = await w.chat.say('registra la merce in più in un ricevimento senza ordine');
    expect(body(closed)).toBe('Quale prodotto è arrivato senza ordine? Scrivimi il nome com\'è nel catalogo e la quantità.');
    const loose = await w.chat.say('3 kg di burro');
    show('Naturale · «3 kg di burro»', body(loose));
    expect(body(loose)).toContain(`Magazzino: prima ${ordered.stock} kg, dopo ${(ordered.stock ?? 0) + 3} kg`);
    expect(await facts('burro')).toEqual(ordered);
    const loaded = await confirmTwice(verbId(loose, 'confirm'), 'Carica 3 kg (naturale)');
    expect(loaded).toMatch(/Burro: 3 kg caricati a magazzino \(senza ordine\)\./);
    const end = await facts('burro');
    expect(end).toEqual({
      ...start, movements: start.movements + 2, stock: (start.stock ?? 0) + 7, orderReceived: 10, orderStatus: 'received',
      looseReceipts: start.looseReceipts + 1,
    });
    expect(await openWrites()).toBe(0);
    const base = start.stock ?? 0;
    expect(await butterMovementsSince(known)).toEqual([
      { quantity: 4, type: 'purchase_receipt', reference: 'purchase_receipt', before: base, after: base + 4, order: orders.burro.orderId, orderLine: orders.burro.orderLineId, receipt: 'completed' },
      { quantity: 3, type: 'purchase_receipt', reference: 'purchase_receipt', before: base + 4, after: base + 7, order: null, orderLine: null, receipt: 'completed' },
    ]);
  });

  it('un nome che vale più ingredienti: si sceglie fra quelli esistenti, sempre senza ordine', async () => {
    const add = (name: string) => w.site(async () => (await catalog.createIngredient({ name, unit: 'kg', supplierId: null, unitPrice: '9' })).id);
    const chocolate = { dark: await add('Cioccolato fondente'), white: await add('Cioccolato bianco') };
    const movements = await count(w, 'inventory_movements');
    const loose = await count(w, 'purchase_receipts', (q) => q.is('purchase_order_id', null));
    // Le opzioni nell'ordine del catalogo: qui si confrontano come insieme.
    const choices = (messages: Awaited<ReturnType<World['chat']['say']>>) => buttonsOf(messages).buttons.map((b) => b.title);
    const both = ['Cioccolato bianco', 'Cioccolato fondente'];

    // A domanda chiusa, con la quantità.
    const closed = await w.chat.say('registra 3 kg di cioccolato senza ordine');
    show('Ambiguo · «registra 3 kg di cioccolato senza ordine»', body(closed));
    expect(body(closed)).toContain('«cioccolato»: quale ingrediente intendi?');
    expect([...choices(closed)].sort()).toEqual(both);
    const dark = await w.chat.tap(titleId(closed, 'Cioccolato fondente'));
    show('Ambiguo · scelto «Cioccolato fondente»', body(dark));
    expect(body(dark)).toContain('Arrivo senza ordine · Cioccolato fondente');
    expect(body(dark)).toContain('Arrivati: 3 kg');
    expect(choices(dark)[0]).toBe('Carica 3 kg');
    await w.chat.tap(verbId(dark, 'cancel'));

    // Sotto la domanda del prodotto: il nome da solo, poi la quantità chiesta in chiaro.
    expect(body(await w.chat.say('registra la merce in più in un ricevimento senza ordine'))).toBe('Quale prodotto è arrivato senza ordine? Scrivimi il nome com\'è nel catalogo e la quantità.');
    const which = await w.chat.say('cioccolato');
    show('Ambiguo · sotto la domanda del prodotto: «cioccolato»', body(which));
    expect(body(which)).toContain('«cioccolato»: quale ingrediente intendi?');
    expect([...choices(which)].sort()).toEqual(both);
    const white = await w.chat.tap(titleId(which, 'Cioccolato bianco'));
    show('Ambiguo · scelto «Cioccolato bianco»', body(white));
    expect(body(white)).toBe('Quanti kg di Cioccolato bianco registro senza ordine?');
    const three = await w.chat.say('3 kg');
    show('Ambiguo · risposta «3 kg»', body(three));
    expect(body(three)).toContain('Arrivo senza ordine · Cioccolato bianco');
    expect(choices(three)[0]).toBe('Carica 3 kg');
    await w.chat.tap(verbId(three, 'cancel'));

    // Sotto la domanda del prodotto con la quantità già detta («2 kg senza ordine»), poi il nome ambiguo.
    expect(body(await w.chat.say('2 kg senza ordine'))).toBe('Quale prodotto è arrivato senza ordine (2 kg)? Scrivimi il nome com\'è nel catalogo.');
    const later = await w.chat.say('cioccolato');
    expect([...choices(later)].sort()).toEqual(both);
    const picked = await w.chat.tap(titleId(later, 'Cioccolato fondente'));
    show('Ambiguo · «2 kg senza ordine», «cioccolato», scelto «Cioccolato fondente»', body(picked));
    expect(body(picked)).toContain('Arrivo senza ordine · Cioccolato fondente');
    expect(body(picked)).toContain('Arrivati: 2 kg');
    await w.chat.tap(verbId(picked, 'cancel'));

    // Nessun movimento, nessun ricevimento, nessuna proposta aperta; nessun ordine toccato (i cioccolati non ne hanno).
    expect(await count(w, 'inventory_movements')).toBe(movements);
    expect(await count(w, 'purchase_receipts', (q) => q.is('purchase_order_id', null))).toBe(loose);
    expect(await openWrites()).toBe(0);
    expect(await openQuestions()).toBe(0);
    expect(await stockOf(w, chocolate.dark)).toBeFalsy();
    expect(await stockOf(w, chocolate.white)).toBeFalsy();
  });
});

const STALE = 'Pulsante superato: usa quelli dell\'ultimo messaggio.';

/** Due tocchi insieme sullo stesso pulsante di conferma: un solo esito, l'altro «Sto già eseguendo» (o «Già fatto»). */
async function confirmTwice(id: string, label: string): Promise<string> {
  const from = w.chat.outbox.length;
  await Promise.all([w.chat.tap(id), w.chat.tap(id)]);
  const replies = w.chat.outbox.slice(from).map((m) => m.body);
  show(`Prova · conferma «${label}» (doppio tocco)`, replies.join('\n---\n'));
  expect(replies.filter((t) => /Sto già eseguendo|Già fatto/.test(t)), label).toHaveLength(1);
  return replies.join('\n');
}

/** I movimenti del burro già presenti: la prova guarda solo quelli nuovi. */
async function butterMovementIds(): Promise<Set<string>> {
  const { data, error } = await w.db.from('inventory_movements').select('id').eq('organization_id', w.orgId).eq('ingredient_product_id', w.ingredients.burro);
  if (error) throw new Error(error.message);
  return new Set((data as { id: string }[]).map((m) => m.id));
}

/** I movimenti nuovi del burro, con il ricevimento e la riga d'ordine a cui sono collegati (se ce l'hanno). */
async function butterMovementsSince(known: Set<string>) {
  const { data: moved, error } = await w.db.from('inventory_movements').select('id, quantity_delta, movement_type, reference_type, reference_id, qty_before, qty_after')
    .eq('organization_id', w.orgId).eq('ingredient_product_id', w.ingredients.burro).order('created_at', { ascending: true });
  if (error) throw new Error(error.message);
  const fresh = (moved as { id: string; quantity_delta: number; movement_type: string; reference_type: string; reference_id: string; qty_before: number; qty_after: number }[])
    .filter((m) => !known.has(m.id));
  const ids = fresh.map((m) => m.reference_id);
  const { data: receiptRows, error: receiptError } = await w.db.from('purchase_receipts').select('id, purchase_order_id, status').in('id', ids);
  if (receiptError) throw new Error(receiptError.message);
  const { data: lineRows, error: lineError } = await w.db.from('purchase_receipt_lines').select('receipt_id, order_line_item_id').in('receipt_id', ids)
    .eq('product_id', w.ingredients.burro);
  if (lineError) throw new Error(lineError.message);
  const receiptOf = (id: string) => (receiptRows as { id: string; purchase_order_id: string | null; status: string }[]).find((r) => r.id === id);
  const lineOf = (id: string) => (lineRows as { receipt_id: string; order_line_item_id: string | null }[]).find((l) => l.receipt_id === id);
  return fresh.map((m) => ({
    quantity: Number(m.quantity_delta), type: m.movement_type, reference: m.reference_type,
    before: Number(m.qty_before), after: Number(m.qty_after),
    order: receiptOf(m.reference_id)?.purchase_order_id ?? null, orderLine: lineOf(m.reference_id)?.order_line_item_id ?? null,
    receipt: receiptOf(m.reference_id)?.status ?? null,
  }));
}
