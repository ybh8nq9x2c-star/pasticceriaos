// Ricevimenti e documenti: ordinato, DDT e merce arrivata sono tre dati distinti.
// Archiviare un DDT non carica il magazzino; archiviare una fattura non tocca i prezzi.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as pdfText from '@/modules/goods-receipts/pdf-text';
import * as goodsReceipts from '@/modules/goods-receipts/service';
import * as ordering from '@/modules/ordering/service';
import { body, buttonsOf, count, createWorld, pdf, png, stockOf, titleId, verbId, type World } from './world';

let w: World;
beforeAll(async () => { w = await createWorld('ric'); });

const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());

async function sentOrder(quantity: string): Promise<string> {
  return w.site(async () => {
    const order = await ordering.createOrder({ supplierId: w.suppliers.bianchi, orderDate: todayIso(), lineItems: [{ ingredientProductId: w.ingredients.burro, quantity, unitSnapshot: 'kg', unitPriceSnapshot: '8.5' }] });
    await ordering.changeOrderStatus(order.id, { status: 'sent' });
    return order.id;
  });
}
async function line(orderId: string) {
  const { data, error } = await w.db.from('order_line_items').select('quantity_ordered, quantity_received, purchase_orders!inner(status)').eq('purchase_order_id', orderId).single();
  if (error) throw new Error(error.message);
  const row = data as unknown as { quantity_ordered: number; quantity_received: number | null; purchase_orders: { status: string } };
  return { ordered: Number(row.quantity_ordered), received: Number(row.quantity_received ?? 0), status: row.purchase_orders.status };
}
const movements = () => count(w, 'inventory_movements');
const receipts = () => count(w, 'purchase_receipts');
const documents = async () => {
  const { data, error } = await w.db.from('commercial_documents').select('id, supplier_id, document_type, document_status, document_number, purchase_order_id, storage_path').eq('organization_id', w.orgId).order('created_at');
  if (error) throw new Error(error.message);
  return data as { id: string; supplier_id: string; document_type: string; document_status: string; document_number: string | null; purchase_order_id: string | null; storage_path: string | null }[];
};

const ddt = (number: string, header = 'BIANCHI LATTICINI - Ingrosso alimentare', rows = ['1     Burro lotto BU26-1201        10 kg    8,50      85,00', '2     Latte intero                 4 l      1,10      4,40']) => [
  header, 'Via Roma 1, 10100 Torino - P.IVA 01234567890', '', 'DOCUMENTO DI TRASPORTO (DDT)', `Numero: ${number}    Data: 01/12/2026`,
  'Destinatario: Pasticceria Sintetica', '', 'RIGA  DESCRIZIONE                  QTA      PREZZO    TOTALE', ...rows, '', 'Totale merce: EUR 89,40',
].join('\n');

