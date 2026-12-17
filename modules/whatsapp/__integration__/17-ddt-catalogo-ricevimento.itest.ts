// DDT → catalogo → ricevimento (094): prodotti nuovi, collegamenti espliciti e merce arrivata con le
// quantità del documento, dopo UNA conferma. Motore, registro, servizi, RPC e database veri;
// trascrittore finto; documenti SINTETICI (vedi __tests__/ddt-columns.fixture.ts). I numeri fra
// parentesi nei titoli sono gli scenari dell'incarico (§9).
import { randomUUID } from 'node:crypto';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { telegramUpdateSchema, type TelegramButton, type TelegramClient } from '@/modules/agent-capture/telegram';
import * as catalog from '@/modules/catalog/service';
import * as receiving from '@/modules/goods-receipts/document-receiving';
import { documentKeys, itemKey } from '@/modules/goods-receipts/item-links';
import { otherReceiptDocuments } from '@/modules/goods-receipts/practice-state';
import * as goodsReceipts from '@/modules/goods-receipts/service';
import * as ordering from '@/modules/ordering/service';
import type { OutMessage } from '../meta';
import { acquiredNotice } from '../render';
import { tgSummary } from './telegram-chat';
import { COLUMNS_ISSUES, COLUMNS_ROWS, columnsDeliveredToday, type ColumnsDdt } from '../__tests__/ddt-columns.fixture';
import { confirmFromSite, listMyProposals } from '../site';
import type { TelegramBenchConfig } from '../telegram';
import { handleTelegramUpdate } from '../telegram-updates';
import { addMember, body as rawBody, buttonsOf, count, createWorld, linkTelegramChat, png, stockOf, titleId, verbId, WEB_UNDER_TEST, type Member, type MimoScript, type World } from './world';

afterEach(() => { vi.restoreAllMocks(); });

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
/** Tabella essenziale: codice, descrizione, colli, unità, quantità. I colli NON sono la quantità. */
const HEAD = 'Codice | Descrizione | Colli | U.M. | Quantità';
const note = (number: string, rows: string[], more: ColumnsDdt = {}): MimoScript =>
  ({ text: columnsDeliveredToday({ number, rows, header: HEAD, total: null, ...more }), issues: [] });

interface Product { id: string; name: string; sku: string | null; unit: string; supplier_id: string | null; unit_price: number | null }
const productsOf = async (world: World): Promise<Product[]> => {
  const { data, error } = await world.db.from('ingredient_products').select('id, name, sku, unit, supplier_id, unit_price').eq('organization_id', world.orgId).order('created_at');
  if (error) throw new Error(error.message);
  return data as Product[];
};
const product = async (world: World, name: string): Promise<Product> => {
  const found = (await productsOf(world)).filter((p) => p.name === name);
  if (found.length !== 1) throw new Error(`«${name}»: ${found.length} prodotti a catalogo`);
  return found[0];
};
const stockNamed = async (world: World, name: string) => stockOf(world, (await product(world, name)).id);
interface Receipt { id: string; status: string; purchase_order_id: string | null; source_document_id: string | null }
const receiptsOf = async (world: World, number: string): Promise<Receipt[]> => {
  const { data, error } = await world.db.from('purchase_receipts').select('id, status, purchase_order_id, source_document_id').eq('organization_id', world.orgId).eq('ddt_number', number).order('created_at');
  if (error) throw new Error(error.message);
  return data as Receipt[];
};
interface Line {
  id: string; raw_product_name: string; sku: string | null; product_id: string | null; qty_expected: number | null; qty_received: number; qty_posted: number; unit: string;
  qty_documented: number | null; document_unit: string | null; document_key: string | null; open_reason: string | null; received_basis: string | null; order_line_item_id: string | null;
}
const linesOf = async (world: World, receiptId: string): Promise<Line[]> => {
  const { data, error } = await world.db.from('purchase_receipt_lines')
    .select('id, raw_product_name, sku, product_id, qty_expected, qty_received, qty_posted, unit, qty_documented, document_unit, document_key, open_reason, received_basis, order_line_item_id')
    .eq('receipt_id', receiptId).order('sort_order');
  if (error) throw new Error(error.message);
  const n = (v: unknown) => (v === null ? null : Number(v));
  return (data as Line[]).map((l) => ({ ...l, qty_expected: n(l.qty_expected), qty_received: Number(l.qty_received), qty_posted: Number(l.qty_posted), qty_documented: n(l.qty_documented) }));
};
const lineOf = (lines: Line[], description: string): Line => {
  const found = lines.find((l) => l.raw_product_name === description);
  if (!found) throw new Error(`riga «${description}» assente: ${lines.map((l) => l.raw_product_name).join(' | ')}`);
  return found;
};
const movements = (world: World) => count(world, 'inventory_movements');
const allReceipts = (world: World) => count(world, 'purchase_receipts');
const links = (world: World) => count(world, 'supplier_item_links');
const docsOf = async (world: World, number: string) => {
  const { data, error } = await world.db.from('commercial_documents').select('id, document_status, document_type, storage_path, reading_coverage, purchase_order_id').eq('organization_id', world.orgId).eq('document_number', number).order('created_at');
  if (error) throw new Error(error.message);
  return data as { id: string; document_status: string; document_type: string; storage_path: string | null; reading_coverage: string; purchase_order_id: string | null }[];
};
const docLinks = async (world: World, documentId: string) => {
  const { data, error } = await world.db.from('document_line_items').select('description, ingredient_product_id').eq('document_id', documentId).order('created_at');
  if (error) throw new Error(error.message);
  return data as { description: string; ingredient_product_id: string | null }[];
};
const hasConfirm = (messages: OutMessage[]) => messages.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.id.endsWith(':confirm')));
const titles = (messages: OutMessage[]) => buttonsOf(messages).buttons.map((b) => b.title);
const lastProposal = async (world: World, userId: string) => {
  const { data, error } = await world.db.from('whatsapp_proposals').select('*').eq('organization_id', world.orgId).eq('user_id', userId).order('created_at', { ascending: false }).limit(1).single();
  if (error) throw new Error(error.message);
  return data as { id: string; revision: number; status: string; request_key: string; action_id: string };
};
const ARRIVED = 'è arrivato tutto come da ddt';
// 100 — ogni DDT con righe passa dalla PRATICA (addendum all'ADR 015): «Merce arrivata» la apre (nessun carico),
// ogni risposta si salva con «Salva», e la sola conferma che muove il magazzino è «Registra carico».
// Le asserzioni sugli EFFETTI (prodotti, righe, giacenze, movimenti, stato del ricevimento) sono quelle della 094.
const DUMP = false; // true: stampa i dialoghi (porta dei testi)
const seenBodies = new Set<string>();
const body = (messages: OutMessage[]) => { const t = rawBody(messages); if (DUMP && !seenBodies.has(t)) { seenBodies.add(t); console.info(`\n«««\n${t}\n[${hasButtons(messages) ? titles(messages).join(' | ') : ''}]\n»»»`); } return t; };
const dump = (label: string, out: OutMessage[]) => { if (DUMP) console.info(`\n── ${label} ──\n${body(out)}\n[${hasButtons(out) ? titles(out).join(' | ') : ''}]`); return out; };
// La didascalia propone l'apertura. La conferma è un tocco separato e
// non equivale mai al pulsante che registra la merce.
async function openPractice(chat: World['chat'], out: OutMessage[]) {
  return hasButtons(out) && titles(out).includes('Apri pratica')
    ? chat.tap(titleId(out, 'Apri pratica')) : out;
}
async function photoAndOpen(chat: World['chat'], ...args: Parameters<World['chat']['photo']>) {
  return openPractice(chat, await chat.photo(...args));
}
const hasButtons = (messages: OutMessage[]) => messages.some((m) => m.type === 'buttons');
/** Tocca «Salva» (e «Collega») finché arriva una domanda o il riepilogo «Registra carico». */
const settle = async (world: World, out: OutMessage[]): Promise<OutMessage[]> => {
  for (let i = 0; i < 30 && hasButtons(out) && (titles(out).includes('Salva') || titles(out).includes('Collega')); i++) {
    out = dump('salvo', await world.chat.tap(verbId(out, 'confirm')));
  }
  return out;
};

