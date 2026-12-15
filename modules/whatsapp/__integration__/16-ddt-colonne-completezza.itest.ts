// DDT reale a colonne, completezza della fonte e riepilogo (caso del 3 dicembre 2026).
// Motore, registro, servizi e database veri; trascrittore finto; documento SINTETICO con la
// stessa struttura di quello segnalato (vedi __tests__/ddt-columns.fixture.ts).
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { telegramUpdateSchema, type TelegramButton, type TelegramClient } from '@/modules/agent-capture/telegram';
import { setItemLink } from '@/modules/goods-receipts/document-receiving';
import * as goodsReceipts from '@/modules/goods-receipts/service';
import * as ordering from '@/modules/ordering/service';
import { COLUMNS_ISSUES, COLUMNS_ROWS, COLUMNS_ROWS_EXPLICIT, PROVIDER_ISSUES, ddtColumns, misread, type FixtureIssue } from '../__tests__/ddt-columns.fixture';
import { acquiredNotice } from '../render';
import type { TelegramBenchConfig } from '../telegram';
import { handleTelegramUpdate } from '../telegram-updates';
import { body, buttonsOf, count, createWorld, linkTelegramChat, png, titleId, verbId, WEB_UNDER_TEST, type MimoScript, type World } from './world';

let w: World;
beforeAll(async () => { w = await createWorld('ddtcol'); });

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
const docsOf = async (number: string | null) => {
  let q = w.db.from('commercial_documents').select('id, document_status, document_number, document_date, reading_coverage, storage_path, comparison').eq('organization_id', w.orgId);
  q = number === null ? q.is('document_number', null) : q.eq('document_number', number);
  const { data, error } = await q.order('created_at');
  if (error) throw new Error(error.message);
  return data as { id: string; document_status: string; document_number: string | null; document_date: string; reading_coverage: string; storage_path: string | null; comparison: { status?: string; limit?: string | null } | null }[];
};
const linesOf = async (documentId: string) => {
  const { data, error } = await w.db.from('document_line_items').select('description, quantity, unit').eq('document_id', documentId).order('created_at');
  if (error) throw new Error(error.message);
  return (data as { description: string; quantity: number; unit: string }[]).map((l) => ({ ...l, quantity: Number(l.quantity) }));
};
const movements = () => count(w, 'inventory_movements');
const documents = () => count(w, 'commercial_documents');
const receipts = () => count(w, 'purchase_receipts');
/** Conteggio su una tabella figlia (senza `organization_id`): il filtro passa dalla chiave del padre. */
const childCount = async (table: string, column: string, value: string) => {
  const { count: n, error } = await w.db.from(table).select('*', { count: 'exact', head: true }).eq(column, value);
  if (error) throw new Error(`${table}: ${error.message}`);
  return n ?? 0;
};
const NO_CFZ = COLUMNS_ROWS.filter((r) => !/\| CFZ \|/.test(r));
const withRow = (rows: string[], index: number, row: string) => rows.map((r, i) => (i === index ? row : r));
const cutAt = (where: string, zone?: FixtureIssue['zone']): FixtureIssue[] => [{ where, kind: 'fonte_tagliata', ...(zone ? { zone } : {}) }];
const NO_CUT_QUESTION = /sembra tagliata|Usa ciò che leggo|Rimando la foto/;
// Recapiti, coordinate bancarie e pubblicità dell'intestazione: non devono finire nei messaggi ordinari.
const HEADER_NOISE = /IBAN|IT00X|IT00Y|Tel\.|0000\.00|example\.test|Al Fianco|Farine di una volta|P\. IVA|Nella foto leggo/;

describe('slogan interrotto, tabella e dati operativi completi', () => {
  it('nessuna domanda «Usa ciò che leggo»: riepilogo operativo e scelta dell\'operazione in un solo messaggio', async () => {
    const calls = w.chat.mimoCalls;
    const out = await w.chat.photo({ text: ddtColumns({ number: '4417' }), issues: COLUMNS_ISSUES });
    expect(w.chat.mimoCalls).toBe(calls + 1);
    expect(out).toHaveLength(1);
    expect(body(out)).not.toMatch(NO_CUT_QUESTION);
    expect(body(out)).toMatch(/Ho riconosciuto il DDT n\. 4417 di Molino Verdi, del 28\/11\/2026\. Ci sono 15 righe da verificare e il totale indicato è 612,35 euro\./);
    expect(body(out)).toMatch(/Da completare: 1 riga con un'unità che non converto da solo \(CFZ\)\. Te lo chiedo prima di salvare\./);
    expect(body(out)).toMatch(/Cosa vuoi fare\?/);
    expect(buttonsOf(out).buttons.map((b) => b.title)).toEqual(['Merce arrivata', 'Archivia DDT', 'Confronta ordine']);
    // Trascrizione ben oltre i 600 caratteri: il messaggio è un riepilogo, non l'intestazione troncata.
    expect(ddtColumns().length).toBeGreaterThan(600);
    expect(body(out)).not.toMatch(HEADER_NOISE);
    expect(body(out).length).toBeLessThan(500);
  });

  it('archiviato con le quantità della colonna Quantità, copertura completa, nessun movimento di magazzino', async () => {
    const before = await movements();
    const out = await w.chat.photo({ text: ddtColumns({ number: '4418', rows: NO_CFZ }), issues: COLUMNS_ISSUES }, 'archivia');
    expect(body(out)).not.toMatch(/sembra tagliata|Lettura parziale|possibile taglio/);
    expect(body(out)).toMatch(/• FARINA 00 SACCO 10KG: 40 kg/);
    const done = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(done)).toMatch(/DDT n\. 4418 di Molino Verdi archiviato: 14 righe/);
    const [doc] = await docsOf('4418');
    expect(doc).toMatchObject({ reading_coverage: 'complete', document_date: '2026-11-28', document_status: 'archived' });
    const lines = await linesOf(doc.id);
    expect(lines).toHaveLength(14);
    expect(lines[0]).toEqual({ description: 'FARINA 00 SACCO 10KG', quantity: 40, unit: 'kg' });
    expect(lines[2]).toEqual({ description: 'LATTE INTERO UHT 1LX6', quantity: 12, unit: 'l' });
    // 10 colli e 10.0 kg: restano 10 kg.
    expect(lines.find((l) => l.description === 'SEMOLA RIMACINATA SACCO 10KG')).toMatchObject({ quantity: 10, unit: 'kg' });
    expect(await movements()).toBe(before);
  });

  it('unità CFZ: una sola richiesta, nessuna conversione; «2 cartoni» non vale, «0,25 kg» sì e le 15 righe restano', async () => {
    const calls = w.chat.mimoCalls;
    const asked = await w.chat.photo({ text: ddtColumns({ number: '4419' }), issues: COLUMNS_ISSUES }, 'archivia');
    expect(body(asked)).toMatch(/Riga 8 «PASTA VANIGLIA BARATTOLO 250GR»: sul documento leggo 1 CFZ, un'unità che non converto da solo\. Scrivimi la quantità da registrare con la sua unità \(es\. «5 kg» o «6 pz»\)\. Le altre 14 righe le tengo come sono\./);
    expect(asked.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.id.endsWith(':confirm')))).toBe(false);
    // Un numero senza unità non basta: l'unità del documento non è una di quelle del gestionale.
    const bare = await w.chat.say('1');
    expect(bare.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.id.endsWith(':confirm')))).toBe(false);
    const answered = await w.chat.say('0,25 kg');
    expect(body(answered)).toMatch(/Data documento: .* · 15 righe/);
    const done = await w.chat.tap(verbId(answered, 'confirm'));
    expect(body(done)).toMatch(/DDT n\. 4419 di Molino Verdi archiviato: 15 righe/);
    const lines = await linesOf((await docsOf('4419'))[0].id);
    expect(lines[7]).toEqual({ description: 'PASTA VANIGLIA BARATTOLO 250GR', quantity: 0.25, unit: 'kg' });
    expect(lines.some((l) => l.unit === 'pz' && /VANIGLIA/.test(l.description))).toBe(false);
    expect(w.chat.mimoCalls).toBe(calls + 1);
  });
});