describe('merce arrivata su un ordine', () => {
  let orderId: string;

  it('«Ne aspettavo 10, ne sono arrivati 8, gli altri venerdì»: 8 kg una volta sola anche con doppio tap', async () => {
    orderId = await sentOrder('10');
    const before = (await stockOf(w, w.ingredients.burro))!;
    const out = await w.chat.say('Di burro ne aspettavo 10 kg, ne sono arrivati 8, gli altri venerdì');
    expect(body(out)).toMatch(/8 kg/);
    expect(buttonsOf(out).buttons[0].title).toBe('Registra 8 kg');
    expect(await stockOf(w, w.ingredients.burro)).toBe(before);
    const confirm = verbId(out, 'confirm');
    const from = w.chat.outbox.length;
    await Promise.all([w.chat.tap(confirm), w.chat.tap(confirm)]);
    const first = w.chat.outbox.slice(from).map((m) => m.body);
    expect(first.filter((t) => /Sto già eseguendo|Già fatto/.test(t))).toHaveLength(1);
    const third = await w.chat.tap(confirm);
    expect(body(third)).toMatch(/Già fatto, non lo ripeto/);
    expect(await stockOf(w, w.ingredients.burro)).toBe(before + 8);
    expect(await line(orderId)).toMatchObject({ ordered: 10, received: 8 });
    expect((await line(orderId)).status).not.toBe('received');
    // Visibile nel sito: ricevimento dell'ordine con 8 kg registrati.
    const list = await w.site(() => goodsReceipts.listReceipts());
    expect(list.some((r) => r.purchaseOrderId === orderId)).toBe(true);
  });

  it('il resto arriva dopo: si carica solo il residuo, niente doppi carichi', async () => {
    const before = (await stockOf(w, w.ingredients.burro))!;
    const out = await w.chat.say('sono arrivati gli altri 2 kg di burro');
    await w.chat.tap(verbId(out, 'confirm'));
    expect(await stockOf(w, w.ingredients.burro)).toBe(before + 2);
    expect(await line(orderId)).toMatchObject({ ordered: 10, received: 10, status: 'received' });
  });

  it('se un collega ha già ricevuto tutto dal sito, la proposta vecchia non aggiunge altro', async () => {
    const second = await sentOrder('6');
    const before = (await stockOf(w, w.ingredients.burro))!;
    const out = await w.chat.say('sono arrivati 4 kg di burro');
    expect(buttonsOf(out).buttons[0].title).toBe('Registra 4 kg');
    await w.site(() => goodsReceipts.receiveOrderInFull(second));
    expect(await stockOf(w, w.ingredients.burro)).toBe(before + 6);
    const stale = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(stale)).toMatch(/qualcosa è cambiato|già|non (?:c'è|risulta)/i);
    expect(await stockOf(w, w.ingredients.burro)).toBe(before + 6);
    expect(await line(second)).toMatchObject({ ordered: 6, received: 6 });
    await w.db.from('whatsapp_proposals').update({ status: 'cancelled' }).eq('organization_id', w.orgId).eq('status', 'open');
  });
});

describe('la foto di un DDT', () => {
  it('con «archivia questo»: propone l\'archiviazione; conferma → documento in archivio, zero movimenti', async () => {
    const calls = w.chat.mimoCalls;
    const moved = await movements();
    const opened = await receipts();
    const out = await w.chat.photo({ text: ddt('DDT-2026-0500') }, 'archivia questo');
    expect(w.chat.mimoCalls).toBe(calls + 1);
    expect(buttonsOf(out).buttons[0].title).toBe('Archivia DDT');
    expect(body(out)).toMatch(/DDT-2026-0500/);
    expect(await documents()).toHaveLength(0);
    const done = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(done)).toMatch(/archiviat/i);
    const docs = await documents();
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({ supplier_id: w.suppliers.bianchi, document_type: 'delivery_note', document_number: 'DDT-2026-0500' });
    expect(docs[0].storage_path).toBeTruthy();
    expect(await movements()).toBe(moved);
    expect(await receipts()).toBe(opened);
    // La conferma non rilegge la foto.
    expect(w.chat.mimoCalls).toBe(calls + 1);
    // Riarchiviare lo stesso documento non lo duplica.
    const again = await w.chat.photo({ text: ddt('DDT-2026-0500') }, 'archivia');
    expect(body(again)).toMatch(/già/i);
    expect(await documents()).toHaveLength(1);
  });

  it('DDT di 20 righe con un lotto illeggibile: tiene le 19 e chiede quel lotto', async () => {
    const rows = Array.from({ length: 20 }, (_, i) => i === 7
      ? `${i + 1}     Burro lotto [illeggibile]     2 kg    8,50      17,00`
      : `${i + 1}     Burro lotto BU26-${String(1300 + i)}     2 kg    8,50      17,00`);
    const out = await w.chat.photo({ text: ddt('DDT-2026-0700', undefined, rows), issues: [{ where: 'riga 8, lotto', kind: 'illeggibile' }] }, 'apri il ricevimento');
    expect(body(out)).toMatch(/Ho letto 19 lotti su 20 righe/);
    expect(body(out)).toMatch(/lotto non si legge/);
    const answered = await w.chat.say('BU26-1307');
    expect(buttonsOf(answered).buttons[0].title).toBe('Apri ricevimento');
    expect(body(answered)).toMatch(/20 lotti/);
    await w.chat.tap(verbId(answered, 'cancel'));
  });

  it('senza didascalia: domanda breve con i pulsanti pertinenti; dopo il tap riusa la lettura', async () => {
    const third = await sentOrder('5');
    const calls = w.chat.mimoCalls;
    const moved = await movements();
    const photo = w.chat.photoMessage({ text: ddt('DDT-2026-0501') });
    const out = await w.chat.deliver(photo);
    expect(buttonsOf(out).buttons.map((b) => b.title)).toEqual(['Merce arrivata', 'Archivia DDT', 'Confronta ordine']);
    expect(w.chat.mimoCalls).toBe(calls + 1);
    // Riconsegna dello stesso messaggio: nessuna nuova lettura, nessuna nuova risposta.
    expect(await w.chat.deliver(photo)).toHaveLength(0);
    // «Apri ricevimento» resta fra le scelte (094: i tre pulsanti vanno a merce arrivata, archivio e confronto): si scrive.
    expect(body(out)).toMatch(/Puoi anche scrivermi «apri ricevimento» o «aggiungi i prodotti»\./);
    const picked = await w.chat.say('Apri ricevimento');
    expect(buttonsOf(picked).buttons[0].title).toBe('Apri ricevimento');
    expect(body(picked)).toMatch(/Nessun carico a magazzino/);
    const done = await w.chat.tap(verbId(picked, 'confirm'));
    expect(body(done)).toMatch(/ricevimento/i);
    expect(w.chat.mimoCalls).toBe(calls + 1);
    expect(await movements()).toBe(moved);
    const list = await w.site(() => goodsReceipts.listReceipts());
    expect(list.some((r) => r.purchaseOrderId === third)).toBe(true);
    expect(await line(third)).toMatchObject({ received: 0 });
  });

  it('gli stessi byte rimandati non costano una seconda lettura', async () => {
    const bytes = png(424242);
    const calls = w.chat.mimoCalls;
    const first = await w.chat.photo({ text: ddt('DDT-2026-0502') }, null, bytes);
    expect(w.chat.mimoCalls).toBe(calls + 1);
    const second = await w.chat.photo(null, null, bytes);
    expect(w.chat.mimoCalls).toBe(calls + 1);
    expect(buttonsOf(second).buttons.map((b) => b.title)).toEqual(buttonsOf(first).buttons.map((b) => b.title));
    await w.db.from('whatsapp_proposals').update({ status: 'cancelled' }).eq('organization_id', w.orgId).eq('status', 'open');
  });

  it('fornitore non riconosciuto: il documento resta, si sceglie un fornitore esistente, zero fornitori nuovi', async () => {
    const suppliers = await count(w, 'suppliers');
    const docs = (await documents()).length;
    const out = await w.chat.photo({ text: ddt('DDT-2026-0600', 'CASEIFICIO IGNOTO SRL') }, 'archivia');
    expect(body(out)).toMatch(/non è tra i tuoi fornitori/);
    expect(body(out)).toMatch(/Da questa chat non si possono aggiungere nuovi fornitori/);
    expect(out.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.id.endsWith(':confirm')))).toBe(false);
    const wrong = await w.chat.say('Caseificio Ignoto');
    expect(body(wrong)).toMatch(/non è tra i tuoi fornitori/);
    expect(await count(w, 'suppliers')).toBe(suppliers);
    expect(await documents()).toHaveLength(docs);
    const right = await w.chat.say('Bianchi');
    expect(buttonsOf(right).buttons[0].title).toBe('Archivia DDT');
    expect(body(right)).toMatch(/Bianchi Latticini/);
    await w.chat.tap(verbId(right, 'confirm'));
    const after = await documents();
    expect(after).toHaveLength(docs + 1);
    expect(after[after.length - 1].supplier_id).toBe(w.suppliers.bianchi);
    expect(await count(w, 'suppliers')).toBe(suppliers);
  });

  it('una fattura archiviata non aggiorna i prezzi', async () => {
    const price = async () => Number((await w.db.from('ingredient_products').select('unit_price').eq('id', w.ingredients.burro).single()).data!.unit_price);
    const before = await price();
    const invoice = ['BIANCHI LATTICINI', 'Via Roma 1, Torino', '', 'FATTURA', 'Numero: FT-2026-0090    Data: 01/12/2026', '', 'RIGA  DESCRIZIONE   QTA   PREZZO   TOTALE', '1     Burro        10 kg    9,90      99,00'].join('\n');
    const out = await w.chat.photo({ text: invoice }, 'archivia');
    expect(buttonsOf(out).buttons[0].title).toBe('Archivia fattura');
    await w.chat.tap(verbId(out, 'confirm'));
    expect((await documents()).some((d) => d.document_type === 'invoice' && d.document_number === 'FT-2026-0090')).toBe(true);
    expect(await price()).toBe(before);
  });

  it('PDF con testo: parser esistente, nessuna lettura MiMo', async () => {
    const calls = w.chat.mimoCalls;
    // L'estrazione del testo (pdf-parse) è simulata: il vecchio pdf.js non apre un PDF
    // scritto a mano. Tutto il resto del percorso (parser DDT, proposta) è reale.
    const extract = vi.spyOn(pdfText, 'extractPdfText').mockResolvedValue(ddt('DDT-2026-0800'));
    const out = await w.chat.deliver(w.chat.pdfMessage(pdf(ddt('DDT-2026-0800').split('\n')), 'archivia'));
    expect(extract).toHaveBeenCalledTimes(1);
    extract.mockRestore();
    expect(w.chat.mimoCalls).toBe(calls);
    expect(body(out)).toMatch(/DDT-2026-0800/);
    expect(buttonsOf(out).buttons[0].title).toBe('Archivia DDT');
    await w.chat.tap(verbId(out, 'cancel'));
  });
});