// ─────────────────────────────────────────────────────────────────────────────
describe('catalogo vuoto: una pasticceria parte dal suo primo DDT (1, 15)', () => {
  let e: World;
  beforeAll(async () => { e = await createWorld('rcv1', { emptyCatalog: true }); });

  it('15 righe: foto → «Merce arrivata» → una domanda mirata → un riepilogo → UNA conferma: 15 prodotti, 15 carichi, ricevimento chiuso', async () => {
    expect(await productsOf(e)).toHaveLength(0);
    // Lo slogan dell'intestazione è interrotto (COLUMNS_ISSUES), la tabella è integra.
    const menu = await e.chat.photo({ text: columnsDeliveredToday({ number: '5101' }), issues: COLUMNS_ISSUES });
    expect(body(menu)).toMatch(/Ho riconosciuto il DDT n\. 5101 di Molino Verdi, del 28\/11\/2026\. Ci sono 15 righe da verificare/);
    expect(titles(menu)).toEqual(['Merce arrivata', 'Archivia DDT', 'Confronta ordine']);
    expect(body(menu)).not.toMatch(/sembra tagliata|Usa ciò che leggo/);
    // La foto non carica nulla.
    expect(await movements(e)).toBe(0);

    const asked = dump('Merce arrivata', await e.chat.tap(titleId(menu, 'Merce arrivata')));
    // La pratica è aperta (documento e righe salvati), ma il magazzino non cambia: una sola domanda, sulla confezione.
    expect(body(asked)).toMatch(/Pratica aperta: DDT 5101 del 28\/11\/2026 · 15 righe · Molino Verdi\./);
    expect(body(asked)).toMatch(/r\.8 Pasta vaniglia barattolo 250gr: sul DDT 1 CFZ/);
    expect(titles(asked)).toContain('Lascia aperta');
    expect(hasConfirm(asked)).toBe(false);
    expect(await movements(e)).toBe(0);

    const summary = await settle(e, dump('0,25 kg', await e.chat.say('0,25 kg')));
    dump('riepilogo', summary);
    const shown = body(summary);
    if (WEB_UNDER_TEST) {
      expect(shown).toMatch(/DDT 5101 · Molino Verdi[\s\S]*15 righe[\s\S]*14 prodotti/u);
      expect(shown).not.toContain('Farina 00 sacco');
      const first = await e.chat.tap(titleId(summary, 'Vedi prodotti'));
      expect(body(first)).toMatch(/Farina 00 sacco 10kg.*40 kg/u);
      const second = await e.chat.tap(titleId(first, 'Avanti'));
      expect(body(second)).toMatch(/Pasta vaniglia barattolo 250gr.*0,25 kg/u);
      expect(hasConfirm(second)).toBe(false);
      const back = await e.chat.tap(titleId(second, 'Torna al riepilogo'));
      expect(verbId(back, 'confirm')).toBe(verbId(summary, 'confirm'));
      expect(body(await e.chat.tap(titleId(back, 'Vedi prezzi')))).toContain('46,44 €');
    } else {
      expect(shown).toMatch(/Registra carico · DDT 5101 · Molino Verdi/);
      expect(shown).toMatch(/Pronte da caricare \(15\):/);
      expect(shown).toMatch(/r\.1 nuovo «Farina 00 sacco 10kg» · 40 kg/);
      expect(shown).toMatch(/r\.8 [^\n]*Pasta vaniglia barattolo 250gr[^\n]* · 0,25 kg/);
    }
    expect(shown).not.toMatch(/Restano aperte|Lettura parziale|IBAN|Tel\./);
    expect(titles(summary)).toContain('Registra carico');
    // Una sola lettura; fino a «Registra carico» nessun movimento di magazzino.
    expect(e.chat.mimoCalls).toBe(1);
    expect(await movements(e)).toBe(0);

    const done = dump('Registra carico', await e.chat.tap(verbId(summary, 'confirm')));
    const receiptText = body(done);
    if (WEB_UNDER_TEST) {
      expect(receiptText).toContain('Carico registrato · DDT 5101');
      expect(receiptText).toContain('Pratica chiusa.');
      const detail = await e.chat.tap(titleId(done, 'Vedi prodotti'));
      expect(body(detail)).toMatch(/Farina 00 sacco 10kg.*40 kg/u);
      expect(hasConfirm(await e.chat.tap(titleId(detail, 'Torna al riepilogo')))).toBe(false);
    } else {
      expect(receiptText).toMatch(/DDT 5101 di Molino Verdi: merce registrata a magazzino\./);
      expect(receiptText).toMatch(/Righe ancora aperte: nessuna\./);
    }

    const products = await productsOf(e);
    expect(products).toHaveLength(15);
    expect(products.every((p) => p.supplier_id === e.suppliers.molino)).toBe(true);
    expect(products.find((p) => p.sku === 'ABC123')).toMatchObject({ name: 'Farina 00 sacco 10kg', unit: 'kg' });
    // I prezzi stampati sul DDT non sono prezzi verificati: i prodotti nascono senza prezzo, il registro prezzi è vuoto.
    expect(products.every((p) => p.unit_price === null || Number(p.unit_price) === 0)).toBe(true);
    expect(await count(e, 'ingredient_price_events')).toBe(0);
    expect(await links(e)).toBe(15);
    const found = await receiptsOf(e, '5101');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ status: 'completed', purchase_order_id: null });
    const lines = await linesOf(e, found[0].id);
    expect(lines).toHaveLength(15);
    expect(lines.every((l) => l.product_id !== null && l.qty_posted > 0 && l.open_reason === null)).toBe(true);
    expect(await movements(e)).toBe(15);
    expect(await stockNamed(e, 'Farina 00 sacco 10kg')).toBe(40);
    expect(await stockNamed(e, 'Pasta vaniglia barattolo 250gr')).toBe(0.25);
    // Provenienze distinte sulla riga: ciò che riporta il documento ≠ ciò che è stato dichiarato arrivato.
    expect(lineOf(lines, 'FARINA 00 SACCO 10KG')).toMatchObject({ qty_documented: 40, qty_posted: 40, unit: 'kg', received_basis: 'as_document' });
    expect(lineOf(lines, 'PASTA VANIGLIA BARATTOLO 250GR')).toMatchObject({ qty_documented: 1, document_unit: 'CFZ', qty_posted: 0.25, unit: 'kg', received_basis: 'stated' });
    // Allegato: il DDT è in archivio con il file, collegato al ricevimento. Il sito rilegge lo stesso lavoro.
    const [doc] = await docsOf(e, '5101');
    expect(doc.storage_path).not.toBeNull();
    expect(found[0].source_document_id).toBe(doc.id);
    const seen = await e.site(() => goodsReceipts.getReceipt(found[0].id));
    expect(seen).toMatchObject({ status: 'completed', ddtNumber: '5101' });
    expect(seen.lines.find((l) => l.rawProductName === 'PASTA VANIGLIA BARATTOLO 250GR')).toMatchObject({ qtyDocumented: 1, documentUnit: 'CFZ', receivedBasis: 'stated' });
  });

  it('la conferma è il pulsante: «ok» scritto non registra nulla; il pulsante toccato due volte non ripete', async () => {
    const summary = dump('5102', await photoAndOpen(e.chat, note('5102', ['SEM9 | SEMI DI PAPAVERO BUSTA | 1 | KG | 2,0']), ARRIVED));
    expect(body(summary)).toMatch(/r\.1 nuovo «Semi di papavero busta» · 2 kg/);
    const before = await movements(e);
    expect(body(dump('ok', await e.chat.say('ok')))).toMatch(/tocca il pulsante «Registra carico»/);
    expect(await movements(e)).toBe(before);
    const id = verbId(summary, 'confirm');
    await e.chat.tap(id);
    expect(body(await e.chat.tap(id))).toMatch(/Già fatto, non lo ripeto/);
    expect(await movements(e)).toBe(before + 1);
    expect(await receiptsOf(e, '5102')).toHaveLength(1);
  });
});

describe('quantità attendibili prima del carico (4)', () => {
  let e: World;
  beforeAll(async () => { e = await createWorld('rcv4', { emptyCatalog: true }); });

  it('FARINA PER CROISSANT 10KG · colli 4 · U.M. KG · quantità 40,0 → 40 kg: non 4, non 400, non 10', async () => {
    const summary = dump('5110', await photoAndOpen(e.chat, note('5110', ['FC10 | FARINA PER CROISSANT 10KG | 4 | KG | 40,0']), 'merce arrivata'));
    expect(body(summary)).toMatch(/r\.1 nuovo «Farina per croissant 10kg» · 40 kg/);
    expect(body(summary)).not.toMatch(/· 4 kg|· 400 kg|· 10 kg|· 160 kg/);
    await e.chat.tap(verbId(summary, 'confirm'));
    expect(await stockNamed(e, 'Farina per croissant 10kg')).toBe(40);
    const [receipt] = await receiptsOf(e, '5110');
    const [line] = await linesOf(e, receipt.id);
    expect(line).toMatchObject({ qty_documented: 40, qty_expected: 40, qty_received: 40, qty_posted: 40, unit: 'kg', received_basis: 'as_document', sku: 'FC10' });
    expect((line.document_unit ?? '').toLowerCase()).toBe('kg');
  });
});

describe('riga con unità non riconosciuta: resta irrisolta, niente falsa completezza (5, 8)', () => {
  let e: World;
  const bytes = png(5_120_001);
  beforeAll(async () => { e = await createWorld('rcv5', { emptyCatalog: true }); });

  it('«Lascia aperta»: 14 righe caricate, la riga CFZ resta visibile con il motivo, il ricevimento NON è completo', async () => {
    const asked = dump('5120', await photoAndOpen(e.chat, { text: columnsDeliveredToday({ number: '5120' }), issues: COLUMNS_ISSUES }, ARRIVED, bytes));
    expect(body(asked)).toMatch(/r\.8 Pasta vaniglia barattolo 250gr: sul DDT 1 CFZ/);
    const summary = await settle(e, dump('Lascia aperta', await e.chat.tap(titleId(asked, 'Lascia aperta'))));
    const shown = body(dump('5120 riepilogo', summary));
    if (WEB_UNDER_TEST) {
      expect(shown).toContain('Escludo dal carico 1 riga da completare.');
      expect(shown).toContain('Carico 14 righe');
      expect(shown).toContain('La pratica resta aperta.');
      const first = await e.chat.tap(titleId(summary, 'Vedi prodotti'));
      const second = await e.chat.tap(titleId(first, 'Avanti'));
      expect(body(second)).toMatch(/8\. Pasta vaniglia barattolo 250gr · Esclusa dal carico · Lasciata aperta: confezione da convertire/u);
    } else {
      expect(shown).toMatch(/Pronte da caricare \(14\):/);
      expect(shown).toMatch(/Restano aperte, non le carico \(1\):\n• r\.8 [^\n]*Pasta vaniglia barattolo 250gr — Lasciata aperta: confezione da convertire/);
      expect(shown).toMatch(/carico a magazzino 14 righe\. La pratica resta aperta per ciò che manca\./);
    }
    const done = dump('5120 carico', await e.chat.tap(verbId(summary, 'confirm')));
    expect(body(done)).toMatch(WEB_UNDER_TEST ? /1 riga ancora aperta/ : /Righe ancora aperte \(1\):/);
    expect(body(done)).not.toMatch(/Pratica chiusa/);
    const [receipt] = await receiptsOf(e, '5120');
    expect(receipt.status).toBe('partial');
    const lines = await linesOf(e, receipt.id);
    expect(lines).toHaveLength(15);
    // La riga non è sparita: è lì, senza prodotto, senza carico, con ciò che riporta il documento.
    expect(lineOf(lines, 'PASTA VANIGLIA BARATTOLO 250GR')).toMatchObject({ product_id: null, qty_posted: 0, qty_received: 0, qty_documented: 1, document_unit: 'CFZ' });
    expect(lineOf(lines, 'PASTA VANIGLIA BARATTOLO 250GR').open_reason).toMatch(/Lasciata aperta: confezione da convertire/);
    expect(await productsOf(e)).toHaveLength(14);
    expect(await movements(e)).toBe(14);
  });

  it('lo stesso DDT ripreso da una frase, senza rimandare la foto: solo la riga rimasta, le altre non si ricaricano', async () => {
    const calls = e.chat.mimoCalls;
    const asked = dump('5120 ripresa', await openPractice(e.chat, await e.chat.say(ARRIVED)));
    expect(e.chat.mimoCalls).toBe(calls);
    expect(body(asked)).toMatch(/Questa foto è già la pratica del DDT 5120/);
    expect(body(asked)).toMatch(/r\.8 Pasta vaniglia barattolo 250gr: sul DDT 1 CFZ/);
    const summary = await settle(e, dump('0,25 kg', await e.chat.say('0,25 kg')));
    const shown = body(dump('5120 riepilogo 2', summary));
    if (WEB_UNDER_TEST) {
      expect(shown).toContain('Carico 1 riga');
      expect(shown).toContain('La pratica si chiude.');
      const detail = await e.chat.tap(titleId(summary, 'Vedi prodotti'));
      expect(body(detail)).toMatch(/8\. .*Pasta vaniglia barattolo 250gr.*0,25 kg/u);
      expect(body(detail)).not.toContain('Farina 00 sacco');
    } else {
      expect(shown).toMatch(/Pronte da caricare \(1\):\n• r\.8 [^\n]*Pasta vaniglia barattolo 250gr[^\n]* · 0,25 kg/);
      expect(shown).toMatch(/carico a magazzino una riga\. La pratica si chiude\./);
    }
    await e.chat.tap(verbId(summary, 'confirm'));
    const found = await receiptsOf(e, '5120');
    expect(found).toHaveLength(1);
    expect(found[0].status).toBe('completed');
    expect(await linesOf(e, found[0].id)).toHaveLength(15);
    expect(await productsOf(e)).toHaveLength(15);
    expect(await movements(e)).toBe(15);
    expect(await stockNamed(e, 'Farina 00 sacco 10kg')).toBe(40);
  });

  it('stessa foto reinviata e seconda acquisizione dello stesso documento: l\'esito, mai un secondo carico', async () => {
    const calls = e.chat.mimoCalls;
    const moved = await movements(e);
    const again = await photoAndOpen(e.chat, null, ARRIVED, bytes);
    // Stesso file: nessuna seconda lettura.
    expect(e.chat.mimoCalls).toBe(calls);
    if (WEB_UNDER_TEST) {
      expect(body(again)).toContain('DDT 5120 · Molino Verdi');
      expect(body(again)).toMatch(/Merce già registrata.*Nessun secondo carico\./u);
    } else {
      expect(body(dump('stessa foto', again))).toMatch(/DDT 5120 di Molino Verdi è già stato ricevuto[^\n]*: non carico nulla una seconda volta\./);
      expect(body(again)).toMatch(/Residuo da ricevere: nessuno\./);
    }
    expect(hasConfirm(again)).toBe(false);
    // Un'altra foto dello stesso documento (file diverso, stessa identità): si legge, ma l'esito è lo stesso.
    const second = await photoAndOpen(e.chat, { text: columnsDeliveredToday({ number: '5120' }), issues: COLUMNS_ISSUES }, ARRIVED);
    expect(e.chat.mimoCalls).toBe(calls + 1);
    expect(body(second)).toMatch(WEB_UNDER_TEST ? /Merce già registrata.*Nessun secondo carico\./u : /è già stato ricevuto[^\n]*: non carico nulla una seconda volta\./);
    expect(hasConfirm(second)).toBe(false);
    expect(await movements(e)).toBe(moved);
    expect(await receiptsOf(e, '5120')).toHaveLength(1);
    expect(await productsOf(e)).toHaveLength(15);
  });
});