describe('campi realmente tagliati o illeggibili: richiesta mirata, non «foglio tagliato»', () => {
  it('numero del documento tagliato nell\'intestazione: non si usa il pezzo che si vede, si chiede solo quello', async () => {
    const asked = await w.chat.photo({ text: ddtColumns({ number: '44', rows: NO_CFZ }), issues: cutAt("intestazione: 'Numero Documento: 44' tagliato dal bordo destro") }, 'archivia');
    expect(body(asked)).not.toMatch(NO_CUT_QUESTION);
    expect(body(asked)).toMatch(/Il numero di questo DDT nella foto non si legge per intero: non uso il pezzo che si vede\. Scrivimelo com'è stampato, oppure tocca «Senza numero»\./);
    expect(buttonsOf(asked).buttons.map((b) => b.title)).toEqual(['Senza numero']);
    const answered = await w.chat.say('4420');
    expect(body(answered)).toMatch(/Archiviare DDT n\. 4420 · Molino Verdi/);
    expect(body(answered)).not.toMatch(/Lettura parziale/);
    await w.chat.tap(verbId(answered, 'confirm'));
    expect(await docsOf('44')).toHaveLength(0);
    expect((await docsOf('4420'))[0]).toMatchObject({ reading_coverage: 'complete', document_status: 'archived' });
  });

  it('data del documento tagliata: si chiede la data; la data del trasporto non la sostituisce', async () => {
    const asked = await w.chat.photo({ text: ddtColumns({ number: '4421', date: '28/11', rows: NO_CFZ }), issues: cutAt("intestazione 'Data Documento: 28/11'") }, 'archivia');
    expect(body(asked)).not.toMatch(NO_CUT_QUESTION);
    expect(body(asked)).toMatch(/Non leggo la data del DDT\. Che data porta\?/);
    const answered = await w.chat.say('28/11/2026');
    await w.chat.tap(verbId(answered, 'confirm'));
    // 29/11/2026 era la data del trasporto: non è mai diventata la data del documento.
    expect((await docsOf('4421'))[0]).toMatchObject({ document_date: '2026-11-28' });
  });

  it('quantità illeggibile su una riga di 15: le altre restano, una sola richiesta per quella, nessuno zero', async () => {
    const rows = withRow(NO_CFZ, 5, '7788A | LIEVITO SECCO 1X1.BARATTOLO | 1 | KG | [illeggibile] | 31/12/2027 | 14.00000 | -10.00 | 12.60');
    const asked = await w.chat.photo({ text: ddtColumns({ number: '4422', rows: [...rows, 'X15 | STRUTTO PANETTO KG 1 | 1 | KG | 1.0 | 31/12/2027 | 3.00000 | 3.00'] }), issues: [...COLUMNS_ISSUES, { where: 'riga 7788A, quantità', kind: 'illeggibile' }] }, 'archivia');
    expect(body(asked)).toMatch(/Riga 6 «LIEVITO SECCO 1X1\.BARATTOLO»: la quantità non si legge, l'unità sì \(kg\)\. Scrivimi solo il numero, ad esempio «5»\. Le altre 14 righe le tengo come sono\./);
    const answered = await w.chat.say('2');
    expect(answered.filter((m) => /la quantità non si legge/.test(m.body))).toHaveLength(0);
    await w.chat.tap(verbId(answered, 'confirm'));
    const lines = await linesOf((await docsOf('4422'))[0].id);
    expect(lines).toHaveLength(15);
    expect(lines[5]).toEqual({ description: 'LIEVITO SECCO 1X1.BARATTOLO', quantity: 2, unit: 'kg' });
    expect(lines.every((l) => l.quantity > 0)).toBe(true);
  });
});

describe('fonte realmente incompleta: la protezione resta', () => {
  it('fondo della tabella fuori dall\'immagine: si chiede, la lettura resta parziale, il confronto non la dà per verificata e non c\'è carico', async () => {
    const orderId = await w.site(async () => {
      const order = await ordering.createOrder({
        supplierId: w.suppliers.molino, orderDate: today(),
        lineItems: [{ ingredientProductId: w.ingredients.farina, quantity: '40', unitSnapshot: 'kg', unitPriceSnapshot: '1.29' }, { ingredientProductId: w.ingredients.zucchero, quantity: '10', unitSnapshot: 'kg', unitPriceSnapshot: '1.1' }],
      });
      await ordering.changeOrderStatus(order.id, { status: 'sent' });
      return order.id;
    });
    await w.site(() => goodsReceipts.receiveOrderInFull(orderId));
    const moved = await movements();
    const opened = await receipts();
    // Solo la prima riga è nell'inquadratura; il totale, se anche si leggesse, non proverebbe la completezza.
    const asked = await w.chat.photo({ text: ddtColumns({ number: '4423', rows: COLUMNS_ROWS.slice(0, 1), footer: false }), issues: cutAt('fondo della tabella fuori dall\'immagine', 'tabella') }, 'confronta con l\'ordine');
    expect(body(asked)).toMatch(/La foto sembra tagliata\. Punto segnalato: fondo della tabella fuori dall'immagine\./);
    expect(body(asked)).toMatch(/Ho riconosciuto il DDT n\. 4423 di Molino Verdi, del 28\/11\/2026\. C'è 1 riga da verificare\./);
    expect(body(asked)).toMatch(/Potrebbero mancare righe o dati/);
    expect(body(asked)).not.toMatch(HEADER_NOISE);
    expect(asked.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.id.endsWith(':confirm')))).toBe(false);
    // 094: «FARINA 00 SACCO 10KG» somiglia a «Farina 00» ma non è un collegamento finché non lo dice chi scrive.
    const linkAsked = await w.chat.tap(titleId(asked, 'Usa ciò che leggo'));
    expect(body(linkAsked)).toMatch(/Riga 1\. FARINA 00 SACCO 10KG \[ABC123\]: somiglia a «Farina 00», ma non è detto che sia lo stesso prodotto\./);
    expect(buttonsOf(linkAsked).buttons.map((b) => b.title)).toEqual(['Farina 00', 'Nessuno di questi']);
    const used = await w.chat.tap(titleId(linkAsked, 'Farina 00'));
    expect(body(used)).toMatch(/Lettura parziale \(foto tagliata\)/);
    expect(body(used)).toMatch(/Collegate da te \(1\): 1\. FARINA 00 SACCO 10KG \[ABC123\] → Farina 00\./);
    const done = await w.chat.tap(verbId(used, 'confirm'));
    expect(body(done)).toMatch(/NON lo segno come verificato/);
    expect(body(done)).not.toMatch(/corrisponde all'ordine/);
    const [doc] = await docsOf('4423');
    expect(doc).toMatchObject({ reading_coverage: 'partial', document_status: 'received' });
    expect(doc.comparison?.limit).toBe('partial_reading');
    // Lo zucchero, che la foto non mostra, non è dichiarato «mancante»; nessun carico dedotto.
    expect(await childCount('document_anomalies', 'document_id', doc.id)).toBe(0);
    expect(await movements()).toBe(moved);
    expect(await receipts()).toBe(opened);
  });

  it('risposta del trascrittore interrotta dal limite di output: nessun documento, nemmeno parziale', async () => {
    const docs = await documents();
    const out = await w.chat.photo({ fail: 'troncata' }, 'archivia');
    expect(body(out)).toMatch(/si è interrotta prima della fine/);
    expect(out.some((m) => m.type === 'buttons')).toBe(false);
    expect(await documents()).toBe(docs);
  });

  it('tabella omessa dalla trascrizione senza alcun avviso: JSON valido, ma nessun documento completo dedotto', async () => {
    const docs = await documents();
    const noRows = ddtColumns({ number: '4424', header: '', rows: [] });
    const asked = await w.chat.photo({ text: noRows });
    expect(body(asked)).toMatch(/Ho riconosciuto il DDT n\. 4424 di Molino Verdi, del 28\/11\/2026, ma nella lettura non ci sono le righe degli articoli\. Se sul foglio ci sono, rimandami la foto con la tabella intera nell'inquadratura\./);
    expect(buttonsOf(asked).buttons.map((b) => b.title)).toEqual(['Apri ricevimento']);
    // Chiesto esplicitamente di archiviare: non si archivia un documento senza righe.
    const forced = await w.chat.photo({ text: noRows.replace('4424', '4425') }, 'archivia');
    expect(body(forced)).toMatch(/In questo DDT non leggo le righe degli articoli/);
    expect(forced.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.id.endsWith(':confirm')))).toBe(false);
    expect(await documents()).toBe(docs);
  });
});

describe('trascrizione completa, elaborazione incapace: errore nostro, distinto dalla foto', () => {
  const rows = ['FARINA 00 | sacchi 4 | 40', 'ZUCCHERO | sacchi 1 | 10'];
  const unreadableLayout = (number: string) => ddtColumns({ number, header: 'Merce | Imballo | Peso consegnato', rows });

  it('lo dichiara come limite dell\'elaborazione, non chiede una foto più nitida, conserva la fonte e offre il recupero', async () => {
    const calls = w.chat.mimoCalls;
    const docs = await documents();
    const asked = await w.chat.photo({ text: unreadableLayout('4426') });
    expect(body(asked)).toMatch(/Ho riconosciuto il DDT n\. 4426 di Molino Verdi, del 28\/11\/2026, ma non sono riuscito a ricostruire le righe degli articoli\. La foto si legge: è un limite della mia elaborazione, quindi non serve rimandarla\./);
    expect(body(asked)).not.toMatch(/più nitida|sembra tagliata/);
    expect(buttonsOf(asked).buttons.map((b) => b.title)).toEqual(['Apri ricevimento']);
    const forced = await w.chat.photo({ text: unreadableLayout('4427') }, 'archivia');
    expect(body(forced)).toMatch(/Questo DDT si legge, ma non sono riuscito a ricostruire le righe degli articoli: è un limite della mia elaborazione, non della foto, quindi non serve rimandarla\./);
    expect(body(forced)).not.toMatch(/più nitida/);
    expect(buttonsOf(forced).buttons.map((b) => b.title)).toEqual(['Apri ricevimento']);
    expect(await documents()).toBe(docs);
    // La trascrizione resta sull'evento: il recupero non richiede una nuova lettura.
    const { data } = await w.db.from('whatsapp_events').select('transcript').eq('organization_id', w.orgId).eq('kind', 'image').order('created_at', { ascending: false }).limit(1);
    expect((data?.[0].transcript as { text: string }).text).toContain('Peso consegnato');
    expect(w.chat.mimoCalls).toBe(calls + 2);
  });

  it('recupero senza nuova acquisizione: «Apri ricevimento» allega la stessa foto all\'ordine, senza carico', async () => {
    const orderId = await w.site(async () => {
      const order = await ordering.createOrder({ supplierId: w.suppliers.molino, orderDate: today(), lineItems: [{ ingredientProductId: w.ingredients.farina, quantity: '40', unitSnapshot: 'kg', unitPriceSnapshot: '1.29' }] });
      await ordering.changeOrderStatus(order.id, { status: 'sent' });
      return order.id;
    });
    const calls = w.chat.mimoCalls;
    const moved = await movements();
    const asked = await w.chat.photo({ text: unreadableLayout('4428') });
    let step = await w.chat.tap(titleId(asked, 'Apri ricevimento'));
    // Più ordini aperti allo stesso fornitore: si sceglie quello di questa prova dal suo contenuto.
    for (let i = 0; i < 3 && !step.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.id.endsWith(':confirm'))); i++) {
      const wanted = body(step).split('\n').find((l) => /^\d+\. .*Farina 00 40 kg(?! e)/.test(l));
      expect(wanted, body(step)).toBeTruthy();
      step = await w.chat.tap(buttonsOf(step).buttons[Number(wanted![0]) - 1].id);
    }
    const done = await w.chat.tap(verbId(step, 'confirm'));
    expect(body(done)).toMatch(/Nessun movimento di magazzino|ricevimento/i);
    const { data } = await w.db.from('purchase_receipts').select('status, source_document_id').eq('purchase_order_id', orderId);
    expect(data).toHaveLength(1);
    expect(data![0].source_document_id).toBeTruthy();
    expect(await movements()).toBe(moved);
    expect(w.chat.mimoCalls).toBe(calls + 1);
  });
});

