import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import { miposAdapter } from '../adapters/mipos';

// 062: la chiave arriva dalla CONFIG risolta (segreto per config), non dall'env.
const SECRET = 'test-secret-123';

const sign = (body: string) => crypto.createHmac('sha256', SECRET).update(body, 'utf8').digest('hex');

const salePayload = {
  type: 'receipt.created',
  receipt: {
    id: 'RCP-100',
    store_id: 'STORE-1',
    created_at: '2026-06-23T10:00:00Z',
    total_cents: 480,
    items: [
      { sku: 'PLU-1', name: 'Cornetto', quantity: 2, unit_price_cents: 120 },
      { sku: 'PLU-2', name: 'Torta', quantity: 1, unit_price_cents: 240 },
    ],
  },
};

describe('miposAdapter.verifySignature (HMAC-SHA256)', () => {
  it('firma valida → true', () => {
    const body = JSON.stringify(salePayload);
    expect(miposAdapter.verifySignature(body, sign(body), SECRET)).toBe(true);
  });
  it('accetta il prefisso sha256=', () => {
    const body = JSON.stringify(salePayload);
    expect(miposAdapter.verifySignature(body, `sha256=${sign(body)}`, SECRET)).toBe(true);
  });
  it('corpo manomesso → false', () => {
    const body = JSON.stringify(salePayload);
    expect(miposAdapter.verifySignature(`${body} `, sign(body), SECRET)).toBe(false);
  });
  it('header firma assente → false', () => {
    expect(miposAdapter.verifySignature('{}', null, SECRET)).toBe(false);
  });
});

describe('miposAdapter.verifySignature — chiave per config (062)', () => {
  it('firma con la chiave di UN\'ALTRA config → false', () => {
    const body = JSON.stringify(salePayload);
    expect(miposAdapter.verifySignature(body, sign(body), 'altra-chiave')).toBe(false);
  });
  it('chiave vuota → false (mai accettare senza chiave)', () => {
    const body = JSON.stringify(salePayload);
    expect(miposAdapter.verifySignature(body, sign(body), '')).toBe(false);
  });
});

describe('miposAdapter.peekRouting', () => {
  it('legge store/merchant dal receipt annidato o dalla radice', () => {
    expect(miposAdapter.peekRouting(salePayload)).toEqual({ storeId: 'STORE-1', merchantCode: null });
    expect(miposAdapter.peekRouting({ store_id: 7, merchant_code: 'M1' })).toEqual({ storeId: '7', merchantCode: 'M1' });
  });
  it('payload strano → null, nessuna eccezione', () => {
    expect(miposAdapter.peekRouting(null)).toEqual({ storeId: null, merchantCode: null });
    expect(miposAdapter.peekRouting({ receipt: 'x' })).toEqual({ storeId: null, merchantCode: null });
  });
});

describe('miposAdapter.parsePayload', () => {
  it('sale → IncomingSale corretta', () => {
    const r = miposAdapter.parsePayload(salePayload);
    expect(r.external_receipt_id).toBe('RCP-100');
    expect(r.provider).toBe('mipos');
    expect(r.is_reversal).toBe(false);
    expect(r.store_id).toBe('STORE-1');
    expect(r.total_cents).toBe(480);
    expect(r.lines).toEqual([
      { pos_item_id: 'PLU-1', pos_item_name: 'Cornetto', quantity: 2, unit_price_cents: 120, vat_rate: null },
      { pos_item_id: 'PLU-2', pos_item_name: 'Torta', quantity: 1, unit_price_cents: 240, vat_rate: null },
    ]);
  });

  it('107 — aliquota IVA della riga: letta se la cassa la comunica (vat_rate, tax_rate, vat_percent), mai presunta', () => {
    const r = miposAdapter.parsePayload({ type: 'receipt.closed', receipt: { id: 'RCP-IVA', items: [
      { plu: 'A', name: 'Cornetto', qty: 2, price_cents: 120, vat_rate: 10 },
      { plu: 'B', name: 'Pane', qty: 1, price_cents: 300, tax_rate: 4 },
      { plu: 'C', name: 'Acqua', qty: 1, price_cents: 100, vat_percent: 22 },
      { plu: 'D', name: 'Senza', qty: 1, price_cents: 100 },
      { plu: 'E', name: 'Assurda', qty: 1, price_cents: 100, vat_rate: 250 },
      { plu: 'F', name: 'Nulla', qty: 1, price_cents: 100, vat_rate: null },
      { plu: 'G', name: 'Testo', qty: 1, price_cents: 100, vat_rate: '10' },
      { plu: 'H', name: 'Vuota', qty: 1, price_cents: 100, vat_rate: '' },
    ] } });
    expect(r.lines.map((l) => l.vat_rate)).toEqual([10, 4, 22, null, null, null, 10, null]);
  });

  it('void/refund → is_reversal true', () => {
    const r = miposAdapter.parsePayload({ type: 'receipt.voided', receipt: { id: 'RCP-100', items: [] } });
    expect(r.is_reversal).toBe(true);
    expect(r.external_receipt_id).toBe('RCP-100');
  });

  it('campi piatti + alias (plu/qty/price_cents) tollerati', () => {
    const r = miposAdapter.parsePayload({
      type: 'sale',
      id: 'RCP-9',
      items: [{ plu: 'X', name: 'Y', qty: 3, price_cents: 50 }],
    });
    expect(r.external_receipt_id).toBe('RCP-9');
    expect(r.lines[0]).toEqual({ pos_item_id: 'X', pos_item_name: 'Y', quantity: 3, unit_price_cents: 50, vat_rate: null });
  });

  it('id ricevuta mancante → errore', () => {
    expect(() => miposAdapter.parsePayload({ type: 'sale', items: [] })).toThrow();
  });
});

