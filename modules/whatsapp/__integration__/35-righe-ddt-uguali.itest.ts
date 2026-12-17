// DDT con DUE righe dalla stessa descrizione, quantità e prezzi diversi: ogni riga resta la sua dalla lettura del
// documento fino alla pagina (servizio `getDocument`, lo stesso della pagina /documents/[id]), anche dopo che una riga
// è stata riscritta (l'abbinamento la sposta in fondo alla tabella) e dopo una nuova lettura («ricarico la pagina»).
// Prima della correzione le righe di un documento nascevano tutte con lo stesso `created_at` e, fra pari, Postgres le
// restituiva in ordine FISICO: dopo un aggiornamento la sequenza del foglio cambiava (causa dell'intermittenza del
// file 16). Solo dati sintetici, trascrittore finto.
import { beforeAll, describe, expect, it } from 'vitest';
import { getDocument } from '@/modules/documents/service';
import { insertDocument, patchLineMatch } from '@/modules/documents/repository';
import { COLUMNS_HEADER, columnsDeliveredToday } from '../__tests__/ddt-columns.fixture';
import { body, buttonsOf, createWorld, stockOf, verbId, type World } from './world';

let w: World;
beforeAll(async () => { w = await createWorld('ddtdup'); });

// Prezzo, sconto e importo come stampati: 5 × 9,20 −10% = 41,40; 3 × 9,80 −10% = 26,46.
const ROWS = [
  '5501 | BURRO PANETTO CONFEZIONE DA 1 | 5 | KG | 5.00 | | 9.20000 | -10.00 | 41.40',
  'ZUC0055 | ZUCCHERO SEMOLATO - SACCO KG10 | 1 | KG | 10.0 | 30/06/2028 | 1.10000 | -5.00 | 10.45',
  '5501 | BURRO PANETTO CONFEZIONE DA 1 | 3 | KG | 3.00 | | 9.80000 | -10.00 | 26.46',
];
// La sequenza del foglio, con i duplicati.
const SHEET = [
  { description: 'BURRO PANETTO CONFEZIONE DA 1', quantity: 5, unit: 'kg', unitPrice: 8.28, lineTotal: 41.4 },
  { description: 'ZUCCHERO SEMOLATO - SACCO KG10', quantity: 10, unit: 'kg', unitPrice: 1.045, lineTotal: 10.45 },
  { description: 'BURRO PANETTO CONFEZIONE DA 1', quantity: 3, unit: 'kg', unitPrice: 8.82, lineTotal: 26.46 },
];
type Shown = { id: string; description: string; quantity: number | null; unit: string | null; unitPrice: number | null; lineTotal: number | null; ingredientProductId: string | null };
/** Le righe come le mostra la pagina, nell'ordine della pagina. */
const page = async (documentId: string): Promise<Shown[]> => (await w.site(() => getDocument(documentId))).lines.map((l) => ({
  id: l.id, description: l.description, quantity: l.quantity, unit: l.unit,
  unitPrice: l.unitPrice === null ? null : Number(l.unitPrice), lineTotal: l.lineTotal === null ? null : Number(l.lineTotal),
  ingredientProductId: l.ingredientProductId,
}));
const content = (lines: Shown[]) => lines.map(({ description, quantity, unit, unitPrice, lineTotal }) => ({ description, quantity, unit, unitPrice, lineTotal }));
/** Il contenuto come multinsieme: stesso elenco, duplicati compresi, a prescindere dall'ordine. */
const multiset = (lines: ReturnType<typeof content>) => lines.map((l) => JSON.stringify(l)).sort();

/**
 * Una tabella usata: altre righe riempiono la pagina del database dove stanno quelle del DDT. Così l'aggiornamento
 * successivo non può restare al suo posto (aggiornamento HOT) e la riga riscritta finisce in fondo, come accade in
 * produzione su una tabella viva. Senza questo passo un DDT appena salvato su uno stack vuoto nasconde il difetto.
 */
const crowd = (n = 200) => w.site(() => insertDocument({
  organizationId: w.orgId, supplierId: null, purchaseOrderId: null, marketplaceOrderId: null, documentType: 'delivery_note',
  documentNumber: `riempimento-${Date.now()}`, documentDate: '2026-11-28', dueDate: null, totalAmount: null, notes: 'Riempimento sintetico.',
  uploadedByOrgId: w.orgId,
}, Array.from({ length: n }, (_, i) => ({ orderLineItemId: null, ingredientProductId: null, description: `RIGA DI RIEMPIMENTO ${i}`, quantity: 1, unit: 'kg' as const, unitPrice: null }))));

