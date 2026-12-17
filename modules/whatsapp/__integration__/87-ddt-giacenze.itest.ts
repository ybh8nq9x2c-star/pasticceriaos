// Telegram simulato, DDT sintetici e magazzino locale. Ogni data è relativa al giorno del laboratorio.
import { expect, it } from 'vitest';
import { addDays, businessToday } from '@/lib/business-calendar';
import { dmy } from '@/modules/goods-receipts/ddt-practice';
import { practiceDdt } from '../__tests__/ddt-practice.fixture';
import { TelegramTestChat, tgText, tgVerb, type TelegramSent } from './telegram-chat';
import { createWorld, linkTelegramChat, stockOf } from './world';

const day = (offset: number) => dmy(addDays(businessToday(), offset));
const labels = (out: TelegramSent[]) => out.flatMap(x => x.buttons.map(b => b.text));
async function start(rows: string[], transport: number | null = -1) {
  const w = await createWorld('scorte87', { link: false });
  const id = 187_000_000 + Math.floor(Math.random() * 900_000);
  await linkTelegramChat(w, id);
  const tg = new TelegramTestChat(id, w.chat);
  const tap = (out: TelegramSent[], label: string) => {
    const button = out.flatMap(m => m.buttons).find(b => b.text === label);
    if (!button) throw new Error('Manca «' + label + '» in ' + tgText(out) + ' (' + labels(out).join(', ') + ')');
    return tg.tap(button.callback_data);
  };
  const stock = () => stockOf(w, w.ingredients.farina);
  const before = await stock();
  const text = practiceDdt({ number: '8701', date: day(-3), transport: transport === null ? null : day(transport),
    supplier: 'MOLINO VERDI S.R.L.', supplierDetails: [], rows, footer: false });
  const media = w.chat.photoMessage({ text, issues: [] }, null).media!;
  const menu = await tg.deliver(tg.message({ photo: [{ file_id: media.id, width: 1200, height: 980, file_size: 700 }] }));
  const out = await tap(menu, 'Merce arrivata');
  const moves = async () => (await w.db.from('inventory_movements').select('quantity_delta,unit')
    .eq('organization_id', w.orgId).eq('reference_type', 'purchase_receipt').throwOnError()).data;
  const document = async () => (await w.db.from('commercial_documents').select('document_line_items(position,doc_quantity,quantity,normalized_price)')
    .eq('organization_id', w.orgId).eq('document_number', '8701').single().throwOnError()).data!;
  expect(await moves()).toEqual([]);
  const casePrice = async () => (await w.db.from('ingredient_products').select('unit_price')
    .eq('organization_id', w.orgId).eq('sku', 'C2000').single().throwOnError()).data!.unit_price;
  return { tg, tap, out, before, moves, stock, document, casePrice };
}
const flour = (expiry: number) => `FAR00 | FARINA 00 | 1 | KG | 10.0 | L87 | ${day(expiry)} | 1.20000 | | 12.00`;
const cases = 'C2000 | PIROTTINI IN CARTA PZ.2000 | 1 | n. | 1.0 | | | 10.00000 | | 10.00';
const seeds = (expiry: number) => `SEM87 | SEMI DI GIRASOLE | 1 | KG | 10.0 | L87 | ${day(expiry)} | 1.20000 | | 12.00`;

