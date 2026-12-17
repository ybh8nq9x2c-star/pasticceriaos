import { expect, it } from 'vitest';
import { businessToday, addDays } from '@/lib/business-calendar';
import { dmy } from '@/modules/goods-receipts/ddt-practice';
import type { DdtIntake, PackChoice } from '@/modules/goods-receipts/ddt-checks';
import { getDdtPriceProposal, applyDdtPrices } from '@/modules/documents/ddt-prices';
import { practicePreview, registerPracticeFromSite } from '../site-practice';
import { practiceDdt } from '../__tests__/ddt-practice.fixture';
import { TelegramTestChat, tgText, tgVerb, type TelegramSent } from './telegram-chat';
import { createWorld, linkTelegramChat } from './world';

const day = (offset: number) => dmy(addDays(businessToday(), offset));
const number = '8801';
const text = practiceDdt({
  number, date: day(-5), transport: day(-4), supplier: 'MOLINO VERDI S.R.L.', supplierDetails: [], footer: false,
  rows: [
    'EG88 | UOVA PASTA GIALLA | 1 | CFZ | 1,00 | U88 | ' + day(-1) + ' | 45,00 | | 45,00',
    'BU88 | BUSTE PZ.2000 | 1 | n. | 1,00 | | | 10,00 | | 10,00',
    'SE88 | SEMI MISTI | 2 | KG | 2,00 | S88 | ' + day(10) + ' | 2,00 | | 4,00',
  ],
});
const egg = 1, bag = 2, full = [180, 2000, 2];

async function scene() {
  const w = await createWorld('ddtsito88', { link: false, emptyCatalog: true });
  const id = 188_000_000 + Math.floor(Math.random() * 900_000);
  await linkTelegramChat(w, id);
  const tg = new TelegramTestChat(id, w.chat);
  const media = w.chat.photoMessage({ text, issues: [] }, null).media!;
  const send = () => tg.deliver(tg.message({ photo: [{ file_id: media.id, width: 1200, height: 980, file_size: 700 }] }));
  const tap = async (out: TelegramSent[], label: string) => {
    const button = out.flatMap(m => m.buttons).find(b => b.text === label);
    if (!button) throw new Error('Manca ' + label + ' in ' + tgText(out));
    return tg.tap(button.callback_data);
  };
  const msg = await tap(await send(), 'Merce arrivata');
  const read = async () => (await w.db.from('purchase_receipts').select('id,source_document_id,status,initial_stock')
    .eq('organization_id', w.orgId).eq('ddt_number', number).single().throwOnError()).data!;
  const r = await read();
  const doc = r.source_document_id!;
  const preview = (choice?: DdtIntake, format?: PackChoice) => w.site(() => practicePreview(r.id, doc, choice, format));
  const post = (seen: string, key: string, choice?: DdtIntake, format?: PackChoice) =>
    w.site(() => registerPracticeFromSite(r.id, doc, seen, key, choice, format));
  const moves = async () => (await w.db.from('inventory_movements').select('quantity_delta,unit,movement_type,receipt_posting_id')
    .eq('organization_id', w.orgId).eq('reference_id', r.id).throwOnError()).data!;
  const prices = () => w.site(() => getDdtPriceProposal(doc));
  const format = async (position: number, size: number) => {
    const pack = { position, size, remember: false };
    const f = await preview(undefined, pack);
    if (f.outcome !== 'ready') throw new Error(f.message);
    expect(f.preview.step).toBe('pack');
    expect(await post(f.preview.seen, crypto.randomUUID(), undefined, pack)).toMatchObject({ outcome: 'applied' });
    expect(await moves()).toHaveLength(0);
  };
  return { w, msg, tg, tap, send, read, doc, preview, post, moves, prices, format };
}

