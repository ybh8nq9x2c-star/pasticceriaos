// Chat · merce arrivata su un ordine OLTRE il residuo effettivo: residuo ed eccedenza prima di ogni conferma.
// Motore, registro, servizi, RPC complete_purchase_receipt, RLS e trigger veri sullo stack Supabase locale; solo dati
// @example.test. Il caso è quello del riquadro DDT (29), detto in chat:
//  · ordine di 20 kg di farina, 12 già ricevuti dal sito (parziale vero). «Sono arrivati 10 kg» → 8 attesi, 2 kg in
//    eccesso: nessuna proposta di conferma (sarebbe rifiutata, P0046), la domanda della quantità con il residuo come
//    risposta pronta; magazzino, ordine e ricevimento restano quelli. «8 kg» → il riepilogo di sempre, e la conferma
//    (anche con doppio tap) fa UN movimento e chiude la riga;
//  · il residuo cambia fra il riepilogo e la conferma (un collega riceve dal sito): il riesame alla conferma non
//    applica la versione vecchia e mostra il nuovo residuo; il controllo dentro `apply` (chiamata diretta del registro,
//    senza riesame) rifiuta prima di scrivere la riga; in entrambi i casi non entra nulla;
//  · la merce in più: «2 kg senza ordine» sotto la domanda va in un ricevimento senza ordine (l'ordine non cambia);
//    a riga completa «sono arrivati 2 kg» offre «Carica senza ordine»;
//  · la prova del turno sul burro (10 kg ordinati, 6 già ricevuti, ne arrivano 7): «4 kg sull'ordine e il resto senza
//    ordine» non diventa nulla, si richiede una quantità alla volta con il residuo vero nell'esempio («4 kg», «3 kg senza
//    ordine»); alla domanda «Quanto registro su quest'ordine?» valgono «4 kg», «4 kg su quest'ordine», «4 kg per
//    l'ordine», «sull'ordine 4 kg»: ciascuna mostra il riepilogo (prodotto, quantità, ordine) e da sola non muove nulla;
//  · due ordini aperti: l'ordine scelto resta quello anche dopo la domanda; un messaggio su altro (un ordine di burro)
//    non è la risposta e si serve da solo.
import { beforeEach, describe, expect, it } from 'vitest';
import * as goodsReceipts from '@/modules/goods-receipts/service';
import * as ordering from '@/modules/ordering/service';
import { loadCatalog } from '../catalog';
import type { ActionContext } from '../contract';
import { applyWrite, previewWrite } from '../registry';
import { listMyProposals } from '../site';
import { body, buttonsOf, count, createWorld, stockOf, titleId, verbId, type World } from './world';

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
/** Il testo intero di una risposta nel registro della prova: è la risposta OSSERVATA, non ricostruita dalle attese. */
const show = (label: string, text: string) => { console.info(`\n── ${label} ──\n${text}\n── fine ──`); };

let w: World;
// Dal controllo dei doppioni (126), il carico libero di un caso è un precedente reale per il successivo.
beforeEach(async () => { w = await createWorld('arrivo-oltre'); }, 120_000);