describe('DDT con due righe uguali per descrizione', () => {
  let documentId: string;
  let shown: Shown[];

  it('lettura e archivio: tutte le righe, duplicati compresi, ciascuna con quantità, unità e prezzo suoi, nella sequenza del foglio', async () => {
    const out = await w.chat.photo({ text: columnsDeliveredToday({ number: '7701', header: COLUMNS_HEADER, rows: ROWS, total: '78,31' }), issues: [] }, 'archivia');
    console.info(`\n── lettura ──\n${body(out)}\n── fine ──`);
    // La chat elenca le righe nell'ordine del foglio, le due del burro con la loro quantità.
    expect(body(out)).toMatch(/• BURRO PANETTO CONFEZIONE DA 1: 5 kg · 5501\n• ZUCCHERO SEMOLATO - SACCO KG10: 10 kg · ZUC0055\n• BURRO PANETTO CONFEZIONE DA 1: 3 kg · 5501/u);
    expect(body(out)).toMatch(/Prezzi netti di tutte le 3 righe: somma 78,31 €, come il totale del documento\./u);
    await w.chat.tap(verbId(out, 'confirm'));
    const { data, error } = await w.db.from('commercial_documents').select('id').eq('organization_id', w.orgId).eq('document_number', '7701').single();
    if (error) throw new Error(error.message);
    documentId = data.id;
    shown = await page(documentId);
    expect(multiset(content(shown))).toEqual(multiset(SHEET));
    expect(content(shown)).toEqual(SHEET);
    // La causa, in modo deterministico: ogni riga ha un istante suo, crescente nella sequenza del foglio. Prima della
    // correzione erano tutti uguali, e la sequenza dipendeva dalla posizione fisica delle righe.
    const { data: stamps } = await w.db.from('document_line_items').select('id, created_at').eq('document_id', documentId);
    const at = new Map((stamps ?? []).map((r) => [r.id, Date.parse(r.created_at)]));
    const times = shown.map((l) => at.get(l.id) ?? NaN);
    expect(times.every((t, i) => i === 0 || t > times[i - 1])).toBe(true);
  });

  it('riscrivere la PRIMA riga (abbinamento) non cambia la sequenza né i valori, anche a pagina ricaricata', async () => {
    const [first] = shown;
    await crowd();
    await w.site(() => patchLineMatch(first.id, { orderLineItemId: null, ingredientProductId: w.ingredients.burro, quantityVariance: null, priceVariance: null, matchedAt: new Date().toISOString() }));
    const again = await page(documentId);
    expect(again.map((l) => l.id)).toEqual(shown.map((l) => l.id));
    expect(content(again)).toEqual(SHEET);
    expect(again[0].ingredientProductId).toBe(w.ingredients.burro);
    expect(again[2].ingredientProductId).toBeNull();
  });

  it('modificare la SECONDA riga del burro lascia intatta la prima, anche dopo una nuova lettura', async () => {
    const before = await page(documentId);
    const second = before[2];
    await crowd();
    await w.site(() => patchLineMatch(second.id, { orderLineItemId: null, ingredientProductId: null, quantityVariance: -1, priceVariance: 0.5, matchedAt: new Date().toISOString() }));
    const after = await page(documentId);
    const reloaded = await page(documentId);
    for (const view of [after, reloaded]) {
      expect(view.map((l) => l.id)).toEqual(before.map((l) => l.id));
      expect(view[0]).toEqual(before[0]);
      expect(content(view)).toEqual(SHEET);
    }
    const { data } = await w.db.from('document_line_items').select('id, quantity_variance, price_variance').eq('document_id', documentId);
    const variances = new Map((data ?? []).map((r) => [r.id, [r.quantity_variance === null ? null : Number(r.quantity_variance), r.price_variance === null ? null : Number(r.price_variance)]]));
    expect(variances.get(before[0].id)).toEqual([null, null]);
    expect(variances.get(second.id)).toEqual([-1, 0.5]);
  });
});

