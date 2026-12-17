// Pratica del DDT da UNA foto (100), dal punto di vista di chi riceve la merce. Telegram, lettura finta (MiMo con
// risposta salvata), solo dati sintetici @example.test. Il DDT di 15 righe ha: fornitore nuovo, uova in CFZ da
// convertire con sconto 10%, due righe «FARINA 00» con valori diversi, burro su due lotti, panna con la scadenza
// illeggibile, latte che arriva in parte. Il fornitore si aggiunge dall'app; la pratica si riprende e si conferma.
// Poi le prove della §7: doppio tocco, aggiornamento riconsegnato, foto rimandata, ordine 4 + 3 kg, collega che
// cambia una riga dopo il riepilogo, accesso revocato, due organizzazioni con lo stesso numero, fattura successiva.
import { beforeAll, describe, expect, it } from 'vitest';
import { businessToday, addDays } from '@/lib/business-calendar';
import { dmy } from '@/modules/goods-receipts/ddt-practice';
import { addPracticeSupplier } from '@/modules/goods-receipts/document-receiving';
import { getPracticeDocument } from '@/modules/documents/practice';
import { listDocumentsPage } from '@/modules/documents/service';
import { loadPractice } from '@/modules/goods-receipts/practice-state';
import { updateLine } from '@/modules/goods-receipts/service';
import * as ordering from '@/modules/ordering/service';
import * as team from '@/modules/identity/team';
import { notMemberNotice } from '../render';
import { practiceDeliveredToday, PRACTICE_SUPPLIER } from '../__tests__/ddt-practice.fixture';
import { TelegramTestChat, tgText, tgVerb, type TelegramSent } from './telegram-chat';
import { addMember, body, count, createWorld, linkTelegramChat, png, stockOf, verbId, type World } from './world';

const CHAT = 37_000_000 + Math.floor(Math.random() * 900_000);
let w: World;
let tg: TelegramTestChat;
const transcript: string[] = [];
let typedFields = 0;

const show = (label: string, out: TelegramSent[]) => {
  const t = tgText(out);
  transcript.push(`▶ ${label}\n${t}\n   [${out.flatMap((m) => m.buttons).map((b) => b.text).join(' | ')}]`);
  console.info(`\n── ${label} ──\n${t}\n[pulsanti: ${out.flatMap((m) => m.buttons).map((b) => b.text).join(' | ')}]`);
  return t;
};
const button = (out: TelegramSent[], label: string) => {
  const found = [...out].reverse().flatMap((m) => m.buttons).find((b) => b.text.toLowerCase().startsWith(label.toLowerCase()));
  if (!found) throw new Error(`Nessun pulsante «${label}» in: ${tgText(out)} [${out.flatMap((m) => m.buttons).map((b) => b.text).join(' | ')}]`);
  return found.callback_data;
};
/** Segue solo i pulsanti consegnati da Telegram e verifica che puntino alla stessa revisione. */
async function pagesOf(card: TelegramSent[], section: 'items' | 'prices') {
  const first = button(card, section === 'items' ? 'Vedi prodotti' : 'Vedi prezzi');
  const prefix = first.split(':').slice(0, 3).join(':');
  const pages: string[] = [];
  let page = card;
  for (let i = 0; i < 5; i++) {
    const id = i === 0 ? first : button(page, 'Avanti');
    expect(id).toBe([prefix, section, i].join(':'));
    page = await tg.tap(id);
    expect(page).toHaveLength(1);
    expect(() => tgVerb(page, 'confirm')).toThrow();
    expect(button(page, 'Torna al riepilogo')).toBe(prefix + ':overview');
    pages.push(tgText(page));
    if (!page[0].buttons.some(b => b.text === 'Avanti')) {
      expect(await tg.tap(button(page, 'Torna al riepilogo'))).toEqual(card);
      return pages;
    }
  }
  throw new Error('Il DDT sintetico supera cinque pagine.');
}
const say = async (label: string, said: string) => { typedFields++; const o = await tg.say(said); show(`${label} — scrive «${said}»`, o); return o; };
let photoBytes: Buffer;
const COUNTS: Record<string, Record<string, number>> = {};
async function counts(world: World) {
  return {
    fornitori: await count(world, 'suppliers'), ricevimenti: await count(world, 'purchase_receipts'),
    movimenti: await count(world, 'inventory_movements'), lotti: await count(world, 'ingredient_batches'),
    eventi_prezzo: await count(world, 'ingredient_price_events'), documenti: await count(world, 'commercial_documents'),
  };
}
const sendPhoto = async (bytes: Buffer, text = practiceDeliveredToday()) => {
  const media = w.chat.photoMessage({ text, issues: [] }, null, bytes).media!;
  return tg.deliver(tg.message({ photo: [{ file_id: media.id, width: 1280, height: 960, file_size: bytes.length }] }));
};