it('dal sito conferma i due formati e solo le giacenze contate. Il secondo tocco e la foto non sommano merce', async () => {
  const s = await scene();
  expect(await s.preview()).toMatchObject({ outcome: 'not_ready', question: { field: 'practice_pack', position: egg } });
  await s.format(egg, 180);
  expect(await s.preview()).toMatchObject({ outcome: 'not_ready', question: { field: 'practice_pack_unit', position: bag } });
  expect(await s.preview(undefined, { position: bag, size: 99, remember: false })).toMatchObject({ outcome: 'not_ready' });
  await s.format(bag, 2000);
  expect(await s.preview()).toMatchObject({ outcome: 'not_ready', question: { field: 'practice_intake' } });
  const choice: DdtIntake = { mode: 'initial', remaining: full.map((x, i) => ({ position: i + 1, quantity: i + 1 === egg ? 0 : i + 1 === bag ? 345 : x })) };
  const p = await s.preview(choice);
  if (p.outcome !== 'ready') throw new Error(p.message);
  expect(p.preview.lines.join(' ')).toContain('345 pz');
  expect(await s.moves()).toHaveLength(0);
  const key = crypto.randomUUID();
  expect(await s.post(p.preview.seen, key, choice)).toMatchObject({ outcome: 'applied' });
  expect(await s.post(p.preview.seen, key, choice)).toMatchObject({ outcome: 'applied' });
  expect((await s.post(p.preview.seen, crypto.randomUUID(), choice)).outcome).not.toBe('applied');
  await s.send();
  expect(await s.read()).toMatchObject({ initial_stock: true, status: 'completed' });
  const m = await s.moves();
  expect(m).toHaveLength(full.length - 1);
  expect(m).toContainEqual(expect.objectContaining({ quantity_delta: 345, unit: 'pz', movement_type: 'initial_stock' }));
  const prices = await s.prices();
  expect(prices.toApply).toHaveLength(full.length);
  const k = crypto.randomUUID();
  const apply = () => s.w.site(() => applyDdtPrices(s.doc, prices.fingerprint, k));
  expect(await apply()).toMatchObject({ applied: full.length, replayed: false });
  expect(await apply()).toMatchObject({ applied: full.length, replayed: true });
  expect((await s.prices()).toApply).toHaveLength(0);
  expect(await s.moves()).toHaveLength(m.length);
}, 180000);

it('da Telegram mostra la scadenza, registra una volta e impedisce la ripetizione dal sito', async () => {
  const s = await scene();
  expect(tgText(s.msg)).toMatch(/quante uova/i);
  const save = await s.tap(await s.tg.say('180'), 'Solo questa volta');
  const pack = await s.tap(save, 'Salva');
  const choose = await s.tap(await s.tap(pack, '2000 pezzi'), 'Salva');
  const summary = await s.tap(choose, 'Arrivo effettivo');
  expect(tgText(summary)).toMatch(/scadut/i);
  const choice = { mode: 'arrival' as const };
  const p = await s.preview(choice);
  if (p.outcome !== 'ready') throw new Error(p.message);
  expect(p.preview.lines.join(' ')).toMatch(/scadut/i);
  expect(await s.moves()).toHaveLength(0);
  const key = tgVerb(summary, 'confirm');
  await s.tg.tap(key);
  expect(tgText(await s.tg.tap(key))).toContain('Già fatto');
  expect((await s.post(p.preview.seen, crypto.randomUUID(), choice)).outcome).not.toBe('applied');
  const again = await s.send();
  expect(again.flatMap(x => x.buttons.map(b => b.text))).not.toContain('Registra carico');
  expect(await s.read()).toMatchObject({ initial_stock: false, status: 'completed' });
  const m = await s.moves();
  expect(m.map(x => Number(x.quantity_delta)).sort((a,b) => a-b)).toEqual([...full].sort((a,b) => a-b));
  expect(new Set(m.map(x => x.receipt_posting_id)).size).toBe(1);
  expect((await s.prices()).toApply).toHaveLength(full.length);
  await s.tap(await s.tg.say('Usa i prezzi del DDT ' + number), 'Usa prezzi DDT');
  expect((await s.prices()).toApply).toHaveLength(0);
  expect(await s.moves()).toHaveLength(full.length);
}, 180000);