async function sentOrder(quantity: number, product: 'farina' | 'burro' = 'farina'): Promise<{ orderId: string; orderLineId: string }> {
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

/** Ciò che un arrivo non confermato non deve toccare: movimenti, ordine, giacenza, ricevimenti e loro righe. */
async function facts(orderId: string, orderLineId: string, ingredientId: string = w.ingredients.farina) {
  const line = await w.db.from('order_line_items').select('quantity_received').eq('id', orderLineId).single();
  if (line.error) throw new Error(line.error.message);
  const order = await w.db.from('purchase_orders').select('status').eq('id', orderId).single();
  if (order.error) throw new Error(order.error.message);
  const receipts = await w.db.from('purchase_receipts').select('id').eq('purchase_order_id', orderId);
  if (receipts.error) throw new Error(receipts.error.message);
  const ids = (receipts.data as { id: string }[]).map((r) => r.id);
  const lines = ids.length === 0 ? { data: [], error: null } : await w.db.from('purchase_receipt_lines').select('qty_received, qty_posted').in('receipt_id', ids);
  if (lines.error) throw new Error(lines.error.message);
  const rows = lines.data as { qty_received: number; qty_posted: number }[];
  return {
    movements: await count(w, 'inventory_movements'),
    orderReceived: Number((line.data as { quantity_received: number | null }).quantity_received ?? 0),
    orderStatus: (order.data as { status: string }).status,
    stock: await stockOf(w, ingredientId),
    receipts: ids.length,
    lineReceived: rows.reduce((sum, r) => sum + Number(r.qty_received), 0),
    linePosted: rows.reduce((sum, r) => sum + Number(r.qty_posted), 0),
  };
}
/** Proposte di scrittura ancora confermabili (in chat o dalla coda del sito). */
const openWrites = () => count(w, 'whatsapp_proposals', (q) => q.eq('kind', 'write').eq('status', 'open'));
const hasConfirm = (messages: Awaited<ReturnType<World['chat']['say']>>) =>
  messages.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.id.endsWith(':confirm')));

