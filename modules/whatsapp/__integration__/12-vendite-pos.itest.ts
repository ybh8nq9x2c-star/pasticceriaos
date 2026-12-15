// R2 · Vendite solo dalla cassa (ADR 015): regime per organizzazione, identità dello
// scontrino nel suo negozio, quadratura con la chiusura, e le letture dell'agente
// sugli STESSI aggregati di Analytics. Dati sintetici, stack locale.
import { beforeAll, describe, expect, it } from 'vitest';
import { ingestPosEvent, recordDayClosure } from '@/modules/pos/ingest';
import type { IncomingSale } from '@/modules/pos/adapter';
import * as pos from '@/modules/pos/service';
import * as analytics from '@/modules/sales/analytics';
import { addDays, summarizePeriod } from '@/modules/sales/coverage';
import { romeToday } from '@/modules/sales/period';
import * as sales from '@/modules/sales/service';
import type { SalesDb } from '@/modules/sales/repository';
import { addMember, body, buttonsOf, count, createWorld, verbId, type Member, type World } from './world';

let w: World;
let baker: Member;
let viewer: Member;
const today = romeToday();
const D = (n: number) => addDays(today, -n);
/** Un istante del giorno di Roma `day`, alle `hh:mm` di Roma (inverno o estate che sia). */
const at = (day: string, hhmm: string) => {
  const utc = new Date(`${day}T${hhmm}:00Z`);
  const rome = new Date(utc.toLocaleString('en-US', { timeZone: 'Europe/Rome' }));
  const asUtc = new Date(utc.toLocaleString('en-US', { timeZone: 'UTC' }));
  return new Date(utc.getTime() - (rome.getTime() - asUtc.getTime())).toISOString();
};
const client = () => w.db as unknown as SalesDb;
const receipt = (id: string, store: string, soldAt: string | null, over: Partial<IncomingSale> = {}): IncomingSale => ({
  provider: 'mipos', external_receipt_id: id, store_id: store, sold_at: soldAt, total_cents: 240, is_reversal: false,
  lines: [{ pos_item_id: 'PLU-BRI', pos_item_name: 'Brioche', quantity: 2, unit_price_cents: 120 }], ...over,
});
const reversal = (id: string, store: string): IncomingSale => ({ ...receipt(id, store, null), is_reversal: true, reversal_scope: 'full', lines: [], total_cents: null });
const salesCount = () => count(w, 'sales');
const openProposals = () => count(w, 'whatsapp_proposals', (q) => q.eq('status', 'open'));

beforeAll(async () => {
  w = await createWorld('pos');
  baker = await addMember(w, 'baker');
  viewer = await addMember(w, 'viewer');
  await w.site(() => pos.upsertPosMapping({ source: 'pos:mipos', posItemId: 'PLU-BRI', posItemName: 'Brioche', recipeId: w.recipes.brioche, portionsPerUnit: 1 }));
});