describe('tabella realmente incompleta: una lettura parziale non diventa «tutto ricevuto» (15)', () => {
  let e: World;
  beforeAll(async () => { e = await createWorld('rcv15', { emptyCatalog: true }); });

  it('fondo della tabella tagliato: si chiede; con «Usa ciò che leggo» si carica ciò che si legge e il ricevimento resta aperto', async () => {
    const rows = [COLUMNS_ROWS[1], COLUMNS_ROWS[4], COLUMNS_ROWS[8]];
    const asked = await photoAndOpen(e.chat, { text: columnsDeliveredToday({ number: '5130', rows, footer: false }), issues: [{ where: 'bordo inferiore del foglio', kind: 'fonte_tagliata' }] }, ARRIVED);
    expect(body(asked)).toMatch(/La foto sembra tagliata/);
    expect(titles(asked)).toEqual(['Usa ciò che leggo', 'Rimando la foto']);
    expect(hasConfirm(asked)).toBe(false);
    const summary = await settle(e, await openPractice(e.chat, dump('Usa ciò che leggo', await e.chat.tap(titleId(asked, 'Usa ciò che leggo')))));
    expect(body(summary)).toMatch(/Lettura parziale \(foto tagliata\): potrebbero mancare righe\. Il ricevimento NON risulterà completo\./);
    expect(body(summary)).toMatch(/carico a magazzino 3 righe\. La pratica resta aperta per ciò che manca\./);
    const done = dump('5130 carico', await e.chat.tap(verbId(summary, 'confirm')));
    expect(body(done)).not.toMatch(/Pratica chiusa/);
    const [receipt] = await receiptsOf(e, '5130');
    expect(receipt.status).toBe('partial');
    expect(await movements(e)).toBe(3);
    expect((await docsOf(e, '5130'))[0]).toMatchObject({ reading_coverage: 'partial' });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('collegamenti: una scelta visibile, mai una somiglianza (2, 3, 7, 11)', () => {
  let a: World;
  const FLOURS = [
    'FC10 | FARINA PER CROISSANT 10KG | 4 | KG | 40,0',
    'FB25 | FARINA PER BISCOTTERIA 25KG | 1 | KG | 25,0',
    'BUR5 | BURRO PER PASTICCERIA PANETTO | 5 | KG | 5,0',
  ];
  beforeAll(async () => { a = await createWorld('rcv2'); });

  it('archiviare il DDT non collega le due farine a «Farina 00»: restano testo, e lo dice', async () => {
    const out = await a.chat.photo(note('5200', FLOURS), 'archivia');
    expect(body(out)).toMatch(/Collegate a un tuo ingrediente: 0 righe su 3\./);
    await a.chat.tap(verbId(out, 'confirm'));
    const [doc] = await docsOf(a, '5200');
    expect((await docLinks(a, doc.id)).map((l) => l.ingredient_product_id)).toEqual([null, null, null]);
  });

  it('due farine diverse e un burro simili al catalogo: una domanda sola, nessun pulsante di conferma, nulla collegato in silenzio', async () => {
    const moved = await movements(a);
    const asked = await photoAndOpen(a.chat, note('5201', FLOURS), ARRIVED);
    const shown = body(asked);
    expect(shown).toMatch(/3 righe somigliano a ingredienti che hai già\. Non collego nulla finché non lo dici tu:/);
    expect(shown).toMatch(/• r\.1 Farina per croissant 10kg → «Farina 00» \(kg\)/);
    expect(shown).toMatch(/• r\.2 Farina per biscotteria 25kg → «Farina 00» \(kg\)/);
    expect(shown).toMatch(/• r\.3 Burro per pasticceria panetto → «Burro» \(kg\)/);
    expect(titles(asked)).toEqual(['Sì, sono quelli', 'Prodotti nuovi', 'Riga per riga']);
    expect(hasConfirm(asked)).toBe(false);
    expect(await links(a)).toBe(0);
    expect(await movements(a)).toBe(moved);

    // La scelta È la risposta («Salva» nella pratica), poi il riepilogo: nessun secondo «sei sicuro?» sullo stesso punto.
    const summary = await settle(a, await a.chat.tap(titleId(asked, 'Prodotti nuovi')));
    expect(body(summary)).toMatch(/r\.1 Farina per croissant 10kg · 40 kg/);
    expect(body(summary)).toMatch(/r\.2 Farina per biscotteria 25kg · 25 kg/);
    expect(body(summary)).not.toMatch(/somigliano/);
    expect(await movements(a)).toBe(moved);
    await a.chat.tap(verbId(summary, 'confirm'));

    // Tre prodotti distinti; «Farina 00» e «Burro» non hanno ricevuto nulla.
    expect(await stockNamed(a, 'Farina per croissant 10kg')).toBe(40);
    expect(await stockNamed(a, 'Farina per biscotteria 25kg')).toBe(25);
    expect(await stockNamed(a, 'Burro per pasticceria panetto')).toBe(5);
    expect(await stockOf(a, a.ingredients.farina)).toBe(50);
    expect(await stockOf(a, a.ingredients.burro)).toBe(12);
    expect(await links(a)).toBe(3);
    expect((await receiptsOf(a, '5201'))[0].status).toBe('completed');
  });

  it('collegamento già verificato per codice del fornitore: il DDT successivo non chiede nulla (foto + una conferma)', async () => {
    const calls = a.chat.mimoCalls;
    const summary = await photoAndOpen(a.chat, note('5202', ['FC10 | FARINA CROISSANT SACCO KG 10 | 2 | KG | 20,0', 'FB25 | FARINA PER BISCOTTERIA 25KG | 2 | KG | 50,0', 'BUR5 | BURRO PER PASTICCERIA PANETTO | 3 | KG | 3,0']), ARRIVED);
    expect(a.chat.mimoCalls).toBe(calls + 1);
    expect(hasConfirm(summary)).toBe(true);
    expect(body(summary)).toMatch(/Registra carico · DDT 5202 · Molino Verdi/);
    // La descrizione è cambiata, il codice no: vale il collegamento salvato per questo fornitore.
    expect(body(summary)).toMatch(/r\.1 Farina per croissant 10kg · 20 kg/);
    expect(body(summary)).not.toMatch(/somigliano|nuovo «/);
    const before = (await productsOf(a)).length;
    await a.chat.tap(verbId(summary, 'confirm'));
    expect((await productsOf(a)).length).toBe(before);
    expect(await stockNamed(a, 'Farina per croissant 10kg')).toBe(60);
    expect(await stockNamed(a, 'Farina per biscotteria 25kg')).toBe(75);
    expect(await stockOf(a, a.ingredients.farina)).toBe(50);
  });

  it('«Scelgo riga per riga»: un ingrediente esistente, un altro cercato per nome, un prodotto distinto', async () => {
    const asked = await photoAndOpen(a.chat, note('5203', ['ZV01 | ZUCCHERO A VELO SACCO | 1 | KG | 5,0', 'MT02 | MANDORLE TOSTATE | 1 | KG | 2,0', 'LS03 | LATTE SCREMATO BRICK | 6 | LT | 6,0']), ARRIVED);
    expect(titles(asked)).toContain('Riga per riga');
    const first = await a.chat.tap(titleId(asked, 'Riga per riga'));
    expect(body(first)).toMatch(/r\.1 Zucchero a velo sacco: somiglia a «Zucchero», ma non è detto che sia lo stesso prodotto\./);
    expect(body(first)).toMatch(/Per collegarla a un altro ingrediente scrivimi «la riga 1 è» seguito dal suo nome\./);
    expect(body(first)).toMatch(/Poi restano 2 righe da decidere\./);
    expect(titles(first)).toEqual(['Zucchero', 'Prodotto nuovo']);
    // 1) prodotto distinto
    const second = await settle(a, await a.chat.tap(titleId(first, 'Prodotto nuovo')));
    expect(body(second)).toMatch(/r\.2 Mandorle tostate/);
    // 2) l'ingrediente proposto
    const third = await settle(a, await a.chat.tap(titleId(second, 'Mandorle')));
    expect(body(third)).toMatch(/r\.3 Latte scremato brick/);
    expect(titles(third)).not.toContain('Registra carico');
    // 3) un altro ingrediente, cercato per nome (qui: quello proposto, scritto a mano)
    const summary = await settle(a, await a.chat.say('la riga 3 è Latte intero'));
    const shown = body(summary);
    expect(shown).toMatch(/r\.2 Mandorle · 2 kg/);
    expect(shown).toMatch(/r\.3 Latte intero · 6 l/);
    expect(shown).toMatch(/r\.1 Zucchero a velo sacco · 5 kg/);
    // Una scelta già fatta non si richiede di nuovo nello stesso lavoro.
    expect(shown).not.toMatch(/somiglia/);
    await a.chat.tap(verbId(summary, 'confirm'));
    expect(await stockOf(a, a.ingredients.mandorle)).toBe(7);
    expect(await stockOf(a, a.ingredients.latte)).toBe(16);
    expect(await stockOf(a, a.ingredients.zucchero)).toBe(20);
    expect(await stockNamed(a, 'Zucchero a velo sacco')).toBe(5);
  });

  it('rettifiche scritte: frase ambigua → chiede la riga; una riga corretta; una riga non arrivata; il vecchio pulsante non vale più', async () => {
    const summary = await photoAndOpen(a.chat, note('5204', ['FC10 | FARINA PER CROISSANT 10KG | 1 | KG | 10,0', 'FB25 | FARINA PER BISCOTTERIA 25KG | 1 | KG | 25,0', 'BUR5 | BURRO PER PASTICCERIA PANETTO | 4 | KG | 4,0']), ARRIVED);
    expect(body(summary)).toMatch(/Registra carico · DDT 5204/);
    const oldConfirm = verbId(summary, 'confirm');
    const unclear = await a.chat.say('della farina ne sono arrivati 5 kg');
    expect(body(unclear)).toMatch(/Più righe del DDT corrispondono a quello che hai scritto:\n1\. FARINA PER CROISSANT 10KG\n2\. FARINA PER BISCOTTERIA 25KG/);
    expect(body(unclear)).toMatch(/Non ho cambiato nulla\./);
    const fixed = await a.chat.say('riga 2: 5 kg');
    expect(body(fixed)).toMatch(/• r\.2 Farina per biscotteria 25kg · 5 kg[^\n]* — arrivati 5 kg su 25 kg del DDT/);
    expect(body(fixed)).toMatch(/Corretto: riga 2\. Il resto è com'era\./);
    const final = await a.chat.say('il burro non è arrivato');
    expect(body(final)).toMatch(/Restano aperte, non le carico \(1\):\n• r\.3 [^\n]*Burro per pasticceria panetto — dichiarata non arrivata/);
    expect(body(final)).toMatch(/carico a magazzino 2 righe\. La pratica resta aperta per ciò che manca\./);
    // Il pulsante del primo riepilogo (25 kg di farina, 4 kg di burro) non applica più nulla.
    const moved = await movements(a);
    const stale = await a.chat.tap(oldConfirm);
    expect(await movements(a)).toBe(moved);
    expect(body(stale)).not.toMatch(/merce registrata/);
    const butter = await stockNamed(a, 'Burro per pasticceria panetto');
    const biscuit = await stockNamed(a, 'Farina per biscotteria 25kg');
    const done = await a.chat.tap(verbId(final, 'confirm'));
    expect(body(done)).toMatch(/merce registrata a magazzino/);
    expect(await stockNamed(a, 'Farina per biscotteria 25kg')).toBe((biscuit ?? 0) + 5);
    expect(await stockNamed(a, 'Burro per pasticceria panetto')).toBe(butter);
    const [receipt] = await receiptsOf(a, '5204');
    expect(receipt.status).toBe('partial');
    const lines = await linesOf(a, receipt.id);
    expect(lineOf(lines, 'FARINA PER BISCOTTERIA 25KG')).toMatchObject({ qty_documented: 25, qty_expected: 25, qty_posted: 5, received_basis: 'stated' });
    expect(lineOf(lines, 'BURRO PER PASTICCERIA PANETTO')).toMatchObject({ qty_posted: 0, open_reason: 'dichiarata non arrivata' });
  });

  it('solo «aggiungi i prodotti al catalogo»: una conferma, prodotti e collegamenti, nessun ricevimento e nessun carico', async () => {
    const had = { receipts: await allReceipts(a), moved: await movements(a), products: (await productsOf(a)).length };
    const summary = await a.chat.photo(note('5205', ['CAN7 | CANNELLA IN POLVERE | 1 | KG | 1,0', 'FC10 | FARINA PER CROISSANT 10KG | 1 | KG | 10,0']), 'aggiungi i prodotti al catalogo');
    const shown = body(summary);
    expect(shown).toMatch(/Aggiungere prodotti al catalogo · DDT n\. 5205 · Molino Verdi/);
    expect(shown).toMatch(/Prodotti nuovi \(1\), fornitore Molino Verdi:\n1\. CANNELLA IN POLVERE \[CAN7\] → «Cannella in polvere» in kg/);
    expect(shown).toMatch(/Già a catalogo \(1\): non cambiano\./);
    expect(shown).toMatch(/Nessun carico a magazzino, nessun ricevimento\./);
    expect(titles(summary)).toContain('Aggiungi prodotti');
    const done = await a.chat.tap(verbId(summary, 'confirm'));
    expect(body(done)).toMatch(/catalogo aggiornato\.\nProdotti creati \(1\): Cannella in polvere \(kg\)\./);
    expect(body(done)).toMatch(/Nessun carico a magazzino, nessun ricevimento\./);
    expect((await productsOf(a)).length).toBe(had.products + 1);
    expect(await allReceipts(a)).toBe(had.receipts);
    expect(await movements(a)).toBe(had.moved);
    expect(await stockNamed(a, 'Cannella in polvere')).toBeNull();
    expect((await product(a, 'Cannella in polvere'))).toMatchObject({ sku: 'CAN7', supplier_id: a.suppliers.molino });
  });

  it('fornitore non in anagrafica: non lo creo dalla chat, tengo il documento e dico il passaggio', async () => {
    const suppliers = await count(a, 'suppliers');
    const asked = await photoAndOpen(a.chat, note('5206', ['X1 | NOCI SGUSCIATE | 1 | KG | 1,0'], { supplier: 'FRUTTA SECCA SINTETICA S.P.A.' }), ARRIVED);
    expect(body(asked)).toMatch(/Pratica aperta: DDT 5206 del 28\/11\/2026 · 1 riga\./);
    expect(body(asked)).toMatch(/non è tra i tuoi fornitori/);
    expect(body(asked)).toMatch(/Da questa chat non creo fornitori\. La pratica resta aperta/);
    expect(hasConfirm(asked)).toBe(false);
    expect(await count(a, 'suppliers')).toBe(suppliers);
    // Il fornitore esiste già con un altro nome: basta dirlo, il lavoro riprende da dov'era.
    const summary = await settle(a, await a.chat.say('Rossi Angelo'));
    expect(body(summary)).toMatch(/Registra carico · DDT 5206 · Rossi Angelo/);
    expect(body(summary)).toMatch(/r\.1 nuovo «Noci sgusciate» · 1 kg/);
    await a.chat.tap(verbId(summary, 'cancel'));
    expect(await count(a, 'suppliers')).toBe(suppliers);
  });
});

describe('unità incompatibili e confezioni senza conversione nota (6)', () => {
  let b: World;
  beforeAll(async () => { b = await createWorld('rcv6'); });

  it('stesso nome ma un\'altra unità: si chiede; nessuna conversione inventata; la confezione resta aperta; la quantità detta sblocca la riga', async () => {
    const rows = ['LAT1 | LATTE INTERO | 12 | KG | 12,0', 'BUR1 | BURRO | 5 | KG | 5,0', 'PAN6 | PANNA FRESCA BRICK | 1 | CT | 1,0'];
    const asked = await photoAndOpen(b.chat, note('5301', rows, { supplier: 'BIANCHI LATTICINI S.R.L.' }), ARRIVED);
    // Un nome identico non basta: l'unità non si converte, e lo si dice.
    expect(body(asked)).toMatch(/• r\.1 Latte intero → «Latte intero» \(l: sul DDT in kg, nessuna conversione nota\)/);
    expect(titles(asked)).toEqual(['Sì, sono quelli', 'Prodotti nuovi', 'Riga per riga']);
    const unitAsked = await settle(b, await b.chat.tap(titleId(asked, 'Sì, sono quelli')));
    expect(body(unitAsked)).toMatch(/r\.3 Panna fresca brick: sul DDT 1 CT/);
    const summary = await settle(b, await b.chat.tap(titleId(unitAsked, 'Lascia aperta')));
    const shown = body(summary);
    expect(shown).toMatch(/Pronte da caricare \(1\):\n• r\.2 Burro · 5 kg/);
    expect(shown).toMatch(/Restano aperte, non le carico \(2\):/);
    expect(shown).toMatch(/• r\.1 Latte intero — il DDT è in kg, l'ingrediente in l: nessuna conversione nota/);
    expect(shown).toMatch(/• r\.3 [^\n]*Panna fresca brick — Lasciata aperta: confezione da convertire/);
    expect(shown).not.toMatch(/12 l\b/);

    // Chi ha la merce davanti dice quanto è arrivato nell'unità di magazzino: resta una quantità DETTA.
    const fixed = await b.chat.say('riga 1: 12 l');
    expect(body(fixed)).toMatch(/• r\.1 Latte intero · 12 l/);
    expect(body(fixed)).toMatch(/Restano aperte, non le carico \(1\):/);
    const done = await b.chat.tap(verbId(fixed, 'confirm'));
    expect(body(done)).toMatch(/merce registrata a magazzino/);
    expect(body(done)).not.toMatch(/Pratica chiusa/);
    expect(await stockOf(b, b.ingredients.latte)).toBe(22);
    expect(await stockOf(b, b.ingredients.burro)).toBe(17);
    const [receipt] = await receiptsOf(b, '5301');
    expect(receipt.status).toBe('partial');
    const lines = await linesOf(b, receipt.id);
    expect(lineOf(lines, 'LATTE INTERO')).toMatchObject({ qty_posted: 12, unit: 'l', qty_documented: 12, received_basis: 'stated' });
    expect((lineOf(lines, 'LATTE INTERO').document_unit ?? '').toLowerCase()).toBe('kg');
    expect(lineOf(lines, 'PANNA FRESCA BRICK')).toMatchObject({ product_id: null, qty_posted: 0, qty_documented: 1, document_unit: 'CT' });
    // Nessun prodotto inventato per la confezione senza conversione.
    expect((await productsOf(b)).some((p) => /panna/i.test(p.name))).toBe(false);
  });
});

describe('ricevimento completo, parziale, residuo; correzioni dal sito (7, 8, 11)', () => {
  let c: World;
  beforeAll(async () => { c = await createWorld('rcv7'); });

  it('«dello zucchero ne sono arrivati 8 kg»: parziale; poi la frase senza foto propone SOLO il residuo', async () => {
    const summary = await photoAndOpen(c.chat, note('5401', ['ZUC1 | ZUCCHERO | 1 | KG | 10,0', 'FAR1 | FARINA 00 | 2 | KG | 20,0']), ARRIVED);
    expect(body(summary)).toMatch(/Pronte da caricare \(2\):\n• r\.1 Zucchero · 10 kg\n• r\.2 Farina 00 · 20 kg/);
    expect(body(summary)).toMatch(/La pratica si chiude\./);
    const fixed = await c.chat.say('dello zucchero ne sono arrivati 8 kg');
    expect(body(fixed)).toMatch(/• r\.1 Zucchero · 8 kg — arrivati 8 kg su 10 kg del DDT/);
    expect(body(fixed)).toMatch(/La pratica resta aperta per ciò che manca\./);
    await c.chat.tap(verbId(fixed, 'confirm'));
    expect(await stockOf(c, c.ingredients.zucchero)).toBe(28);
    expect(await stockOf(c, c.ingredients.farina)).toBe(70);
    const [receipt] = await receiptsOf(c, '5401');
    expect(receipt.status).toBe('partial');
    expect(lineOf(await linesOf(c, receipt.id), 'ZUCCHERO')).toMatchObject({ qty_expected: 10, qty_documented: 10, qty_posted: 8, received_basis: 'stated', open_reason: 'arrivati 8 kg su 10 kg del DDT' });

    // Il resto arriva dopo: non serve la foto, e non si ripropone l'intero carico.
    const calls = c.chat.mimoCalls;
    const moved = await movements(c);
    const asked = await c.chat.say('è arrivato tutto come da DDT');
    expect(c.chat.mimoCalls).toBe(calls);
    // Solo il residuo, come domanda: la farina (già caricata) non si ripropone.
    expect(body(asked)).toMatch(/r\.1 Zucchero: sul DDT 10 kg, arrivati finora 8 kg\. È arrivato il resto \(2 kg\)\?/);
    expect(body(asked)).not.toMatch(/Farina 00 · 20 kg/);
    const rest = await settle(c, await c.chat.tap(titleId(asked, 'Sì, 2 kg')));
    expect(body(rest)).toMatch(/Pronte da caricare \(1\):\n• r\.1 Zucchero · 2 kg/);
    expect(body(rest)).toMatch(/La pratica si chiude\./);
    expect(await movements(c)).toBe(moved);
    await c.chat.tap(verbId(rest, 'confirm'));
    expect(await movements(c)).toBe(moved + 1);
    expect(await stockOf(c, c.ingredients.zucchero)).toBe(30);
    expect(await stockOf(c, c.ingredients.farina)).toBe(70);
    const after = await receiptsOf(c, '5401');
    expect(after).toHaveLength(1);
    expect(after[0].status).toBe('completed');
  });

  it('una correzione dal sito invalida il riepilogo aperto in chat: il residuo completato dal sito non si carica due volte', async () => {
    const first = await photoAndOpen(c.chat, note('5402', ['ZUC1 | ZUCCHERO | 1 | KG | 6,0', 'FAR1 | FARINA 00 | 1 | KG | 10,0']), ARRIVED);
    const partial = await c.chat.say('riga 1: 4 kg');
    await c.chat.tap(verbId(partial, 'confirm'));
    expect(first.length).toBeGreaterThan(0);
    const [receipt] = await receiptsOf(c, '5402');
    expect(receipt.status).toBe('partial');
    const sugar = await stockOf(c, c.ingredients.zucchero);
    // Riepilogo del residuo aperto in chat…
    const rest = await openPractice(c.chat, await c.chat.say(ARRIVED));
    expect(body(rest)).toMatch(/r\.1 Zucchero: sul DDT 6 kg, arrivati finora 4 kg\. È arrivato il resto \(2 kg\)\?/);
    // …ma intanto il sito completa lo stesso ricevimento (stessi servizi, stesso carico canonico).
    expect(await c.site(() => goodsReceipts.receiveAllAndComplete(receipt.id))).toBe('completed');
    expect(await stockOf(c, c.ingredients.zucchero)).toBe((sugar ?? 0) + 2);
    const moved = await movements(c);
    const tapped = await settle(c, await c.chat.tap(titleId(rest, 'Sì, 2 kg')));
    expect(body(tapped)).toMatch(/è chiusa: merce già registrata, non carico nulla una seconda volta\./);
    expect(await movements(c)).toBe(moved);
    expect(await stockOf(c, c.ingredients.zucchero)).toBe((sugar ?? 0) + 2);
  });

  it('una conferma in chat aggiorna il sito: il sito corregge il collegamento di una riga rimasta aperta, senza un altro percorso contabile', async () => {
    const asked = await photoAndOpen(c.chat, note('5403', ['MIE1 | MIELE MILLEFIORI SECCHIO | 1 | KG | 3,0', 'FAR1 | FARINA 00 | 1 | KG | 5,0']), ARRIVED);
    const summary = hasConfirm(asked) ? asked : await c.chat.tap(titleId(asked, 'Prodotto nuovo'));
    const noHoney = await c.chat.say('riga 1: non è arrivata');
    expect(body(noHoney)).toMatch(/• r\.1 Miele millefiori secchio — dichiarata non arrivata/);
    expect(summary.length).toBeGreaterThan(0);
    await c.chat.tap(verbId(noHoney, 'confirm'));
    const [receipt] = await receiptsOf(c, '5403');
    expect(receipt.status).toBe('partial');
    // Il sito vede la stessa riga, aperta con il motivo, e la porta avanti con i servizi del ricevimento.
    const seen = await c.site(() => goodsReceipts.getReceipt(receipt.id));
    const open = seen.lines.find((l) => l.rawProductName === 'MIELE MILLEFIORI SECCHIO')!;
    expect(open).toMatchObject({ productId: null, qtyPosted: 0, openReason: 'dichiarata non arrivata', qtyDocumented: 3 });
    await c.site(() => goodsReceipts.resolveLineProduct({ lineId: open.id, productId: c.ingredients.mandorle }));
    await c.site(() => goodsReceipts.updateLine({ lineId: open.id, qtyReceived: '3' }));
    expect(await c.site(() => goodsReceipts.completeReceipt(receipt.id))).toBe('completed');
    expect(await stockOf(c, c.ingredients.mandorle)).toBe(8);
    // In chat lo stesso DDT ora riporta l'esito del sito: nessun carico riproposto.
    const again = await openPractice(c.chat, await c.chat.say(ARRIVED));
    expect(body(again)).toMatch(/è già stato ricevuto[^\n]*: non carico nulla una seconda volta\./);
    expect(body(again)).toMatch(/• Mandorle: 3 kg/);
    expect(hasConfirm(again)).toBe(false);
    // Il collegamento scelto SUL SITO vale anche in chat: al DDT successivo lo stesso articolo non si chiede più.
    const next = await photoAndOpen(c.chat, note('5404', ['MIE1 | MIELE MILLEFIORI SECCHIO | 1 | KG | 1,0']), ARRIVED);
    expect(body(next)).toMatch(/• r\.1 Mandorle · 1 kg/);
    await c.chat.tap(verbId(next, 'cancel'));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('una conferma, un effetto: doppio tap, risposta persa, riavvio, chat e sito insieme (9, 12)', () => {
  let d: World;
  beforeAll(async () => { d = await createWorld('rcv9'); });
  const one = (number: string, kg: string) => note(number, [`MAN1 | MANDORLE | 1 | KG | ${kg}`]);

  it('doppio tap nello stesso istante: un ricevimento, un movimento', async () => {
    const summary = await photoAndOpen(d.chat, one('5501', '3,0'), ARRIVED);
    const id = verbId(summary, 'confirm');
    const moved = await movements(d);
    const [x, y] = await Promise.all([d.chat.tap(id), d.chat.tap(id)]);
    expect([x, y].filter((r) => /merce registrata a magazzino/.test(body(r)) && !/Già fatto/.test(body(r)))).toHaveLength(1);
    expect(await receiptsOf(d, '5501')).toHaveLength(1);
    expect(await movements(d)).toBe(moved + 1);
    expect(await stockOf(d, d.ingredients.mandorle)).toBe(8);
  });

  it('tap in chat e conferma dal sito insieme: un solo carico; il sito vede la stessa proposta', async () => {
    const summary = await photoAndOpen(d.chat, one('5502', '1,0'), ARRIVED);
    const listed = await d.site(() => listMyProposals());
    expect(listed[0]).toMatchObject({ actionId: 'receipts.practice', status: 'open', confirmLabel: 'Registra carico' });
    expect(listed[0].title).toMatch(/Registra carico · DDT 5502 · Molino Verdi/);
    expect(listed[0].lines.join('\n')).toMatch(/• r\.1 Mandorle · 1 kg/);
    const moved = await movements(d);
    const id = verbId(summary, 'confirm');
    const [x, y, z] = await Promise.all([d.chat.tap(id), d.site(() => confirmFromSite(listed[0].id, listed[0].revision)), d.chat.tap(id)]);
    const applied = [/merce registrata/.test(body(x)) && !/Già fatto/.test(body(x)), y.outcome === 'applied', /merce registrata/.test(body(z)) && !/Già fatto/.test(body(z))];
    expect(applied.filter(Boolean)).toHaveLength(1);
    expect(await receiptsOf(d, '5502')).toHaveLength(1);
    expect(await movements(d)).toBe(moved + 1);
    expect(await stockOf(d, d.ingredients.mandorle)).toBe(9);
    expect((await lastProposal(d, d.ownerId)).status).toBe('applied');
  });

  it('confermata dal sito: il carico è registrato e la foto, archiviata all\'apertura della pratica, resta collegata', async () => {
    await photoAndOpen(d.chat, one('5503', '1,0'), ARRIVED);
    const [listed] = await d.site(() => listMyProposals());
    const done = await d.site(() => confirmFromSite(listed.id, listed.revision));
    expect(done.outcome).toBe('applied');
    const lines = done.outcome === 'applied' ? done.lines.join('\n') : '';
    expect(lines).toMatch(/merce registrata a magazzino/);
    const [receipt] = await receiptsOf(d, '5503');
    expect(receipt.status).toBe('completed');
    const [doc] = await docsOf(d, '5503');
    expect(receipt.source_document_id).toBe(doc.id);
    expect(doc.storage_path).not.toBeNull();
    expect(await stockOf(d, d.ingredients.mandorle)).toBe(10);
  });

  it('risposta persa: la ricevuta non arriva, il secondo tap trova l\'esito e non ripete', async () => {
    const summary = await photoAndOpen(d.chat, one('5504', '1,0'), ARRIVED);
    const moved = await movements(d);
    d.chat.dropReplies = true;
    await d.chat.tap(verbId(summary, 'confirm'));
    d.chat.dropReplies = false;
    expect(await movements(d)).toBe(moved + 1);
    const again = await d.chat.tap(verbId(summary, 'confirm'));
    expect(body(again)).toMatch(/Già fatto, non lo ripeto/);
    expect(body(again)).toMatch(/merce registrata a magazzino/);
    expect(await movements(d)).toBe(moved + 1);
    expect(await receiptsOf(d, '5504')).toHaveLength(1);
  });

  it('riavvio fra scrittura e ricevuta: nessun «fatto» non verificato; il recupero ripete con la stessa chiave, un solo effetto', async () => {
    const summary = await photoAndOpen(d.chat, one('5505', '2,0'), ARRIVED);
    const moved = await movements(d);
    const stock = await stockOf(d, d.ingredients.mandorle);
    const real = receiving.receiveDeliveryNote;
    const spy = vi.spyOn(receiving, 'receiveDeliveryNote').mockImplementationOnce(async (raw, key) => {
      await real(raw, key);
      throw new Error('connessione chiusa prima della risposta');
    });
    const tapped = await d.chat.tap(verbId(summary, 'confirm'));
    expect(body(tapped)).toMatch(/Non ho ancora la conferma dell'esito/);
    expect(body(tapped)).not.toMatch(/merce registrata|connessione chiusa/);
    expect((await lastProposal(d, d.ownerId)).status).toBe('applying');
    expect(await movements(d)).toBe(moved + 1);
    const next = await d.chat.say('quanto latte abbiamo?');
    expect(body(next)).toMatch(/è registrata, una volta sola/);
    expect(body(next)).toMatch(/DDT 5505 di Molino Verdi: merce registrata a magazzino/);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(await movements(d)).toBe(moved + 1);
    expect(await stockOf(d, d.ingredients.mandorle)).toBe((stock ?? 0) + 2);
    expect(await receiptsOf(d, '5505')).toHaveLength(1);
    expect((await lastProposal(d, d.ownerId)).status).toBe('applied');
  });

  it('interruzione PRIMA della scrittura: nessun effetto parziale; il recupero la esegue una volta', async () => {
    const summary = await photoAndOpen(d.chat, note('5506', ['ANI1 | ANICE STELLATO | 1 | KG | 1,0', 'MAN1 | MANDORLE | 1 | KG | 1,0']), ARRIVED);
    const before = { moved: await movements(d), products: (await productsOf(d)).length };
    vi.spyOn(receiving, 'receiveDeliveryNote').mockImplementationOnce(async () => { throw new Error('socket hang up'); });
    expect(body(await d.chat.tap(verbId(summary, 'confirm')))).toMatch(/Non ho ancora la conferma dell'esito/);
    expect(await movements(d)).toBe(before.moved);
    expect((await productsOf(d)).length).toBe(before.products);
    // La pratica c'è (aperta dalla foto), ma nulla è caricato.
    expect((await receiptsOf(d, '5506'))[0].status).toBe('draft');
    const again = await d.chat.tap(verbId(summary, 'confirm'));
    expect(body(again)).toMatch(/è registrata, una volta sola/);
    expect(await movements(d)).toBe(before.moved + 2);
    expect((await productsOf(d)).length).toBe(before.products + 1);
    expect(await receiptsOf(d, '5506')).toHaveLength(1);
  });

  it('l\'allegato non dipende dal carico: la foto è archiviata all\'apertura, prima di «Registra carico»', async () => {
    const summary = await photoAndOpen(d.chat, one('5507', '1,0'), ARRIVED);
    // Prima del carico: documento in archivio con il file, collegato alla pratica; nessun movimento.
    const [doc] = await docsOf(d, '5507');
    expect(doc.storage_path).not.toBeNull();
    expect((await receiptsOf(d, '5507'))[0]).toMatchObject({ status: 'draft', source_document_id: doc.id });
    const moved = await movements(d);
    const attach = vi.spyOn(receiving, 'attachDocumentToReceipt');
    const done = await d.chat.tap(verbId(summary, 'confirm'));
    expect(body(done)).toMatch(/merce registrata a magazzino/);
    expect(attach).not.toHaveBeenCalled();
    expect(await movements(d)).toBe(moved + 1);
    expect((await receiptsOf(d, '5507'))[0]).toMatchObject({ status: 'completed', source_document_id: doc.id });
    expect(await docsOf(d, '5507')).toHaveLength(1);
  });
});

describe('garanzie nel backend, anche aggirando la chat (10, 12, 13)', () => {
  let g: World;
  let other: World;
  let baker: Member;
  let viewer: Member;
  beforeAll(async () => {
    g = await createWorld('rcv10');
    other = await createWorld('rcv10x');
    baker = await addMember(g, 'baker');
    viewer = await addMember(g, 'viewer');
  });

  type Command = receiving.DeliveryNoteCommand;
  const lineFor = (item: { code: string; description: string; quantity: number; link?: 'new' | 'existing'; productId?: string; newName?: string }, key: string): Command['lines'][number] => ({
    key, description: item.description, code: item.code, link: item.link ?? 'new', productId: item.productId ?? null,
    newName: item.link === 'existing' ? null : item.newName ?? item.description, newUnit: item.link === 'existing' ? null : 'kg',
    linkKey: itemKey({ code: item.code, description: item.description }), lineId: null, orderLineId: null, seenPosted: 0,
    quantity: item.quantity, unit: 'kg', expected: item.quantity, docQuantity: item.quantity, docUnit: 'KG', basis: 'as_document', openReason: null,
  });
  const command = (world: World, number: string, items: Parameters<typeof lineFor>[0][]): Command => {
    const keys = documentKeys(items);
    return { mode: 'receive', supplierId: world.suppliers.molino, number, date: '2026-11-28', orderId: null, receiptId: null, incomplete: false, lines: items.map((item, i) => lineFor(item, `${number}·${keys[i]}`)) };
  };

  it('due operatori propongono insieme lo stesso prodotto nuovo: un solo prodotto, due carichi', async () => {
    const row = ['NOC9 | GRANELLA DI NOCCIOLE | 1 | KG | 2,0'];
    const mine = await photoAndOpen(g.chat, note('5601', row), ARRIVED);
    const theirs = await photoAndOpen(baker.chat, note('5602', row), ARRIVED);
    expect(body(mine)).toMatch(/• r\.1 nuovo «Granella di nocciole» · 2 kg/);
    expect(body(theirs)).toMatch(/• r\.1 nuovo «Granella di nocciole» · 2 kg/);
    const [x, y] = await Promise.all([g.chat.tap(verbId(mine, 'confirm')), baker.chat.tap(verbId(theirs, 'confirm'))]);
    // Chi arriva secondo: o il database riusa il prodotto appena nato, o il riepilogo torna aggiornato da riconfermare.
    for (const [chat, reply] of [[g.chat, x], [baker.chat, y]] as const) {
      if (hasConfirm(reply)) {
        expect(body(reply)).toMatch(/Dopo il mio riepilogo qualcosa è cambiato/);
        expect(body(reply)).toMatch(/• r\.1 Granella di nocciole · 2 kg/);
        await chat.tap(verbId(reply, 'confirm'));
      }
    }
    expect((await productsOf(g)).filter((p) => /granella di nocciole/i.test(p.name))).toHaveLength(1);
    expect(await stockNamed(g, 'Granella di nocciole')).toBe(4);
    expect((await receiptsOf(g, '5601'))[0].status).toBe('completed');
    expect((await receiptsOf(g, '5602'))[0].status).toBe('completed');
  });

  it('stessa creazione concorrente chiamando direttamente il servizio (senza riepilogo): una creata, una riusata', async () => {
    const item = { code: 'PIS7', description: 'PASTA DI PISTACCHIO', quantity: 1, newName: 'Pasta di pistacchio' };
    const [x, y] = await Promise.all([
      g.site(() => receiving.receiveDeliveryNote(command(g, '5611', [item]), randomUUID())),
      baker.site(() => receiving.receiveDeliveryNote(command(g, '5612', [item]), randomUUID())),
    ]);
    expect(x.outcome.created.length + y.outcome.created.length).toBe(1);
    expect(x.outcome.reused.length + y.outcome.reused.length).toBe(1);
    expect((await productsOf(g)).filter((p) => p.name === 'Pasta di pistacchio')).toHaveLength(1);
    expect(await stockNamed(g, 'Pasta di pistacchio')).toBe(2);
  });

  it('nessuna fusione per solo nome: stesso nome con un altro codice articolo viene rifiutato, non unito', async () => {
    const products = (await productsOf(g)).length;
    const item = { code: 'ALTRO-CODICE', description: 'PASTA DI PISTACCHIO', quantity: 1, newName: 'Pasta di pistacchio' };
    await expect(g.site(() => receiving.receiveDeliveryNote(command(g, '5613', [item]), randomUUID()))).rejects.toThrow(/esiste già|nome/i);
    expect((await productsOf(g)).length).toBe(products);
    expect(await receiptsOf(g, '5613')).toHaveLength(0);
    expect(await stockNamed(g, 'Pasta di pistacchio')).toBe(2);
  });

  it('errore a metà del comando: nessun effetto parziale (né prodotti, né collegamenti, né ricevimento, né movimenti)', async () => {
    const before = { products: (await productsOf(g)).length, links: await links(g), receipts: await allReceipts(g), moved: await movements(g) };
    const bad = command(g, '5620', [
      { code: 'OK1', description: 'ZENZERO CANDITO', quantity: 2, newName: 'Zenzero candito' },
      // Seconda riga: collegata a un ingrediente di un'ALTRA organizzazione.
      { code: 'KO2', description: 'RIGA NON VALIDA', quantity: 1, link: 'existing', productId: other.ingredients.burro },
    ]);
    await expect(g.site(() => receiving.receiveDeliveryNote(bad, randomUUID()))).rejects.toThrow();
    expect({ products: (await productsOf(g)).length, links: await links(g), receipts: await allReceipts(g), moved: await movements(g) }).toEqual(before);
  });

  it('chiave di comando: stessi dati → stesso esito, nessun secondo effetto; dati diversi → rifiuto esplicito', async () => {
    const key = randomUUID();
    const item = { code: 'VAN1', description: 'VANILLINA', quantity: 1, newName: 'Vanillina' };
    const first = await g.site(() => receiving.receiveDeliveryNote(command(g, '5630', [item]), key));
    const moved = await movements(g);
    const replay = await g.site(() => receiving.receiveDeliveryNote(command(g, '5630', [item]), key));
    expect(first.outcome.replayed).toBe(false);
    expect(replay.outcome).toMatchObject({ replayed: true, receiptId: first.outcome.receiptId, status: 'completed' });
    expect(replay.outcome.created).toEqual(first.outcome.created);
    expect(await movements(g)).toBe(moved);
    await expect(g.site(() => receiving.receiveDeliveryNote(command(g, '5630', [{ ...item, quantity: 5 }]), key))).rejects.toThrow(/già stata registrata con dati diversi/);
    expect(await movements(g)).toBe(moved);
    expect(await stockNamed(g, 'Vanillina')).toBe(1);
  });

  it('revisione della proposta: uno stato visto che non è più quello corrente viene rifiutato, non sovrascritto', async () => {
    const item = { code: 'COC1', description: 'COCCO RAPE', quantity: 2, newName: 'Cocco rapè' };
    const first = await g.site(() => receiving.receiveDeliveryNote({ ...command(g, '5640', [{ ...item, quantity: 1 }]), incomplete: true }, randomUUID()));
    expect(first.outcome.status).toBe('partial');
    const moved = await movements(g);
    // Riepilogo vecchio: «non c'era un ricevimento» → il database dice che ora c'è.
    await expect(g.site(() => receiving.receiveDeliveryNote(command(g, '5640', [item]), randomUUID()))).rejects.toThrow();
    // Riepilogo vecchio: «già caricati 0» mentre ne risulta 1.
    const stale = command(g, '5640', [item]);
    const line = first.receipt!.lines[0];
    await expect(g.site(() => receiving.receiveDeliveryNote({ ...stale, receiptId: first.outcome.receiptId, lines: [{ ...stale.lines[0], link: 'existing', productId: line.productId, newName: null, newUnit: null, lineId: line.id, seenPosted: 0 }] }, randomUUID()))).rejects.toThrow();
    expect(await movements(g)).toBe(moved);
    expect(await stockNamed(g, 'Cocco rapè')).toBe(1);
  });

  it('ingresso validato: comando con campi in più o quantità su una riga senza prodotto → rifiutato prima del database', async () => {
    const good = command(g, '5650', [{ code: 'Z1', description: 'ZAFFERANO', quantity: 1 }]);
    await expect(g.site(() => receiving.receiveDeliveryNote({ ...good, table: 'inventory_movements' }, randomUUID()))).rejects.toThrow();
    await expect(g.site(() => receiving.receiveDeliveryNote({ ...good, lines: [{ ...good.lines[0], link: 'open', productId: null, newName: null, newUnit: null }] }, randomUUID()))).rejects.toThrow(/senza prodotto non si carica/);
    expect(await receiptsOf(g, '5650')).toHaveLength(0);
  });

  it('viewer: in chat non apre proposte; chiamando il servizio o la RPC direttamente viene respinto dal database', async () => {
    const before = { products: (await productsOf(g)).length, receipts: await allReceipts(g), moved: await movements(g) };
    const out = await photoAndOpen(viewer.chat, note('5660', ['V1 | VIEWER PROVA | 1 | KG | 1,0']), ARRIVED);
    expect(body(out)).toMatch(/sola lettura/);
    expect(hasConfirm(out)).toBe(false);
    const cmd = command(g, '5661', [{ code: 'V2', description: 'VIEWER DIRETTO', quantity: 1 }]);
    await expect(viewer.site(() => receiving.receiveDeliveryNote(cmd, randomUUID()))).rejects.toThrow();
    await expect(viewer.channel(() => receiving.receiveDeliveryNote(cmd, randomUUID()))).rejects.toThrow();
    expect({ products: (await productsOf(g)).length, receipts: await allReceipts(g), moved: await movements(g) }).toEqual(before);
  });

  it('altra organizzazione: fornitore, ingrediente o ricevimento altrui non si usano; nulla si scrive da nessuna delle due parti', async () => {
    const mine = { products: (await productsOf(g)).length, receipts: await allReceipts(g), moved: await movements(g) };
    const theirs = { products: (await productsOf(other)).length, receipts: await allReceipts(other), moved: await movements(other) };
    // Il fornitore è della pasticceria g: l'altra non può ricevere a suo nome.
    await expect(other.site(() => receiving.receiveDeliveryNote(command(g, '5670', [{ code: 'X1', description: 'ESTRANEO', quantity: 1 }]), randomUUID()))).rejects.toThrow();
    // Un ricevimento di g indicato da un comando dell'altra organizzazione.
    const [known] = await receiptsOf(g, '5630');
    const foreign = command(other, '5630', [{ code: 'VAN1', description: 'VANILLINA', quantity: 3 }]);
    await expect(other.site(() => receiving.receiveDeliveryNote({ ...foreign, receiptId: known.id }, randomUUID()))).rejects.toThrow();
    expect({ products: (await productsOf(g)).length, receipts: await allReceipts(g), moved: await movements(g) }).toEqual(mine);
    expect({ products: (await productsOf(other)).length, receipts: await allReceipts(other), moved: await movements(other) }).toEqual(theirs);
  });

  it('il collaboratore (baker) registra un arrivo ordinario da solo: nessuna seconda approvazione del titolare, movimento a suo nome', async () => {
    const summary = await photoAndOpen(baker.chat, note('5680', ['MAN1 | MANDORLE | 1 | KG | 1,0']), ARRIVED);
    const done = await baker.chat.tap(verbId(summary, 'confirm'));
    expect(body(done)).toMatch(/merce registrata a magazzino/);
    const { data, error } = await g.db.from('inventory_movements').select('performed_by').eq('organization_id', g.orgId).eq('ingredient_product_id', g.ingredients.mandorle).order('created_at', { ascending: false }).limit(1).single();
    if (error) throw new Error(error.message);
    expect((data as { performed_by: string }).performed_by).toBe(baker.userId);
  });

  it('modifica dopo il riepilogo: il prodotto «nuovo» nel frattempo creato dal sito non nasce due volte; torna il riepilogo aggiornato', async () => {
    const summary = await photoAndOpen(g.chat, note('5690', ['SES1 | SESAMO BIANCO | 1 | KG | 3,0']), ARRIVED);
    expect(body(summary)).toMatch(/• r\.1 nuovo «Sesamo bianco» · 3 kg/);
    const siteId = (await g.site(() => catalog.createIngredient({ name: 'Sesamo bianco decorticato', unit: 'kg', supplierId: g.suppliers.molino, sku: 'SES1' }))).id;
    const moved = await movements(g);
    const tapped = await g.chat.tap(verbId(summary, 'confirm'));
    expect(body(tapped)).toMatch(/Dopo il mio riepilogo qualcosa è cambiato/);
    expect(body(tapped)).toMatch(/• r\.1 Sesamo bianco decorticato · 3 kg/);
    expect(await movements(g)).toBe(moved);
    expect((await productsOf(g)).filter((p) => /sesamo/i.test(p.name))).toHaveLength(1);
    await g.chat.tap(verbId(tapped, 'confirm'));
    expect(await stockOf(g, siteId)).toBe(3);
    expect((await productsOf(g)).filter((p) => /sesamo/i.test(p.name))).toHaveLength(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('con un ordine, senza ordine, e la fattura che arriva dopo (14)', () => {
  let o: World;
  beforeAll(async () => { o = await createWorld('rcv14'); });

  it('DDT di un ordine inviato: ordinato, documentato e ricevuto sulla stessa riga; la riga in più entra come non ordinata', async () => {
    const orderId = await o.site(async () => {
      const order = await ordering.createOrder({
        supplierId: o.suppliers.molino, orderDate: today(),
        lineItems: [{ ingredientProductId: o.ingredients.farina, quantity: '40', unitSnapshot: 'kg', unitPriceSnapshot: '0.9' }, { ingredientProductId: o.ingredients.zucchero, quantity: '10', unitSnapshot: 'kg', unitPriceSnapshot: '1.2' }],
      });
      await ordering.changeOrderStatus(order.id, { status: 'sent' });
      return order.id;
    });
    const summary = await photoAndOpen(o.chat, note('5801', ['FAR1 | FARINA 00 | 4 | KG | 40,0', 'ZUC1 | ZUCCHERO | 1 | KG | 8,0', 'SAL1 | SALE FINO SACCHETTO | 1 | KG | 1,0']), ARRIVED);
    const shown = body(summary);
    expect(shown).toMatch(/· ordine del \d{2}\/\d{2}\/\d{4}/);
    expect(shown).toMatch(/Ordinato, documentato e ricevuto restano sulla stessa riga/);
    expect(shown).toMatch(/• r\.1 Farina 00 · 40 kg \(ordinati 40 kg\)/);
    expect(shown).toMatch(/• r\.2 Zucchero · 8 kg \(ordinati 10 kg\)/);
    expect(shown).toMatch(/• r\.3 nuovo «Sale fino sacchetto» · 1 kg \(non nell'ordine\)/);
    const done = await o.chat.tap(verbId(summary, 'confirm'));
    expect(body(done)).toMatch(/merce registrata a magazzino/);
    const [receipt] = await receiptsOf(o, '5801');
    expect(receipt.purchase_order_id).toBe(orderId);
    const lines = await linesOf(o, receipt.id);
    const flour = lines.find((l) => l.product_id === o.ingredients.farina)!;
    const sugar = lines.find((l) => l.product_id === o.ingredients.zucchero)!;
    expect(flour).toMatchObject({ qty_expected: 40, qty_documented: 40, qty_posted: 40 });
    expect(flour.order_line_item_id).not.toBeNull();
    // Ordinati 10, documentati 8, ricevuti 8: i tre numeri restano distinti.
    expect(sugar).toMatchObject({ qty_expected: 10, qty_documented: 8, qty_posted: 8 });
    expect(lineOf(lines, 'SALE FINO SACCHETTO')).toMatchObject({ order_line_item_id: null, qty_posted: 1 });
    const order = await o.site(() => ordering.getOrder(orderId));
    expect(order.lineItems.find((li) => li.ingredientProductId === o.ingredients.farina)!.quantityReceived).toBe(40);
    expect(order.lineItems.find((li) => li.ingredientProductId === o.ingredients.zucchero)!.quantityReceived).toBe(8);
    expect(await stockOf(o, o.ingredients.farina)).toBe(90);
    expect(await stockOf(o, o.ingredients.zucchero)).toBe(28);
    // Il DDT archiviato è collegato all'ordine: il confronto con l'ordine resta possibile.
    expect((await docsOf(o, '5801'))[0]).toMatchObject({ purchase_order_id: orderId });
  });

  it('secondo DDT dello stesso ordine (5801 + 5802): stessa sessione dell\'ordine, residuo chiuso, eccedenza separata, due foto', async () => {
    const [session] = await receiptsOf(o, '5801');
    expect(session.status).toBe('partial'); // zucchero: 10 ordinati, 8 arrivati
    const orderId = session.purchase_order_id!;
    const sugar = (await stockOf(o, o.ingredients.zucchero)) ?? 0;
    const moved = await movements(o);
    const bytes = png(5_802_001);
    const summary = await settle(o, await photoAndOpen(o.chat, note('5802', ['ZUC1 | ZUCCHERO | 1 | KG | 5,0']), ARRIVED, bytes));
    const shown = body(summary);
    expect(shown).toMatch(/questo DDT entra nella stessa sessione dell'ordine, con le sue righe e la sua foto/);
    expect(shown).toMatch(/Registra carico · DDT 5802/);
    expect(shown).toMatch(/· ordine del \d{2}\/\d{2}\/\d{4}/);
    expect(shown).toMatch(/2 kg sull'ordine \+ 3 kg fuori ordine/);
    expect(await movements(o)).toBe(moved);
    const done = await o.chat.tap(verbId(summary, 'confirm'));
    expect(body(done)).toMatch(/DDT 5802 di Molino Verdi: merce registrata a magazzino/);
    // Una sola sessione per l'ordine; residuo chiuso (10 su 10), l'eccedenza separata e caricata come tale.
    const { data: sessions } = await o.db.from('purchase_receipts').select('id').eq('organization_id', o.orgId).eq('purchase_order_id', orderId).neq('status', 'cancelled');
    expect(sessions!.map((r) => r.id)).toEqual([session.id]);
    const order = await o.site(() => ordering.getOrder(orderId));
    expect(order.lineItems.find((li) => li.ingredientProductId === o.ingredients.zucchero)!.quantityReceived).toBe(10);
    expect(await stockOf(o, o.ingredients.zucchero)).toBe(sugar + 5);
    const lines = await linesOf(o, session.id);
    const { data: extra } = await o.db.from('purchase_receipt_lines').select('qty_posted, order_line_item_id').eq('receipt_id', session.id).eq('off_order', true);
    expect(extra!.map((l) => [Number(l.qty_posted), l.order_line_item_id])).toEqual([[3, null]]);
    // Le righe del 5802 sono del 5802: ogni riga del documento punta alla sua riga del ricevimento.
    const [doc1] = await docsOf(o, '5801');
    const [doc2] = await docsOf(o, '5802');
    expect(doc2).toMatchObject({ purchase_order_id: orderId });
    expect(doc1.storage_path).not.toBeNull();
    expect(doc2.storage_path).not.toBeNull();
    const { data: dl } = await o.db.from('document_line_items').select('receipt_line_id').eq('document_id', doc2.id);
    expect(dl!.every((x) => x.receipt_line_id && lines.some((l) => l.id === x.receipt_line_id))).toBe(true);
    // Le due foto si aprono dal ricevimento.
    const others = await o.site(() => otherReceiptDocuments(session.id));
    expect(others).toEqual([{ id: doc2.id, number: '5802', stored: true }]);
    // La foto del 5802 rimandata: esito, nessun secondo carico.
    const moves = await movements(o);
    const reads = o.chat.mimoCalls;
    const again = await photoAndOpen(o.chat, null, ARRIVED, bytes);
    expect(o.chat.mimoCalls).toBe(reads);
    expect(body(again)).toMatch(/DDT 5802 di Molino Verdi è già stato ricevuto \(con questa stessa foto\): non carico nulla una seconda volta\./);
    expect(await movements(o)).toBe(moves);
    expect(await stockOf(o, o.ingredients.zucchero)).toBe(sugar + 5);
    // Lo stesso 5802 fotografato di nuovo (un altro file): si riconosce dal documento, non dal numero del ricevimento.
    const docs = await docsOf(o, '5802');
    const other = await photoAndOpen(o.chat, note('5802', ['ZUC1 | ZUCCHERO | 1 | KG | 5,0']), ARRIVED, png(5_802_002));
    console.info(`\n── 5802 altra foto ──\n${body(other)}\n── fine ──`);
    expect(body(other)).toMatch(/DDT 5802 di Molino Verdi è già stato ricevuto[^\n]*: non carico nulla una seconda volta\./);
    expect(await movements(o)).toBe(moves);
    expect(await stockOf(o, o.ingredients.zucchero)).toBe(sugar + 5);
    expect((await docsOf(o, '5802')).length).toBe(docs.length);
    const { data: after } = await o.db.from('purchase_receipts').select('id').eq('organization_id', o.orgId).eq('purchase_order_id', orderId).neq('status', 'cancelled');
    expect(after!.length).toBe(1);
  });

  it('secondo DDT rifotografato PRIMA del carico, a sessione dell\'ordine aperta: si riprende, nessun secondo documento', async () => {
    const orderId = await o.site(async () => {
      const order = await ordering.createOrder({ supplierId: o.suppliers.molino, orderDate: today(), lineItems: [{ ingredientProductId: o.ingredients.farina, quantity: '10', unitSnapshot: 'kg', unitPriceSnapshot: '0.9' }] });
      await ordering.changeOrderStatus(order.id, { status: 'sent' });
      return order.id;
    });
    const flour = (await stockOf(o, o.ingredients.farina)) ?? 0;
    const first = await settle(o, await photoAndOpen(o.chat, note('5805', ['FAR1 | FARINA 00 | 1 | KG | 4,0']), ARRIVED));
    await o.chat.tap(verbId(first, 'confirm'));
    const second = await settle(o, await photoAndOpen(o.chat, note('5806', ['FAR1 | FARINA 00 | 1 | KG | 6,0']), ARRIVED, png(5_806_001)));
    expect(body(second)).toMatch(/questo DDT entra nella stessa sessione dell'ordine/);
    const moves = await movements(o);
    const again = await settle(o, await photoAndOpen(o.chat, note('5806', ['FAR1 | FARINA 00 | 1 | KG | 6,0']), ARRIVED, png(5_806_002)));
    expect(body(again)).toMatch(/Il DDT 5806 di Molino Verdi del \d{2}\/\d{2}\/\d{4} ha già una pratica[^\n]*: la riprendo, non ne apro una seconda\./);
    expect(await docsOf(o, '5806')).toHaveLength(1);
    expect(await movements(o)).toBe(moves);
    await o.chat.tap(verbId(again, 'confirm'));
    const { data: sessions } = await o.db.from('purchase_receipts').select('id').eq('organization_id', o.orgId).eq('purchase_order_id', orderId).neq('status', 'cancelled');
    expect(sessions).toHaveLength(1);
    const order = await o.site(() => ordering.getOrder(orderId));
    expect(order.lineItems[0].quantityReceived).toBe(10);
    expect(await stockOf(o, o.ingredients.farina)).toBe(flour + 10);
  });

  it('senza ordine: percorso della merce non ordinata, stesso ricevimento canonico', async () => {
    const summary = await photoAndOpen(o.chat, note('5803', ['MAN1 | MANDORLE | 1 | KG | 2,0']), ARRIVED);
    expect(body(summary)).toMatch(/senza ordine/);
    await o.chat.tap(verbId(summary, 'confirm'));
    const [receipt] = await receiptsOf(o, '5803');
    expect(receipt).toMatchObject({ status: 'completed', purchase_order_id: null });
    expect(await stockOf(o, o.ingredients.mandorle)).toBe(7);
  });

  it('la fattura che segue il DDT non genera un secondo ingresso di merce, nemmeno se la didascalia parla di arrivo', async () => {
    const moved = await movements(o);
    const had = await allReceipts(o);
    const stock = await stockOf(o, o.ingredients.farina);
    const invoice = columnsDeliveredToday({ number: 'FT-5801', rows: ['FAR1 | FARINA 00 | 4 | KG | 40,0', 'ZUC1 | ZUCCHERO | 1 | KG | 8,0'], header: HEAD, total: null }).replace('Documento di Trasporto', 'Fattura\nRif. DDT n. 5801 del 28/11/2026');
    const out = await o.chat.photo({ text: invoice, issues: [] }, 'è arrivata la merce, carica');
    expect(body(out)).toContain('La fattura richiama un DDT');
    expect(body(out)).toContain('evitare un doppio carico');
    expect(titles(out)).not.toContain('Merce arrivata');
    // Archiviata o confrontata che sia, la fattura non muove il magazzino.
    const archive = titles(out).find((t) => /archivia/i.test(t));
    if (archive) {
      const proposal = await o.chat.tap(titleId(out, archive));
      if (hasConfirm(proposal)) {
        const saved = await o.chat.tap(verbId(proposal, 'confirm'));
        expect(body(saved)).toContain('La fattura richiama il DDT 5801');
        expect(saved.flatMap(m => m.type === 'buttons' ? m.buttons.map(b => b.title) : [])).not.toContain('Ricevi merce');
      }
    }
    expect(await movements(o)).toBe(moved);
    expect(await allReceipts(o)).toBe(had);
    expect(await stockOf(o, o.ingredients.farina)).toBe(stock);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('Telegram e WhatsApp simulato, stessi dati ed effetti (16)', () => {
  interface Sent { text: string; buttons: TelegramButton[] }
  const CHAT = 720_000_000 + Math.floor(Math.random() * 70_000_000);
  const sent: Sent[] = [];
  let updateId = Math.floor(Math.random() * 1e9);
  let config: TelegramBenchConfig;
  let server: http.Server;
  let wa: World;
  let twin: World;
  const plain = (html: string) => html.replace(/<\/?[bi]>/gu, '').replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&amp;/gu, '&');
  const client: TelegramClient = {
    send: async (_chat, text) => { sent.push({ text, buttons: [] }); return true; },
    sendHtml: async (_chat, html, rows) => { sent.push({ text: plain(html), buttons: (rows ?? []).flat() }); return true; },
    answer: async () => true,
    download: async (id) => twin.chat.media.get(id)?.bytes ?? null,
  };
  const deliver = async (update: Record<string, unknown>) => {
    const from = sent.length;
    await handleTelegramUpdate(config, telegramUpdateSchema.parse(update), { client, mimo: twin.chat.deps().mimo, ratePerMinute: 100_000 });
    return sent.slice(from);
  };
  const tgPhoto = (script: MimoScript, caption: string | null = null) => {
    const media = twin.chat.photoMessage(script, null, png(Math.floor(Math.random() * 1e6))).media!;
    return deliver({ update_id: ++updateId, message: { chat: { id: CHAT, type: 'private' }, photo: [{ file_id: media.id, width: 720, height: 1280, file_size: 116_000 }], ...(caption ? { caption } : {}) } });
  };
  const tgSay = (text: string) => deliver({ update_id: ++updateId, message: { chat: { id: CHAT, type: 'private' }, text } });
  const tgTap = (messages: Sent[], title: string) => {
    const button = messages.flatMap((m) => m.buttons).find((b) => b.text.toLowerCase().includes(title.toLowerCase()));
    if (!button) throw new Error(`Telegram: nessun pulsante «${title}»`);
    return deliver({ update_id: ++updateId, callback_query: { id: `cb-${updateId}`, message: { chat: { id: CHAT, type: 'private' } }, data: button.callback_data } });
  };
  const unmarked = (t: string) => t.split('\n').map((l) => l.replace(/^\*(.+)\*$/u, '$1').replace(/^_(.+)_$/u, '$1')).join('\n');
  // I link al sito portano l'id del ricevimento, diverso nelle due pasticcerie.
  const neutral = (t: string) => t.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, '<id>');
  // Un riepilogo lungo viene consegnato come testo + «titolo / Confermi?» con i pulsanti (`splitForDelivery`):
  // il banco Telegram lo fa qui, WhatsApp nel trasporto reale (che il collaudo sostituisce). Il contenuto
  // confrontato è lo stesso: si toglie solo quel richiamo.
  // Telegram acquisisce la foto e manda subito il riscontro (ADR 017), che WhatsApp simulato non ha: è il primo
  // messaggio di ogni foto ed è tolto dal confronto, che riguarda la risposta del motore.
  const answer = (out: Sent[]) => (out[0]?.text === acquiredNotice('image') ? out.slice(1) : out);
  const tgTexts = (out: Sent[]) => tgSummary(answer(out)).filter((m, i) => !(i > 0 && m.buttons.length > 0 && /\nConfermi\?$/u.test(m.text))).map((m) => neutral(m.text));
  const same = (tg: Sent[], waOut: OutMessage[]) => expect(tgTexts(tg)).toEqual(waOut.map((m) => neutral(unmarked(m.body))));
  const tgTitles = (messages: Sent[]) => messages.flatMap((m) => m.buttons.map((b) => b.text));

  beforeAll(async () => {
    server = http.createServer((_req, res) => { res.setHeader('content-type', 'application/json'); res.end('{"ok":true,"result":{}}'); });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    wa = await createWorld('rcv16', { emptyCatalog: true });
    twin = await createWorld('rcv16tg', { link: false, emptyCatalog: true });
    config = { token: '720000001:sintetico-collaudo', apiUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
    await linkTelegramChat(twin, CHAT);
  });
  afterAll(async () => { await new Promise((resolve) => server.close(resolve)); });

  it('catalogo vuoto e 15 righe, su Telegram i dettagli si aprono dai pulsanti e le giacenze coincidono', async () => {
    const script = (): MimoScript => ({ text: columnsDeliveredToday({ number: '5901' }), issues: COLUMNS_ISSUES });
    const waMenu = await wa.chat.photo(script());
    const tgMenu = await tgPhoto(script());
    same(tgMenu, waMenu);
    expect(tgTitles(tgMenu)).toEqual(titles(waMenu));
    expect(tgTitles(tgMenu)).toEqual(['Merce arrivata', 'Archivia DDT', 'Confronta ordine']);

    const waAsked = await wa.chat.tap(titleId(waMenu, 'Merce arrivata'));
    const tgAsked = await tgTap(tgMenu, 'Merce arrivata');
    same(tgAsked, waAsked);
    expect(tgTitles(tgAsked)).toEqual(['Lascia aperta']);

    const waSave = await wa.chat.say('0,25 kg');
    const tgSave = await tgSay('0,25 kg');
    same(tgSave, waSave);
    expect(tgTitles(tgSave)).toEqual(titles(waSave));
    // Dopo «Salva» Telegram mostra solo il riepilogo. La scheda nell’app conserva tutte le righe.
    const waSummary = await wa.chat.tap(verbId(waSave, 'confirm'));
    const tgSummary = await tgTap(tgSave, 'Salva');
    const card = tgSummary.filter(m => m.buttons.length);
    expect(card).toHaveLength(1);
    expect(tgTitles(card)).toEqual(WEB_UNDER_TEST ? titles(waSummary) : ['Vedi prodotti', 'Vedi prezzi', ...titles(waSummary)]);
    expect(card[0].text).toContain('DDT 5901 · Molino Verdi');
    expect(card[0].text).toContain('15 righe');
    // La vaniglia è già stata creata quando l’operatore ha indicato 0,25 kg.
    expect(await productsOf(twin)).toHaveLength(1);
    expect(card[0].text).toContain('14 prodotti');
    expect(card[0].text).toContain('La pratica si chiude.');
    expect(card[0].text).not.toMatch(/Farina 00 sacco|sconto|€\/kg/u);
    const [proposal] = await twin.site(() => listMyProposals());
    if (WEB_UNDER_TEST) {
      const [inApp] = await wa.site(() => listMyProposals());
      expect(inApp.lines).toEqual(proposal.lines);
    } else {
      expect(buttonsOf(waSummary).body).toBe(['*' + proposal.title + '*', ...proposal.lines].join('\n'));
    }
    const products = await tgTap(card, 'Vedi prodotti');
    expect(tgTexts(products).join('\n')).toMatch(/Farina 00 sacco 10kg.*40 kg/u);
    const next = await tgTap(products, 'Avanti');
    expect(tgTexts(next).join('\n')).toMatch(/Pasta vaniglia barattolo 250gr.*0,25 kg/u);
    const back = await tgTap(next, 'Torna al riepilogo');
    expect(back).toEqual(card);
    expect(await movements(twin)).toBe(0);

    const waDone = await wa.chat.tap(verbId(waSummary, 'confirm'));
    const tgDone = await tgTap(back, 'Registra carico');
    expect(tgDone).toHaveLength(1);
    expect(tgTitles(tgDone)).toEqual(['Vedi prodotti', 'Vedi prezzi']);
    expect(tgDone[0].text).toContain('Carico registrato · DDT 5901');
    expect(tgDone[0].text).toContain('15 righe caricate');
    expect(tgDone[0].text).toContain('Pratica chiusa.');
    if (WEB_UNDER_TEST) {
      expect(tgTitles(tgDone)).toEqual(titles(waDone));
      expect(body(waDone)).toContain('15 righe caricate');
    } else {
      const { data: saved } = await twin.db.from('whatsapp_proposals').select('receipt').eq('id', proposal.id).single();
      expect(neutral(saved!.receipt.lines.join('\n'))).toEqual(neutral(body(waDone)));
    }

    const names = (list: Product[]) => list.map((p) => `${p.name}|${p.sku}|${p.unit}`).sort();
    expect(names(await productsOf(twin))).toEqual(names(await productsOf(wa)));
    expect(await movements(twin)).toBe(15);
    expect(await movements(wa)).toBe(15);
    expect((await receiptsOf(twin, '5901'))[0].status).toBe('completed');
    expect(await stockNamed(twin, 'Farina 00 sacco 10kg')).toBe(40);
  });

  it('frase scritta e rettifica: «è arrivato tutto come da DDT» e «riga 1: 3 kg» danno lo stesso esito sui due canali', async () => {
    const script = (): MimoScript => note('5902', ['ABC123 | FARINA 00 SACCO 10KG | 1 | KG | 10,0']);
    const waMenu = await wa.chat.photo(script());
    const tgMenu = await tgPhoto(script());
    same(tgMenu, waMenu);
    const waSummary = await wa.chat.say('è arrivato tutto come da DDT');
    const tgSummary = await tgSay('è arrivato tutto come da DDT');
    same(tgSummary, waSummary);
    expect(titles(waSummary)).toContain('Apri pratica');
    const waOpened = await openPractice(wa.chat, waSummary);
    const tgOpened = await tgTap(tgSummary, 'Apri pratica');
    same(tgOpened, waOpened);
    const waFixed = await wa.chat.say('riga 1: 3 kg');
    const tgFixed = await tgSay('riga 1: 3 kg');
    same(tgFixed, waFixed);
    expect(body(waFixed)).toMatch(/Corretto: riga 1\. Il resto è com'era\./);
    await wa.chat.tap(verbId(waFixed, 'confirm'));
    await tgTap(tgFixed, 'Registra carico');
    expect(await stockNamed(twin, 'Farina 00 sacco 10kg')).toBe(43);
    expect(await stockNamed(wa, 'Farina 00 sacco 10kg')).toBe(43);
    expect((await receiptsOf(twin, '5902'))[0].status).toBe('partial');
  });
});