describe('foto con dati oscurati, correzione scritta e ritentativo', () => {
  it('niente ricostruzione delle parti coperte, nessuna nuova lettura, un solo documento e nessun carico', async () => {
    const calls = w.chat.mimoCalls;
    const docs = await documents();
    const moved = await movements();
    const bytes = png(424_242);
    // Destinatario oscurato: un campo illeggibile dell'intestazione, non un taglio e non una riga.
    const script: MimoScript = { text: ddtColumns({ number: '4429', date: null, rows: NO_CFZ }), issues: [{ where: 'Destinazione / indirizzo destinatario: area coperta', kind: 'illeggibile' }, { where: 'area coperta in verde sul destinatario', kind: 'fonte_tagliata' }] };
    const asked = await w.chat.photo(script, 'archivia', bytes);
    expect(body(asked)).not.toMatch(NO_CUT_QUESTION);
    expect(body(asked)).toMatch(/Non leggo la data del DDT\. Che data porta\?/);
    const proposal = await w.chat.say('27/11/2026');
    expect(body(proposal)).toMatch(/Archiviare DDT n\. 4429 · Molino Verdi/);
    expect(body(proposal)).not.toMatch(/Destinatario|campo oscurato|Lettura parziale/);
    // Correzione scritta: cambia la data, il resto resta com'è e la foto non si rilegge.
    await w.chat.tap(verbId(proposal, 'fix'));
    const fixed = await w.chat.say('la data è il 28/11/2026');
    expect(body(fixed)).toMatch(/Archiviare DDT n\. 4429 · Molino Verdi/);
    expect(body(fixed)).toMatch(/• FARINA 00 SACCO 10KG: 40 kg/);
    expect(w.chat.mimoCalls).toBe(calls + 1);
    const done = await w.chat.tap(verbId(fixed, 'confirm'));
    expect(body(done)).toMatch(/DDT n\. 4429 di Molino Verdi archiviato: 14 righe/);
    // Secondo tap sulla stessa conferma e stessa foto rimandata: nessun secondo documento, nessuna nuova lettura.
    expect(body(await w.chat.tap(verbId(fixed, 'confirm')))).toMatch(/Già fatto, non lo ripeto/);
    const again = await w.chat.photo(null, 'archivia', bytes);
    expect(w.chat.mimoCalls).toBe(calls + 1);
    const retry = again.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.id.endsWith(':confirm')))
      ? await w.chat.tap(verbId(again, 'confirm'))
      : again.some((m) => /Che data porta/.test(m.body)) ? await w.chat.say('28/11/2026') : again;
    expect(body(retry)).toMatch(/già in archivio|era già in archivio|Non lo salvo una seconda volta/);
    const saved = await docsOf('4429');
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ document_date: '2026-11-28', reading_coverage: 'complete' });
    expect(await documents()).toBe(docs + 1);
    expect(await movements()).toBe(moved);
  });
});