describe('regime delle vendite', () => {
  it('nasce manuale; il regime POS senza una cassa verificata è rifiutato e nulla viene spento', async () => {
    expect(await w.site(() => analytics.getSalesRegime())).toMatchObject({ regime: 'manual', posVerified: false });
    await expect(w.site(() => analytics.setSalesRegime('pos'))).rejects.toThrow(/Prima collega e verifica la cassa/);
    expect((await w.site(() => analytics.getSalesRegime())).regime).toBe('manual');
  });

  it('una proposta di vendita aperta nel regime manuale non si applica dopo il passaggio al regime POS', async () => {
    const produced = await w.chat.say('Ho sfornato 40 brioche');
    await w.chat.tap(verbId(produced, 'confirm'));
    const pending = await w.chat.say('Venduto 3 brioche');
    expect(buttonsOf(pending).buttons[0].title).toBe('Registra vendita');
    const before = await salesCount();

    // La cassa viene collegata e verificata (prima ricevuta firmata): lo fa il webhook, qui la preparazione.
    const cfg = await w.db.from('pos_configs').insert({ organization_id: w.orgId, provider: 'mipos', store_id: `STORE-A-${w.tag}-${w.orgId.slice(0, 8)}`, is_active: true, verified_at: new Date().toISOString() });
    expect(cfg.error).toBeNull();
    // Non il collaboratore, non dal canale: solo il titolare dal sito.
    await expect(baker.site(() => analytics.setSalesRegime('pos'))).rejects.toThrow(/solo il titolare/);
    await expect(w.channel(() => analytics.setSalesRegime('pos'))).rejects.toThrow();
    expect((await w.site(() => analytics.getSalesRegime())).regime).toBe('manual');
    expect(await w.site(() => analytics.setSalesRegime('pos'))).toEqual({ regime: 'pos', changed: true });
    expect(await w.site(() => analytics.setSalesRegime('pos'))).toEqual({ regime: 'pos', changed: false });

    const out = await w.chat.tap(verbId(pending, 'confirm'));
    expect(body(out)).not.toMatch(/Vendita salvata/);
    expect(await salesCount()).toBe(before);
    // Come se il regime fosse attivo da dieci giorni: i giorni passati senza scontrini sono «senza dati».
    const since = await w.db.from('organizations').update({ sales_regime_since: at(D(10), '06:00') }).eq('id', w.orgId);
    expect(since.error).toBeNull();
  });

  it('nel regime POS «Venduto 5 brioche» non apre una proposta: spiega e mostra ciò che la cassa ha mandato', async () => {
    const before = await salesCount();
    const open = await openProposals();
    const out = await w.chat.say('Venduto 5 brioche');
    expect(out.every((m) => m.type === 'text')).toBe(true);
    expect(body(out)).toMatch(/arrivano dagli scontrini della cassa/);
    expect(body(out)).toMatch(/non è ancora arrivato nessuno scontrino/);
    expect(body(out)).toMatch(/Brioche: non ancora negli scontrini di oggi/);
    for (const phrase of ['ho venduto 5 brioche al banco', 'vendi 1000 brioche']) {
      expect(body(await w.chat.say(phrase))).toMatch(/arrivano dagli scontrini della cassa/);
    }
    expect(await salesCount()).toBe(before);
    expect(await openProposals()).toBe(open);
    // Anche dal collaboratore, e anche a voce dettata come testo.
    expect(body(await baker.chat.say('ho venduto 2 brioche'))).toMatch(/arrivano dagli scontrini della cassa/);
    expect(await salesCount()).toBe(before);
  });

  it('il divieto è nel database: sito, canale e scrittura diretta sono respinti allo stesso modo', async () => {
    const before = await salesCount();
    const manual = { externalSaleId: `manuale-${Date.now()}`, source: 'manual', lines: [{ externalProductRef: 'Brioche', productName: 'Brioche', recipeId: w.recipes.brioche, quantity: 1 }] };
    await expect(w.site(() => sales.ingestSale('manual', manual))).rejects.toThrow(/solo dagli scontrini della cassa/);
    await expect(baker.site(() => sales.ingestSale('manual', { ...manual, externalSaleId: `${manual.externalSaleId}-b` }))).rejects.toThrow(/solo dagli scontrini della cassa/);
    await expect(w.channel(() => sales.ingestSale('manual', { ...manual, externalSaleId: `${manual.externalSaleId}-c` }))).rejects.toThrow();
    const direct = await w.db.from('sales').insert({ organization_id: w.orgId, source: 'manual', external_sale_id: `diretto-${Date.now()}`, sold_at: new Date().toISOString(), status: 'processed' });
    expect(direct.error?.code).toBe('P0272');
    expect(await salesCount()).toBe(before);
  });
});

