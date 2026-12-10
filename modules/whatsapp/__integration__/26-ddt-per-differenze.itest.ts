// Punto 4C del turno: ricevimento per differenze. Motore, registro, servizi, RLS, storage e trigger veri sullo
// stack Supabase locale; solo dati @example.test; la foto si legge UNA volta (lettura finta), poi nessuna lettura.
//
// Un DDT di 14 righe arrivato in Telegram — riga 6 illeggibile, riga 11 con associazione incerta e 2,5 kg su 2
// ordinati — contro l'ordine inviato al fornitore:
//  · «apri il ricevimento» → riepilogo «12 come l'ordine, 2 da guardare», nessuna scrittura;
//  · la conferma apre UN ricevimento sull'ordine: 14 righe con ciò che riporta il DDT e nessuna quantità arrivata,
//    foto allegata, 0 movimenti; doppio tocco e foto rimandata non ne aprono un secondo e non rileggono la foto;
//  · l'originale si apre con un link firmato da chi è della pasticceria, non da un'altra pasticceria;
//  · nell'app la stessa pratica: le differenze prima, nell'ordine del ricevimento (quello dell'ordine: le righe del
//    DDT adottano le righe d'ordine e ne tengono il posto); «Le altre 12 righe arrivate come sul DDT» mette in
//    bozza solo quelle, «Segna tutto arrivato» è rifiutato; le differenze si scrivono una per una;
//  · la conferma carica 14 righe, una volta, anche se ripetuta; la foto rimandata dopo non apre nulla;
//  · una modifica dall'app fra riepilogo e tocco: il tocco non scrive nulla;
//  · una riga incerta uguale all'ordine resta una differenza; «merce arrivata» in chat non carica le bozze dell'app;
//  · un dubbio di riga che non si colloca: nessuna riga «come sul DDT»;
//  · conferma interrotta fra scrittura e ricevuta: la ripresa usa la stessa chiave, un solo ricevimento.
import { randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as storage from '@/lib/storage';
import { createClient } from '@/lib/supabase/server';
import * as catalog from '@/modules/catalog/service';
import * as documents from '@/modules/documents/service';
import * as receiving from '@/modules/goods-receipts/document-receiving';
import { partitionPractice } from '@/modules/goods-receipts/review';
import * as goodsReceipts from '@/modules/goods-receipts/service';
import * as ordering from '@/modules/ordering/service';
import { acquiredNotice } from '../render';
import { TelegramTestChat, tgText, tgVerb, type TelegramSent } from './telegram-chat';
import { createWorld, linkTelegramChat, png, stockOf, type MimoScript, type World } from './world';

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
const dmy = (iso: string) => iso.split('-').reverse().join('/');
const kg = (n: number) => String(n).replace('.', ',');
const client = async () => (await createClient()) as unknown as SupabaseClient;

/** [ingrediente, ordinato, sul DDT (null = illeggibile)] — lo stesso DDT della prova del turno (e2e/helpers/turno-fixtures.ts). */
const LINES: [string, number, number | null][] = [
  ['Burro', 5, 5], ['Farina 00', 25, 25], ['Zucchero', 10, 10], ['Uova', 6, 6], ['Latte intero', 12, 12],
  ['Panna fresca', 4, null], ['Lievito di birra', 1, 1], ['Sale fino', 2, 2], ['Cioccolato fondente', 3, 3],
  ['Marmellata di albicocche', 4, 4], ['Mandorle pelate', 2, 2.5], ['Vaniglia', 0.1, 0.1], ['Miele', 2, 2], ['Burro di cacao', 1, 1],
];
/** Le due differenze nell'ordine del ricevimento (alfabetico, dall'ordine): la prima che l'app apre è la riga 11. */
const DIFFERENT = ['Mandorle pelate', 'Panna fresca'];
const byName = <T extends { raw_product_name: string }>(rows: T[]) => [...rows].sort((a, b) => a.raw_product_name.localeCompare(b.raw_product_name));
const ISSUES_14 = [{ where: 'riga 6, quantità', kind: 'illeggibile' as const }, { where: 'riga 11, descrizione', kind: 'associazione_incerta' as const }];

function ddtText(header: string, number: string, rows: { name: string; onDdt: number | null; unit: string }[]): string {
  return [
    `${header.toUpperCase()} - Ingrosso alimentare`, 'DOCUMENTO DI TRASPORTO (DDT)', `Numero: ${number}    Data: ${dmy(today())}`, '',
    'RIGA  DESCRIZIONE                  QTA      PREZZO    TOTALE',
    ...rows.map((r, i) => `${String(i + 1).padEnd(6)}${r.name.padEnd(29)}${r.onDdt === null ? `[illeggibile] ${r.unit}` : `${kg(r.onDdt)} ${r.unit}`}`),
  ].join('\n');
}

let w: World;
let tg: TelegramTestChat;
beforeAll(async () => {
  w = await createWorld('ddt-4c', { link: false });
  const chatId = 8_000_000 + Math.floor(Math.random() * 1_000_000);
  await linkTelegramChat(w, chatId);
  tg = new TelegramTestChat(chatId, w.chat);
});

/** Foto in Telegram con la lettura preparata (null = stessi byte già letti). Toglie il riscontro di acquisizione (ADR 017). */
async function photo(script: MimoScript | null, caption: string, bytes: Buffer): Promise<TelegramSent[]> {
  const media = w.chat.photoMessage(script, null, bytes).media!;
  const out = await tg.deliver(tg.message({ photo: [{ file_id: media.id, width: 1280, height: 960, file_size: bytes.length }], caption }));
  return out[0]?.text === acquiredNotice('image') ? out.slice(1) : out;
}
const hasConfirm = (out: TelegramSent[]) => out.flatMap((m) => m.buttons).some((b) => b.callback_data.endsWith(':confirm'));

async function sentOrder(supplierId: string, items: { ingredientProductId: string; quantity: number; unit: string }[]): Promise<string> {
  return w.site(async () => {
    const order = await ordering.createOrder({
      supplierId, orderDate: today(),
      lineItems: items.map((i) => ({ ingredientProductId: i.ingredientProductId, quantity: String(i.quantity), unitSnapshot: i.unit, unitPriceSnapshot: '1' })),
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
type LineRow = {
  id: string; raw_product_name: string; product_id: string | null; order_line_item_id: string | null; qty_received: number; qty_posted: number;
  qty_documented: number | null; document_unit: string | null; document_key: string | null; open_reason: string | null; received_basis: string | null;
};
const linesOf = async (receiptId: string) => {
  const { data, error } = await w.db.from('purchase_receipt_lines')
    .select('id, raw_product_name, product_id, order_line_item_id, qty_received, qty_posted, qty_documented, document_unit, document_key, open_reason, received_basis')
    .eq('receipt_id', receiptId).order('sort_order').order('created_at');
  if (error) throw new Error(error.message);
  return (data as LineRow[]).map((l) => ({ ...l, qty_received: Number(l.qty_received), qty_posted: Number(l.qty_posted), qty_documented: l.qty_documented === null ? null : Number(l.qty_documented) }));
};
const movementsOf = async (orderId: string) => {
  const ids = (await receiptsOf(orderId)).map((r) => r.id);
  if (ids.length === 0) return 0;
  const { count: n, error } = await w.db.from('inventory_movements').select('id', { count: 'exact', head: true }).eq('organization_id', w.orgId).in('reference_id', ids);
  if (error) throw new Error(error.message);
  return n ?? 0;
};
const docsOf = async (number: string) => {
  const { data, error } = await w.db.from('commercial_documents').select('id, storage_path, purchase_order_id').eq('organization_id', w.orgId).eq('document_number', number);
  if (error) throw new Error(error.message);
  return data as { id: string; storage_path: string | null; purchase_order_id: string | null }[];
};
const lastProposalStatus = async () => {
  const { data, error } = await w.db.from('whatsapp_proposals').select('status').eq('organization_id', w.orgId).eq('user_id', w.ownerId)
    .order('created_at', { ascending: false }).limit(1).single();
  if (error) throw new Error(error.message);
  return (data as { status: string }).status;
};
const newSupplier = (name: string) => w.site(async () => (await catalog.createSupplier({ name, email: `${name.toLowerCase().replace(/\s+/gu, '.')}.${randomBytes(3).toString('hex')}@example.test` })).id);
const practiceOf = async (receiptId: string) => {
  const detail = await w.site(() => goodsReceipts.getReceipt(receiptId));
  const units = new Map((await w.site(() => goodsReceipts.listCatalogForPicker())).map((p) => [p.id, p.unit] as const));
  return partitionPractice(detail.lines, detail.orderLines, units);
};

// ─────────────────────────────────────────────────────────────────────────────
describe('4C · un DDT di 14 righe, due dubbie: la pratica nell\'app, per differenze', () => {
  const NUMBER = 'DDT-2026-1407';
  const bytes = png(1_407_000 + Math.floor(Math.random() * 1000));
  let ids: Record<string, string>;
  let units: Record<string, string>;
  let orderId: string;
  let reading: MimoScript;
  let summary: TelegramSent[];
  let receiptId: string;

  beforeAll(async () => {
    const supplierId = await w.site(async () => (await catalog.createSupplier({ name: 'Ingrosso Turno', email: `ingrosso.${randomBytes(3).toString('hex')}@example.test` })).id);
    const known: Record<string, string> = { Burro: w.ingredients.burro, 'Farina 00': w.ingredients.farina, Zucchero: w.ingredients.zucchero, 'Latte intero': w.ingredients.latte };
    ids = {};
    units = {};
    for (const [name] of LINES) {
      units[name] = name === 'Latte intero' ? 'l' : 'kg';
      ids[name] = known[name] ?? await w.site(async () => (await catalog.createIngredient({ name, unit: units[name], supplierId, unitPrice: '1' })).id);
    }
    orderId = await sentOrder(supplierId, LINES.map(([name, ordered]) => ({ ingredientProductId: ids[name], quantity: ordered, unit: units[name] })));
    reading = { text: ddtText('Ingrosso Turno', NUMBER, LINES.map(([name, , onDdt]) => ({ name, onDdt, unit: units[name] }))), issues: ISSUES_14, status: 'parziale' };
  });

  it('foto in Telegram, «apri il ricevimento»: 12 come l\'ordine, 2 da guardare; nulla scritto', async () => {
    const calls = w.chat.mimoCalls;
    summary = await photo(reading, 'apri il ricevimento', bytes);
    const text = tgText(summary);
    expect(text).toMatch(/DDT di 14 righe: 12 come l'ordine, 2 da guardare\./u);
    expect(text).toMatch(/• Panna fresca: la quantità sul DDT non si legge/u);
    expect(text).toMatch(/• Mandorle pelate: la lettura non è sicura che 2,5 kg sia di questa riga[^\n]*sul DDT 2,5 kg, ordinati 2 kg/u);
    expect(text).toMatch(/Nessun carico a magazzino: la foto del DDT non è merce arrivata/u);
    expect(hasConfirm(summary)).toBe(true);
    expect(w.chat.mimoCalls).toBe(calls + 1);
    expect(await receiptsOf(orderId)).toHaveLength(0);
    expect(await docsOf(NUMBER)).toHaveLength(0);
  });

  it('la conferma apre UN ricevimento sull\'ordine: 14 righe col DDT, niente arrivato, foto allegata, 0 movimenti', async () => {
    const calls = w.chat.mimoCalls;
    const done = await tg.tap(tgVerb(summary, 'confirm'));
    const text = tgText(done);
    expect(text).toMatch(/Ricevimento aperto per Ingrosso Turno: 14 righe, foto del DDT allegata\./u);
    expect(text).toMatch(/Nessun movimento di magazzino: la foto del DDT non è merce arrivata\./u);
    expect(text).toMatch(/Da guardare \(2\): Mandorle pelate — [^·]+ · Panna fresca — /u);
    expect(text).toMatch(/Come sul DDT \(12\): nell'app le confermi con un tocco/u);
    const receipts = await receiptsOf(orderId);
    expect(receipts).toHaveLength(1);
    receiptId = receipts[0].id;
    expect(receipts[0].source_document_id).toBeTruthy();
    expect(text).toContain(`/receipts/${receiptId}?differenze=1`);
    const lines = await linesOf(receiptId);
    expect(lines).toHaveLength(14);
    for (const l of lines) {
      const [, , onDdt] = LINES.find(([name]) => name === l.raw_product_name)!;
      expect(l).toMatchObject({ qty_received: 0, qty_posted: 0, received_basis: null, qty_documented: onDdt, product_id: ids[l.raw_product_name] });
      expect(l.document_key && l.order_line_item_id).toBeTruthy();
    }
    expect(lines.filter((l) => l.open_reason).map((l) => l.raw_product_name)).toEqual(DIFFERENT);
    expect(await movementsOf(orderId)).toBe(0);
    expect(w.chat.mimoCalls).toBe(calls);
  });

  it('doppio tocco e foto rimandata: nessun secondo ricevimento, nessuna seconda lettura', async () => {
    const calls = w.chat.mimoCalls;
    expect(tgText(await tg.tap(tgVerb(summary, 'confirm')))).toMatch(/Già fatto/u);
    const again = await photo(null, 'apri il ricevimento', bytes);
    expect(tgText(again)).toMatch(/c'è già un ricevimento aperto con il DDT allegato/u);
    expect(tgText(again)).toContain(`/receipts/${receiptId}?differenze=1`);
    expect(hasConfirm(again)).toBe(false);
    expect(await receiptsOf(orderId)).toHaveLength(1);
    expect(await docsOf(NUMBER)).toHaveLength(1);
    expect(await movementsOf(orderId)).toBe(0);
    expect(w.chat.mimoCalls).toBe(calls);
  });

  it('l\'originale: link firmato per chi è della pasticceria; un\'altra pasticceria non vede pratica, documento né foto', async () => {
    const [doc] = await docsOf(NUMBER);
    expect(doc.storage_path).toMatch(new RegExp(`^${w.orgId}/`, 'u'));
    const signed = await w.site(() => storage.getDocumentSignedUrl(doc.storage_path!, 60));
    expect((await fetch(signed)).status).toBe(200);
    const bare = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/commercial-documents/${doc.storage_path}`);
    expect(bare.ok).toBe(false);
    const x = await createWorld('ddt-4c-x', { link: false });
    await expect(x.site(() => goodsReceipts.getReceipt(receiptId))).rejects.toThrow();
    await expect(x.site(() => documents.getDocument(doc.id))).rejects.toThrow();
    await expect(x.site(() => goodsReceipts.fillAsDocumented(receiptId))).rejects.toThrow();
    const theirs = await x.site(async () => (await client()).storage.from('commercial-documents').createSignedUrl(doc.storage_path!, 60));
    expect(theirs.data?.signedUrl ?? null).toBeNull();
    expect((await linesOf(receiptId)).every((l) => l.qty_received === 0)).toBe(true);
  });

  it('nell\'app la stessa pratica: prima le due differenze, con ordinato e indicato sul DDT; le altre 12 a parte', async () => {
    const practice = (await practiceOf(receiptId))!;
    expect(practice.differences.map((d) => d.line.rawProductName)).toEqual(DIFFERENT);
    expect(practice.asDocument).toHaveLength(12);
    expect(practice.others).toHaveLength(0);
    const [mandorle, panna] = practice.differences;
    expect(panna.check).toMatchObject({ kind: 'difference', documented: null, ordered: 4, left: 4, unit: 'kg' });
    expect(mandorle.check).toMatchObject({ kind: 'difference', documented: 2.5, ordered: 2, left: 2, unit: 'kg' });
    expect(mandorle.check.why).toContain('sul DDT 2,5 kg, ordinati 2 kg');
    // Il latte resta in litri: sul DDT 12 l, come l'ordine.
    expect(practice.asDocument.find((r) => r.line.rawProductName === 'Latte intero')?.check).toMatchObject({ kind: 'as_document', quantity: 12, unit: 'l' });
  });

  it('«Le altre 12 righe arrivate come sul DDT»: solo quelle in bozza; «Segna tutto arrivato» rifiutato; magazzino fermo', async () => {
    await expect(w.site(() => goodsReceipts.fillAllExpected(receiptId))).rejects.toThrow(/DDT letto/u);
    expect(await w.site(() => goodsReceipts.fillAsDocumented(receiptId))).toBe(12);
    for (const l of await linesOf(receiptId)) {
      const onDdt = LINES.find(([name]) => name === l.raw_product_name)![2];
      if (DIFFERENT.includes(l.raw_product_name)) expect([l.qty_received, l.received_basis]).toEqual([0, null]);
      else expect([l.qty_received, l.received_basis]).toEqual([onDdt, 'as_document']);
    }
    // Ripetuto: nessuna riga in più (quelle in bozza non sono più da segnare); le differenze restano.
    expect(await w.site(() => goodsReceipts.fillAsDocumented(receiptId))).toBe(0);
    expect((await practiceOf(receiptId))!.differences.map((d) => d.line.rawProductName)).toEqual(DIFFERENT);
    expect(await movementsOf(orderId)).toBe(0);
  });

  it('le differenze si scrivono una per una; la conferma carica 14 righe, una volta, anche se ripetuta', async () => {
    const lines = await linesOf(receiptId);
    const line = (name: string) => lines.find((l) => l.raw_product_name === name)!.id;
    const butter = (await stockOf(w, ids.Burro)) ?? 0;
    const milk = (await stockOf(w, ids['Latte intero'])) ?? 0;
    await w.site(() => goodsReceipts.updateLine({ lineId: line('Panna fresca'), qtyReceived: '4' }));
    await w.site(() => goodsReceipts.updateLine({ lineId: line('Mandorle pelate'), qtyReceived: '2' }));
    const stated = (await linesOf(receiptId)).filter((l) => l.received_basis === 'stated');
    expect(byName(stated).map((l) => [l.raw_product_name, l.qty_received, l.open_reason, l.qty_documented])).toEqual([['Mandorle pelate', 2, null, 2.5], ['Panna fresca', 4, null, null]]);
    expect(await w.site(() => goodsReceipts.completeReceipt(receiptId))).toBe('completed');
    expect(await movementsOf(orderId)).toBe(14);
    expect(await stockOf(w, ids['Panna fresca'])).toBe(4);
    expect(await stockOf(w, ids['Mandorle pelate'])).toBe(2);
    expect(await stockOf(w, ids.Burro)).toBe(butter + 5);
    expect(await stockOf(w, ids['Latte intero'])).toBe(milk + 12);
    const order = await w.site(() => ordering.getOrder(orderId));
    expect(order.lineItems.every((li) => Math.abs(li.quantity - li.quantityReceived) < 1e-4)).toBe(true);
    // Ritentativo della conferma: rifiutato, nessun carico in più.
    await expect(w.site(() => goodsReceipts.completeReceipt(receiptId))).rejects.toThrow();
    expect(await movementsOf(orderId)).toBe(14);
    expect(await receiptsOf(orderId)).toHaveLength(1);
  });

  it('la stessa foto dopo la conferma: già acquisita e già a magazzino, nulla da aprire né da caricare', async () => {
    const calls = w.chat.mimoCalls;
    const again = await photo(null, 'apri il ricevimento', bytes);
    expect(tgText(again)).toMatch(/già registrato a magazzino: non carico nulla una seconda volta/u);
    expect(hasConfirm(again)).toBe(false);
    expect(await receiptsOf(orderId)).toHaveLength(1);
    expect(await movementsOf(orderId)).toBe(14);
    expect(w.chat.mimoCalls).toBe(calls);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('4C · riepilogo superato, riga incerta uguale all\'ordine, «merce arrivata» dopo le bozze dell\'app', () => {
  const NUMBER = 'DDT-2026-1408';
  const bytes = png(1_408_000 + Math.floor(Math.random() * 1000));
  let orderId: string;
  let receiptId: string;
  const reading = (): MimoScript => ({
    text: ddtText('Bianchi Latticini', NUMBER, [{ name: 'Burro', onDdt: 3, unit: 'kg' }, { name: 'Latte intero', onDdt: 6, unit: 'l' }]),
    issues: [{ where: 'riga 2, descrizione', kind: 'associazione_incerta' }], status: 'parziale',
  });

  beforeAll(async () => {
    orderId = await sentOrder(w.suppliers.bianchi, [{ ingredientProductId: w.ingredients.burro, quantity: 3, unit: 'kg' }, { ingredientProductId: w.ingredients.latte, quantity: 6, unit: 'l' }]);
  });

  it('una quantità scritta nell\'app fra riepilogo e tocco: il tocco non scrive nulla', async () => {
    const summary = await photo(reading(), 'apri il ricevimento', bytes);
    expect(tgText(summary)).toMatch(/DDT di 2 righe: 1 come l'ordine, 1 da guardare\./u);
    expect(tgText(summary)).toMatch(/• Latte intero: la lettura non è sicura che 6 l sia di questa riga/u);
    // Intanto, nell'app: il ricevimento dell'ordine e una quantità in bozza.
    receiptId = await w.site(() => goodsReceipts.createReceipt({ mode: 'bakery', supplierId: '', purchaseOrderId: orderId }));
    const butter = (await linesOf(receiptId)).find((l) => l.product_id === w.ingredients.burro)!;
    await w.site(() => goodsReceipts.updateLine({ lineId: butter.id, qtyReceived: '3' }));
    const tapped = tgText(await tg.tap(tgVerb(summary, 'confirm')));
    expect(tapped).toMatch(/qualcosa è cambiato|non ho scritto nulla|non ci scrivo sopra/u);
    expect((await linesOf(receiptId)).every((l) => l.document_key === null)).toBe(true);
    expect(await receiptsOf(orderId)).toHaveLength(1);
    expect(await docsOf(NUMBER)).toHaveLength(0);
    expect(await movementsOf(orderId)).toBe(0);
    // La bozza dell'app si toglie dall'app: il riepilogo si può rifare.
    await w.site(() => goodsReceipts.updateLine({ lineId: butter.id, qtyReceived: '0' }));
  });

  it('riaperta sul ricevimento dell\'ordine: la riga incerta uguale all\'ordine resta una differenza, fuori dal tocco unico', async () => {
    const calls = w.chat.mimoCalls;
    const summary = await photo(null, 'apri il ricevimento', bytes);
    expect(tgText(summary)).toMatch(/1 come l'ordine, 1 da guardare/u);
    await tg.tap(tgVerb(summary, 'confirm'));
    expect((await receiptsOf(orderId)).map((r) => r.id)).toEqual([receiptId]);
    const lines = await linesOf(receiptId);
    expect(lines).toHaveLength(2);
    expect(lines.every((l) => l.document_key !== null)).toBe(true);
    const practice = (await practiceOf(receiptId))!;
    expect(practice.differences.map((d) => d.line.rawProductName)).toEqual(['Latte intero']);
    expect(practice.differences[0].check).toMatchObject({ documented: 6, ordered: 6 });
    expect(await w.site(() => goodsReceipts.fillAsDocumented(receiptId))).toBe(1);
    const milk = (await linesOf(receiptId)).find((l) => l.product_id === w.ingredients.latte)!;
    expect([milk.qty_received, milk.received_basis]).toEqual([0, null]);
    expect(w.chat.mimoCalls).toBe(calls);
  });

  it('«è arrivato tutto come da DDT» in chat dopo una quantità scritta nell\'app: non la carico io', async () => {
    const milk = (await linesOf(receiptId)).find((l) => l.product_id === w.ingredients.latte)!;
    await w.site(() => goodsReceipts.updateLine({ lineId: milk.id, qtyReceived: '5' }));
    const out = await photo(null, 'è arrivato tutto come da ddt', bytes);
    // La stessa foto riprende la pratica: la quantità scritta nell'app non la conferma la chat.
    expect(tgText(out)).toMatch(/Questa foto è già la pratica del DDT [^:]+: la riprendo/u);
    expect(tgText(out)).toMatch(/nessuna riga che posso caricare adesso[\s\S]*Completa le righe dall'app/u);
    expect(hasConfirm(out)).toBe(false);
    expect(await movementsOf(orderId)).toBe(0);
    // Dall'app si conferma ciò che è stato scritto lì: 3 kg di burro come sul DDT, 5 l di latte detti da chi riceve.
    expect(await w.site(() => goodsReceipts.completeReceipt(receiptId))).toBe('partial');
    expect(await movementsOf(orderId)).toBe(2);
    expect(await receiptsOf(orderId)).toHaveLength(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('4C · un dubbio di riga che la lettura non colloca', () => {
  it('nessuna riga «come sul DDT»: tutte da guardare, il tocco unico non segna nulla', async () => {
    const orderId = await sentOrder(w.suppliers.molino, [{ ingredientProductId: w.ingredients.farina, quantity: 10, unit: 'kg' }, { ingredientProductId: w.ingredients.zucchero, quantity: 5, unit: 'kg' }]);
    const summary = await photo({
      text: ddtText('Molino Verdi', 'DDT-2026-1409', [{ name: 'Farina 00', onDdt: 10, unit: 'kg' }, { name: 'Zucchero', onDdt: 5, unit: 'kg' }]),
      issues: [{ where: 'una riga della tabella', kind: 'associazione_incerta' }], status: 'parziale',
    }, 'apri il ricevimento', png(1_409_000 + Math.floor(Math.random() * 1000)));
    expect(tgText(summary)).toMatch(/DDT di 2 righe: 0 come l'ordine, 2 da guardare\./u);
    expect(tgText(summary)).toMatch(/quantità di riga incerta \(una riga della tabella\)/u);
    await tg.tap(tgVerb(summary, 'confirm'));
    const [receipt] = await receiptsOf(orderId);
    expect((await practiceOf(receipt.id))!.asDocument).toHaveLength(0);
    expect(await w.site(() => goodsReceipts.fillAsDocumented(receipt.id))).toBe(0);
    expect((await linesOf(receipt.id)).every((l) => l.qty_received === 0)).toBe(true);
    expect(await movementsOf(orderId)).toBe(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('4C · conferma interrotta fra scrittura e ricevuta: ripresa con la stessa chiave, un solo effetto', () => {
  it('pratica: la RPC ha scritto, la risposta no; al messaggio dopo la ripresa ritrova lo stesso ricevimento', async () => {
    const supplierId = await newSupplier('Dolciaria Collaudo');
    const orderId = await sentOrder(supplierId, [{ ingredientProductId: w.ingredients.zucchero, quantity: 4, unit: 'kg' }, { ingredientProductId: w.ingredients.farina, quantity: 6, unit: 'kg' }]);
    const summary = await photo({ text: ddtText('Dolciaria Collaudo', 'DDT-2026-1410', [{ name: 'Zucchero', onDdt: 4, unit: 'kg' }, { name: 'Farina 00', onDdt: 6, unit: 'kg' }]) },
      'apri il ricevimento', png(1_410_000 + Math.floor(Math.random() * 1000)));
    expect(tgText(summary)).toMatch(/DDT di 2 righe: 2 come l'ordine, 0 da guardare\./u);
    const real = receiving.receiveDeliveryNote;
    const spy = vi.spyOn(receiving, 'receiveDeliveryNote').mockImplementationOnce(async (raw, key) => {
      await real(raw, key);
      throw new Error('connessione chiusa prima della risposta');
    });
    try {
      const tapped = tgText(await tg.tap(tgVerb(summary, 'confirm')));
      expect(tapped).toMatch(/Non ho ancora la conferma dell'esito/u);
      expect(tapped).not.toMatch(/Ricevimento aperto|connessione chiusa/u);
      expect(await lastProposalStatus()).toBe('applying');
      expect(await receiptsOf(orderId)).toHaveLength(1);
      const next = tgText(await tg.say('quanto burro abbiamo?'));
      expect(next).toMatch(/è registrata, una volta sola/u);
      expect(next).toMatch(/Ricevimento aperto per Dolciaria Collaudo: 2 righe, foto del DDT allegata\./u);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
    const receipts = await receiptsOf(orderId);
    expect(receipts).toHaveLength(1);
    expect(await linesOf(receipts[0].id)).toHaveLength(2);
    expect(await docsOf('DDT-2026-1410')).toHaveLength(1);
    expect(await movementsOf(orderId)).toBe(0);
    expect(await lastProposalStatus()).toBe('applied');
  });

  it('senza ordine (percorso di prima): la ripresa riconosce lo stesso file, nessun secondo ricevimento', async () => {
    const supplierId = await newSupplier('Latteria Collaudo');
    const summary = await photo({ text: ddtText('Latteria Collaudo', 'DDT-2026-1411', [{ name: 'Burro', onDdt: 2, unit: 'kg' }]) },
      'apri il ricevimento', png(1_411_000 + Math.floor(Math.random() * 1000)));
    expect(tgText(summary)).toMatch(/Nessun ordine aperto con Latteria Collaudo: apro un ricevimento senza ordine\./u);
    const real = goodsReceipts.acquireDocument;
    const spy = vi.spyOn(goodsReceipts, 'acquireDocument').mockImplementationOnce(async (raw, file) => {
      await real(raw, file);
      throw new Error('connessione chiusa prima della risposta');
    });
    try {
      expect(tgText(await tg.tap(tgVerb(summary, 'confirm')))).toMatch(/Non ho ancora la conferma dell'esito/u);
      const next = tgText(await tg.say('quanto burro abbiamo?'));
      expect(next).toMatch(/è registrata, una volta sola/u);
      expect(next).toMatch(/non apro un secondo ricevimento/u);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
    const { data, error } = await w.db.from('purchase_receipts').select('id').eq('organization_id', w.orgId).eq('supplier_id', supplierId);
    if (error) throw new Error(error.message);
    expect(data).toHaveLength(1);
    expect(await docsOf('DDT-2026-1411')).toHaveLength(1);
    expect(await lastProposalStatus()).toBe('applied');
  });
});