describe('provider reale con il prompt esteso: celle vuote dette «tagliate» e quantità trascritte male', () => {
  const EXPLICIT_NO_CFZ = COLUMNS_ROWS_EXPLICIT.filter((r) => !/\| CFZ \|/.test(r));
  const hasConfirm = (out: { type: string; buttons?: { id: string }[] }[]) => out.some((m) => m.type === 'buttons' && (m.buttons ?? []).some((b) => b.id.endsWith(':confirm')));

  it('celle vuote segnalate come «fonte tagliata» (anche con zona «tabella»): nessuna domanda sul taglio, riepilogo e scelta', async () => {
    const out = await w.chat.photo({ text: ddtColumns({ number: '4440', rows: COLUMNS_ROWS_EXPLICIT }), issues: PROVIDER_ISSUES });
    expect(out).toHaveLength(1);
    expect(body(out)).not.toMatch(NO_CUT_QUESTION);
    expect(body(out)).toMatch(/Ho riconosciuto il DDT n\. 4440 di Molino Verdi, del 28\/11\/2026\. Ci sono 15 righe da verificare e il totale indicato è 612,35 euro\./);
    expect(body(out)).toMatch(/Da completare: 1 riga con un'unità che non converto da solo \(CFZ\)\. Te lo chiedo prima di salvare\./);
    expect(buttonsOf(out).buttons.map((b) => b.title)).toEqual(['Merce arrivata', 'Archivia DDT', 'Confronta ordine']);
  });

  it('archiviato per intero: copertura completa, le scadenze non stampate non aprono nulla', async () => {
    const out = await w.chat.photo({ text: ddtColumns({ number: '4441', rows: EXPLICIT_NO_CFZ }), issues: PROVIDER_ISSUES }, 'archivia');
    expect(body(out)).not.toMatch(/sembra tagliata|Lettura parziale|possibile taglio/);
    expect(hasConfirm(out)).toBe(true);
    await w.chat.tap(verbId(out, 'confirm'));
    const [doc] = await docsOf('4441');
    expect(doc).toMatchObject({ reading_coverage: 'complete', document_status: 'archived' });
    expect(await linesOf(doc.id)).toHaveLength(14);
  });

  it('quantità che non torna con prezzo, sconto e importo: non si salva in silenzio; due pulsanti, vale quello scelto', async () => {
    const calls = w.chat.mimoCalls;
    const rows = misread(EXPLICIT_NO_CFZ, '77', '1.0', '10.0');
    const first = await w.chat.photo({ text: ddtColumns({ number: '4442', rows }), issues: PROVIDER_ISSUES });
    expect(body(first)).toMatch(/Da completare: 1 riga in cui quantità, prezzo e importo non tornano fra loro\. Te lo chiedo prima di salvare\./);
    const asked = await w.chat.tap(titleId(first, 'Archivia DDT'));
    expect(body(asked)).toMatch(/Riga 9 «GELATINA IN FOGLI KG\. 1»: leggo 10 kg, ma con il prezzo e lo sconto letti l'importo sarebbe 144,00 €, sul documento è 14,40 €\. Con 1 kg i conti tornano\. Guarda il foglio: quale quantità registro\? Le altre righe non cambiano\./);
    expect(buttonsOf(asked).buttons.map((b) => b.title)).toEqual(['10 kg', '1 kg']);
    expect(hasConfirm(asked)).toBe(false);
    const proposal = await w.chat.tap(titleId(asked, '1 kg'));
    expect(body(proposal)).toMatch(/Archiviare DDT n\. 4442 · Molino Verdi/);
    expect(hasConfirm(proposal)).toBe(true);
    await w.chat.tap(verbId(proposal, 'confirm'));
    const lines = await linesOf((await docsOf('4442'))[0].id);
    expect(lines).toHaveLength(14);
    expect(lines[8]).toEqual({ description: 'GELATINA IN FOGLI KG. 1', quantity: 1, unit: 'kg' });
    // Le altre righe sono quelle lette.
    expect(lines[0]).toEqual({ description: 'FARINA 00 SACCO 10KG', quantity: 40, unit: 'kg' });
    expect(w.chat.mimoCalls).toBe(calls + 1);
  });

  it('due righe che non tornano: una domanda per volta; la risposta scritta vale come il pulsante, il valore letto resta se confermato', async () => {
    const rows = misread(misread(EXPLICIT_NO_CFZ, '77', '1.0', '10.0'), '660912', '1.0', '10.0');
    const asked = await w.chat.photo({ text: ddtColumns({ number: '4443', rows }), issues: PROVIDER_ISSUES }, 'archivia');
    expect(body(asked)).toMatch(/Riga 9 «GELATINA IN FOGLI KG\. 1»: leggo 10 kg/);
    const second = await w.chat.say('1');
    expect(body(second)).toMatch(/Riga 14 «SALE FINO 10\/12 SACCHETTO KG 1»: leggo 10 kg, ma con il prezzo e lo sconto letti l'importo sarebbe 6,00 €, sul documento è 0,60 €\. Con 1 kg i conti tornano\./);
    // Chi ha il foglio conferma il valore letto: resta quello, e non si richiede.
    const proposal = await w.chat.tap(titleId(second, '10 kg'));
    expect(hasConfirm(proposal)).toBe(true);
    await w.chat.tap(verbId(proposal, 'confirm'));
    const lines = await linesOf((await docsOf('4443'))[0].id);
    expect([lines[8].quantity, lines[13].quantity]).toEqual([1, 10]);
  });

  it('i conti non tornano e nessuna quantità li fa tornare: un solo pulsante con il valore letto, oppure si scrive', async () => {
    const rows = EXPLICIT_NO_CFZ.map((r) => (r.startsWith('ZUC0055 |') ? r.replace('| 10.45', '| 7.77') : r));
    const asked = await w.chat.photo({ text: ddtColumns({ number: '4444', rows }), issues: PROVIDER_ISSUES }, 'archivia');
    expect(body(asked)).toMatch(/Riga 2 «ZUCCHERO SEMOLATO - SACCO KG10»: leggo 10 kg, ma con il prezzo e lo sconto letti l'importo sarebbe 10,45 €, sul documento è 7,77 €\. Uno di questi numeri è letto male\./);
    expect(buttonsOf(asked).buttons.map((b) => b.title)).toEqual(['10 kg']);
    const proposal = await w.chat.say('8 kg');
    await w.chat.tap(verbId(proposal, 'confirm'));
    expect((await linesOf((await docsOf('4444'))[0].id))[1]).toMatchObject({ quantity: 8, unit: 'kg' });
  });

  it('taglio segnalato su una riga che nulla verifica (documento senza prezzi): la quantità letta si conferma, il documento non è «tagliato»', async () => {
    const header = 'Codice | Descrizione della merce o servizio | Colli | U.M. | Quantità | Scadenza';
    const rows = EXPLICIT_NO_CFZ.map((r) => r.split('|').slice(0, 6).map((c) => c.trim()).join(' | '));
    const issues: FixtureIssue[] = [{ where: 'riga codice NOCC10 (GRANELLA NOCCIOLE KG.10) tagliata dal bordo destro', kind: 'fonte_tagliata', zone: 'tabella' }];
    const asked = await w.chat.photo({ text: ddtColumns({ number: '4445', header, rows }), issues }, 'archivia');
    expect(body(asked)).not.toMatch(NO_CUT_QUESTION);
    expect(body(asked)).toMatch(/Riga 8 «GRANELLA NOCCIOLE KG\.10»: la lettura segnala che in questo punto la foto potrebbe tagliare il foglio\. Leggo 10 kg: tocca il pulsante se è giusto, oppure scrivimi la quantità che vedi sul foglio\./);
    const proposal = await w.chat.tap(titleId(asked, '10 kg'));
    expect(body(proposal)).not.toMatch(/Lettura parziale/);
    await w.chat.tap(verbId(proposal, 'confirm'));
    expect((await docsOf('4445'))[0]).toMatchObject({ reading_coverage: 'complete' });
  });
});

describe('prezzi e totale di un DDT valorizzato: si salvano solo se verificati, il catalogo non cambia', () => {
  const EXPLICIT_NO_CFZ = COLUMNS_ROWS_EXPLICIT.filter((r) => !/\| CFZ \|/.test(r));
  // Somma degli importi stampati sulle 15 righe del documento sintetico, e senza la riga CFZ.
  const SUM_15 = '504,03';
  const SUM_14 = '485,53';
  const pricedLinesOf = async (documentId: string) => {
    const { data, error } = await w.db.from('document_line_items').select('description, quantity, unit, unit_price, line_total').eq('document_id', documentId).order('created_at');
    if (error) throw new Error(error.message);
    return (data as { description: string; quantity: number; unit: string; unit_price: number | null; line_total: number | null }[])
      .map((l) => ({ description: l.description, quantity: Number(l.quantity), unit: l.unit, price: l.unit_price === null ? null : Number(l.unit_price), amount: l.line_total === null ? null : Number(l.line_total) }));
  };
  // L'ordine delle righe lette dal database non è garantito: si cerca la riga, non la posizione.
  const byName = <T extends { description: string }>(lines: T[], name: string) => lines.find((l) => l.description === name);
  const totalOf = async (documentId: string) => {
    const { data, error } = await w.db.from('commercial_documents').select('total_amount').eq('id', documentId).single();
    if (error) throw new Error(error.message);
    return data.total_amount === null ? null : Number(data.total_amount);
  };
  const catalogPrices = async () => {
    const { data, error } = await w.db.from('ingredient_products').select('id, unit_price').eq('organization_id', w.orgId).order('id');
    if (error) throw new Error(error.message);
    return JSON.stringify(data);
  };
  const priceEvents = () => count(w, 'ingredient_price_events');

  it('tutte le righe tornano e il totale è la loro somma: prezzo netto, importo e totale in archivio; nessun prezzo del catalogo toccato', async () => {
    const [prices, events, moved] = [await catalogPrices(), await priceEvents(), await movements()];
    const out = await w.chat.photo({ text: ddtColumns({ number: '4460', rows: EXPLICIT_NO_CFZ, total: SUM_14 }), issues: PROVIDER_ISSUES }, 'archivia');
    expect(body(out)).toMatch(/Prezzi netti di tutte le 14 righe: somma 485,53 €, come il totale del documento\./);
    expect(body(out)).toMatch(/Nessun movimento di magazzino e nessun prezzo del catalogo aggiornato: salvo solo il documento\./);
    const done = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(done)).toMatch(/DDT n\. 4460 di Molino Verdi archiviato: 14 righe, file allegato\./);
    expect(body(done)).toMatch(/Prezzo salvato su 14 righe; totale 485,53 €\./);
    const [doc] = await docsOf('4460');
    const lines = await pricedLinesOf(doc.id);
    // 1,29 con sconto 10% = 1,161 €/kg; importo 46,44 come stampato.
    expect(byName(lines, 'FARINA 00 SACCO 10KG')).toEqual({ description: 'FARINA 00 SACCO 10KG', quantity: 40, unit: 'kg', price: 1.161, amount: 46.44 });
    // Riga senza sconto.
    expect(lines.find((l) => l.description === 'CACAO AMARO 22/24 KG.10 SACCO')).toMatchObject({ price: 7.8, amount: 78 });
    expect(lines.every((l) => l.price !== null && l.amount !== null)).toBe(true);
    expect(Math.round(lines.reduce((s, l) => s + (l.amount ?? 0), 0) * 100) / 100).toBe(485.53);
    expect(await totalOf(doc.id)).toBe(485.53);
    expect(await catalogPrices()).toBe(prices);
    expect(await priceEvents()).toBe(events);
    expect(await movements()).toBe(moved);
  });

  it('totale indicato diverso dalla somma delle righe (IVA, spese): i prezzi si salvano, il totale no, e lo dice prima della conferma', async () => {
    const out = await w.chat.photo({ text: ddtColumns({ number: '4461', rows: EXPLICIT_NO_CFZ }), issues: PROVIDER_ISSUES }, 'archivia');
    expect(body(out)).toMatch(/Prezzi netti di tutte le 14 righe: somma 485,53 €\./);
    expect(body(out)).toMatch(/Il totale indicato \(612,35 €\) è diverso dalla somma delle righe: può comprendere IVA o spese, non lo salvo come totale\./);
    const done = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(done)).toMatch(/Prezzo salvato su 14 righe; totale non salvato\./);
    const [doc] = await docsOf('4461');
    expect((await pricedLinesOf(doc.id)).every((l) => l.price !== null)).toBe(true);
    expect(await totalOf(doc.id)).toBeNull();
  });

  it('quantità che non tornava: scelta quella che fa tornare i conti, la riga ha il suo prezzo', async () => {
    const rows = misread(EXPLICIT_NO_CFZ, '77', '1.0', '10.0');
    const asked = await w.chat.photo({ text: ddtColumns({ number: '4462', rows, total: SUM_14 }), issues: PROVIDER_ISSUES }, 'archivia');
    const proposal = await w.chat.tap(titleId(asked, '1 kg'));
    expect(body(proposal)).toMatch(/Prezzi netti di tutte le 14 righe: somma 485,53 €, come il totale del documento\./);
    await w.chat.tap(verbId(proposal, 'confirm'));
    const [doc] = await docsOf('4462');
    const lines = await pricedLinesOf(doc.id);
    expect(byName(lines, 'GELATINA IN FOGLI KG. 1')).toEqual({ description: 'GELATINA IN FOGLI KG. 1', quantity: 1, unit: 'kg', price: 14.4, amount: 14.4 });
    expect(await totalOf(doc.id)).toBe(485.53);
  });

  it('quantità che non torna confermata com\'è: quella riga resta senza prezzo, le altre no; il totale stampato resta verificato', async () => {
    const rows = misread(EXPLICIT_NO_CFZ, '77', '1.0', '10.0');
    const asked = await w.chat.photo({ text: ddtColumns({ number: '4463', rows, total: SUM_14 }), issues: PROVIDER_ISSUES }, 'archivia');
    const proposal = await w.chat.tap(titleId(asked, '10 kg'));
    expect(body(proposal)).toMatch(/Prezzo netto di 13 righe su 14: le altre restano senza prezzo, perché i loro numeri non tornano o il prezzo non è stampato\./);
    const done = await w.chat.tap(verbId(proposal, 'confirm'));
    expect(body(done)).toMatch(/Prezzo salvato su 13 righe; totale 485,53 €\./);
    const [doc] = await docsOf('4463');
    const lines = await pricedLinesOf(doc.id);
    expect(byName(lines, 'GELATINA IN FOGLI KG. 1')).toEqual({ description: 'GELATINA IN FOGLI KG. 1', quantity: 10, unit: 'kg', price: null, amount: null });
    expect(lines.filter((l) => l.price !== null)).toHaveLength(13);
    expect(await totalOf(doc.id)).toBe(485.53);
  });

  it('unità non convertibile riscritta da chi ha il foglio (1 CFZ → 0,25 kg): prezzo per l\'unità registrata, importo stampato', async () => {
    const asked = await w.chat.photo({ text: ddtColumns({ number: '4464', rows: COLUMNS_ROWS_EXPLICIT, total: SUM_15 }), issues: PROVIDER_ISSUES }, 'archivia');
    expect(body(asked)).toContain('VAN0250');
    const proposal = await w.chat.say('0,25 kg');
    expect(body(proposal)).toMatch(/Prezzi netti di tutte le 15 righe: somma 504,03 €, come il totale del documento\./);
    await w.chat.tap(verbId(proposal, 'confirm'));
    const [doc] = await docsOf('4464');
    const lines = await pricedLinesOf(doc.id);
    expect(byName(lines, 'PASTA VANIGLIA BARATTOLO 250GR')).toEqual({ description: 'PASTA VANIGLIA BARATTOLO 250GR', quantity: 0.25, unit: 'kg', price: 74, amount: 18.5 });
    expect(await totalOf(doc.id)).toBe(504.03);
  });

  it('DDT senza prezzi: nulla da salvare, il riepilogo resta quello di prima', async () => {
    const bare = EXPLICIT_NO_CFZ.map((r) => r.split('|').slice(0, 6).map((c) => c.trim()).join(' | '));
    const out = await w.chat.photo({ text: ddtColumns({ number: '4465', header: 'Codice | Descrizione della merce o servizio | Colli | U.M. | Quantità | Scadenza', rows: bare, total: null }), issues: [] }, 'archivia');
    expect(body(out)).not.toMatch(/Prezz|totale/i);
    expect(body(out)).toMatch(/Nessun movimento di magazzino: salvo solo il documento\./);
    const done = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(done)).not.toMatch(/Prezzo salvato/);
    const [doc] = await docsOf('4465');
    expect((await pricedLinesOf(doc.id)).every((l) => l.price === null && l.amount === null)).toBe(true);
    expect(await totalOf(doc.id)).toBeNull();
  });

  it('confronto con l\'ordine: il prezzo del DDT diverso da quello ordinato diventa una differenza da guardare', async () => {
    // Ordine inviato a Bianchi Latticini con il burro a 8,00 €/kg; sul DDT il netto è 9,20 − 10% = 8,28 €/kg.
    await w.site(async () => {
      const order = await ordering.createOrder({ supplierId: w.suppliers.bianchi, orderDate: today(), lineItems: [{ ingredientProductId: w.ingredients.burro, quantity: '5', unitSnapshot: 'kg', unitPriceSnapshot: '8' }] });
      await ordering.changeOrderStatus(order.id, { status: 'sent' });
    });
    const rows = ['5501 | BURRO | 5 | KG | 5.00 | | 9.20000 | -10.00 | 41.40', '1002003 | LATTE | 6 | LT | 12.0 | 15/03/2027 | 1.05000 | -10.00 | 11.34', 'ZUC0055 | ZUCCHERO | 1 | KG | 10.0 | 30/06/2028 | 1.10000 | -5.00 | 10.45'];
    const out = await w.chat.photo({ text: ddtColumns({ supplier: 'BIANCHI LATTICINI S.R.L.', number: '4466', rows, total: '63,19' }), issues: [] }, 'confronta con l\'ordine');
    expect(body(out)).toMatch(/Confrontare DDT n\. 4466 · Bianchi Latticini/);
    await w.chat.tap(verbId(out, 'confirm'));
    const [doc] = await docsOf('4466');
    const lines = await pricedLinesOf(doc.id);
    expect(byName(lines, 'BURRO')).toMatchObject({ description: 'BURRO', price: 8.28, amount: 41.4 });
    const { data } = await w.db.from('document_anomalies').select('anomaly_type').eq('document_id', doc.id);
    expect((data ?? []).map((a) => a.anomaly_type)).toContain('price_mismatch');
  });

  it('fattura: i prezzi di riga dal canale restano come prima (non salvati), così nessun prezzo diventa applicabile al catalogo da una foto', async () => {
    const text = ddtColumns({ number: '4467', rows: EXPLICIT_NO_CFZ, total: SUM_14 }).replace('Documento di Trasporto', 'Fattura');
    const out = await w.chat.photo({ text, issues: [] }, 'archivia');
    expect(body(out)).toMatch(/Archiviare Fattura n\. 4467 · Molino Verdi/);
    expect(body(out)).not.toMatch(/Prezzi netti|Prezzo netto/);
    expect(body(out)).toMatch(/Nessun movimento di magazzino e nessun prezzo aggiornato: salvo solo il documento\./);
    await w.chat.tap(verbId(out, 'confirm'));
    const [doc] = await docsOf('4467');
    expect((await pricedLinesOf(doc.id)).every((l) => l.price === null)).toBe(true);
    expect(await totalOf(doc.id)).toBeNull();
  });
});

describe('Telegram e WhatsApp simulato: stessa proposta e stessi controlli per lo stesso documento', () => {
  interface Sent { text: string; buttons: TelegramButton[] }
  const CHAT = 710_000_000 + Math.floor(Math.random() * 80_000_000);
  const sent: Sent[] = [];
  let updateId = Math.floor(Math.random() * 1e9);
  let config: TelegramBenchConfig;
  let server: http.Server;
  // Pasticceria gemella (stesso catalogo, stessi fornitori) collegata alla chat Telegram di prova.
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
  const text = (messages: Sent[]) => messages.map((m) => m.text).join('\n---\n');
  // WhatsApp segna titolo e note con * e _ a inizio e fine riga; Telegram con grassetto e corsivo.
  const unmarked = (t: string) => t.split('\n').map((l) => l.replace(/^\*(.+)\*$/u, '$1').replace(/^_(.+)_$/u, '$1')).join('\n');
  // Un riepilogo oltre i 1000 caratteri viene consegnato come testo + «titolo / Confermi?» con i pulsanti: il banco
  // Telegram lo fa qui, WhatsApp nel trasporto reale (che il collaudo sostituisce). Si confronta il contenuto.
  // Telegram acquisisce la foto e manda subito il riscontro (ADR 017), che WhatsApp simulato non ha: è il primo
  // messaggio di ogni foto, si verifica qui ed è tolto dal confronto, che riguarda la risposta del motore.
  const answer = (tg: Sent[]) => (tg[0]?.text === acquiredNotice('image') ? tg.slice(1) : tg);
  const same = (tg: Sent[], wa: { body: string }[]) =>
    expect(answer(tg).filter((m, i) => !(i > 0 && m.buttons.length > 0 && /\nConfermi\?$/u.test(m.text))).map((m) => m.text)).toEqual(wa.map((m) => unmarked(m.body)));
  const titles = (messages: Sent[]) => messages.flatMap((m) => m.buttons.map((b) => b.text));

  beforeAll(async () => {
    // Un finto Telegram su questa macchina: il banco rifiuta qualunque indirizzo che non sia locale.
    server = http.createServer((_req, res) => { res.setHeader('content-type', 'application/json'); res.end('{"ok":true,"result":{}}'); });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    twin = await createWorld('ddttg', { link: false });
    config = { token: '710000001:sintetico-collaudo', apiUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
    await linkTelegramChat(twin, CHAT);
    // Stesso stato della pasticceria di WhatsApp: lì il confronto di prima ha salvato un collegamento
    // verificato (scelto dall'operatore) fra l'articolo ABC123 di Molino Verdi e «Farina 00».
    await twin.site(() => setItemLink({ supplierId: twin.suppliers.molino, itemKey: 'code:abc123', itemCode: 'ABC123', itemDescription: 'FARINA 00 SACCO 10KG', productId: twin.ingredients.farina }));
  });
  afterAll(async () => { await new Promise((resolve) => server.close(resolve)); });

  it('senza didascalia: stesso riepilogo, stessi pulsanti', async () => {
    const script = (number: string): MimoScript => ({ text: ddtColumns({ number }), issues: COLUMNS_ISSUES });
    const wa = await w.chat.photo(script('4430'));
    const tg = await tgPhoto(script('4430'));
    same(tg, wa);
    expect(titles(tg)).toEqual(buttonsOf(wa).buttons.map((b) => b.title));
    expect(text(tg)).toMatch(/Ho riconosciuto il DDT n\. 4430 di Molino Verdi, del 28\/11\/2026\. Ci sono 15 righe da verificare e il totale indicato è 612,35 euro\./);
    expect(text(tg)).not.toMatch(NO_CUT_QUESTION);
  });

  it('con «archivia»: stessa richiesta sulla riga CFZ, stessa proposta dopo la risposta', async () => {
    const script = (number: string): MimoScript => ({ text: ddtColumns({ number }), issues: COLUMNS_ISSUES });
    const waAsked = await w.chat.photo(script('4431'), 'archivia');
    const waProposal = await w.chat.say('0,25 kg');
    await w.chat.tap(verbId(waProposal, 'cancel'));
    const tgAsked = await tgPhoto(script('4431'), 'archivia');
    const tgProposal = await tgSay('0,25 kg');
    same(tgAsked, waAsked);
    same(tgProposal, waProposal);
    const base = ['Archivia DDT', 'Correggi', 'Annulla'];
    expect(buttonsOf(waProposal).buttons.map(b => b.title)).toEqual(WEB_UNDER_TEST ? [...base, 'Vedi prodotti'] : base);
    expect(titles(tgProposal)).toEqual([...base, 'Vedi prodotti']);
    expect(text(tgProposal)).toMatch(/• FARINA 00 SACCO 10KG: 40 kg/);
  });

  it('fondo della tabella tagliato: stessa domanda e stessa protezione su entrambi', async () => {
    const script = (number: string): MimoScript => ({ text: ddtColumns({ number, rows: COLUMNS_ROWS.slice(0, 3), footer: false }), issues: cutAt('bordo inferiore del foglio') });
    const wa = await w.chat.photo(script('4432'), 'archivia');
    const tg = await tgPhoto(script('4432'), 'archivia');
    same(tg, wa);
    expect(titles(tg)).toEqual(['Usa ciò che leggo', 'Rimando la foto']);
    await w.chat.tap(titleId(wa, 'Rimando la foto'));
    await tgSay('la rimando');
  });
});