describe('scontrini della cassa: identità, ripetizioni, ordine', () => {
  it('due casse con lo stesso numero di scontrino sono due vendite; il reinvio non ne crea una terza', async () => {
    const before = await salesCount();
    const a = await ingestPosEvent(w.orgId, receipt('0001', 'CASSA-1', at(D(3), '09:10')), client());
    const b = await ingestPosEvent(w.orgId, receipt('0001', 'CASSA-2', at(D(3), '09:12'), { total_cents: 360, lines: [{ pos_item_id: 'PLU-BRI', pos_item_name: 'Brioche', quantity: 3, unit_price_cents: 120 }] }), client());
    expect(a.status).toBe('created');
    expect(b.status).toBe('created');
    expect(a.saleId).not.toBe(b.saleId);
    expect((await ingestPosEvent(w.orgId, receipt('0001', 'CASSA-1', at(D(3), '09:10')), client())).status).toBe('duplicate');
    // La seconda cassa rimanda due pezzi anziché tre. Mostra la variante senza riscrivere il venduto.
    expect((await ingestPosEvent(w.orgId, receipt('0001', 'CASSA-2', at(D(3), '09:12')), client())).status).toBe('failed');
    const changed = (await w.site(() => pos.listPosEvents('failed'))).find(e => e.saleId === b.saleId);
    expect(changed?.rawPayload).toMatchObject({ total_cents: 360 });
    expect(changed?.conflictingPayload).toMatchObject({ total_cents: 240 });
    expect(await salesCount()).toBe(before + 2);
  });

  it('lo storno della cassa 1 annulla solo lo scontrino della cassa 1, una volta sola', async () => {
    const r = await ingestPosEvent(w.orgId, reversal('0001', 'CASSA-1'), client());
    expect(r.status).toBe('reversed');
    expect((await ingestPosEvent(w.orgId, reversal('0001', 'CASSA-1'), client())).status).toBe('duplicate');
    const rows = await w.db.from('sales').select('external_store_id, status').eq('organization_id', w.orgId).eq('external_sale_id', '0001').order('external_store_id');
    expect(rows.data).toEqual([{ external_store_id: 'CASSA-1', status: 'reversed' }, { external_store_id: 'CASSA-2', status: 'processed' }]);
    // Un solo movimento di ritorno: il banco non riceve due volte la merce annullata.
    const back = await count(w, 'finished_goods_movements', (q) => q.eq('movement_type', 'sale_reversal'));
    expect(back).toBe(1);
  });

  it('eventi fuori ordine: lo storno arrivato prima della vendita si chiude appena arriva la vendita', async () => {
    const early = await ingestPosEvent(w.orgId, reversal('0002', 'CASSA-1'), client());
    expect(early.status).toBe('failed');
    expect((await ingestPosEvent(w.orgId, receipt('0002', 'CASSA-1', at(D(3), '10:00')), client())).status).toBe('created');
    const original = await w.db.from('sales').select('status').eq('organization_id', w.orgId).eq('external_sale_id', '0002').single();
    expect(original.data?.status).toBe('reversed');
    const retry = await ingestPosEvent(w.orgId, reversal('0002', 'CASSA-1'), client());
    expect(retry.status).toBe('duplicate');
  });

  it('uno scontrino senza data non diventa una vendita «di adesso»: resta acquisito, incompleto e visibile', async () => {
    const before = await salesCount();
    const r = await ingestPosEvent(w.orgId, receipt('0003', 'CASSA-1', null), client());
    expect(r.status).toBe('failed');
    expect(await salesCount()).toBe(before);
    const ev = await w.db.from('pos_events').select('status, error_text').eq('organization_id', w.orgId).eq('external_receipt_id', '0003').single();
    expect(ev.data).toMatchObject({ status: 'failed' });
    expect(ev.data?.error_text).toMatch(/manca data e ora di vendita/);
    // Arriva completo (recupero dalla cassa): diventa la vendita, una sola.
    expect(await ingestPosEvent(w.orgId, receipt('0003', 'CASSA-1', at(D(3), '11:00')), client())).toMatchObject({ status: 'created', resumed: true });
    expect(await salesCount()).toBe(before + 1);
  });
});