describe('chat · arrivo su un ordine oltre il residuo effettivo', () => {
  it('20 kg ordinati, 12 già ricevuti: con 10 kg il residuo e i 2 kg in eccesso, nessuna conferma e nessun effetto; con 8 kg un solo movimento', async () => {
    const { orderId, orderLineId } = await sentOrder(20);
    expect(await receivedFromSite(orderId, 12)).toBe('partial');
    const before = await facts(orderId, orderLineId);
    expect(before).toMatchObject({ orderReceived: 12, lineReceived: 12, linePosted: 12, receipts: 1 });

    const over = await w.chat.say('sono arrivati 10 kg di farina');
    show('Chat · 20 kg ordinati, 12 già ricevuti, arrivati 10 kg', body(over));
    const text = body(over);
    expect(text).toContain('Ordinati: 20 kg · già arrivati: 12 kg · restano attesi: 8 kg');
    // La frase del riepilogo del sito (review.overResidualText), con il prodotto davanti.
    expect(text).toContain('Farina 00 · Ricevuti 10 kg, 2 kg oltre il residuo dell\'ordine.');
    expect(text).toContain('Così la conferma verrebbe rifiutata e non entrerebbe nulla: non la preparo.');
    expect(text).toContain('Correggi la quantità, oppure registra la merce in più in un ricevimento senza ordine.');
    expect(text).toContain('Quanto registro su quest\'ordine? Al massimo 8 kg.');
    expect(text).not.toMatch(/Registra 10 kg|in più dell'ordinato/);
    // Nessuna proposta destinata al rifiuto: niente «Registra», solo la risposta pronta alla domanda.
    expect(hasConfirm(over)).toBe(false);
    expect(buttonsOf(over).buttons.map((b) => b.title)).toEqual(['8 kg']);
    expect(await openWrites()).toBe(0);
    expect(await w.site(() => listMyProposals())).toEqual([]);
    expect(await facts(orderId, orderLineId)).toEqual(before);

    // «8 kg»: la stessa domanda del quadro dell'arrivo, sullo stesso ordine → il riepilogo normale.
    const fixed = await w.chat.say('8 kg');
    show('Chat · risposta «8 kg»', body(fixed));
    expect(buttonsOf(fixed).buttons.map((b) => b.title)).toEqual(['Registra 8 kg', 'Correggi', 'Annulla']);
    expect(body(fixed)).toMatch(/Ordinati: 20 kg · già arrivati: 12 kg/);
    expect(body(fixed)).toMatch(/Arrivati adesso: 8 kg/);
    expect(body(fixed)).toMatch(/Con questo arrivo la riga è completa\./);
    expect(await facts(orderId, orderLineId)).toEqual(before);

    const confirm = verbId(fixed, 'confirm');
    const from = w.chat.outbox.length;
    await Promise.all([w.chat.tap(confirm), w.chat.tap(confirm)]);
    const replies = w.chat.outbox.slice(from).map((m) => m.body);
    show('Chat · conferma di 8 kg (doppio tap)', replies.join('\n---\n'));
    expect(replies.filter((t) => /Sto già eseguendo|Già fatto/.test(t))).toHaveLength(1);
    expect(replies.join('\n')).toMatch(/Farina 00: 8 kg caricati a magazzino\./);
    expect(await facts(orderId, orderLineId)).toMatchObject({
      movements: before.movements + 1, orderReceived: 20, orderStatus: 'received', stock: (before.stock ?? 0) + 8,
      lineReceived: 20, linePosted: 20,
    });
    // Il movimento è uno solo, di 8 kg, sulla farina.
    const { data: moved, error } = await w.db.from('inventory_movements').select('quantity_delta, ingredient_product_id')
      .eq('organization_id', w.orgId).eq('ingredient_product_id', w.ingredients.farina).order('created_at', { ascending: false }).limit(2);
    if (error) throw new Error(error.message);
    expect(Number((moved as { quantity_delta: number }[])[0].quantity_delta)).toBe(8);
    expect(await openWrites()).toBe(0);

    // La merce in più non entra sull'ordine: a riga completa l'arrivo offre il ricevimento senza ordine.
    const extra = await w.chat.say('sono arrivati 2 kg di farina');
    show('Chat · a riga completa, arrivati altri 2 kg', body(extra));
    expect(body(extra)).toMatch(/Non trovo un ordine aperto che aspetti Farina 00\. È merce arrivata senza ordine\?/);
    expect(buttonsOf(extra).buttons.map((b) => b.title)).toEqual(['Carica senza ordine']);
    const loose = await w.chat.tap(titleId(extra, 'Carica senza ordine'));
    expect(buttonsOf(loose).buttons[0].title).toBe('Carica 2 kg');
    const done = await facts(orderId, orderLineId);
    await w.chat.tap(verbId(loose, 'confirm'));
    expect(await facts(orderId, orderLineId)).toMatchObject({ movements: done.movements + 1, orderReceived: 20, stock: (done.stock ?? 0) + 2, receipts: done.receipts });
  });

  it('il residuo cambia fra il riepilogo e la conferma: la versione vecchia non si applica, si vede il nuovo residuo', async () => {
    const { orderId, orderLineId } = await sentOrder(20);
    expect(await receivedFromSite(orderId, 12)).toBe('partial');
    // Con il pulsante della risposta pronta, invece di scriverla.
    const over = await w.chat.say('arrivati 10 kg di farina');
    expect(buttonsOf(over).buttons.map((b) => b.title)).toEqual(['8 kg']);
    const summary = await w.chat.tap(titleId(over, '8 kg'));
    expect(buttonsOf(summary).buttons[0].title).toBe('Registra 8 kg');

    // Un collega riceve altri 2 kg dal sito: il residuo passa da 8 a 6.
    expect(await receivedFromSite(orderId, 14)).toBe('partial');
    const before = await facts(orderId, orderLineId);
    expect(before).toMatchObject({ orderReceived: 14, linePosted: 14 });

    const stale = await w.chat.tap(verbId(summary, 'confirm'));
    show('Chat · conferma dopo il cambio di residuo (8 kg su 6 attesi)', body(stale));
    expect(body(stale)).toContain('Dopo il mio riepilogo qualcosa è cambiato nel gestionale: non ho applicato la versione vecchia.');
    expect(body(stale)).toContain('Ordinati: 20 kg · già arrivati: 14 kg · restano attesi: 6 kg');
    expect(body(stale)).toContain('Farina 00 · Ricevuti 8 kg, 2 kg oltre il residuo dell\'ordine.');
    expect(hasConfirm(stale)).toBe(false);
    expect(buttonsOf(stale).buttons.map((b) => b.title)).toEqual(['6 kg']);
    expect(await facts(orderId, orderLineId)).toEqual(before);
    expect(await openWrites()).toBe(0);

    // Il nuovo residuo si registra come sempre: un movimento, riga completa.
    const six = await w.chat.tap(titleId(stale, '6 kg'));
    await w.chat.tap(verbId(six, 'confirm'));
    expect(await facts(orderId, orderLineId)).toMatchObject({ movements: before.movements + 1, orderReceived: 20, orderStatus: 'received', stock: (before.stock ?? 0) + 6 });
  });

  it('controllo del server dentro `apply`: residuo cambiato dopo l\'anteprima → rifiuto prima di scrivere, nulla a magazzino', async () => {
    const { orderId, orderLineId } = await sentOrder(20);
    expect(await receivedFromSite(orderId, 12)).toBe('partial');
    const ctx: ActionContext = await w.channel(async () => ({
      today: today(), now: new Date(), userId: w.ownerId, organizationId: w.orgId, catalog: await loadCatalog(), source: null, requestKey: crypto.randomUUID(),
    }));
    const payload = {
      orderId, supplierId: w.suppliers.molino, ingredientProductId: w.ingredients.farina, receivedQty: 8, unit: 'kg',
      saidExpected: null, lotNumber: null, expiryDate: null, restNote: null,
    };
    const prepared = await w.channel(() => previewWrite('receipts.record', payload, 'owner', ctx));
    expect(prepared.result.kind).toBe('ready');
    if (prepared.result.kind !== 'ready') return;
    const resolved = prepared.result.resolved;

    expect(await receivedFromSite(orderId, 14)).toBe('partial');
    const before = await facts(orderId, orderLineId);
    await expect(w.channel(() => applyWrite('receipts.record', resolved, 'owner', ctx))).rejects.toThrow(
      'Nel frattempo il residuo dell\'ordine è cambiato: Farina 00 · Ricevuti 8 kg, 2 kg oltre il residuo dell\'ordine. Non ho caricato nulla: riscrivimi l\'arrivo con la quantità giusta.',
    );
    // Nessuna riga in bozza oltre il residuo, nessun movimento, ordine e giacenza fermi.
    expect(await facts(orderId, orderLineId)).toEqual(before);
    // Lo stesso arrivo con la quantità giusta, dallo stesso registro, entra una volta.
    const right = await w.channel(() => previewWrite('receipts.record', { ...payload, receivedQty: 6 }, 'owner', ctx));
    if (right.result.kind !== 'ready') throw new Error(`atteso un riepilogo: ${right.result.kind}`);
    const rightResolved = right.result.resolved;
    await w.channel(() => applyWrite('receipts.record', rightResolved, 'owner', ctx));
    expect(await facts(orderId, orderLineId)).toMatchObject({ movements: before.movements + 1, orderReceived: 20, orderStatus: 'received' });
  });

  it('«2 kg senza ordine» sotto la domanda: ricevimento senza ordine, l\'ordine resta a 12; poi gli 8 sull\'ordine', async () => {
    const { orderId, orderLineId } = await sentOrder(20);
    expect(await receivedFromSite(orderId, 12)).toBe('partial');
    const over = await w.chat.say('sono arrivati 10 kg di farina');
    expect(hasConfirm(over)).toBe(false);
    const before = await facts(orderId, orderLineId);
    const looseReceipts = () => count(w, 'purchase_receipts', (q) => q.is('purchase_order_id', null));
    const looseBefore = await looseReceipts();

    const loose = await w.chat.say('2 kg senza ordine');
    show('Chat · risposta «2 kg senza ordine»', body(loose));
    expect(body(loose)).toMatch(/Arrivo senza ordine · Farina 00/);
    expect(buttonsOf(loose).buttons[0].title).toBe('Carica 2 kg');
    await w.chat.tap(verbId(loose, 'confirm'));
    expect(await facts(orderId, orderLineId)).toMatchObject({ movements: before.movements + 1, orderReceived: 12, linePosted: 12, receipts: 1, stock: (before.stock ?? 0) + 2 });
    expect(await looseReceipts()).toBe(looseBefore + 1);

    // Gli 8 dell'ordine, scritti a parte: il riepilogo di sempre, un movimento, riga completa.
    const rest = await w.chat.say('sono arrivati 8 kg di farina');
    expect(buttonsOf(rest).buttons[0].title).toBe('Registra 8 kg');
    await w.chat.tap(verbId(rest, 'confirm'));
    expect(await facts(orderId, orderLineId)).toMatchObject({ movements: before.movements + 2, orderReceived: 20, orderStatus: 'received', stock: (before.stock ?? 0) + 10 });
  });

  it('burro, 10 ordinati e 6 ricevuti, ne arrivano 7: «4 kg sull\'ordine e il resto senza ordine» → una quantità alla volta, con il residuo vero; nulla cambia', async () => {
    const { orderId, orderLineId } = await sentOrder(10, 'burro');
    expect(await receivedFromSite(orderId, 6)).toBe('partial');
    const butter = (id = orderId, line = orderLineId) => facts(id, line, w.ingredients.burro);
    const over = await w.chat.say('sono arrivati 7 kg di burro');
    show('Chat · burro: 10 kg ordinati, 6 già ricevuti, arrivati 7 kg', body(over));
    expect(body(over)).toContain('Quanto registro su quest\'ordine? Al massimo 4 kg.');
    expect(hasConfirm(over)).toBe(false);
    const before = await butter();
    expect(before).toMatchObject({ orderReceived: 6, linePosted: 6 });
    const writesBefore = await openWrites();

    const split = await w.chat.say('4 kg sull\'ordine e il resto senza ordine');
    show('Chat · risposta «4 kg sull\'ordine e il resto senza ordine»', body(split));
    // L'esempio è il residuo effettivo (4 kg) e la merce in più che ne segue (7 − 4 = 3 kg), non un numero fisso.
    expect(body(split)).toBe('Una quantità alla volta: quanto registro su quest\'ordine (ad esempio «4 kg»)? La merce in più scrivimela a parte, ad esempio «3 kg senza ordine».');
    expect(body(split)).not.toMatch(/8 kg|2 kg/);
    expect(hasConfirm(split)).toBe(false);
    expect(buttonsOf(split).buttons.map((b) => b.title)).toEqual(['4 kg']);
    expect(await openWrites()).toBe(writesBefore);
    expect(await butter()).toEqual(before);

    // I due esempi, seguiti: «4 kg» sull'ordine (riepilogo, poi la conferma) e «3 kg senza ordine» fuori dall'ordine.
    const right = await w.chat.say('4 kg');
    expect(body(right)).toContain('Arrivo di Burro');
    expect(buttonsOf(right).buttons[0].title).toBe('Registra 4 kg');
    await w.chat.tap(verbId(right, 'confirm'));
    expect(await butter()).toMatchObject({ movements: before.movements + 1, orderReceived: 10, orderStatus: 'received', stock: (before.stock ?? 0) + 4 });
    const loose = await w.chat.say('sono arrivati 3 kg di burro senza ordine');
    expect(body(loose)).toContain('Arrivo senza ordine · Burro');
    expect(buttonsOf(loose).buttons[0].title).toBe('Carica 3 kg');
    await w.chat.tap(verbId(loose, 'confirm'));
    expect(await butter()).toMatchObject({ movements: before.movements + 2, orderReceived: 10, stock: (before.stock ?? 0) + 7 });
  });

  it('«Quanto registro su quest\'ordine?»: «4 kg», «4 kg su quest\'ordine», «4 kg per l\'ordine», «sull\'ordine 4 kg» → il riepilogo con prodotto, quantità e ordine; il testo da solo non muove nulla', async () => {
    const { orderId, orderLineId } = await sentOrder(10, 'burro');
    expect(await receivedFromSite(orderId, 6)).toBe('partial');
    const butter = () => facts(orderId, orderLineId, w.ingredients.burro);
    const before = await butter();
    let last: Awaited<ReturnType<World['chat']['say']>> = [];
    for (const [i, reply] of ['4 kg', '4 kg su quest\'ordine', '4 kg per l\'ordine', 'sull\'ordine 4 kg'].entries()) {
      const over = await w.chat.say('sono arrivati 7 kg di burro');
      expect(body(over), reply).toContain('Quanto registro su quest\'ordine? Al massimo 4 kg.');
      const summary = await w.chat.say(reply);
      show(`Chat · alla domanda dell'ordine, «${reply}»`, body(summary));
      expect(body(summary), reply).toContain('Arrivo di Burro');
      expect(body(summary), reply).toMatch(/Ordine a Bianchi Latticini/);
      expect(body(summary), reply).toContain('Ordinati: 10 kg · già arrivati: 6 kg');
      expect(body(summary), reply).toContain('Arrivati adesso: 4 kg');
      expect(body(summary), reply).toContain('Con questo arrivo la riga è completa.');
      expect(buttonsOf(summary).buttons.map((b) => b.title), reply).toEqual(['Registra 4 kg', 'Correggi', 'Annulla']);
      // Il solo testo: giacenza, ordine, ricevimenti e movimenti come prima.
      expect(await butter(), reply).toEqual(before);
      expect(await openWrites(), reply).toBe(1);
      if (i < 3) await w.chat.tap(verbId(summary, 'cancel'));
      last = summary;
    }
    // L'ultimo riepilogo, confermato: un movimento da 4 kg, l'ordine chiuso a 10 su 10.
    await w.chat.tap(verbId(last, 'confirm'));
    expect(await butter()).toMatchObject({ movements: before.movements + 1, orderReceived: 10, orderStatus: 'received', stock: (before.stock ?? 0) + 4 });
    expect(await openWrites()).toBe(0);
  });

  it('due ordini aperti: l\'ordine scelto resta quello dopo la domanda; un messaggio su altro non è la risposta', async () => {
    const molino = await sentOrder(20);
    expect(await receivedFromSite(molino.orderId, 12)).toBe('partial');
    const bianchiId = await w.site(async () => {
      const order = await ordering.createOrder({
        supplierId: w.suppliers.bianchi, orderDate: today(),
        lineItems: [{ ingredientProductId: w.ingredients.farina, quantity: '30', unitSnapshot: 'kg', unitPriceSnapshot: '0.9' }],
      });
      await ordering.changeOrderStatus(order.id, { status: 'sent' });
      return order.id;
    });
    const { data: bianchiLine, error } = await w.db.from('order_line_items').select('id').eq('purchase_order_id', bianchiId).single();
    if (error) throw new Error(error.message);
    const bianchi = { orderId: bianchiId, orderLineId: (bianchiLine as { id: string }).id };

    const which = await w.chat.say('sono arrivati 10 kg di farina');
    expect(body(which)).toMatch(/Su quale ordine registro l'arrivo\?/);
    const over = await w.chat.tap(titleId(which, 'Molino'));
    show('Chat · due ordini aperti, scelto Molino Verdi', body(over));
    expect(body(over)).toContain('Ordine a Molino Verdi');
    expect(body(over)).toContain('Farina 00 · Ricevuti 10 kg, 2 kg oltre il residuo dell\'ordine.');
    expect(hasConfirm(over)).toBe(false);

    // Un ordine di burro scritto adesso non è la quantità chiesta: si serve da solo, la domanda resta aperta.
    const other = await w.chat.say('da ordinare: 5 kg di burro');
    expect(body(other)).not.toMatch(/Arrivo di Farina|Registra 5 kg/);
    expect(body(other)).toMatch(/Burro/);
    if (hasConfirm(other)) await w.chat.tap(verbId(other, 'cancel'));

    const answered = await w.chat.say('8 kg');
    expect(body(answered)).not.toMatch(/Su quale ordine/);
    expect(body(answered)).toMatch(/Ordine a Molino Verdi/);
    expect(buttonsOf(answered).buttons[0].title).toBe('Registra 8 kg');
    const beforeBianchi = await facts(bianchi.orderId, bianchi.orderLineId);
    await w.chat.tap(verbId(answered, 'confirm'));
    expect(await facts(molino.orderId, molino.orderLineId)).toMatchObject({ orderReceived: 20, orderStatus: 'received' });
    // L'altro ordine non si è mosso.
    expect(await facts(bianchi.orderId, bianchi.orderLineId)).toMatchObject({ orderReceived: 0, receipts: beforeBianchi.receipts, lineReceived: beforeBianchi.lineReceived });
    await w.db.from('whatsapp_proposals').update({ status: 'cancelled' }).eq('organization_id', w.orgId).eq('status', 'open');
  });
});