describe('pratica DDT da una foto: la demo del magazziniere', () => {
  let receiptId: string;
  let out: TelegramSent[];

  beforeAll(async () => {
    w = await createWorld('ddtfoto', { link: false });
    await linkTelegramChat(w, CHAT);
    tg = new TelegramTestChat(CHAT, w.chat);
    photoBytes = png(Math.floor(Math.random() * 1e6));
  });

  it('UNA foto: subito che cosa richiede attenzione, poi la pratica aperta senza carico', async () => {
    const reads = w.chat.mimoCalls;
    out = await sendPhoto(photoBytes);
    const menu = show('foto del DDT', out);
    expect(menu).toContain('Da verificare: nuovo fornitore, 2 lotti di Burro panetto e scadenza di Panna fresca 35%.');
    expect(menu).toMatch(/Da completare: 1 riga con un'unità che non converto da solo \(CFZ\)/u);
    expect(w.chat.mimoCalls).toBe(reads + 1);
    out = await tg.tap(button(out, 'Merce arrivata'));
    // Nessun tocco «Apri pratica»: «Merce arrivata» apre la pratica (nessun carico) e fa la prima domanda.
    const opened = show('«Merce arrivata»', out);
    expect(opened).toMatch(/Pratica aperta: DDT 3304 del 05\/12\/2026 · 15 righe/u);
    expect(opened).toContain('Nessun carico a magazzino per ora.');
    expect(opened).toMatch(/Fornitore «DOLCE FORNITURE SINTETICHE S\.R\.L\.» \(P\. IVA 09876543210 · ordini@dolce-forniture\.example\.test · tel\. 0000\.11\.22\.33\)/u);
    expect(opened).toContain('aggiungilo dall\'app');
    expect(opened).toContain('Collega a un fornitore esistente');
    const { data } = await w.db.from('purchase_receipts').select('id, supplier_id, status, source_document_id').eq('organization_id', w.orgId).eq('ddt_number', '3304').single();
    receiptId = data!.id;
    expect(data).toMatchObject({ supplier_id: null, status: 'draft' });
    expect(opened).toContain('DDT salvato in Magazzino › Documenti › Attivi. File allegato.');
    expect(opened).not.toContain('Foto archiviata');
    expect(opened).toContain(`/documents/${data!.source_document_id}`);
    expect(opened).toContain(`/receipts/${receiptId}?ddt=${data!.source_document_id}`);
    expect(await count(w, 'inventory_movements')).toBe(5); // solo le giacenze iniziali del mondo
    expect(w.chat.mimoCalls).toBe(reads + 1);
  });

  it('in Documenti il DDT si trova per mittente letto anche prima del collegamento', async () => {
    const search = (q: string) => w.site(() => listDocumentsPage({ status: null, type: null, q, page: 1 }));
    const found = await search('Dólce forniture');
    expect(found.total).toBe(1);
    expect(found.items[0]).toMatchObject({
      documentNumber: '3304', documentStatus: 'received', supplierName: null, supplierNameRead: PRACTICE_SUPPLIER,
    });
    expect((await search('ordini@dolce-forniture.example.test')).total).toBe(0);
    expect((await search('inesistente",supplier_id.is.null,(')).total).toBe(0);
    expect((await w.site(() => listDocumentsPage({ status: 'archived', type: null, q: 'Dolce', page: 1 }))).total).toBe(0);
  });

  it('nell\'app: la stessa pratica, la stessa foto, il fornitore precompilato; «Aggiungi fornitore» la collega', async () => {
    const practice = await w.site(() => loadPractice(receiptId));
    expect(practice.lines).toHaveLength(15);
    expect(practice.document?.storagePath).toBeTruthy();
    const doc = await w.site(() => getPracticeDocument(practice.documentId!));
    expect(doc.supplierRead).toMatchObject({ vat: '09876543210', email: 'ordini@dolce-forniture.example.test' });
    // Un collaboratore (baker) aggiunge il fornitore dall'app, con i dati letti.
    const baker = await addMember(w, 'baker', { link: false });
    const added = await baker.site(() => addPracticeSupplier({
      receiptId, name: 'Dolce Forniture Sintetiche S.r.l.', email: doc.supplierRead!.email!, phone: doc.supplierRead!.phone ?? '', notes: `P. IVA ${doc.supplierRead!.vat}`,
    }));
    expect(added.created).toBe(true);
    const linked = await w.site(() => listDocumentsPage({ status: null, type: 'delivery_note', q: 'dolce forniture', page: 1 }));
    expect(linked.items).toMatchObject([{
      id: doc.id, supplierName: 'Dolce Forniture Sintetiche S.r.l.', supplierNameRead: null,
    }]);
    // Il viewer non può.
    const viewer = await addMember(w, 'viewer', { link: false });
    await expect(viewer.site(() => addPracticeSupplier({ receiptId, name: 'Altro', email: 'altro@example.test', phone: '', notes: '' }))).rejects.toBeTruthy();
  });

  it('di nuovo in chat: si chiedono solo le eccezioni, ogni risposta si salva nella pratica', async () => {
    const reads = w.chat.mimoCalls;
    out = await tg.tap(button(out, 'Fornitore aggiunto'));
    expect(show('«Fornitore aggiunto»', out)).toMatch(/righe somigliano a ingredienti che hai già/u);
    out = await tg.tap(button(out, 'Sì, sono quelli'));
    show('«Sì, sono quelli»', out);
    out = await tg.tap(tgVerb(out, 'confirm'));
    expect(show('«Salva» (collegamenti)', out)).toMatch(/Uova fresche cat\. a: sul DDT 1 CFZ\. «CFZ» non è un'unità di magazzino: quante uova ci sono in 1 CFZ\?/u);
    out = await say('confezione', '180');
    expect(tgText(out)).toContain('1 CFZ = 180 pz. Usalo anche per i prossimi DDT di questo fornitore?');
    out = await tg.tap(button(out, 'Sì, ricordalo'));
    expect(show('«Sì, ricordalo»', out)).toContain('Sul DDT: 1 confezione (CFZ) · Ricevute: 180 uova');
    out = await tg.tap(tgVerb(out, 'confirm'));
    expect(show('«Salva» (uova)', out)).toMatch(/r\.4 Burro: 10 kg sul DDT in 2 lotti — A2611 \(scad\. 12\/01\/2027\) e B2614 \(scad\. 20\/01\/2027\)/u);
    out = await say('lotti del burro', '6 + 4');
    expect(tgText(out)).toContain('6 kg lotto A2611 (scad. 12/01/2027) + 4 kg lotto B2614 (scad. 20/01/2027) = 10 kg');
    out = await tg.tap(tgVerb(out, 'confirm'));
    expect(show('«Salva» (burro)', out)).toMatch(/Panna fresca 35%: la scadenza sul DDT non si legge/u);
    out = await say('scadenza della panna', '20/12');
    expect(tgText(out)).toContain('scadenza 20/12/2026');
    out = await tg.tap(tgVerb(out, 'confirm'));
    show('«Salva» (panna)', out);
    expect(button(out, 'Registra carico')).toBe(tgVerb(out, 'confirm'));
    expect(w.chat.mimoCalls).toBe(reads);
    // Nessun carico finora: le risposte sono nella pratica, visibili dall'app.
    const practice = await w.site(() => loadPractice(receiptId));
    const byPos = (n: number) => practice.lines.find((l) => l.position === n)!;
    expect(byPos(3)).toMatchObject({ qtyReceived: 180, unit: 'pz', packSize: 180, qtyPosted: 0 });
    expect(byPos(4).parts).toHaveLength(1);
    expect(byPos(5)).toMatchObject({ expiry: '2026-12-20', expiryBasis: 'confirmed' });
  });

  it('chat chiusa, app: il latte è arrivato in parte (8 l su 12); «riprendi DDT 3304» riparte dal gestionale', async () => {
    const practice = await w.site(() => loadPractice(receiptId));
    const latte = practice.lines.find((l) => l.position === 10)!;
    await w.site(() => updateLine({ lineId: latte.id, qtyReceived: 8 }));
    const reads = w.chat.mimoCalls;
    const oldPage = button(out, 'Vedi prodotti');
    out = await tg.say('riprendi DDT 3304');
    typedFields++;
    const t = show('«riprendi DDT 3304»', out);
    expect(out).toHaveLength(1);
    expect(t).toContain('DDT 3304 · Dolce Forniture Sintetiche S.r.l.');
    expect(t).toContain('416,90 €');
    expect(t).toContain('15 righe');
    expect(t).toContain('arrivati 8 l su 12 l del DDT');
    expect(t).toContain('La pratica resta aperta.');
    expect(t).not.toMatch(/sconto|€\/CFZ|Farina 00 sacco/iu);
    expect(button(out, 'Vedi prodotti')).not.toBe(oldPage);
    const stale = await tg.tap(oldPage);
    expect(() => tgVerb(stale, 'confirm')).toThrow();
    expect(tgText(stale)).toContain('riepilogo più recente');
    expect(tgText(stale)).not.toContain('A2611');
    expect(w.chat.mimoCalls).toBe(reads);
  });

  it('sfogliare i lotti e i prezzi lascia invariati proposta, magazzino e documento', async () => {
    const confirm = tgVerb(out, 'confirm');
    const [, id, revision] = confirm.split(':');
    const snapshot = async () => {
      const { data, error } = await w.db.from('whatsapp_proposals').select('status, revision, request_key, fingerprint, updated_at').eq('id', id).single();
      expect(error).toBeNull();
      return data;
    };
    const before = await snapshot();
    expect(before).toMatchObject({ status: 'open', revision: Number(revision) });
    const stock = await counts(w);
    const reads = w.chat.mimoCalls;
    const products = await pagesOf(out, 'items');
    expect(products).toHaveLength(3);
    expect(products[0]).toContain('1 confezione (CFZ) = 180 uova');
    expect(products[0]).toMatch(/6 kg.*A2611.*4 kg.*B2614/u);
    expect(products[1]).toContain('arrivati 8 l su 12 l del DDT');
    expect(products[2]).toMatch(/Sale fino/iu);
    const prices = await pagesOf(out, 'prices');
    expect(prices[0]).toMatch(/Uova fresche cat\. A[\s\S]*45,00 €\/CFZ · sconto 10% · netto 40,50 € · 0,225 €\/pz/iu);
    expect(prices[2]).toMatch(/Sale fino[\s\S]*0,60 €\/kg/iu);
    expect(prices.join('\n')).toMatch(/merce 364,00 €.*trasporto 15,00 €.*IVA 37,90 €/iu);
    expect(await snapshot()).toEqual(before);
    expect(await counts(w)).toEqual(stock);
    expect(w.chat.mimoCalls).toBe(reads);
  });

  it('un totale unico non sostituisce le quantità dei due lotti di burro', async () => {
    const before = await counts(w);
    const reply = await tg.say('riga 4, 8 kg');
    expect(tgText(reply)).toContain('La riga 4 ha più lotti');
    expect(tgText(reply)).not.toContain('Corretto');
    expect(await counts(w)).toEqual(before);
  });

  it('«Registra carico»: una registrazione per quantità ricevuta, lotti separati, prezzo solo sul documento', async () => {
    const before = { burro: await stockOf(w, w.ingredients.burro), events: await count(w, 'ingredient_price_events'), moves: await count(w, 'inventory_movements') };
    const confirmId = tgVerb(out, 'confirm');
    out = await tg.tap(confirmId);
    // Doppio tocco sullo stesso pulsante: nessun secondo carico.
    const again = show('secondo tocco su «Registra carico»', await tg.tap(confirmId));
    expect(again).toMatch(/^Già fatto, non lo ripeto/u);
    const t = show('«Registra carico»', out);
    expect(out).toHaveLength(1);
    expect(t).toContain('Carico registrato · DDT 3304');
    expect(t).toContain('15 righe caricate · 16 movimenti');
    expect(t).not.toContain('Pratica chiusa');
    expect(() => tgVerb(out, 'confirm')).toThrow();
    expect((await pagesOf(out, 'items')).join('\n')).toMatch(/6 kg.*A2611[\s\S]*4 kg.*B2614/u);
    const savedPrices = (await pagesOf(out, 'prices')).join('\n');
    expect(savedPrices).toContain('0,225 €/pz');
    expect(savedPrices).toContain('Prezzi: salvati sul DDT come prezzi solo documentali');
    const { data: lines } = await w.db.from('purchase_receipt_lines').select('raw_product_name, document_position, qty_received, qty_posted, unit, lot_number, expiry_date, lot_basis, expiry_basis, part_of, pack_size').eq('receipt_id', receiptId).order('document_position').order('created_at');
    console.info(JSON.stringify(lines, null, 1));
    const { data: dl } = await w.db.from('document_line_items').select('position, description, doc_quantity, doc_unit, quantity, unit, list_price, discount, line_total, normalized_price, normalized_unit, price_status').eq('document_id', (await w.site(() => loadPractice(receiptId))).documentId!).order('position');
    console.info(JSON.stringify(dl, null, 1));
    const uova = dl!.find((l) => l.position === 3)!;
    expect(Number(uova.normalized_price)).toBeCloseTo(0.225, 6);
    expect(uova).toMatchObject({ doc_quantity: 1, doc_unit: 'CFZ', price_status: 'document_only' });
    expect(await count(w, 'ingredient_price_events')).toBe(before.events);
    expect(await stockOf(w, w.ingredients.burro)).toBeCloseTo(before.burro! + 10, 6);
    expect(await count(w, 'inventory_movements')).toBe(before.moves + 16);
    const { data: batches } = await w.db.from('ingredient_batches').select('lot_number, expiry_date, quantity_received').eq('organization_id', w.orgId).eq('ingredient_product_id', w.ingredients.burro).in('lot_number', ['A2611', 'B2614']).order('lot_number');
    expect(batches?.map((b) => [b.lot_number, b.expiry_date, Number(b.quantity_received)])).toEqual([['A2611', '2027-01-12', 6], ['B2614', '2027-01-20', 4]]);
    COUNTS.after = await counts(w);
    console.info(`\nCAMPI SCRITTI DALL'OPERATORE: ${typedFields} · letture AI: ${w.chat.mimoCalls}\n${transcript.join('\n\n')}`);
  });
});

// ── §7: conferme ripetute, duplicati, concorrenza, ordini, accessi ──────────────────────────────────────────────
describe('pratica DDT: ripetizioni e casi limite', () => {
  it('la stessa foto rimandata e lo stesso aggiornamento riconsegnato: nessuna seconda pratica, nessun carico in più', async () => {
    const before = await counts(w);
    const reads = w.chat.mimoCalls;
    // Stesso file: la lettura già fatta si riusa (nessuna risposta preparata per il lettore).
    const media = w.chat.photoMessage(null, null, photoBytes).media!;
    const update = tg.message({ photo: [{ file_id: media.id, width: 1280, height: 960, file_size: photoBytes.length }] });
    let o = await tg.deliver(update);
    await tg.deliver(update); // Telegram riconsegna lo stesso aggiornamento
    show('stessa foto rimandata', o);
    o = await tg.tap(button(o, 'Merce arrivata'));
    const t = show('«Merce arrivata» sulla stessa foto', o);
    // La stessa foto riprende la pratica da sola: nessun tocco «Riprendi pratica», nessuna seconda pratica.
    expect(t).toMatch(/Questa foto è già la pratica del DDT 3304: la riprendo da dov'era rimasta/u);
    expect(await counts(w)).toEqual(before);
    expect(w.chat.mimoCalls).toBe(reads);
    expect(COUNTS.after).toEqual(before);
  });

  it('seconda foto dello stesso DDT con righe solo in parte uguali: chiede prima di unire', async () => {
    const before = await counts(w);
    const rows = practiceDeliveredToday().split('\n').filter((l) => /^[A-Z0-9]+ \| /u.test(l) && !l.startsWith('Codice')).slice(0, 10);
    let o = await sendPhoto(png(Math.floor(Math.random() * 1e6)), practiceDeliveredToday({ rows, footer: false }));
    o = await tg.tap(button(o, 'Merce arrivata'));
    const t = show('altra foto, righe in parte diverse', o);
    expect(t).toMatch(/le righe coincidono solo in parte \(10 su 15\)\. Non unisco nulla da solo/u);
    expect(await counts(w)).toEqual({ ...before, documenti: before.documenti });
  });

  it('formato ricordato: il DDT dopo propone 180, l\'operatore lo cambia in 150 e ne arrivano 140; il prezzo resta 40,50 / 150', async () => {
    const rows = ['UOV180 | UOVA FRESCHE CAT. A | 1 | CFZ | 1.0 | LU0499 | 27/12/2026 | 45.00000 | 10% | 40.50', 'BUR10 | BURRO PANETTO | 2 | KG | 2.0 | A2611 | 12/01/2027 | 9.00000 | | 18.00'];
    let o = await sendPhoto(png(Math.floor(Math.random() * 1e6)), practiceDeliveredToday({ number: '3305', date: '08/12/2026', rows, footer: false }));
    o = await tg.tap(button(o, 'Merce arrivata'));
    expect(show('3305 aperta', o)).toMatch(/L'ultima volta per questo articolo era 180 uova per CFZ\. Vale ancora\?/u);
    o = await say('formato cambiato', '150');
    o = await tg.tap(button(o, 'Sì, ricordalo'));
    expect(show('ricorda 150', o)).toContain('Ricevute: 150 uova');
    o = await tg.tap(tgVerb(o, 'confirm'));
    show('salvato 150', o);
    const { data: link } = await w.db.from('supplier_item_links').select('pack_size, pack_unit').eq('organization_id', w.orgId).eq('item_key', 'code:uov180').single();
    expect(Number(link!.pack_size)).toBe(150);
    const { data: r } = await w.db.from('purchase_receipts').select('id').eq('organization_id', w.orgId).eq('ddt_number', '3305').single();
    const p = await w.site(() => loadPractice(r!.id));
    await w.site(() => updateLine({ lineId: p.lines.find((l) => l.position === 1)!.id, qtyReceived: 140 }));
    o = await tg.say('riprendi DDT 3305');
    const t = show('3305 riepilogo', o);
    expect(t).toMatch(/arrivati 140 pz su 150 pz del DDT/u);
    expect(t).toContain('0,270 €/pz');
    o = await tg.tap(tgVerb(o, 'confirm'));
    show('3305 caricata', o);
    const { data: dl } = await w.db.from('document_line_items').select('normalized_price').eq('document_id', p.documentId!).eq('position', 1).single();
    expect(Number(dl!.normalized_price)).toBeCloseTo(0.27, 6);
    // Lotto già esistente (A2611 del burro): un'altra registrazione dello stesso lotto, la giacenza cresce di 2 kg.
    const { data: batches } = await w.db.from('ingredient_batches').select('lot_number, quantity_received').eq('organization_id', w.orgId).eq('ingredient_product_id', w.ingredients.burro).eq('lot_number', 'A2611');
    console.info(`lotto A2611 dopo la seconda consegna: ${JSON.stringify(batches)}`);
    expect(batches!.reduce((a, b) => a + Number(b.quantity_received), 0)).toBeCloseTo(8, 6);
  });

  it('passo accessorio mancato (prezzo sul documento): alla ripresa si rifà solo quello, il magazzino non cambia', async () => {
    const { data: r } = await w.db.from('purchase_receipts').select('id, source_document_id').eq('organization_id', w.orgId).eq('ddt_number', '3304').single();
    await w.db.from('document_line_items').update({ normalized_price: null }).eq('document_id', r!.source_document_id).eq('position', 3);
    const before = await counts(w);
    let o = await tg.say('riprendi DDT 3304');
    expect(show('ripresa dopo prezzo mancato', o)).toContain('manca solo questo passo sul documento');
    o = await tg.tap(tgVerb(o, 'confirm'));
    show('«Completa prezzi»', o);
    const { data: dl } = await w.db.from('document_line_items').select('normalized_price').eq('document_id', r!.source_document_id).eq('position', 3).single();
    expect(Number(dl!.normalized_price)).toBeCloseTo(0.225, 6);
    expect(await counts(w)).toEqual(before);
  });

  it('ordine con 4 kg attesi e 7 kg consegnati: 4 kg sull\'ordine, 3 kg separati, +7 kg', async () => {
    const order = await w.site(async () => {
      const created = await ordering.createOrder({ supplierId: w.suppliers.molino, orderDate: '2026-12-09', lineItems: [{ ingredientProductId: w.ingredients.farina, quantity: '4', unitSnapshot: 'kg', unitPriceSnapshot: '1' }] });
      await ordering.changeOrderStatus(created.id, { status: 'sent' });
      return created.id;
    });
    const stock = (await stockOf(w, w.ingredients.farina))!;
    const rows = ['FAR00 | FARINA 00 | 1 | KG | 7.0 | LF9 | 31/10/2027 | 1.00000 | | 7.00'];
    let o = await sendPhoto(png(Math.floor(Math.random() * 1e6)), practiceDeliveredToday({ supplier: 'MOLINO VERDI S.R.L.', supplierDetails: [], number: 'MV-77', date: '09/12/2026', rows, footer: false }));
    o = await tg.tap(button(o, 'Merce arrivata'));
    expect(show('molino: apertura', o)).toMatch(/ordine del 09\/12\/2026/u);
    const t = show('molino: riepilogo', o);
    expect(t).toContain('4 kg sull\'ordine + 3 kg fuori ordine');
    o = await tg.tap(tgVerb(o, 'confirm'));
    show('molino: caricato', o);
    expect(await stockOf(w, w.ingredients.farina)).toBeCloseTo(stock + 7, 6);
    const { data: oli } = await w.db.from('order_line_items').select('quantity_received').eq('purchase_order_id', order).single();
    expect(Number(oli!.quantity_received)).toBe(4);
  });

  it('collega che cambia una riga dopo il riepilogo, conferme da due persone, accesso revocato prima della conferma', async () => {
    const baker = await addMember(w, 'baker');
    const rows = ['FRA01 | FRAGOLE | 2 | KG | 2.0 | LFR9 | 12/12/2026 | 6.00000 | | 12.00', 'SAL01 | SALE FINO | 1 | KG | 1.0 | LS9 | 31/12/2029 | 0.60000 | | 0.60'];
    let o = await sendPhoto(png(Math.floor(Math.random() * 1e6)), practiceDeliveredToday({ number: '3306', date: '09/12/2026', rows, footer: false }));
    o = await tg.tap(button(o, 'Merce arrivata'));
    const ownerSummary = o;
    show('3306 riepilogo del titolare', o);
    const { data: r } = await w.db.from('purchase_receipts').select('id').eq('organization_id', w.orgId).eq('ddt_number', '3306').single();
    // Il collega riprende la stessa pratica dalla sua chat.
    const bakerSummary = await baker.chat.say('riprendi DDT 3306');
    expect(body(bakerSummary)).toContain('Registra carico');
    // Dall'app cambia le fragole: 1,5 kg.
    const p = await w.site(() => loadPractice(r!.id));
    await baker.site(() => updateLine({ lineId: p.lines.find((l) => l.position === 1)!.id, qtyReceived: 1.5 }));
    const moves = await count(w, 'inventory_movements');
    o = await tg.tap(tgVerb(ownerSummary, 'confirm'));
    const changed = show('titolare conferma dopo la modifica del collega', o);
    expect(changed).toMatch(/qualcosa è cambiato[\s\S]*Fragole · 1,5 kg/u);
    expect(await count(w, 'inventory_movements')).toBe(moves);
    // Il collega viene rimosso: il suo pulsante non vale più.
    await w.site(() => team.removeMember({ userId: baker.userId }));
    expect(body(await baker.chat.tap(verbId(bakerSummary, 'confirm')))).toBe(notMemberNotice('whatsapp'));
    o = await tg.tap(tgVerb(o, 'confirm'));
    show('titolare conferma la versione aggiornata', o);
    expect(await count(w, 'inventory_movements')).toBe(moves + 2);
  });

  it('conferme concorrenti dalla chat del titolare e da quella del collega: un solo carico', async () => {
    const baker = await addMember(w, 'baker');
    const rows = ['MIE01 | MIELE MILLEFIORI | 1 | KG | 1.0 | LM9 | 31/12/2027 | 8.00000 | | 8.00'];
    let o = await sendPhoto(png(Math.floor(Math.random() * 1e6)), practiceDeliveredToday({ number: '3307', date: '09/12/2026', rows, footer: false }));
    o = await tg.tap(button(o, 'Merce arrivata'));
    const ownerConfirm = tgVerb(o, 'confirm');
    const bakerSummary = await baker.chat.say('riprendi DDT 3307');
    const moves = await count(w, 'inventory_movements');
    const [a, b] = await Promise.all([tg.tap(ownerConfirm), baker.chat.tap(verbId(bakerSummary, 'confirm'))]);
    const both = [tgText(a), body(b)];
    console.info(`conferme concorrenti:\n${both.join('\n---\n')}`);
    expect(both.filter((t) => /merce registrata a magazzino/u.test(t))).toHaveLength(1);
    expect(await count(w, 'inventory_movements')).toBe(moves + 1);
  });

  it('il nome del Molino con i recapiti di Dolce Forniture richiede una scelta prima del carico', async () => {
    const stock = await stockOf(w, w.ingredients.farina);
    const rows = ['FAR00 | FARINA 00 | 1 | KG | 7.0 | LF9 | 31/10/2027 | 1.00000 | | 7.00'];
    const menu = await sendPhoto(png(Math.floor(Math.random() * 1e6)), practiceDeliveredToday({
      supplier: 'MOLINO VERDI S.R.L.', number: 'MV-78', date: '09/12/2026', rows, footer: false,
    }));
    const practice = await tg.tap(button(menu, 'Merce arrivata'));
    expect(tgText(practice)).toContain('i recapiti del mittente indicano un altro fornitore');
    expect(tgText(practice)).toContain('Quale fornitore collego?');
    expect(() => tgVerb(practice, 'confirm')).toThrow();
    expect(await stockOf(w, w.ingredients.farina)).toBe(stock);
  });

  it('due organizzazioni con lo stesso numero di DDT: due pratiche separate', async () => {
    const other = await createWorld('ddtfoto2', { link: false });
    const chat2 = CHAT + 1;
    await linkTelegramChat(other, chat2);
    const tg2 = new TelegramTestChat(chat2, other.chat);
    const media = other.chat.photoMessage({ text: practiceDeliveredToday(), issues: [] }, null, photoBytes).media!;
    let o = await tg2.deliver(tg2.message({ photo: [{ file_id: media.id, width: 1280, height: 960, file_size: photoBytes.length }] }));
    o = await tg2.tap(button(o, 'Merce arrivata'));
    expect(tgText(o)).toMatch(/Pratica aperta: DDT 3304/u);
    expect(await count(other, 'purchase_receipts')).toBe(1);
    expect(await count(w, 'purchase_receipts', (q) => q.eq('ddt_number', '3304'))).toBe(1);
  });

  it('fattura successiva della stessa consegna: si archivia, il magazzino non cambia, il prezzo del catalogo resta fermo finché non è verificata', async () => {
    const before = await counts(w);
    const stock = await stockOf(w, w.ingredients.burro);
    const invoice = practiceDeliveredToday({ number: 'F-3304', date: '10/12/2026' }).replace('DOCUMENTO DI TRASPORTO (D.D.T.)', 'FATTURA ACCOMPAGNATORIA · rif. DDT 3304 del 05/12/2026');
    let o = await sendPhoto(png(Math.floor(Math.random() * 1e6)), invoice);
    show('foto della fattura', o);
    o = await tg.tap(button(o, 'Archivia fattura'));
    show('«Archivia fattura»', o);
    o = await tg.say('180 pz'); show('fattura: confezione delle uova', o);
    o = await tg.tap(tgVerb(o, 'confirm'));
    show('fattura archiviata', o);
    const prices = show('«applica i prezzi della fattura F-3304»', await tg.say('applica i prezzi della fattura F-3304'));
    const after = await counts(w);
    expect(after.movimenti).toBe(before.movimenti);
    expect(after.eventi_prezzo).toBe(before.eventi_prezzo);
    expect(after.documenti).toBe(before.documenti + 1);
    expect(await stockOf(w, w.ingredients.burro)).toBe(stock);
    COUNTS.invoice = { ...after };
    void prices;
  });

  it('riepilogo finale dei conteggi', () => {
    console.info(`CONTEGGI dopo la fattura: ${JSON.stringify(COUNTS.invoice)}`);
    console.info(`CONTEGGI dopo la demo: ${JSON.stringify(COUNTS.after)}`);
  });
});

it('«Correggi» resta sul DDT selezionato e la vecchia pagina non consente di confermare', async () => {
  const local = await createWorld('ddtscelta', { link: false, emptyCatalog: true });
  const chatId = CHAT + 1_000_000;
  await linkTelegramChat(local, chatId);
  const chat = new TelegramTestChat(chatId, local.chat);
  const yesterday = dmy(addDays(businessToday(), -1));
  const open = async (number: string) => {
    const rows = ['FARINA', 'ORZO', 'AVENA', 'FARRO', 'RISO', 'SEGALE'].map((product, i) =>
      `M${number}${i} | ${product} | 1 | KG | 10.0 | L${number} | ${i ? '' : yesterday} | 1.20000 | | 12.00`);
    const text = practiceDeliveredToday({ number, rows, supplier: 'MOLINO VERDI S.R.L.', supplierDetails: [], footer: false });
    const media = local.chat.photoMessage({ text, issues: [] }, null).media!;
    const menu = await chat.deliver(chat.message({ photo: [{ file_id: media.id, width: 1200, height: 980, file_size: 700 }] }));
    const response = await chat.tap(button(menu, 'Merce arrivata'));
    expect(tgText(response)).toContain(`scaduto il ${yesterday}`);
    return response;
  };
  const first = await open('6191');
  const second = await open('6192');
  const before = await counts(local);
  const prompt = await chat.tap(tgVerb(first, 'fix'));
  expect(tgText(prompt)).toContain('DDT 6191');
  expect(tgText(prompt)).not.toContain('SEGALE');
  const corrected = await chat.say('riga 3, 8 kg');
  expect(tgText(corrected)).toContain('DDT 6191');
  expect(tgText(corrected)).toContain('arrivati 8 kg su 10 kg');
  expect(tgVerb(corrected, 'confirm').split(':')[1]).toBe(tgVerb(first, 'confirm').split(':')[1]);
  const stale = await chat.tap(button(first, 'Vedi prodotti'));
  expect(() => tgVerb(stale, 'confirm')).toThrow();
  expect(tgText(stale)).not.toContain('Farina');
  const other = await chat.tap(button(second, 'Vedi prodotti'));
  expect(tgText(other)).toMatch(/3\. .*Avena.*10 kg/iu);
  expect(await counts(local)).toEqual(before);
});