// Lo stesso foglio come merce arrivata: riepilogo, correzione della SECONDA riga del burro, conferma, righe del
// ricevimento (sort_order) e magazzino, lette due volte.
describe('DDT con due righe uguali per descrizione: ricevimento e correzione', () => {
  const ARRIVED = 'è arrivato tutto come da ddt';
  const receiptLines = async (receiptId: string) => {
    const { data, error } = await w.db.from('purchase_receipt_lines').select('id, raw_product_name, qty_received, qty_documented, unit')
      .eq('receipt_id', receiptId).order('sort_order');
    if (error) throw new Error(error.message);
    return (data as { id: string; raw_product_name: string; qty_received: number; qty_documented: number | null; unit: string }[])
      .map((l) => ({ ...l, qty_received: Number(l.qty_received), qty_documented: l.qty_documented === null ? null : Number(l.qty_documented) }));
  };

  it('riepilogo a righe separate; «riga 3: 2 kg» cambia solo la terza; per nome chiede quale; alla conferma ogni riga è la sua', async () => {
    const stock = (await stockOf(w, w.ingredients.burro)) ?? 0;
    const opening = await w.chat.photo({ text: columnsDeliveredToday({ number: '7702', header: COLUMNS_HEADER, rows: ROWS, total: '78,31' }), issues: [] }, ARRIVED);
    expect(buttonsOf(opening).buttons[0].title).toBe('Apri pratica');
    expect(await stockOf(w, w.ingredients.burro)).toBe(stock);
    const asked = await w.chat.tap(verbId(opening, 'confirm'));
    // Dopo il tocco si sceglie il collegamento una volta per le tre righe.
    expect(body(asked)).toMatch(/• r\.1 Burro panetto confezione da 1 → «Burro» \(kg\)\n• r\.2 Zucchero semolato - sacco kg10 → «Zucchero» \(kg\)\n• r\.3 Burro panetto confezione da 1 → «Burro» \(kg\)/u);
    let summary = await w.chat.tap(buttonsOf(asked).buttons.find((b) => b.title === 'Sì, sono quelli')!.id);
    for (let i = 0; i < 10 && buttonsOf(summary).buttons.some((b) => b.title === 'Salva'); i++) summary = await w.chat.tap(verbId(summary, 'confirm'));
    expect(body(summary)).toMatch(/• r\.1 Burro · 5 kg\n• r\.2 Zucchero · 10 kg[^\n]*\n• r\.3 Burro · 3 kg\n/u);
    const fixed = await w.chat.say('riga 3: 2 kg');
    console.info(`\n── riga 3: 2 kg ──\n${body(fixed)}\n── fine ──`);
    expect(body(fixed)).toMatch(/• r\.1 Burro · 5 kg\n/u);
    expect(body(fixed)).toMatch(/• r\.2 Zucchero · 10 kg[^\n]*\n/u);
    expect(body(fixed)).toMatch(/• r\.3 Burro · 2 kg — arrivati 2 kg su 3 kg del DDT/u);
    // Con due righe del burro, la correzione per nome non sceglie da sola.
    const byName = await w.chat.say('del burro ne sono arrivati 4 kg');
    expect(body(byName)).toMatch(/Più righe del DDT corrispondono[\s\S]*1\. Burro panetto confezione da 1\n3\. Burro panetto confezione da 1[\s\S]*Non ho cambiato nulla\./iu);
    await w.chat.tap(verbId(fixed, 'confirm'));
    const { data, error } = await w.db.from('purchase_receipts').select('id').eq('organization_id', w.orgId).eq('ddt_number', '7702').single();
    if (error) throw new Error(error.message);
    for (let read = 0; read < 2; read++) {
      const lines = await receiptLines(data.id);
      expect(lines.map((l) => [l.raw_product_name, l.qty_received, l.unit])).toEqual([
        ['BURRO PANETTO CONFEZIONE DA 1', 5, 'kg'], ['ZUCCHERO SEMOLATO - SACCO KG10', 10, 'kg'], ['BURRO PANETTO CONFEZIONE DA 1', 2, 'kg'],
      ]);
      expect(await stockOf(w, w.ingredients.burro)).toBeCloseTo(stock + 7, 6);
    }
    // Il documento conserva la sequenza del foglio e le sue quantità (l'arrivo non le cambia). In questo percorso i
    // prezzi del DDT non si salvano sulle righe: com'è anche sulla base.
    const { data: doc } = await w.db.from('commercial_documents').select('id').eq('organization_id', w.orgId).eq('document_number', '7702').single();
    expect((await page((doc as { id: string }).id)).map((l) => [l.description, l.quantity, l.unit])).toEqual(SHEET.map((l) => [l.description, l.quantity, l.unit]));
  });
});
