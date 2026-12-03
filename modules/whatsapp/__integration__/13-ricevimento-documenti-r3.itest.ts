// R3 · Integrità di ricevimento e documenti (ADR 015, migrazione 091). Collaudi 6–10
// della specifica con servizi e database veri, dati sintetici, stack locale:
//   6. DDT già acquisito, foto dello stesso DDT, secondo PDF, completamento parziale:
//      un solo ricevimento e un solo carico per le quantità effettive;
//   7. due scansioni fisiche simultanee = due incrementi; retry = nessuno;
//   8. ordine 10 kg, consegne 6 e 4 kg, fattura cumulativa, unità g/kg; 5 g ≠ 5 kg;
//   9. righe copiate dall'ordine, fonte tagliata, allegato fallito, acquisizione
//      interrotta: nessuna falsa verifica e nessun «fatto» globale;
//  10. prezzi frazionari, variazione piccola, fattura tardiva.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as storage from '@/lib/storage';
import * as documents from '@/modules/documents/service';
import * as pdfText from '@/modules/goods-receipts/pdf-text';
import * as goodsReceipts from '@/modules/goods-receipts/service';
import * as ordering from '@/modules/ordering/service';
import { addMember, body, buttonsOf, count, createWorld, pdf, png, stockOf, titleId, verbId, type Member, type World } from './world';

