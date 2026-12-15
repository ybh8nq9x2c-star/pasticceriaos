// Archivio fatture via Telegram. Foto, trascrizione e catalogo sintetici.
// Il canale, le conferme e la rilettura dal database locale sono quelli dell'app.
import { expect, it } from 'vitest';
import { getDocument, listDocumentsPage, packHistory } from '@/modules/documents/service';
import { parseReadingDetail } from '@/modules/documents/reading-detail';
import { estimateInvoiceVat } from '@/modules/fiscal/estimate';
import { TelegramTestChat, tgText, tgVerb, type TelegramSent } from './telegram-chat';
import { count, createWorld, linkTelegramChat } from './world';

const invoice = (number: string, batons: number) => [
  'MOLINO VERDI',
  'FATTURA n. ' + number + ' del 01/12/2026',
  '',
  'Codice merce | Descrizione merce o servizio | Colli | U.M. | Quantità | Scadenza | Prezzo | Sconti | Importo | C.I.',
  'T001 | CREMA DOLCE KG.3 | 1 | BRT | 1,00 | 11/09/2027 | 30,00000 | -10,00 | 27,00 | 10',
  'T002 | SFOGLIETTA G 25 KG 4 | 2 | CRT | 2,00 | 10/03/2027 | 20,00000 | | 40,00 | 10',
  'T003 | PANINO GR.90 PZ40 | 3 | CRT | 3,00 | 20/06/2027 | 20,00000 | | 60,00 | 4',
  'T004 | PERE ALLO SCIROPPO KG2 | 4 | CRT | 4,00 | 09/01/2028 | 10,00000 | -5,00 | 38,00 | 4',
  'T005 | DECORAZIONI PZ 50 | 1 | CFZ | 1,00 | 03/09/2028 | 15,00000 | | 15,00 | 22',
  'T006 | BATONS CACAO 70% 8 GR | ' + batons + ' | CFZ | ' + batons + ',00 | 02/04/2028 | 18,00000 | | ' + batons * 18 + ',00 | 10',
  ...Array.from({ length: 15 }, (_, i) =>
    'F' + (100 + i) + ' | MISCELA DI PROVA ' + (i + 1) + ' | 1 | KG | 1,00 | | 4,00000 | | 4,00 | 4'),
].join('\n');

function callback(out: TelegramSent[], match: (b: TelegramSent['buttons'][number]) => boolean) {
  const keys = out.flatMap(m => m.buttons);
  const button = keys.find(match);
  if (!button) throw new Error('Pulsante mancante. ' + JSON.stringify(keys) + '\n' + tgText(out));
  return button.callback_data;
}

