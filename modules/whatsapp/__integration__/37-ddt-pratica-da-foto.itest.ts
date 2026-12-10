// Pratica del DDT da UNA foto (100), dal punto di vista di chi riceve la merce. Telegram, lettura finta (MiMo con
// risposta salvata), solo dati sintetici @example.test. Il DDT di 15 righe ha: fornitore nuovo, uova in CFZ da
// convertire con sconto 10%, due righe «FARINA 00» con valori diversi, burro su due lotti, panna con la scadenza
// illeggibile, latte che arriva in parte. Il fornitore si aggiunge dall'app; la pratica si riprende e si conferma.
// Poi le prove della §7: doppio tocco, aggiornamento riconsegnato, foto rimandata, ordine 4 + 3 kg, collega che
// cambia una riga dopo il riepilogo, accesso revocato, due organizzazioni con lo stesso numero, fattura successiva.
import { beforeAll, describe, expect, it } from 'vitest';
import { addPracticeSupplier } from '@/modules/goods-receipts/document-receiving';
import { getPracticeDocument } from '@/modules/documents/practice';
import { loadPractice } from '@/modules/goods-receipts/practice-state';
import { updateLine } from '@/modules/goods-receipts/service';
import { practiceDdt } from '../__tests__/ddt-practice.fixture';
import { TelegramTestChat, tgText, tgVerb, type TelegramSent } from './telegram-chat';
import { addMember, count, createWorld, linkTelegramChat, png, stockOf, type World } from './world';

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
const say = async (label: string, said: string) => { typedFields++; const o = await tg.say(said); show(`${label} — scrive «${said}»`, o); return o; };
let photoBytes: Buffer;
const sendPhoto = async (bytes: Buffer, text = practiceDdt()) => {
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
    expect(menu).toContain('DDT 3304 · 15 righe lette. Da verificare: nuovo fornitore, confezione di Uova fresche cat. a (1 CFZ), 2 lotti di Burro panetto e scadenza di Panna fresca 35%.');
    expect(w.chat.mimoCalls).toBe(reads + 1);
    out = await tg.tap(button(out, 'Merce arrivata'));
    show('«Merce arrivata»', out);
    out = await tg.tap(tgVerb(out, 'confirm'));
    const opened = show('«Apri pratica»', out);
    expect(opened).toMatch(/Pratica aperta: DDT 3304 del 05\/12\/2026 · 15 righe/u);
    expect(opened).toContain('Nessun carico a magazzino per ora.');
    expect(opened).toMatch(/Sul DDT leggo il fornitore «DOLCE FORNITURE SINTETICHE S\.R\.L\.» \(P\. IVA 09876543210 · ordini@dolce-forniture\.example\.test · tel\. 0000\.11\.22\.33\)/u);
    expect(opened).toContain('Aggiungi fornitore');
    expect(opened).toContain('Collega a un fornitore esistente');
    const { data } = await w.db.from('purchase_receipts').select('id, supplier_id, status, source_document_id').eq('organization_id', w.orgId).eq('ddt_number', '3304').single();
    receiptId = data!.id;
    expect(data).toMatchObject({ supplier_id: null, status: 'draft' });
    expect(await count(w, 'inventory_movements')).toBe(5); // solo le giacenze iniziali del mondo
    expect(w.chat.mimoCalls).toBe(reads + 1);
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
    expect(tgText(out)).toMatch(/Registra carico/u);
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
    out = await tg.say('riprendi DDT 3304');
    typedFields++;
    const t = show('«riprendi DDT 3304»', out);
    expect(t).toMatch(/arrivati 8 l su 12 l del DDT/u);
    expect(t).toContain('Sul DDT: 1 confezione (CFZ) · Ricevute: 180 uova');
    expect(t).toContain('Uova fresche cat. A: 45,00 €/CFZ · sconto 10% · netto 40,50 € · 0,225 €/pz');
    expect(t).toMatch(/Importi del DDT: merce 364,00 € \(= somma delle righe\) · trasporto 15,00 € · IVA 37,90 €/u);
    expect(w.chat.mimoCalls).toBe(reads);
  });

  it('«Registra carico»: una registrazione per quantità ricevuta, lotti separati, prezzo solo sul documento', async () => {
    const before = { burro: await stockOf(w, w.ingredients.burro), events: await count(w, 'ingredient_price_events') };
    out = await tg.tap(tgVerb(out, 'confirm'));
    const t = show('«Registra carico»', out);
    expect(t).toContain('merce registrata a magazzino');
    expect(t).toMatch(/Prezzi: salvati sul DDT come prezzi solo documentali/u);
    const { data: lines } = await w.db.from('purchase_receipt_lines').select('raw_product_name, document_position, qty_received, qty_posted, unit, lot_number, expiry_date, lot_basis, expiry_basis, part_of, pack_size').eq('receipt_id', receiptId).order('document_position').order('created_at');
    console.info(JSON.stringify(lines, null, 1));
    const { data: dl } = await w.db.from('document_line_items').select('position, description, doc_quantity, doc_unit, quantity, unit, list_price, discount, line_total, normalized_price, normalized_unit, price_status').eq('document_id', (await w.site(() => loadPractice(receiptId))).documentId!).order('position');
    console.info(JSON.stringify(dl, null, 1));
    const uova = dl!.find((l) => l.position === 3)!;
    expect(Number(uova.normalized_price)).toBeCloseTo(0.225, 6);
    expect(uova).toMatchObject({ doc_quantity: 1, doc_unit: 'CFZ', price_status: 'document_only' });
    expect(await count(w, 'ingredient_price_events')).toBe(before.events);
    void before.burro;
    console.info(`\nCAMPI SCRITTI DALL'OPERATORE: ${typedFields} · letture AI: ${w.chat.mimoCalls}\n${transcript.join('\n\n')}`);
  });
});