let w: World;
let baker: Member;
let viewer: Member;
beforeAll(async () => {
  w = await createWorld('r3');
  baker = await addMember(w, 'baker');
  viewer = await addMember(w, 'viewer');
});

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
const daysAgo = (n: number) => {
  const d = new Date(`${today()}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};
const dmy = (iso: string) => iso.split('-').reverse().join('/');

type Item = { ingredient: keyof World['ingredients']; quantity: string; unit?: string; price?: string };
async function sentOrder(supplier: keyof World['suppliers'], items: Item[]): Promise<string> {
  return w.site(async () => {
    const order = await ordering.createOrder({
      supplierId: w.suppliers[supplier], orderDate: today(),
      lineItems: items.map((i) => ({ ingredientProductId: w.ingredients[i.ingredient], quantity: i.quantity, unitSnapshot: i.unit ?? 'kg', unitPriceSnapshot: i.price ?? '1' })),
    });
    await ordering.changeOrderStatus(order.id, { status: 'sent' });
    return order.id;
  });
}
const receiptsOf = async (orderId: string) => {
  const { data, error } = await w.db.from('purchase_receipts').select('id, status, source_document_id').eq('purchase_order_id', orderId).order('created_at');
  if (error) throw new Error(error.message);
  return data as { id: string; status: string; source_document_id: string | null }[];
};
const docsOf = async (filter: Record<string, string>) => {
  let q = w.db.from('commercial_documents').select('id, document_status, document_number, document_type, purchase_order_id, storage_path, content_sha256, reading_coverage, twin_document_id, twin_relation, comparison').eq('organization_id', w.orgId);
  for (const [k, v] of Object.entries(filter)) q = q.eq(k, v);
  const { data, error } = await q.order('created_at');
  if (error) throw new Error(error.message);
  return data as { id: string; document_status: string; document_number: string | null; document_type: string; purchase_order_id: string | null; storage_path: string | null; content_sha256: string | null; reading_coverage: string | null; twin_document_id: string | null; twin_relation: string | null; comparison: { limit: string | null; notes: string[] } | null }[];
};
const linesOf = async (documentId: string) => {
  const { data, error } = await w.db.from('document_line_items').select('description, quantity, unit, unit_price, source').eq('document_id', documentId).order('created_at');
  if (error) throw new Error(error.message);
  return data as { description: string; quantity: number; unit: string; unit_price: number | null; source: string }[];
};
/** Conteggio su una tabella figlia (senza `organization_id`): il filtro passa dalla chiave del padre, che è dell'organizzazione di prova. */
const childCount = async (table: string, column: string, value: string) => {
  const { count: n, error } = await w.db.from(table).select('*', { count: 'exact', head: true }).eq(column, value);
  if (error) throw new Error(`${table}: ${error.message}`);
  return n ?? 0;
};
const priceOf = async (ingredient: keyof World['ingredients']) => Number((await w.db.from('ingredient_products').select('unit_price').eq('id', w.ingredients[ingredient]).single()).data!.unit_price);
const closeOpenProposals = () => w.db.from('whatsapp_proposals').update({ status: 'cancelled' }).eq('organization_id', w.orgId).eq('status', 'open');

const ddt = (number: string, rows: string[], opts: { header?: string; date?: string } = {}) => [
  opts.header ?? 'BIANCHI LATTICINI - Ingrosso alimentare', 'Via Roma 1, 10100 Torino - P.IVA 01234567890', '', 'DOCUMENTO DI TRASPORTO (DDT)',
  `Numero: ${number}    Data: ${dmy(opts.date ?? today())}`, 'Destinatario: Pasticceria Sintetica', '',
  'RIGA  DESCRIZIONE                  QTA      PREZZO    TOTALE', ...rows,
].join('\n');

/** Documento registrato dal sito (righe scritte dall'operatore), collegato all'ordine. */
async function siteDocument(input: { supplier: keyof World['suppliers']; orderId: string | null; type: 'delivery_note' | 'invoice'; number: string; date?: string; total?: string; lines: { ingredient: keyof World['ingredients']; description: string; quantity: string; unit: string; price?: string; source?: 'operator' | 'order_copy' }[] }) {
  return w.site(() => documents.acquireDocument({
    supplierId: w.suppliers[input.supplier], purchaseOrderId: input.orderId ?? '', documentType: input.type, documentNumber: input.number,
    documentDate: input.date ?? today(), totalAmount: input.total ?? null,
    lines: input.lines.map((l) => ({ ingredientProductId: w.ingredients[l.ingredient], description: l.description, quantity: l.quantity, unit: l.unit, unitPrice: l.price ?? null, source: l.source ?? 'operator' })),
  }));
}

// ─────────────────────────────────────────────────────────────────────────────
describe('collaudo 6 · un DDT, un ricevimento, un carico', () => {
  let orderId: string;
  const number = 'DDT-2026-0600';
  const text = () => ddt(number, ['1     Burro                        10 kg    8,50      85,00']);
  const photoBytes = png(600600);

  it('foto del DDT → «Apri ricevimento»: un ricevimento con il DDT allegato, nessun carico', async () => {
    orderId = await sentOrder('bianchi', [{ ingredient: 'burro', quantity: '10', price: '8.5' }]);
    const stock = await stockOf(w, w.ingredients.burro);
    const out = await w.chat.photo({ text: text() }, 'apri il ricevimento', photoBytes);
    expect(buttonsOf(out).buttons[0].title).toBe('Apri ricevimento');
    const done = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(done)).toMatch(/Ricevimento aperto/);
    const receipts = await receiptsOf(orderId);
    expect(receipts).toHaveLength(1);
    expect(receipts[0].source_document_id).toBeTruthy();
    // Il documento porta numero e data letti dalla chat: è l'identità con cui lo si riconoscerà in un altro file.
    const docs = await docsOf({ document_number: number });
    expect(docs).toHaveLength(1);
    expect(docs[0].id).toBe(receipts[0].source_document_id);
    expect(docs[0].content_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await stockOf(w, w.ingredients.burro)).toBe(stock);
  });

  it('la stessa foto rimandata: nessun secondo ricevimento, nessun secondo documento', async () => {
    // Stessi byte: la lettura è riusata (nessuno script consumato) e la sorgente c'è anche nel turno della didascalia.
    const out = await w.chat.photo(null, 'apri il ricevimento', photoBytes);
    expect(body(out)).toMatch(/c'è già un ricevimento aperto con il DDT allegato/);
    expect(out.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.id.endsWith(':confirm')))).toBe(false);
    expect(await receiptsOf(orderId)).toHaveLength(1);
    expect(await docsOf({ document_number: number })).toHaveLength(1);
  });

  it('il PDF dello stesso DDT caricato dal sito: riporta al ricevimento di allora, righe non raddoppiate', async () => {
    const receipt = (await receiptsOf(orderId))[0];
    const before = await childCount('purchase_receipt_lines', 'receipt_id', receipt.id);
    const extract = vi.spyOn(pdfText, 'extractPdfText').mockResolvedValue(text());
    const file = new File([new Uint8Array(pdf(text().split('\n')))], 'ddt-0600.pdf', { type: 'application/pdf' });
    const result = await w.site(() => goodsReceipts.acquireDocument({ mode: 'bakery', kind: 'pdf', supplierId: w.suppliers.bianchi, purchaseOrderId: '' }, file));
    extract.mockRestore();
    // Altro file, stesso fornitore, numero e data: è lo stesso DDT. La foto non aveva righe, il PDF sì: le aggiunge, una volta.
    expect(result.receiptId).toBe(receipt.id);
    expect(result.duplicate).toMatchObject({ reason: 'same_document', linesAdded: true });
    expect(await receiptsOf(orderId)).toHaveLength(1);
    expect(await count(w, 'purchase_receipts', (q) => q.is('purchase_order_id', null))).toBe(0);
    // La quantità letta si appoggia alla riga attesa dell'ordine: nessuna riga parallela.
    expect(await childCount('purchase_receipt_lines', 'receipt_id', receipt.id)).toBe(before);
    const docs = await docsOf({ document_number: number });
    expect(docs).toHaveLength(1);
    expect((await linesOf(docs[0].id)).map((l) => [Number(l.quantity), l.unit, l.source])).toEqual([[10, 'kg', 'document_read']]);
  });

  it('lo stesso PDF caricato una seconda volta: nessuna riga in più, né sul documento né sul ricevimento', async () => {
    const receipt = (await receiptsOf(orderId))[0];
    const extract = vi.spyOn(pdfText, 'extractPdfText').mockResolvedValue(text());
    const file = new File([new Uint8Array(pdf(text().split('\n')))], 'ddt-0600.pdf', { type: 'application/pdf' });
    const result = await w.site(() => goodsReceipts.acquireDocument({ mode: 'bakery', kind: 'pdf', supplierId: w.suppliers.bianchi, purchaseOrderId: orderId }, file));
    extract.mockRestore();
    expect(result.receiptId).toBe(receipt.id);
    expect(result.duplicate).toMatchObject({ linesAdded: false });
    expect(await childCount('purchase_receipt_lines', 'receipt_id', receipt.id)).toBe(1);
    expect(await linesOf((await docsOf({ document_number: number }))[0].id)).toHaveLength(1);
  });

  it('la stessa foto con «archivia»: è già in archivio, non la salvo una seconda volta', async () => {
    const out = await w.chat.photo(null, 'archivia', photoBytes);
    expect(body(out)).toMatch(/Questo file è già in archivio/);
    expect(out.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.id.endsWith(':confirm')))).toBe(false);
    expect(await docsOf({ document_number: number })).toHaveLength(1);
  });

  it('ne arrivano 6 su 10, il PDF viene ricaricato, poi arrivano gli altri 4: caricati 10 kg in tutto, una volta sola', async () => {
    const stock = (await stockOf(w, w.ingredients.burro))!;
    const loaded = async () => {
      const { data, error } = await w.db.from('inventory_movements').select('quantity_delta').eq('organization_id', w.orgId).eq('ingredient_product_id', w.ingredients.burro).gt('quantity_delta', 0);
      if (error) throw new Error(error.message);
      return (data ?? []).reduce((t, m) => t + Number(m.quantity_delta), 0);
    };
    const loadedBefore = await loaded();
    const receipt = (await receiptsOf(orderId))[0];
    const { data: line } = await w.db.from('purchase_receipt_lines').select('id, qty_received').eq('receipt_id', receipt.id).single();
    // Il DDT dichiarava 10 kg: è una PROPOSTA sulla bozza, non un carico.
    expect(Number(line!.qty_received)).toBe(10);
    expect(await stockOf(w, w.ingredients.burro)).toBe(stock);
    // Sul bancale ce ne sono 6: l'operatore corregge e chiude il ricevimento (parziale).
    await w.site(() => goodsReceipts.updateLine({ lineId: line!.id, qtyReceived: '6' }));
    const status = await w.site(() => goodsReceipts.completeReceipt(receipt.id));
    expect(['partial', 'completed']).toContain(status);
    expect(await stockOf(w, w.ingredients.burro)).toBe(stock + 6);

    // Ricevimento già contabilizzato: ricaricare il DDT (altro file) non apre né carica nulla.
    const extract = vi.spyOn(pdfText, 'extractPdfText').mockResolvedValue(text());
    const again = new File([new Uint8Array(pdf([...text().split('\n'), 'copia conforme']))], 'ddt-0600-bis.pdf', { type: 'application/pdf' });
    const result = await w.site(() => goodsReceipts.acquireDocument({ mode: 'bakery', kind: 'pdf', supplierId: w.suppliers.bianchi, purchaseOrderId: '' }, again));
    extract.mockRestore();
    expect(result.receiptId).toBe(receipt.id);
    expect(result.duplicate).toMatchObject({ reason: 'same_document', linesAdded: false });
    expect(await stockOf(w, w.ingredients.burro)).toBe(stock + 6);
    expect(await receiptsOf(orderId)).toHaveLength(1);
    // Anche dalla chat: la foto di quel DDT non riapre nulla.
    const photo = await w.chat.photo(null, 'apri il ricevimento', photoBytes);
    // Il ricevimento parziale resta la sessione dell'ordine: aspetta il resto, non se ne apre un altro.
    expect(body(photo)).toMatch(/c'è già un ricevimento aperto con il DDT allegato/);
    expect(photo.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.id.endsWith(':confirm')))).toBe(false);
    expect(await receiptsOf(orderId)).toHaveLength(1);

    // Il resto della consegna.
    const rest = await w.chat.say('sono arrivati gli altri 4 kg di burro');
    await w.chat.tap(verbId(rest, 'confirm'));
    expect(await stockOf(w, w.ingredients.burro)).toBe(stock + 10);
    const { data } = await w.db.from('order_line_items').select('quantity_received').eq('purchase_order_id', orderId).single();
    expect(Number(data!.quantity_received)).toBe(10);
    expect(await docsOf({ document_number: number })).toHaveLength(1);
    expect(await receiptsOf(orderId)).toHaveLength(1);
    // I movimenti di carico del burro per quest'ordine sommano 10, non 16 né 20.
    expect(await loaded() - loadedBefore).toBe(10);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('collaudo 7 · scansioni fisiche', () => {
  let receiptId: string;
  const lineQty = async () => {
    const { data, error } = await w.db.from('purchase_receipt_lines').select('qty_received').eq('receipt_id', receiptId);
    if (error) throw new Error(error.message);
    return (data ?? []).reduce((s, l) => s + Number(l.qty_received), 0);
  };

  it('due scansioni simultanee dello stesso collo sono due incrementi (nessuno perso)', async () => {
    const orderId = await sentOrder('bianchi', [{ ingredient: 'latte', quantity: '12', unit: 'l', price: '1.1' }]);
    receiptId = await w.site(() => goodsReceipts.createReceipt({ mode: 'bakery', supplierId: '', purchaseOrderId: orderId }));
    expect(await lineQty()).toBe(0);
    const scan = (key: string, qty = 1) => w.site(() => goodsReceipts.registerScan({ receiptId, code: 'Latte intero', qty, scanKey: key }));
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => scan(`r3-scan-parallela-${i}`)));
    expect(results.every((r) => r.replayed === false)).toBe(true);
    // Prima della 091 l'app leggeva la quantità e scriveva «letto + 1»: sei scansioni insieme ne lasciavano meno di sei.
    expect(await lineQty()).toBe(6);
  });

  it('il retry della stessa scansione non incrementa; una scansione nuova sì', async () => {
    const retry = await w.site(() => goodsReceipts.registerScan({ receiptId, code: 'Latte intero', qty: 1, scanKey: 'r3-scan-parallela-0' }));
    expect(retry.replayed).toBe(true);
    expect(await lineQty()).toBe(6);
    // Rete instabile: lo stesso invio parte tre volte insieme.
    const burst = await Promise.all([1, 2, 3].map(() => w.site(() => goodsReceipts.registerScan({ receiptId, code: 'Latte intero', qty: 1, scanKey: 'r3-scan-raffica-1' }))));
    expect(burst.filter((r) => !r.replayed)).toHaveLength(1);
    expect(await lineQty()).toBe(7);
    expect(await childCount('purchase_receipt_scans', 'receipt_id', receiptId)).toBe(7);
  });

  it('la stessa chiave con una quantità diversa è rifiutata: non si riusa per un\'altra scansione', async () => {
    await expect(w.site(() => goodsReceipts.registerScan({ receiptId, code: 'Latte intero', qty: 3, scanKey: 'r3-scan-raffica-1' }))).rejects.toThrow(/altra scansione/);
    expect(await lineQty()).toBe(7);
  });

  it('il viewer non scansiona', async () => {
    await expect(viewer.site(() => goodsReceipts.registerScan({ receiptId, code: 'Latte intero', qty: 1, scanKey: 'r3-scan-viewer-01' }))).rejects.toThrow();
    expect(await lineQty()).toBe(7);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('collaudo 8 · ordine 10 kg, consegne 6 e 4, fattura cumulativa, g e kg', () => {
  let orderId: string;
  let ddt1: string;
  let ddt2: string;

  it('DDT della prima consegna archiviato PRIMA di registrare l\'arrivo: nessuna differenza, ma non verificato', async () => {
    orderId = await sentOrder('molino', [{ ingredient: 'farina', quantity: '10', price: '0.9' }]);
    const out = await siteDocument({ supplier: 'molino', orderId, type: 'delivery_note', number: 'DDT-2026-0801', lines: [{ ingredient: 'farina', description: 'Farina 00', quantity: '6', unit: 'kg' }] });
    ddt1 = out.documentId;
    expect(out.comparison).toMatchObject({ status: 'unverified', limit: 'received_differs', anomaliesCount: 0 });
    expect((await docsOf({ id: ddt1 }))[0].document_status).toBe('received');
  });

  it('registrato l\'arrivo dei 6 kg il confronto si chiude da solo: consegna parziale, restano 4 kg', async () => {
    const arrived = await w.chat.say('sono arrivati 6 kg di farina');
    await w.chat.tap(verbId(arrived, 'confirm'));
    const doc = (await docsOf({ id: ddt1 }))[0];
    // Nessuno ha riaperto il documento: lo ha riconfrontato la chiusura del ricevimento.
    expect(doc.document_status).toBe('matched');
    expect(doc.comparison?.limit ?? null).toBeNull();
    expect(doc.comparison?.notes.join(' ')).toMatch(/consegna parziale, 6 kg di 10 kg\. Restano attesi 4 kg/);
    expect(await childCount('document_anomalies', 'document_id', ddt1)).toBe(0);
  });

  it('seconda consegna da 4 kg con il DDT scritto in grammi: 4000 g sono 4 kg, ordine completo', async () => {
    const arrived = await w.chat.say('sono arrivati gli altri 4 kg di farina');
    await w.chat.tap(verbId(arrived, 'confirm'));
    const out = await siteDocument({ supplier: 'molino', orderId, type: 'delivery_note', number: 'DDT-2026-0802', lines: [{ ingredient: 'farina', description: 'Farina 00', quantity: '4000', unit: 'g' }] });
    ddt2 = out.documentId;
    expect(out.comparison).toMatchObject({ status: 'matched', limit: null, anomaliesCount: 0 });
    // Il primo DDT resta verificato: 6 + 4 = 10 ricevuti.
    expect((await docsOf({ id: ddt1 }))[0].document_status).toBe('matched');
  });

  it('fattura cumulativa da 10 kg sulle due consegne: verificata, senza differenze', async () => {
    const out = await siteDocument({ supplier: 'molino', orderId, type: 'invoice', number: 'FT-R3-0801', total: '9', lines: [{ ingredient: 'farina', description: 'Farina 00', quantity: '10', unit: 'kg', price: '0.9' }] });
    expect(out.comparison).toMatchObject({ status: 'matched', anomaliesCount: 0 });
    const detail = await w.site(() => documents.getDocument(out.documentId));
    expect(detail.comparison?.figures[0]).toMatchObject({ ordered: 10, received: 10, documented: 10 });
  });

  it('una seconda fattura sugli stessi 10 kg: fatturato più del ricevuto', async () => {
    const out = await siteDocument({ supplier: 'molino', orderId, type: 'invoice', number: 'FT-R3-0802', lines: [{ ingredient: 'farina', description: 'Farina 00', quantity: '2', unit: 'kg', price: '0.9' }] });
    expect(out.comparison).toMatchObject({ status: 'anomaly' });
    const detail = await w.site(() => documents.getDocument(out.documentId));
    expect(detail.anomalies.map((a) => a.anomalyType)).toEqual(['received_mismatch']);
    expect(detail.anomalies[0].actualValue).toBe('fatturati 12 kg');
  });

  it('5 g contro 5 kg: non passano come uguali, né da soli né in chat', async () => {
    const small = await sentOrder('molino', [{ ingredient: 'zucchero', quantity: '5', price: '1.2' }]);
    await w.site(() => goodsReceipts.receiveOrderInFull(small));
    const out = await siteDocument({ supplier: 'molino', orderId: null, type: 'delivery_note', number: 'DDT-2026-0805', lines: [{ ingredient: 'zucchero', description: 'Zucchero', quantity: '5', unit: 'g' }] });
    expect(out.comparison).toBeNull();
    const ask = await w.chat.say('Confronta il DDT DDT-2026-0805 con l\'ordine');
    const done = await w.chat.tap(verbId(ask, 'confirm'));
    expect(body(done)).not.toMatch(/corrisponde all'ordine/);
    expect(body(done)).toMatch(/NON lo segno come verificato/);
    expect(body(done)).toMatch(/ricevuti 5 kg, i DDT ne documentano 0,005 kg/);
    expect((await docsOf({ id: out.documentId }))[0].document_status).toBe('received');
    void ddt2;
  });

  it('kg contro pezzi: unità non confrontabili, nessun confronto fra numeri nudi', async () => {
    const pieces = await sentOrder('bianchi', [{ ingredient: 'latte', quantity: '4', unit: 'l', price: '1.1' }]);
    await w.site(() => goodsReceipts.receiveOrderInFull(pieces));
    const out = await siteDocument({ supplier: 'bianchi', orderId: pieces, type: 'delivery_note', number: 'DDT-2026-0806', lines: [{ ingredient: 'latte', description: 'Latte intero', quantity: '4', unit: 'pz' }] });
    expect(out.comparison).toMatchObject({ status: 'anomaly' });
    const detail = await w.site(() => documents.getDocument(out.documentId));
    expect(detail.anomalies.map((a) => a.anomalyType)).toEqual(['unit_mismatch']);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('collaudo 9 · nessuna falsa verifica, nessun «fatto» globale', () => {
  it('righe copiate dall\'ordine: nessuna differenza ma NON verificato; controllate dall\'operatore lo diventa', async () => {
    const orderId = await sentOrder('bianchi', [{ ingredient: 'burro', quantity: '3', price: '8.5' }]);
    await w.site(() => goodsReceipts.receiveOrderInFull(orderId));
    const out = await siteDocument({ supplier: 'bianchi', orderId, type: 'delivery_note', number: 'DDT-2026-0901', lines: [{ ingredient: 'burro', description: 'Burro', quantity: '3', unit: 'kg', price: '8.5', source: 'order_copy' }] });
    // Prima della 091 questo documento risultava «verificato» contro l'ordine da cui era stato copiato.
    expect(out.comparison).toMatchObject({ status: 'unverified', limit: 'order_copy', anomaliesCount: 0 });
    expect((await docsOf({ id: out.documentId }))[0].document_status).toBe('received');
    // L'agente lo elenca fra quelli da verificare, con la causa.
    const list = await viewer.chat.say('Mostrami i DDT da verificare');
    expect(body(list)).toMatch(/DDT n\. DDT-2026-0901[\s\S]*righe copiate dall'ordine, non ancora controllate sul documento/);
    // Il viewer legge ma non conferma.
    await expect(viewer.site(() => documents.confirmCopiedLines(out.documentId))).rejects.toThrow();
    const confirmed = await baker.site(() => documents.confirmCopiedLines(out.documentId));
    expect(confirmed).toMatchObject({ status: 'matched', limit: null });
    expect((await linesOf(out.documentId)).map((l) => l.source)).toEqual(['operator']);
    expect((await docsOf({ id: out.documentId }))[0].document_status).toBe('matched');
  });

  it('foto tagliata usata comunque: lettura parziale dichiarata, il confronto non la dà per verificata', async () => {
    const orderId = await sentOrder('bianchi', [{ ingredient: 'burro', quantity: '2', price: '8.5' }, { ingredient: 'latte', quantity: '6', unit: 'l', price: '1.1' }]);
    await w.site(() => goodsReceipts.receiveOrderInFull(orderId));
    const text = ddt('DDT-2026-0902', ['1     Burro                        2 kg    8,50      17,00']);
    const asked = await w.chat.photo({ text, issues: [{ where: 'bordo inferiore del foglio', kind: 'fonte_tagliata' }] }, 'confronta con l\'ordine');
    expect(body(asked)).toMatch(/La foto sembra tagliata/);
    const proposal = await w.chat.tap(titleId(asked, 'Usa ciò che leggo'));
    // Più ordini a Bianchi nello stesso giorno: la scelta li distingue per contenuto, non per data.
    const choice = buttonsOf(proposal);
    expect(new Set(choice.buttons.map((b) => b.title)).size).toBe(choice.buttons.length);
    expect(body(proposal)).not.toMatch(/Latte intero 12 l/); // l'ordine di solo latte non c'entra con un DDT di burro
    const wanted = body(proposal).split('\n').find((l) => /Burro 2 kg e altre 1/.test(l))!;
    expect(wanted).toBeTruthy();
    const withOrder = await w.chat.tap(choice.buttons[Number(wanted[0]) - 1].id);
    expect(body(withOrder)).toMatch(/Lettura parziale \(foto tagliata\)/);
    const done = await w.chat.tap(verbId(withOrder, 'confirm'));
    expect(body(done)).toMatch(/NON lo segno come verificato/);
    expect(body(done)).not.toMatch(/corrisponde all'ordine/);
    const doc = (await docsOf({ document_number: 'DDT-2026-0902' }))[0];
    expect(doc).toMatchObject({ reading_coverage: 'partial', document_status: 'received' });
    expect(doc.comparison?.limit).toBe('partial_reading');
    // La riga del latte, che la foto non mostra, non è dichiarata «mancante».
    expect(await childCount('document_anomalies', 'document_id', doc.id)).toBe(0);
    expect((await linesOf(doc.id)).map((l) => l.source)).toEqual(['document_read']);
    await closeOpenProposals();
  });

  it('allegato fallito: nessun documento a metà e nessun «archiviato»; rimandando la foto ne nasce uno solo', async () => {
    const bytes = png(900903);
    const text = ddt('DDT-2026-0903', ['1     Burro                        1 kg    8,50      8,50']);
    const out = await w.chat.photo({ text }, 'archivia', bytes);
    const upload = vi.spyOn(storage, 'uploadCommercialDocument').mockRejectedValueOnce(new Error('storage non raggiungibile'));
    const failed = await w.chat.tap(verbId(out, 'confirm'));
    upload.mockRestore();
    expect(body(failed)).not.toMatch(/archiviato:/);
    expect(await docsOf({ document_number: 'DDT-2026-0903' })).toHaveLength(0);
    await closeOpenProposals();
    const again = await w.chat.photo(null, 'archivia', bytes);
    const done = await w.chat.tap(verbId(again, 'confirm'));
    expect(body(done)).toMatch(/archiviato: 1 righe, file allegato/);
    const docs = await docsOf({ document_number: 'DDT-2026-0903' });
    expect(docs).toHaveLength(1);
    expect(docs[0].storage_path).toBeTruthy();
  });

  it('acquisizione interrotta (testata senza righe né file): la foto successiva la completa, non la duplica', async () => {
    const header = await w.db.from('commercial_documents').insert({
      organization_id: w.orgId, supplier_id: w.suppliers.bianchi, document_type: 'delivery_note', document_status: 'received',
      document_number: 'DDT-2026-0904', document_date: today(), uploaded_by_org_id: w.orgId,
    }).select('id').single();
    expect(header.error).toBeNull();
    const text = ddt('DDT-2026-0904', ['1     Burro                        1 kg    8,50      8,50', '2     Latte intero                 2 l      1,10      2,20']);
    const out = await w.chat.photo({ text }, 'archivia');
    expect(body(out)).toMatch(/acquisizione rimasta a metà/);
    const done = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(done)).toMatch(/ho completato l'acquisizione già iniziata, senza doppioni: 2 righe, file allegato/);
    const docs = await docsOf({ document_number: 'DDT-2026-0904' });
    expect(docs).toHaveLength(1);
    expect(docs[0].id).toBe(header.data!.id);
    expect(docs[0].storage_path).toBeTruthy();
    expect(await linesOf(docs[0].id)).toHaveLength(2);
  });

  it('stesso numero e data, file diverso, documento già compilato: si sceglie fra correzione e documento distinto', async () => {
    const text = ddt('DDT-2026-0904', ['1     Burro                        3 kg    8,50      25,50']);
    const out = await w.chat.photo({ text }, 'archivia');
    expect(body(out)).toMatch(/è già in archivio[\s\S]*da un altro file/);
    expect(buttonsOf(out).buttons.map((b) => b.title)).toEqual(['È una correzione', 'È un altro documento']);
    // Senza scelta non nasce nulla.
    expect(await docsOf({ document_number: 'DDT-2026-0904' })).toHaveLength(1);
    const chosen = await w.chat.tap(titleId(out, 'È una correzione'));
    expect(body(chosen)).toMatch(/Lo salvo come CORREZIONE/);
    const done = await w.chat.tap(verbId(chosen, 'confirm'));
    expect(body(done)).toMatch(/salvato come correzione del documento precedente/);
    const docs = await docsOf({ document_number: 'DDT-2026-0904' });
    expect(docs).toHaveLength(2);
    expect(docs[1]).toMatchObject({ twin_document_id: docs[0].id, twin_relation: 'correction' });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('collaudo 10 · prezzi: precisione e regola temporale', () => {
  let invoiceId: string;

  it('fattura verificata con prezzo frazionario: l\'agente mostra il prima e il dopo, e applica quel prezzo esatto', async () => {
    const orderId = await sentOrder('bianchi', [{ ingredient: 'mandorle', quantity: '2', price: '12.3456' }]);
    await w.site(() => goodsReceipts.receiveOrderInFull(orderId));
    const out = await siteDocument({ supplier: 'bianchi', orderId, type: 'invoice', number: 'FT-R3-1001', lines: [{ ingredient: 'mandorle', description: 'Mandorle', quantity: '2', unit: 'kg', price: '12.3456' }] });
    invoiceId = out.documentId;
    expect(out.comparison).toMatchObject({ status: 'matched', pricesToApply: 1 });
    expect(await priceOf('mandorle')).toBe(12);

    // Il viewer non applica prezzi.
    const refused = await viewer.chat.say('Applica i prezzi della fattura FT-R3-1001');
    expect(refused.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.id.endsWith(':confirm')))).toBe(false);
    expect(await priceOf('mandorle')).toBe(12);

    const preview = await baker.chat.say('Applica i prezzi della fattura FT-R3-1001');
    expect(body(preview)).toMatch(/Mandorle: €12,00\/kg → €12,3456\/kg/);
    expect(buttonsOf(preview).buttons[0].title).toBe('Applica il prezzo');
    expect(await priceOf('mandorle')).toBe(12);
    const confirm = verbId(preview, 'confirm');
    const done = await baker.chat.tap(confirm);
    expect(body(done)).toMatch(/un prezzo applicato su 1/);
    expect(await priceOf('mandorle')).toBe(12.3456);
    // Doppio tap: nessun secondo evento di prezzo.
    await baker.chat.tap(confirm);
    expect(await count(w, 'ingredient_price_events', (q) => q.eq('ingredient_product_id', w.ingredients.mandorle).eq('source', 'invoice'))).toBe(1);
    // Riproposta: non c'è più nulla da applicare.
    expect(body(await baker.chat.say('Applica i prezzi della fattura FT-R3-1001'))).toMatch(/nessun prezzo da applicare/);
  });

  it('variazione piccola (12,3456 → 12,35 €/kg): è una variazione, non «uguale»', async () => {
    const orderId = await sentOrder('bianchi', [{ ingredient: 'mandorle', quantity: '1', price: '12.35' }]);
    await w.site(() => goodsReceipts.receiveOrderInFull(orderId));
    const out = await siteDocument({ supplier: 'bianchi', orderId, type: 'invoice', number: 'FT-R3-1002', lines: [{ ingredient: 'mandorle', description: 'Mandorle', quantity: '1', unit: 'kg', price: '12.35' }] });
    expect(out.comparison).toMatchObject({ status: 'matched', pricesToApply: 1 });
    const proposal = await w.site(() => documents.getInvoicePriceProposal(out.documentId));
    expect(proposal.rows[0]).toMatchObject({ before: 12.3456, after: 12.35, status: 'apply' });
    const applied = await w.site(() => documents.applyInvoicePrices(out.documentId));
    expect(applied).toMatchObject({ applied: 1, failed: [], late: [] });
    expect(await priceOf('mandorle')).toBe(12.35);
  });

  it('fattura tardiva (di dieci giorni fa): non cambia il prezzo corrente, né in chat né dal sito senza richiesta esplicita', async () => {
    const orderId = await sentOrder('bianchi', [{ ingredient: 'mandorle', quantity: '1', price: '11.8' }]);
    await w.site(() => goodsReceipts.receiveOrderInFull(orderId));
    const out = await siteDocument({ supplier: 'bianchi', orderId, type: 'invoice', number: 'FT-R3-1003', date: daysAgo(10), lines: [{ ingredient: 'mandorle', description: 'Mandorle', quantity: '1', unit: 'kg', price: '11.8' }] });
    // Verificata (quantità e prezzo coincidono con l'ordine), ma nessun prezzo proposto: è più vecchia del listino.
    expect(out.comparison).toMatchObject({ status: 'matched', pricesToApply: 0 });
    const proposal = await w.site(() => documents.getInvoicePriceProposal(out.documentId));
    expect(proposal).toMatchObject({ toApply: 0, late: 1 });
    expect(proposal.rows[0]).toMatchObject({ status: 'late', currentPriceDate: today() });

    const chat = await baker.chat.say('Applica i prezzi della fattura FT-R3-1003');
    expect(body(chat)).toMatch(/è più vecchia dei prezzi correnti: non li cambio/);
    expect(body(chat)).toMatch(/Mandorle: resta €12,35\/kg/);
    expect(chat.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.id.endsWith(':confirm')))).toBe(false);

    const silent = await w.site(() => documents.applyInvoicePrices(out.documentId));
    expect(silent.applied).toBe(0);
    expect(silent.late).toHaveLength(1);
    expect(await priceOf('mandorle')).toBe(12.35);

    // Richiesta esplicita (dal sito): il prezzo più vecchio si applica, ed è un evento come gli altri.
    const explicit = await w.site(() => documents.applyInvoicePrices(out.documentId, undefined, { allowLate: true }));
    expect(explicit).toMatchObject({ applied: 1, failed: [] });
    expect(await priceOf('mandorle')).toBe(11.8);
    void invoiceId;
  });

  it('fattura non verificata: i prezzi non si applicano, e l\'agente dice perché', async () => {
    const orderId = await sentOrder('molino', [{ ingredient: 'zucchero', quantity: '4', price: '1.2' }]);
    await w.site(() => goodsReceipts.receiveOrderInFull(orderId));
    const out = await siteDocument({ supplier: 'molino', orderId, type: 'invoice', number: 'FT-R3-1004', lines: [
      { ingredient: 'zucchero', description: 'Zucchero', quantity: '4', unit: 'kg', price: '1.5' },
    ] });
    expect(out.comparison).toMatchObject({ status: 'anomaly' });
    const chat = await baker.chat.say('Applica i prezzi della fattura FT-R3-1004');
    expect(body(chat)).toMatch(/non è ancora verificata \(1 anomalia aperta\)/);
    expect(await priceOf('zucchero')).toBe(1.2);
    // «Mostrami fatture da verificare»: solo fatture, ciascuna con la sua causa.
    const list = await viewer.chat.say('Mostrami fatture da verificare');
    expect(body(list)).toMatch(/Fatture da verificare/);
    expect(body(list)).toMatch(/Fattura n\. FT-R3-1004[\s\S]*Causa: prezzo diverso dall'ordine/);
    expect(body(list)).toMatch(/Fattura n\. FT-R3-0802[\s\S]*Causa: quantità diversa dal ricevuto/);
    expect(body(list)).not.toMatch(/DDT n\./);
  });

  it('la stessa differenza su più righe è una causa sola', async () => {
    const orderId = await sentOrder('molino', [{ ingredient: 'farina', quantity: '5', price: '0.9' }, { ingredient: 'zucchero', quantity: '5', price: '1.2' }]);
    await w.site(() => goodsReceipts.receiveOrderInFull(orderId));
    await siteDocument({ supplier: 'molino', orderId, type: 'invoice', number: 'FT-R3-1005', lines: [
      { ingredient: 'farina', description: 'Farina 00', quantity: '5', unit: 'kg', price: '1.1' },
      { ingredient: 'zucchero', description: 'Zucchero', quantity: '5', unit: 'kg', price: '1.6' },
    ] });
    const list = await w.chat.say('Mostrami fatture da verificare');
    expect(body(list)).toMatch(/Fattura n\. FT-R3-1005[\s\S]*Causa: prezzo diverso dall'ordine su 2 righe\./);
  });
});