// ── Reduction System (ADR 015): un campo che manca non diventa zero né «adesso» ──
import { incomingSaleGaps } from '../adapter';

describe('miposAdapter: campi mancanti e chiusura giornaliera', () => {
  it('scontrino completo: nessuna lacuna, importo e negozio letti', () => {
    const sale = miposAdapter.parsePayload(salePayload);
    expect(incomingSaleGaps(sale)).toEqual([]);
    expect(sale).toMatchObject({ store_id: 'STORE-1', total_cents: 480, sold_at: '2026-06-23T10:00:00Z' });
  });

  it('senza data: la data NON diventa quella di ricezione', () => {
    const sale = miposAdapter.parsePayload({ type: 'receipt.created', receipt: { ...salePayload.receipt, created_at: undefined } });
    expect(sale.sold_at).toBeNull();
    expect(incomingSaleGaps(sale)).toContain('data e ora di vendita');
  });

  it('senza totale: l\'importo resta sconosciuto, non zero', () => {
    const sale = miposAdapter.parsePayload({ type: 'receipt.created', receipt: { ...salePayload.receipt, total_cents: undefined } });
    expect(sale.total_cents).toBeNull();
    // L'importo mancante non impedisce di registrare la vendita: le righe ci sono.
    expect(incomingSaleGaps(sale)).toEqual([]);
  });

  it('riga senza quantità: lacuna dichiarata, non «1» e non «0»', () => {
    const sale = miposAdapter.parsePayload({ type: 'receipt.created', receipt: { ...salePayload.receipt, items: [{ sku: 'PLU-1', name: 'Cornetto', unit_price_cents: 120 }] } });
    expect(sale.lines[0].quantity).toBeNull();
    expect(incomingSaleGaps(sale)).toEqual(['quantità di una riga']);
  });

  it('scontrino senza righe: lacuna dichiarata', () => {
    const sale = miposAdapter.parsePayload({ type: 'receipt.created', receipt: { ...salePayload.receipt, items: [] } });
    expect(incomingSaleGaps(sale)).toEqual(['righe degli articoli']);
  });

  it('chiusura giornaliera: giorno, cassa, numero di scontrini e totale', () => {
    expect(miposAdapter.parseDayClosure({ type: 'day_closure', closure: { store_id: 'STORE-1', business_day: '2026-06-23', receipts_count: 61, total_cents: 30510, first_receipt: 'RCP-1', last_receipt: 'RCP-61' } }))
      .toEqual({ provider: 'mipos', store_id: 'STORE-1', business_day: '2026-06-23', receipts_count: 61, total_cents: 30510, first_receipt: 'RCP-1', last_receipt: 'RCP-61' });
    // Zero scontrini è un dato vero: una giornata chiusa senza vendite.
    expect(miposAdapter.parseDayClosure({ type: 'z_report', closure: { business_day: '2026-06-24', receipts_count: 0 } }))
      .toMatchObject({ receipts_count: 0, total_cents: null, store_id: null });
  });

  it('uno scontrino non è una chiusura; una chiusura senza numero di scontrini è rifiutata', () => {
    expect(miposAdapter.parseDayClosure(salePayload)).toBeNull();
    expect(() => miposAdapter.parseDayClosure({ type: 'day_closure', closure: { business_day: '2026-06-23' } })).toThrow();
    expect(() => miposAdapter.parseDayClosure({ type: 'day_closure', closure: { business_day: '2026-06-23', receipts_count: -1 } })).toThrow();
  });
});

describe('ambito degli storni', () => {
  it.each(['receipt.refund', 'receipt.partial_void', 'reso', 'return', 'rimborso'])('chiede una verifica per %s', type => {
    expect(miposAdapter.parsePayload({type, id: 'R'})).toMatchObject({ is_reversal: true, reversal_scope: 'review' });
  });
  it('solo un annullamento senza righe, importi o indizi di reso è integrale', () => {
    const event = { type: 'receipt.voided', id: 'R' };
    expect(miposAdapter.parsePayload(event).reversal_scope).toBe('full');
    for (const patch of [{ partial: true }, { items: [{ sku: 'A', qty: 1 }] }, { total_cents: 90 }]) {
      expect(miposAdapter.parsePayload({ ...event, ...patch }).reversal_scope).toBe('review');
    }
  });
});