it('fattura di 21 righe, cinque formati insieme e due confezioni da 1,6 kg. Memoria isolata per pasticceria e fornitore', async () => {
  const w = await createWorld('fattura81', { link: false });
  const chatId = 84_000_000 + Math.floor(Math.random() * 900_000);
  await linkTelegramChat(w, chatId);
  const tg = new TelegramTestChat(chatId, w.chat);
  const photo = (number: string, batons: number) => {
    const media = w.chat.photoMessage({ text: invoice(number, batons), issues: [] }, null).media!;
    return tg.deliver(tg.message({ photo: [{ file_id: media.id, width: 1280, height: 960, file_size: 700 }], caption: 'archivia la fattura' }));
  };
  const effects = () => Promise.all(['inventory_movements', 'purchase_receipts', 'ingredient_price_events']
    .map(table => count(w, table)));
  const before = await effects();
  const supplier = w.suppliers.molino;
  const codes = ['T001', 'T002', 'T003', 'T004', 'T005', 'T006'];
  const first = await photo('SIM-811', 2);
  const approval = callback(first, b => b.text === 'Usa e ricorda');
  for (const code of codes.slice(0, 5)) expect(tgText(first)).toContain(code);
  const remaining = await tg.tap(approval);
  expect(tgText(remaining)).toContain('BATONS');
  expect(tgText(remaining)).toContain('T006');
  expect(await count(w, 'commercial_documents')).toBe(0);
  expect(await w.site(() => packHistory(supplier, codes))).toEqual([]);

  const preview = await tg.say('1 cfz = 1,6 kg');
  const confirm = tgVerb(preview, 'confirm');
  expect(tgText(preview)).toMatch(/stim/iu);
  expect(tgText(preview)).toContain('19,92');
  expect(tgText(preview)).toContain('295,92');
  let out = preview;
  const pages = [];
  for (let index = 0; index < 4; index++) {
    out = await tg.tap(callback(out, b => b.callback_data.endsWith(':rows:' + index)));
    pages.push(tgText(out));
    expect(out.flatMap(m => m.buttons).map(b => b.text)).toContain('Torna al riepilogo');
  }
  const back = await tg.tap(callback(out, b => b.text === 'Torna al riepilogo'));
  expect(tgVerb(back, 'confirm')).toBe(confirm);
  expect(tgText(back)).toContain('3,2 kg');
  expect(pages[0]).toContain('CREMA DOLCE KG.3');
  expect(pages[0]).toContain('T001');
  expect(pages[0]).toContain('Prezzo 30,00000');
  expect(pages[0]).toContain('Sconto -10,00');
  expect(pages[0]).toContain('Importo 27,00');
  expect(pages[0]).toContain('IVA/codice 10');
  expect(pages[0]).toMatch(/BATONS.*2 CFZ → 3,2 kg/u);
  for (let i = 0; i < 15; i++) expect(pages[Math.floor((i + 6) / 6)]).toContain('F' + (100 + i));
  expect(w.chat.mimoCalls).toBe(1);
  expect(await count(w, 'commercial_documents')).toBe(0);
  expect(await effects()).toEqual(before);

  const saved = await tg.tap(tgVerb(back, 'confirm'));
  expect(tgText(saved)).toMatch(/archiviat/iu);
  await tg.tap(confirm);
  expect(await count(w, 'commercial_documents')).toBe(1);
  const { data: doc } = await w.db.from('commercial_documents')
    .select('id, document_type, document_status, supplier_id, total_amount, reading_detail')
    .eq('organization_id', w.orgId).eq('document_number', 'SIM-811').single().throwOnError();
  expect(doc).toMatchObject({ document_type: 'invoice', document_status: 'archived', supplier_id: supplier, total_amount: null });
  const detail = parseReadingDetail(doc!.reading_detail);
  if (!detail) throw new Error('Manca la lettura del documento');
  expect(detail.estimateAllowed).toBe(true);
  expect(detail.lines).toHaveLength(21);
  expect(detail.lines.every(l => l.vatSource === 'code')).toBe(true);
  expect(detail.lines.slice(0, 5).every(l => l.conversion?.via === 'description' && l.conversion.remember)).toBe(true);
  expect(detail.lines.slice(0, 6).map(l => [l.code, l.quantity, l.unit])).toEqual([
    ['T001', 3, 'kg'], ['T002', 8, 'kg'], ['T003', 120, 'pz'], ['T004', 8, 'kg'], ['T005', 50, 'pz'], ['T006', 3.2, 'kg'],
  ]);
  expect(detail.lines[5]).toMatchObject({
    description: 'BATONS CACAO 70% 8 GR', unitSaid: 'CFZ', conversion: { count: 2, perPack: 1.6, via: 'operator', remember: true },
    cells: { quantity: '2,00', unit: 'CFZ', packages: '2', expiry: '02/04/2028', price: '18,00000', amount: '36,00', vat: '10' },
    printed: { quantity: 2, amount: 36 },
  });
  expect(estimateInvoiceVat(detail.lines)).toMatchObject({ taxable: 276, tax: 19.92, total: 295.92 });

  const { data: rows } = await w.db.from('document_line_items')
    .select('description, quantity, unit, unit_price, vat_rate').eq('document_id', doc!.id).throwOnError();
  expect(rows).toHaveLength(21);
  expect(rows!.find(l => l.description.startsWith('BATONS'))).toMatchObject({ quantity: 3.2, unit: 'kg' });
  expect(rows!.every(l => l.vat_rate === null && l.unit_price === null)).toBe(true);
  const site = await w.site(() => getDocument(doc!.id));
  expect(site.readingDetail).toEqual(detail);
  expect(site.vatSummary).toHaveLength(0);
  const search = () => listDocumentsPage({ status: 'archived', type: 'invoice', q: 'SIM-811', page: 1 });
  const page = await w.site(search);
  expect(page.items).toMatchObject([{ id: doc!.id, totalAmount: null, readingAmount: { source: 'estimated', value: 295.92 } }]);
  expect(await effects()).toEqual(before);

  const history = await w.site(() => packHistory(supplier, codes));
  expect(history.filter(l => l.conversion?.remember).map(l => l.code).sort()).toEqual(codes);
  expect(await w.site(() => packHistory(w.suppliers.bianchi, codes))).toEqual([]);
  const other = await createWorld('fattura81b', { link: false, emptyCatalog: true });
  expect(await other.site(() => packHistory(supplier, codes))).toEqual([]);
  await expect(other.site(() => getDocument(doc!.id))).rejects.toThrow();
  expect((await other.site(search)).items).toHaveLength(0);

  const next = await photo('SIM-812', 3);
  expect(tgText(next).match(/\(già confermato\)/gu)).toHaveLength(6);
  expect(tgText(next)).toMatch(/BATONS.*3 CFZ → 4,8 kg/u);
  expect(await count(w, 'commercial_documents')).toBe(1);
  expect(await effects()).toEqual(before);
});


