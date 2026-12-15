// Telegram simulato, Supabase locale. La conferma usa il servizio del documento
// reale e il pulsante legato alla revisione, compresa la seconda consegna.
import { expect, it } from 'vitest';
import { getDocument } from '@/modules/documents/service';
import { getVatMonthly } from '@/modules/fiscal/service';
import { confirmInvoiceVat, invoiceVatProposal, setOperatorVatSummary } from '@/modules/documents/vat';
import { TelegramTestChat, tgText, tgVerb, type TelegramSent } from './telegram-chat';
import { addMember, count, createWorld, linkTelegramChat } from './world';

function click(messages: TelegramSent[], label: string) {
  const button = messages.flatMap(m => m.buttons).find(b => b.text === label);
  if (!button) throw new Error('Manca ' + label + ' in ' + tgText(messages));
  return button.callback_data;
}

it('salva l’IVA solo dopo la verifica della fattura, una volta, senza prezzi né movimenti', async () => {
  const w = await createWorld('ivafoto82', { link: false });
  const chatId = 91_000_000 + Math.floor(Math.random() * 900_000);
  await linkTelegramChat(w, chatId);
  const tg = new TelegramTestChat(chatId, w.chat);
  const effects = () => Promise.all(['inventory_movements', 'purchase_receipts', 'ingredient_price_events']
    .map(table => count(w, table)));
  const before = await effects();
  const photo = async (number: string) => {
    const text = [
      'MOLINO VERDI',
      'FATTURA n. ' + number + ' del 01/12/2026',
      '',
      'Codice merce | Descrizione merce o servizio | Colli | U.M. | Quantità | Scadenza | Prezzo | Sconti | Importo | C.I.',
      'F001 | FARINA FINE KG.10 | 1 | KG | 10,0 | 02/04/2027 | 1,20000 | | 12,00 | 4',
      'F002 | MISCELA AL CACAO KG.5 | 1 | KG | 5,0 | 02/06/2027 | 3,50000 | | 17,50 | 10',
      'F003 | ALBUME FRESCO KG.1 | 6 | KG | 6,0 | 25/12/2026 | 3,05000 | | 18,30 | 22',
    ].join('\n');
    const media = w.chat.photoMessage({ text, issues: [] }, null).media!;
    const out = await tg.deliver(tg.message({ photo: [{ file_id: media.id, width: 1200, height: 980, file_size: 700 }], caption: 'archivia la fattura' }));
    const saved = await tg.tap(tgVerb(out, 'confirm'));
    const { data } = await w.db.from('commercial_documents').select('id').eq('organization_id', w.orgId).eq('document_number', number).single().throwOnError();
    const id = data!.id;
    return { saved, id, read: () => w.site(() => getDocument(id)) };
  };
  const doc = await photo('7568');
  const month = async () => (await w.site(() => getVatMonthly({ months: ['2026-12-01'] }))).months[0].purchases;
  expect(await month()).toMatchObject({ missingLines: 3, taxableCents: 0, vatCents: 0 });
  expect(doc.saved.flatMap(m => m.buttons.map(b => b.text))).toEqual(['Verifica IVA', 'Collega ingredienti', 'Ricevi merce']);
  const check = await tg.tap(click(doc.saved, 'Verifica IVA'));
  const confirm = tgVerb(check, 'confirm');
  expect(tgText(check)).toContain('C.I.');
  expect(tgText(check)).toMatch(/4%.*12,00.*0,48[\s\S]*10%.*17,50.*1,75[\s\S]*22%.*18,30.*4,03/);
  expect(tgText(check)).toContain('54,06');
  expect(check.flatMap(m => m.buttons.map(b => b.text))).not.toContain('Correggi');
  await tg.say('ok');
  expect((await doc.read()).vatSummary).toHaveLength(0);
  const original = invoiceVatProposal(await doc.read())!;
  const stranger = await createWorld('ivaother82', { link: false });
  await expect(stranger.site(() => confirmInvoiceVat(original))).rejects.toThrow();
  const viewer = await addMember(w, 'viewer', { link: false });
  await expect(viewer.site(() => confirmInvoiceVat(original))).rejects.toThrow();
  const altered = structuredClone(original);
  altered.estimate.rows[0].taxable += 1;
  await expect(w.site(() => confirmInvoiceVat(altered))).rejects.toThrow();
  expect((await doc.read()).vatSummary).toHaveLength(0);
  const receipt = await tg.tap(confirm);
  expect(tgText(receipt)).toContain('Riepilogo IVA salvato');
  expect(tgText(receipt)).toContain('6,26');
  expect(tgText(await tg.tap(confirm))).toContain('Già fatto');
  await expect(w.site(() => confirmInvoiceVat(original))).rejects.toThrow();
  const current = await doc.read();
  expect(current.vatCheck).toMatchObject({ status: 'ok', summaryFrom: 'document' });
  expect(current.vatSummary).toEqual(original.estimate.rows.map(r => ({ ...r, source: 'operator', vatNature: null })));
  expect(current.totalAmount).toBeNull();
  expect(await month()).toMatchObject({ missingLines: 0, taxableCents: 4780, vatCents: 626, documents: 1 });
  expect(tgText(await tg.say('Verifica IVA fattura 7568'))).toContain('già presente');
  expect(tgText(await tg.say('Apri fattura 07568'))).toContain('Non trovo');
  expect(tgText(await tg.say('Apri fattura 7568'))).toContain('54,06');

  const other = await photo('7569');
  const stale = tgVerb(await tg.say('Verifica IVA fattura 7569'), 'confirm');
  const expected = invoiceVatProposal(await other.read())!;
  await w.site(() => setOperatorVatSummary(other.id, [{ vatRate: 4, taxable: '11,00', tax: '0,44' }]));
  expect(tgText(await tg.tap(stale))).toContain('già presente');
  await expect(w.site(() => confirmInvoiceVat(expected))).rejects.toThrow();
  expect((await other.read()).vatSummary).toEqual([{ vatRate: 4, taxable: 11, tax: 0.44, source: 'operator', vatNature: null }]);
  // Stesso numero di due fornitori. Il pulsante riguarda solo la riga scelta.
  await w.db.from('commercial_documents').update({ document_number: '7568', supplier_id: w.suppliers.bianchi })
    .eq('id', other.id).throwOnError();
  const pick = await tg.say('Apri fattura 7568');
  expect(tgText(pick)).toMatch(/Quale fattura 7568/u);
  expect(pick.flatMap(m => m.buttons)).toHaveLength(2);
  const selected = await tg.tap(click(pick, 'Fattura 1'));
  expect(tgText(selected)).toMatch(/già presente/u);
  expect(tgText(await tg.say('Apri fattura #' + doc.id))).toContain('54,06');
  expect(await effects()).toEqual(before);
});