describe('giorni: oltre 50 scontrini, cambio giorno, chiusura della cassa', () => {
  it('60 scontrini e 2 annulli in un giorno: Analytics somma l\'intero giorno, la lista è paginata a parte', async () => {
    for (let i = 1; i <= 60; i++) {
      const r = await ingestPosEvent(w.orgId, receipt(`Y${String(i).padStart(3, '0')}`, 'CASSA-1', at(D(1), `${String(8 + Math.floor(i / 10)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`)), client());
      expect(r.status, `Y${i}`).toBe('created');
    }
    for (const id of ['Y010', 'Y020']) expect((await ingestPosEvent(w.orgId, reversal(id, 'CASSA-1'), client())).status).toBe('reversed');

    const [day] = await w.site(() => analytics.getSalesDaily(D(1), D(1)));
    expect(day).toMatchObject({ receipts: 60, posReceipts: 60, reversedReceipts: 2, grossAmount: 144, reversedAmount: 4.8, netAmount: 139.2, unitsLinked: 116, coverage: 'unverified' });
    const page1 = await w.site(() => analytics.listSalesForDay(D(1), 50, 0));
    const page2 = await w.site(() => analytics.listSalesForDay(D(1), 50, 50));
    expect(page1).toHaveLength(50);
    expect(page2).toHaveLength(10);
    expect(new Set([...page1, ...page2].map((s) => s.id)).size).toBe(60);
  });

  it('cambio giorno a Roma: lo scontrino delle 00:20 appartiene al giorno nuovo, quello delle 23:50 al vecchio', async () => {
    expect((await ingestPosEvent(w.orgId, receipt('N1', 'CASSA-1', at(D(5), '23:50')), client())).status).toBe('created');
    expect((await ingestPosEvent(w.orgId, receipt('N2', 'CASSA-1', at(D(4), '00:20')), client())).status).toBe('created');
    const days = await w.site(() => analytics.getSalesDaily(D(5), D(4)));
    expect(days.map((d) => [d.day, d.receipts])).toEqual([[D(5), 1], [D(4), 1]]);
  });

  it('la chiusura della cassa rivela lo scontrino mai arrivato; un giorno a zero dichiarato è zero vero', async () => {
    // Ieri la cassa dichiara 61 scontrini: ne sono arrivati 60.
    await recordDayClosure(w.orgId, { provider: 'mipos', store_id: 'CASSA-1', business_day: D(1), receipts_count: 61, total_cents: null, first_receipt: 'Y001', last_receipt: 'Y061' }, client());
    // Sei giorni fa: chiusura a zero. Sette giorni fa: nulla dalla cassa.
    await recordDayClosure(w.orgId, { provider: 'mipos', store_id: 'CASSA-1', business_day: D(6), receipts_count: 0, total_cents: 0, first_receipt: null, last_receipt: null }, client());
    const days = await w.site(() => analytics.getSalesDaily(D(7), D(1)));
    const by = Object.fromEntries(days.map((d) => [d.day, d]));
    expect(by[D(1)]).toMatchObject({ coverage: 'incomplete', closureReceipts: 61, missingReceipts: 1 });
    expect(by[D(6)]).toMatchObject({ coverage: 'complete', receipts: 0, netAmount: 0 });
    expect(by[D(7)]).toMatchObject({ coverage: 'no_data', receipts: 0 });
    expect(by[D(2)]).toMatchObject({ coverage: 'no_data' });
    // La chiusura è idempotente per negozio e giorno: riceverla due volte non la somma.
    await recordDayClosure(w.orgId, { provider: 'mipos', store_id: 'CASSA-1', business_day: D(1), receipts_count: 61, total_cents: null, first_receipt: 'Y001', last_receipt: 'Y061' }, client());
    expect((await w.site(() => analytics.getSalesDaily(D(1), D(1))))[0].closureReceipts).toBe(61);
  });
});

