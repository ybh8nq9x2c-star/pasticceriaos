// Fornitore della pratica DDT dal webhook Telegram (100): i tre difetti visti al primo collaudo dal telefono.
//   1) Mittente: «1 di 1», «Pagina 1 di 2», mittente e destinatario sullo stesso foglio, solo la P. IVA.
//   2) «Fornitore aggiunto» dopo la creazione dalla normale anagrafica (Fornitori › Nuovo, senza «Collega alla
//      pratica»): si rileggono pratica e fornitori e si propone il candidato; nessun collegamento da solo.
//   3) Risposte vere davanti all'elenco: «Il fornitore è …», «È …», «Quality Food srl», «È il primo» (sull'elenco
//      mostrato, anche con un fornitore aggiunto dopo), omonimi, fornitore di un'altra organizzazione.
//   4) Pratica già aperta con «1 di 1» salvato: si sceglie il fornitore senza rifotografare, righe e correzioni
//      restano, poi la prossima eccezione; un vecchio pulsante non cambia il fornitore.
// Solo dati sintetici (@example.test), lettura finta (MiMo con risposta salvata): nessuna chiamata AI a pagamento.
import { beforeAll, describe, expect, it } from 'vitest';
import * as catalog from '@/modules/catalog/service';
import { loadPractice } from '@/modules/goods-receipts/practice-state';
import { updateLine } from '@/modules/goods-receipts/service';
import { practiceDdt } from '../__tests__/ddt-practice.fixture';
import { TelegramTestChat, tgText, tgVerb, type TelegramSent } from './telegram-chat';
import { count, createWorld, linkTelegramChat, png, type World } from './world';

const CHAT = 41_000_000 + Math.floor(Math.random() * 900_000);
let w: World;
let tg: TelegramTestChat;
const dialog: string[] = [];

const show = (label: string, out: TelegramSent[]) => {
  const t = tgText(out);
  const buttons = out.flatMap((m) => m.buttons).map((b) => b.text).join(' | ');
  dialog.push(`▶ ${label}\n${t}\n   [${buttons}]`);
  console.info(`\n── ${label} ──\n${t}\n[pulsanti: ${buttons}]`);
  return t;
};
const button = (out: TelegramSent[], label: string) => {
  const found = [...out].reverse().flatMap((m) => m.buttons).find((b) => b.text.toLowerCase().startsWith(label.toLowerCase()));
  if (!found) throw new Error(`Nessun pulsante «${label}» in: ${tgText(out)} [${out.flatMap((m) => m.buttons).map((b) => b.text).join(' | ')}]`);
  return found.callback_data;
};
const SENDER = 'FORNITURE DOLCIARIE ESEMPIO S.r.l.';
/** Il foglio del primo collaudo: «1 di 1» sopra la ragione sociale, 15 righe (una in CFZ). */
const sheet = (number: string, head = `1 di 1\n\n${SENDER}`) => practiceDdt({ number, date: '10/12/2026', supplier: head });
async function photo(text: string, chat = tg, world = w) {
  const bytes = png(Math.floor(Math.random() * 1e9));
  const media = world.chat.photoMessage({ text, issues: [] }, null, bytes).media!;
  return chat.deliver(chat.message({ photo: [{ file_id: media.id, width: 1280, height: 960, file_size: bytes.length }] }));
}
async function receiptOf(number: string, world = w) {
  const { data } = await world.db.from('purchase_receipts').select('id, supplier_id, status, source_document_id').eq('organization_id', world.orgId).eq('ddt_number', number).single();
  return data!;
}
/** Una pratica aperta (foto → «Merce arrivata»): la domanda sul fornitore. */
async function openPractice(number: string, head?: string) {
  let out = await photo(sheet(number, head));
  show(`foto DDT ${number}`, out);
  out = await tg.tap(button(out, 'Merce arrivata'));
  return out;
}