it('chiede confezione o pezzi e tutte le giacenze, compreso zero. Un solo carico, prezzo sul contenuto intero', async () => {
  const s = await start([cases, seeds(-1)]);
  expect(labels(s.out)).toEqual(expect.arrayContaining(['2000 pezzi', '1 confezione']));
  expect((await s.document()).document_line_items).toContainEqual(expect.objectContaining({ position: 1, normalized_price: null }));
  const save = await s.tap(s.out, '2000 pezzi');
  const choose = await s.tap(save, 'Salva');
  expect(labels(choose)).toEqual(expect.arrayContaining(['Giacenze iniziali', 'Arrivo effettivo']));
  expect(labels(choose)).not.toContain('Registra carico');
  const first = await s.tap(choose, 'Giacenze iniziali');
  expect(tgText(first)).toMatch(/r\.1.*2000 pz/i);
  const second = await s.tg.say('345');
  expect(tgText(second)).toMatch(/r\.2.*10 kg/i);
  expect(await s.moves()).toEqual([]);
  const summary = await s.tg.say('0');
  expect(tgText(summary)).toMatch(/345 pz/);
  expect(tgText(summary)).toMatch(/semi di girasole.*0 kg/i);
  expect(await s.moves()).toEqual([]);
  const key = tgVerb(summary, 'confirm');
  const receipt = await s.tg.tap(key);
  expect(tgText(receipt)).toContain('Usa i prezzi del DDT 8701');
  expect(tgText(await s.tg.tap(key))).toContain('Già fatto');
  expect(await s.moves()).toEqual([{ quantity_delta: 345, unit: 'pz' }]);
  expect((await s.document()).document_line_items).toContainEqual(expect.objectContaining({ position: 1, doc_quantity: 1, quantity: 2000, normalized_price: 0.005 }));
  const closed = await s.tg.say('riprendi DDT 8701');
  expect(labels(closed)).not.toContain('Registra carico');
  expect(tgText(closed)).toContain('Usa i prezzi del DDT 8701');
  const proposal = await s.tg.say('Usa i prezzi del DDT 8701');
  expect(Number(await s.casePrice())).toBe(0);
  await s.tap(proposal, 'Usa prezzi DDT');
  expect(Number(await s.casePrice())).toBe(0.005);
  expect(await s.moves()).toEqual([{ quantity_delta: 345, unit: 'pz' }]);
  expect(await s.stock()).toBe(s.before);
});

it('conserva una confezione come una sola unità se lo decide chi riceve. La consegna di oggi prevale sulla data del DDT', async () => {
  const s = await start([cases], 0);
  const out = await s.tap(await s.tap(s.out, '1 confezione'), 'Salva');
  expect(labels(out)).toContain('Registra carico');
  await s.tg.tap(tgVerb(out, 'confirm'));
  expect(await s.moves()).toEqual([{ quantity_delta: 1, unit: 'pz' }]);
  expect((await s.document()).document_line_items).toContainEqual(expect.objectContaining({ position: 1, quantity: 1, normalized_price: 10 }));
});

it('senza trasporto usa la data del DDT. Segnala il lotto scaduto prima della conferma e distingue quantità e data', async () => {
  const s = await start([flour(-1)], null);
  const summary = await s.tap(s.out, 'Arrivo effettivo');
  expect(tgText(summary)).toMatch(/L87.*scaduto/i);
  const corrected = await s.tg.say('Riga 1: 4 kg');
  expect(tgText(corrected)).toMatch(/L87.*scaduto/i);
  expect(await s.moves()).toEqual([]);
  const done = tgText(await s.tg.tap(tgVerb(corrected, 'confirm')));
  expect(done).toMatch(/4 kg \(quantità indicata da te\).*scad\..*\(letta sul DDT\)/);
  expect(await s.stock()).toBe(s.before! + 4);
});

it('se è finito tutto, chiude la pratica senza movimenti e senza riproporre i 10 kg', async () => {
  const s = await start([seeds(0)]);
  await s.tap(s.out, 'Giacenze iniziali');
  expect(labels(await s.tg.say('11'))).not.toContain('Registra carico');
  const summary = await s.tg.say('0');
  expect(tgText(summary)).not.toMatch(/scaduto/i);
  const done = await s.tg.tap(tgVerb(summary, 'confirm'));
  expect(tgText(done)).toMatch(/nessun movimento/i);
  expect(labels(await s.tg.say('riprendi DDT 8701'))).not.toContain('Registra carico');
  expect(await s.moves()).toEqual([]);
  expect(await s.stock()).toBe(s.before);
});