it('risposte scritte durante le scelte, ripresa, correzione, revoca della memoria e annullamento senza salvare', async () => {
  const w = await createWorld('fatturafix81', { link: false });
  const chatId = 87_000_000 + Math.floor(Math.random() * 900_000);
  await linkTelegramChat(w, chatId);
  const tg = new TelegramTestChat(chatId, w.chat);
  await tg.say('Inserisci ricetta');
  const media = w.chat.photoMessage({ text: invoice('SIM-814', 2), issues: [] }, null).media!;
  const first = await tg.deliver(tg.message({ photo: [{ file_id: media.id, width: 1200, height: 980, file_size: 700 }], caption: 'archivia la fattura' }));
  const oldChoice = callback(first, b => b.text === 'Usa e ricorda');
  const lookup = await tg.say('Quanto burro mi resta?');
  expect(tgText(lookup)).toMatch(/Burro: 12 kg[\s\S]*sospeso il documento/iu);
  expect(tgText(await tg.tap(callback(lookup, b => b.text === 'Riprendi')))).toContain('T001');
  const batch = await tg.say('1 barattolo da 3kg');
  expect(tgText(batch)).toContain('T002');
  expect(tgText(batch)).not.toContain('T001');
  await tg.tap(oldChoice);
  const ask = await tg.tap(callback(batch, b => b.text === 'Usa e ricorda'));
  expect(tgText(ask)).toContain('T006');
  for (const msg of ['Riga 6 cod T006', 'non registrare 3 kg', '2 kg o 8 kg']) {
    const reply = await tg.say(msg);
    expect(tgText(reply)).toContain('T006');
    expect(reply.flatMap(m => m.buttons).some(b => b.callback_data.endsWith(':confirm'))).toBe(false);
  }
  const preview = await tg.say('1 cfz = 1.6kg');
  expect(tgText(preview)).toContain('3,2 kg');
  const list = await tg.tap(callback(preview, b => b.text === 'Vedi prodotti'));
  const once = await tg.tap(callback(list, b => b.text === 'Solo questa volta'));
  await tg.tap(tgVerb(preview, 'confirm'));
  expect(await count(w, 'commercial_documents')).toBe(0);
  const edit = await tg.tap(tgVerb(once, 'fix'));
  expect(edit.flatMap(m => m.buttons).map(b => b.text)).toContain('Torna al riepilogo');
  for (const msg of ['CONFERMA INSERIMENTO A MAGAZINO', 'SALVA IN MAGAZINO IL DOCUMENTO', 'INSERISCI LA FATTURA DI MOLINO VERDI NEL CARICO DI MAGAZZINO']) {
    const reply = await tg.say(msg);
    expect(tgText(reply)).toContain('Magazzino › Ricevimenti');
    expect(reply.flatMap(m => m.buttons).map(b => b.text)).toEqual(['Torna al riepilogo']);
  }
  const back = await tg.tap(callback(edit, b => b.text === 'Torna al riepilogo'));
  expect(tgVerb(back, 'confirm')).not.toBe(tgVerb(once, 'confirm'));
  expect(tgText(back)).toContain('3,2 kg');
  expect(await count(w, 'commercial_documents')).toBe(0);
  expect(await count(w, 'purchase_receipts')).toBe(0);
  await tg.tap(tgVerb(back, 'fix'));
  const fixed = await tg.say('riga 6, 3,6 kg');
  expect(tgText(fixed)).toContain('3,6 kg');
  expect(tgText(fixed)).not.toContain('riproporrò');
  await tg.tap(tgVerb(once, 'confirm'));
  await tg.tap(tgVerb(fixed, 'cancel'));
  expect(await count(w, 'commercial_documents')).toBe(0);
  expect(await w.site(() => packHistory(w.suppliers.molino, ['T001', 'T006']))).toEqual([]);
  expect(tgText(await tg.say('riprendi ricetta'))).toMatch(/come si chiama/iu);
});