describe('fornitore della pratica DDT: dal foglio all\'anagrafica e ritorno', () => {
  beforeAll(async () => {
    w = await createWorld('ddtforn', { link: false });
    await linkTelegramChat(w, CHAT);
    tg = new TelegramTestChat(CHAT, w.chat);
  });

  it('1) mittente: mai la pagina, mai il destinatario, mai un nome inventato', async () => {
    // «1 di 1» prima della ragione sociale.
    let out = await photo(sheet('0123/2026'));
    let t = show('«1 di 1» prima della ragione sociale', out);
    expect(t).toContain(`DDT n. 0123/2026 di ${SENDER}, del 10/12/2026`);
    expect(t).not.toMatch(/1 di 1/u);
    // «Pagina 1 di 2», ragione sociale e indirizzo sulla stessa riga.
    out = await photo(sheet('P-12', 'Pagina 1 di 2\nQUALITY SINTETICA S.r.l. - Strada Bassa, 69 - 05035 Narni (TR)'));
    t = show('«Pagina 1 di 2»', out);
    expect(t).toContain('DDT n. P-12 di QUALITY SINTETICA S.r.l.');
    // Mittente e destinatario affiancati.
    out = await photo(sheet('MD-1', 'DOLCE FORNITURE SINTETICHE S.R.L.          Spett.le PASTICCERIA DEL COLLAUDO S.R.L.'));
    t = show('mittente e destinatario', out);
    expect(t).toContain('DDT n. MD-1 di DOLCE FORNITURE SINTETICHE S.R.L.');
    expect(t).not.toMatch(/COLLAUDO/u);
    // Solo la P. IVA: si chiede, non si inventa.
    out = await photo(sheet('IV-9', 'Pagina 1 di 1'));
    t = show('solo P. IVA', out);
    expect(t).toMatch(/Ho riconosciuto il DDT n\. IV-9, del 10\/12\/2026/u);
    out = await tg.tap(button(out, 'Merce arrivata'));
    t = show('«Merce arrivata» (solo P. IVA)', out);
    expect(t).toContain('Sul DDT non leggo con certezza il nome del fornitore (P. IVA 09876543210');
    expect(t).not.toMatch(/«Pagina|«1 di 1»|non leggibile/u);
    const doc = await w.db.from('commercial_documents').select('supplier_read').eq('organization_id', w.orgId).eq('document_number', 'IV-9').single();
    expect((doc.data!.supplier_read as { name: string | null }).name).toBeNull();
  });

  it('2) «Fornitore aggiunto» dopo Fornitori › Nuovo: candidato coerente, una scelta, la stessa pratica', async () => {
    const before = { fornitori: await count(w, 'suppliers'), movimenti: await count(w, 'inventory_movements') };
    let out = await openPractice('0123/2026');
    let t = show('«Merce arrivata»', out);
    expect(t).toMatch(/Pratica aperta: DDT 0123\/2026 del 10\/12\/2026 · 15 righe/u);
    expect(t).toContain(`Sul DDT leggo il fornitore «${SENDER}» (P. IVA 09876543210`);
    expect(t).toContain('Da questa chat non creo fornitori');
    expect(t).not.toMatch(/WhatsApp/u);
    const practice = await receiptOf('0123/2026');
    expect(practice.supplier_id).toBeNull();
    // Il precompilato di «Aggiungi fornitore» è il mittente.
    const doc = await w.db.from('commercial_documents').select('supplier_read').eq('id', practice.source_document_id!).single();
    expect((doc.data!.supplier_read as { name: string }).name).toBe(SENDER);

    // Prima di creare il fornitore: «Fornitore aggiunto» non collega nulla, lo dice.
    out = await tg.tap(button(out, 'Fornitore aggiunto'));
    t = show('«Fornitore aggiunto» prima di crearlo', out);
    expect(t).toContain(`Il DDT 0123/2026 del 10/12/2026 non è ancora collegato a un fornitore, e in anagrafica non trovo «${SENDER}»`);

    // Fornitori › Nuovo: la pagina ordinaria, SENZA «Collega alla pratica» (come al primo collaudo, anche il refuso).
    const reads = w.chat.mimoCalls;
    const created = await w.site(() => catalog.createSupplier({ name: 'FORNITURE DOLCIARIE ESEMPIO S.r.I.', email: `forniture.${w.tag}@example.test` }));
    expect((await receiptOf('0123/2026')).supplier_id).toBeNull();
    out = await tg.tap(button(out, 'Fornitore aggiunto'));
    t = show('«Fornitore aggiunto» dopo Fornitori › Nuovo', out);
    expect(t).toContain(`non è ancora collegato a un fornitore. In anagrafica c'è un fornitore con il nome letto sul DDT («${SENDER}»): tocca il suo nome per collegarlo`);
    expect(t).toContain('1. FORNITURE DOLCIARIE ESEMPIO S.r.I.');
    expect((await receiptOf('0123/2026')).supplier_id).toBeNull(); // la sola creazione non collega
    out = await tg.tap(button(out, '1 · FORNITURE'));
    t = show('sceglie il fornitore', out);
    expect(t).toContain('Collega fornitore · DDT 0123/2026 · FORNITURE DOLCIARIE ESEMPIO S.r.I.');
    expect(t).toContain('Collego la pratica del DDT 0123/2026 del 10/12/2026 (15 righe) a FORNITURE DOLCIARIE ESEMPIO S.r.I.');
    expect(t).not.toContain('S.r.I..');
    out = await tg.tap(tgVerb(out, 'confirm'));
    t = show('«Collega»', out);
    expect(t).toContain('Pratica collegata a FORNITURE DOLCIARIE ESEMPIO S.r.I.\n');
    expect(t).not.toMatch(/Sul DDT leggo il fornitore/u); // la domanda sul fornitore è chiusa: si passa oltre

    const after = await receiptOf('0123/2026');
    expect(after.supplier_id).toBe(created.id);
    expect(after.status).toBe('draft');
    expect(await count(w, 'suppliers')).toBe(before.fornitori + 1);
    expect(await count(w, 'suppliers', (q) => q.ilike('name', 'forniture dolciarie esempio%'))).toBe(1);
    expect(await count(w, 'purchase_receipts', (q) => q.eq('ddt_number', '0123/2026'))).toBe(1);
    expect((await w.db.from('purchase_receipt_lines').select('id').eq('receipt_id', after.id)).data).toHaveLength(15);
    expect(await count(w, 'inventory_movements')).toBe(before.movimenti);
    expect(w.chat.mimoCalls).toBe(reads); // nessuna nuova lettura dopo il ritorno
  });

  it('3) risposte vere: «Il fornitore è …», «È …», «Quality Food srl», «È il primo», omonimi, altra organizzazione', async () => {
    const quality = await w.site(() => catalog.createSupplier({ name: 'Quality Food srl', email: `quality.${w.tag}@example.test` }));
    const forniture = (await w.db.from('suppliers').select('id').eq('organization_id', w.orgId).ilike('name', 'forniture dolciarie%').single()).data!.id;
    const unread = 'Pagina 1 di 1';
    const cases: [string, string, string][] = [
      ['R-1', 'Il fornitore  è FORNITURE DOLCIARIE ESEMPIO S.r.I.', forniture],
      ['R-2', 'È FORNITURE DOLCIARIE ESEMPIO', forniture],
      ['R-3', 'Quality Food srl', quality.id],
    ];
    for (const [number, said, expected] of cases) {
      await openPractice(number, unread);
      const out = await tg.say(said);
      const t = show(`DDT ${number} — scrive «${said}»`, out);
      const name = expected === forniture ? 'FORNITURE DOLCIARIE ESEMPIO S.r.I.' : 'Quality Food srl';
      expect(t).toContain(`Collega fornitore · DDT ${number} · ${name}`);
      const done = await tg.tap(tgVerb(out, 'confirm'));
      show(`DDT ${number} — «Collega»`, done);
      expect((await receiptOf(number)).supplier_id).toBe(expected);
    }

    // «È il primo»: l'elenco MOSTRATO, anche se nel frattempo in anagrafica compare un altro fornitore.
    await openPractice('R-4', unread);
    let out = await tg.say('Fornitore Sconosciuto');
    let t = show('DDT R-4 — scrive «Fornitore Sconosciuto»', out);
    expect(t).toContain('«Fornitore Sconosciuto» non è tra i fornitori della tua pasticceria');
    const first = /\n1\. ([^\n]+)/u.exec(t)![1];
    await w.site(() => catalog.createSupplier({ name: 'Arrivato Dopo S.r.l.', email: `dopo.${w.tag}@example.test` }));
    out = await tg.say('È il primo');
    t = show('DDT R-4 — scrive «È il primo» (dopo un fornitore nuovo)', out);
    expect(t).toContain(`Collega fornitore · DDT R-4 · ${first}`);
    expect(t).not.toContain('Arrivato Dopo');
    await tg.tap(tgVerb(out, 'cancel'));

    // Due fornitori con lo stesso nome: si sceglie, non si indovina.
    const twinA = await w.site(() => catalog.createSupplier({ name: 'Pasticcerie Gemelle S.r.l.', email: `gemelle.a.${w.tag}@example.test` }));
    const twinB = await w.site(() => catalog.createSupplier({ name: 'PASTICCERIE GEMELLE SRL', email: `gemelle.b.${w.tag}@example.test` }));
    await openPractice('R-5', unread);
    out = await tg.say('Pasticcerie Gemelle');
    t = show('DDT R-5 — omonimi', out);
    expect(t).toContain('In anagrafica ci sono 2 fornitori che si chiamano «Pasticcerie Gemelle». Quale collego al DDT R-5 del 10/12/2026?');
    expect(t).toContain(`(gemelle.b.${w.tag}@example.test)`);
    expect((await receiptOf('R-5')).supplier_id).toBeNull();
    out = await tg.tap(button(out, '2 · '));
    t = show('DDT R-5 — sceglie il 2', out);
    expect(t).toContain('Collega fornitore · DDT R-5 · PASTICCERIE GEMELLE SRL');
    await tg.tap(tgVerb(out, 'confirm'));
    expect((await receiptOf('R-5')).supplier_id).toBe(twinB.id);
    expect(twinA.id).not.toBe(twinB.id);

    // Un fornitore di un'altra organizzazione: non compare, e il suo id non collega.
    const other = await createWorld('ddtforn2', { link: false });
    const foreign = await other.site(() => catalog.createSupplier({ name: 'Fornitore Altrui S.r.l.', email: `altrui.${other.tag}@example.test` }));
    await openPractice('R-6', unread);
    out = await tg.say('Fornitore Altrui S.r.l.');
    t = show('DDT R-6 — fornitore di un\'altra organizzazione', out);
    expect(t).toContain('«Fornitore Altrui S.r.l» non è tra i fornitori della tua pasticceria');
    expect(t).not.toMatch(/\d\. Fornitore Altrui/u);
    out = await tg.say(`fornitore:${foreign.id}`);
    t = show('DDT R-6 — id di un\'altra organizzazione', out);
    expect(t).toContain('Quel fornitore non è tra i fornitori della tua pasticceria.');
    expect((await receiptOf('R-6')).supplier_id).toBeNull();

    // Un comando scritto mentre la domanda è aperta resta un comando.
    out = await tg.say('quanto burro ho?');
    t = show('DDT R-6 — comando durante la domanda', out);
    expect(t).not.toContain('non è tra i fornitori');
  });

  it('4) pratica di prima con «1 di 1»: si sceglie senza rifotografare, righe e correzioni restano, vecchio pulsante innocuo', async () => {
    let out = await openPractice('OLD-1', '1 di 1\n\nNUOVO FORNITORE SINTETICO S.r.l.');
    const practice = await receiptOf('OLD-1');
    // Com'era salvata prima della correzione: il nome letto è «1 di 1».
    await w.db.from('commercial_documents').update({ supplier_read: { name: '1 di 1', vat: '09876543210', email: null, phone: null } }).eq('id', practice.source_document_id!);
    // Una correzione dall'app che deve restare.
    const before = await w.site(() => loadPractice(practice.id));
    const latte = before.lines.find((l) => /LATTE/u.test(l.description))!;
    await w.site(() => updateLine({ lineId: latte.id, qtyReceived: 8 }));
    const reads = w.chat.mimoCalls;
    out = await tg.say('riprendi DDT OLD-1');
    let t = show('«riprendi DDT OLD-1» (pratica con «1 di 1»)', out);
    expect(t).toContain('Sul DDT non leggo con certezza il nome del fornitore');
    expect(t).not.toMatch(/1 di 1/u);
    out = await tg.tap(button(out, 'Fornitore aggiunto'));
    t = show('«Fornitore aggiunto» (mittente incerto)', out);
    expect(t).toContain('Sul DDT il mittente non si legge con certezza: scegli il fornitore qui sotto o scrivimi il suo nome');
    const stale = out;
    out = await tg.say('Quality Food srl');
    t = show('scrive «Quality Food srl»', out);
    expect(t).toContain('Sul DDT il nome del fornitore non si leggeva con certezza.');
    out = await tg.tap(tgVerb(out, 'confirm'));
    t = show('«Collega» (OLD-1)', out);
    expect(t).toContain('Pratica collegata a Quality Food srl.');
    expect(t).toMatch(/quante uova ci sono in 1 CFZ\?|righe somigliano a ingredienti che hai già/u);
    const after = await w.site(() => loadPractice(practice.id));
    expect(after.lines).toHaveLength(15);
    expect(after.lines.find((l) => l.id === latte.id)!.qtyReceived).toBe(8);
    expect(w.chat.mimoCalls).toBe(reads);
    // Il vecchio pulsante della domanda di prima: il fornitore non cambia.
    const old = await tg.tap(button(stale, '1 · '));
    t = show('vecchio pulsante dopo il collegamento', old);
    expect(t).toMatch(/riepilogo superato|non è più valid|è già collegato a Quality Food srl/u);
    expect((await receiptOf('OLD-1')).supplier_id).toBe(after.supplierId);
    expect(await count(w, 'inventory_movements', (q) => q.eq('reference_id', practice.id))).toBe(0);
  });

  it('dialogo completo', () => {
    console.info(`\n════ DIALOGO ════\n${dialog.join('\n\n')}`);
    expect(dialog.length).toBeGreaterThan(10);
  });
});