describe('l\'agente legge le vendite con gli stessi aggregati di Analytics', () => {
  it('«Quanto abbiamo venduto ieri?»: 60 scontrini, valore netto, annulli e copertura incompleta dichiarata', async () => {
    const out = await w.chat.say('Quanto abbiamo venduto ieri?');
    expect(out.every((m) => m.type === 'text')).toBe(true);
    const text = body(out);
    const [day] = await w.site(() => analytics.getSalesDaily(D(1), D(1)));
    expect(text).toMatch(/Scontrini: 60 \(2 annullati\)/);
    expect(text).toContain('€139,20 al netto degli annulli');
    expect(text).toContain('€144,00 lordi');
    expect(text).toMatch(/Pezzi venduti: 116/);
    expect(text).toMatch(/Incompleto: Dato parziale: la cassa ne dichiara 1 in più di quelli ricevuti/);
    expect(text).toMatch(/non l'incasso/);
    expect(text).toMatch(/Fonte: scontrini della cassa/);
    // Stesso numero che mostra Analytics, letto adesso.
    expect(day.netAmount).toBe(139.2);
    expect(await openProposals()).toBe(0);
  });

  it('un giorno senza dati non è zero, né in chat né nel riepilogo del periodo', async () => {
    const out = body(await w.chat.say('vendite dell\'altro ieri'));
    expect(out).toMatch(/Senza dati dalla cassa/);
    expect(out).toMatch(/non significa che non si sia venduto/);
    expect(out).not.toMatch(/€0,00/);

    const week = body(await w.chat.say('quanto abbiamo venduto negli ultimi 7 giorni?'));
    const summary = summarizePeriod(await w.site(() => analytics.getSalesDaily(D(6), today)));
    expect(week).toContain(`Scontrini: ${summary.receipts}`);
    expect(week).toMatch(/senza dati dalla cassa: non (?:è contato|sono contati) come zero/);
    expect(week).toMatch(/giorno incompleto|giorni incompleti/);
    expect(week).toMatch(/Confronto non calcolato/);
    for (const caveat of summary.caveats) expect(week).toContain(caveat);
  });

  it('prodotti più venduti e la domanda su un prodotto preciso: quantità, non importi', async () => {
    const top = body(await w.chat.say('cosa si vende di più negli ultimi 7 giorni?'));
    expect(top).toMatch(/1\. Brioche: \d+ pezzi in \d+ scontrini/);
    const one = body(await w.chat.say('quante brioche abbiamo venduto ieri?'));
    expect(one).toMatch(/Brioche: 116 pezzi in 58 scontrini/);
    const none = body(await w.chat.say('quanti cornetti vuoti abbiamo venduto ieri?'));
    expect(none).toMatch(/Cornetti vuoti: nessuna vendita negli scontrini ricevuti/);
  });

  it('«fammi vedere gli scontrini di ieri»: i primi dieci e quanti ne restano, con rinvio ad Analytics', async () => {
    const text = body(await w.chat.say('fammi vedere gli scontrini di ieri'));
    expect(text).toMatch(/Scontrini di ieri[^\n]*: 60, per €139,20 al netto degli annulli/);
    expect(text.match(/^• \d{2}:\d{2} · n\. Y\d{3} \(cassa CASSA-1\)/gm)).toHaveLength(10);
    expect(text).toMatch(/e altri 50: l'elenco completo è nel sito, in Analytics/);
    const next = text.match(/«(scontrini del [\d/]+ pagina 2)»/u)?.[1];
    if (!next) throw new Error('Manca il comando della pagina successiva');
    const second = body(await w.chat.say(next));
    expect(second).toContain('Pagina 2 di 6');
    expect(second).toContain('60, per €139,20');
    expect(second).toContain('e altri 40');
    expect(new Set((text + second).match(/n\. Y\d{3}/gu)).size).toBe(20);
  });

  it('il viewer legge le vendite; nessuna lettura apre una proposta o scrive', async () => {
    const before = await salesCount();
    const moved = await count(w, 'finished_goods_movements');
    expect(body(await viewer.chat.say('quanto abbiamo venduto ieri?'))).toMatch(/Scontrini: 60/);
    expect(body(await baker.chat.say('scontrini di oggi'))).toMatch(/Scontrini di oggi/);
    expect(await salesCount()).toBe(before);
    expect(await count(w, 'finished_goods_movements')).toBe(moved);
    expect(await openProposals()).toBe(0);
  });

  it('nel regime POS «Venduto 2 brioche» risponde con i pezzi che la cassa ha già mandato oggi', async () => {
    expect((await ingestPosEvent(w.orgId, receipt('T001', 'CASSA-1', new Date().toISOString(), { lines: [{ pos_item_id: 'PLU-BRI', pos_item_name: 'Brioche', quantity: 4, unit_price_cents: 120 }], total_cents: 480 }), client())).status).toBe('created');
    const out = body(await w.chat.say('Venduto 2 brioche'));
    expect(out).toMatch(/Oggi dalla cassa è arrivato 1 scontrino/);
    expect(out).toMatch(/Brioche: 4 pezzi negli scontrini di oggi/);
  });
});

describe('ricollegare un prodotto: tutti gli scontrini, non i primi 25', () => {
  it('30 scontrini con un codice non collegato si ricollegano tutti quando il prodotto viene collegato', async () => {
    for (let i = 1; i <= 30; i++) {
      const r = await ingestPosEvent(w.orgId, receipt(`C${String(i).padStart(3, '0')}`, 'CASSA-1', at(D(8), `09:${String(i).padStart(2, '0')}`), {
        lines: [{ pos_item_id: 'PLU-COR', pos_item_name: 'Cornetto', quantity: 1, unit_price_cents: 110 }], total_cents: 110,
      }), client());
      expect(r).toMatchObject({ status: 'created', unlinked: ['PLU-COR'] });
    }
    const unlinkedBefore = await count(w, 'sale_lines', (q) => q.eq('status', 'unlinked'));
    expect(unlinkedBefore).toBeGreaterThanOrEqual(30);
    await w.site(() => pos.upsertPosMapping({ source: 'pos:mipos', posItemId: 'PLU-COR', posItemName: 'Cornetto', recipeId: w.recipes.cornetti, portionsPerUnit: 1 }));
    const result = await w.site(() => pos.relinkEventsForRef('pos:mipos', 'PLU-COR'));
    expect(result).toMatchObject({ scanned: 30, relinked: 30, failures: 0 });
    expect(await count(w, 'sale_lines', (q) => q.eq('status', 'unlinked'))).toBe(unlinkedBefore - 30);
    // Rifarlo non scala una seconda volta.
    expect(await w.site(() => pos.relinkEventsForRef('pos:mipos', 'PLU-COR'))).toMatchObject({ scanned: 0, relinked: 0 });
  });
});

// ── 107: aliquota IVA e importo di riga dello scontrino ────────────────────────
describe('IVA sugli scontrini della cassa (107)', () => {
  it('aliquota della cassa se la comunica, altrimenti quella della ricetta; senza nessuna delle due resta non nota', async () => {
    expect((await w.db.from('recipes').update({ vat_rate: 10 }).eq('id', w.recipes.brioche)).error).toBeNull();
    const r = await ingestPosEvent(w.orgId, receipt('IVA-0001', 'CASSA-1', at(D(2), '08:30'), {
      total_cents: 700,
      lines: [
        { pos_item_id: 'PLU-BRI', pos_item_name: 'Brioche al banco', quantity: 3, unit_price_cents: 120, vat_rate: 22 },
        { pos_item_id: 'PLU-BRI', pos_item_name: 'Brioche', quantity: 2, unit_price_cents: 120 },
        { pos_item_id: 'PLU-IGNOTO', pos_item_name: 'Articolo senza ricetta', quantity: 1, unit_price_cents: 100 },
      ],
    }), client());
    expect(r.status).toBe('created');
    const { data: sale } = await w.db.from('sales').select('id').eq('organization_id', w.orgId).like('external_sale_id', '%IVA-0001%').single();
    const { data: lines, error } = await w.db.from('sale_lines').select('product_name_snapshot, vat_rate, vat_source, line_amount, recipe_id').eq('sale_id', sale!.id).order('sort_order');
    expect(error).toBeNull();
    expect(lines!.map((l) => [l.product_name_snapshot, l.vat_rate === null ? null : Number(l.vat_rate), l.vat_source, l.line_amount === null ? null : Number(l.line_amount)])).toEqual([
      ['Brioche al banco', 22, 'pos', 3.6],        // la cassa dice 22: vale la cassa, non il 10 della ricetta
      ['Brioche', 10, 'recipe', 2.4],              // la cassa tace: aliquota della ricetta, dichiarata come tale
      ['Articolo senza ricetta', null, null, 1],   // né cassa né ricetta: non nota, mai presunta
    ]);
  });

  it('cambiare poi l’aliquota della ricetta non riscrive gli scontrini già registrati', async () => {
    expect((await w.db.from('recipes').update({ vat_rate: 4 }).eq('id', w.recipes.brioche)).error).toBeNull();
    const { data: sale } = await w.db.from('sales').select('id').eq('organization_id', w.orgId).like('external_sale_id', '%IVA-0001%').single();
    const { data: lines } = await w.db.from('sale_lines').select('vat_rate').eq('sale_id', sale!.id).order('sort_order');
    expect(lines!.map((l) => (l.vat_rate === null ? null : Number(l.vat_rate)))).toEqual([22, 10, null]);
  });
});

it('il reso parziale non annulla lo scontrino nemmeno con Riprova', async () => {
  const r = { ...reversal('0001', 'CASSA-2'), reversal_scope: 'review' as const, total_cents: 120 };
  expect((await ingestPosEvent(w.orgId, r, client())).status).toBe('failed');
  const ev = (await w.site(() => pos.listPosEvents('failed'))).find(e => e.eventType === 'reversal' && e.externalStoreId === 'CASSA-2');
  expect(ev?.errorText).toMatch(/Reso da verificare/);
  await expect(w.site(() => pos.replayPosEvent(ev!.id))).rejects.toThrow(/Reso da verificare/);
  const original = await w.db.from('sales').select('status,total_amount').eq('organization_id', w.orgId)
    .eq('external_sale_id','0001').eq('external_store_id','CASSA-2').single();
  expect(original.data).toMatchObject({ status: 'processed', total_amount: 3.6 });
});
