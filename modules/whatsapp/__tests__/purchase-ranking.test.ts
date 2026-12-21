import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getPurchaseHistory, purchasePeriod, type PurchasePeriod } from '@/modules/documents/purchase-history';
import { purchaseHistory } from '../handlers/purchase-history';
import { CATALOG, TODAY } from './fixtures';

const db = vi.hoisted(() => ({ client: vi.fn(), session: vi.fn() }));
vi.mock('@/modules/identity/service', () => ({ requireSession: db.session }));
vi.mock('@/lib/supabase/server', () => ({ createClient: db.client }));

const ctx = { channel: 'telegram' as const, today: TODAY, now: new Date(TODAY), catalog: CATALOG,
  source: null, requestKey: 'sintetico', userId: 'owner', organizationId: 'sede' };
const [a, b, c] = CATALOG.suppliers;
const period: PurchasePeriod = { from: '2026-03-01', to: '2026-03-31', basis: 'delivery', rank: 'frequency' };
type Row = Record<string, string | number | null>;
const doc = (id: string, supplier: string | null, subtotal: number | null, changes: Row = {}): Row => ({
  id, supplier_id: supplier, organization_id: ctx.organizationId, subtotal_amount: subtotal,
  delivery_date: period.from, document_date: period.to, document_type: 'delivery_note',
  twin_relation: null, twin_document_id: null, einvoice: null, ...changes,
});
const correction = (id: string) => ({ twin_document_id: id, twin_relation: 'correction' });

function archive(rows: Row[]) {
  db.client.mockResolvedValue({
    from(table: string) {
      expect(table).toBe('commercial_documents');
      let matches = rows;
      let columns: string[];
      const results = () => ({ error: null, data: matches.map(r => Object.fromEntries(columns.map(k => [k, r[k]]))) });
      return {
        select(s: string) { columns = s.split(',').map(k => k.trim()); return this; },
        eq(key: string, v: string) { matches = matches.filter(r => r[key] === v); return this; },
        gte(key: string, v: string) { matches = matches.filter(r => typeof r[key] === 'string' && r[key] >= v); return this; },
        lte(key: string, v: string) { matches = matches.filter(r => typeof r[key] === 'string' && r[key] <= v); return this; },
        is(key: string, v: null) { matches = matches.filter(r => r[key] === v); return this; },
        in(key: string, ids: string[]) { matches = matches.filter(r => ids.includes(String(r[key]))); return this; },
        not(key: string) { matches = matches.filter(r => r[key] != null); return results(); },
        order() { return this; },
        range() { return results(); },
      };
    },
  });
}

const text = async (extra: Partial<PurchasePeriod> = {}) => JSON.stringify(await purchaseHistory.answer({ ...period, ...extra }, ctx));

beforeEach(() => {
  vi.clearAllMocks();
  db.session.mockResolvedValue({ ...ctx, role: 'owner' });
});

describe('Classifica acquisti per fornitore', () => {
  it('ricalcola frequenza e media sui DDT distinti dopo le correzioni. Non conta le date mancanti', async () => {
    archive([
      doc('1', a.id, 1000), doc('2', b.id, 7.5, correction('1')), doc('3', b.id, 12.51, { twin_relation: 'distinct', twin_document_id: '2' }),
      doc('4', a.id, 80), doc('5', a.id, 440, { delivery_date: null }), doc('6', a.id, 620, { organization_id: 'altra' }),
      doc('7', a.id, 3), doc('8', a.id, 1, { ...correction('7'), delivery_date: '2026-04-30' }),
    ]);
    const result = await getPurchaseHistory(period);
    expect(result.delivery).toEqual({ count: 3, cents: 10001, undated: 1, missing: 0 });
    expect(result.suppliers).toContainEqual({ supplierId: b.id, count: 2, cents: 2001, missing: 0 });
    expect(await text()).toContain(b.name + ' · 2 DDT · imponibile 20,01 € · media per consegna 10,01 €');
    expect(await text({ rank: 'amount' })).toContain(a.name + ' · 1 DDT');
  });

  it('ordina per imponibile fatturato, conserva la fattura elettronica e calcola la quota sul totale', async () => {
    const invoice = { document_type: 'invoice' };
    archive([
      doc('1', a.id, 4, invoice), doc('2', b.id, 4, invoice), doc('3', b.id, 8, invoice),
      doc('4', c.id, 9, { ...invoice, einvoice: 'presente' }), doc('5', c.id, 1200, { ...invoice, ...correction('4') }),
      doc('6', a.id, 400), doc('7', c.id, 120, { document_type: 'credit_note' }),
    ]);
    const answer = await text({ rank: 'amount', maxRows: 2, basis: 'invoice' });
    expect(answer).toContain('4 fatture per data del documento · imponibile 25,00 €');
    expect(answer.indexOf(b.name)).toBeLessThan(answer.indexOf(c.name));
    expect(answer).not.toContain(a.name);
    expect(answer).toContain('totale · 84%');
  });

  it('in caso di parità segnala il criterio alfabetico anche con una sola posizione', async () => {
    archive([doc('1', b.id, 0), doc('2', a.id, 0)]);
    const answer = await text();
    expect(answer).toContain('2 fornitori a pari merito');
    expect(answer).toContain(a.name);
    expect(answer).toContain('totale non calcolabile');
  });

  it('conserva il conteggio se manca un imponibile e non tratta l’assenza del fornitore come un nominativo', async () => {
    archive([doc('1', b.id, null), doc('2', b.id, 3)]);
    expect(await text()).toContain('media per consegna non calcolabile');
    expect(await text({ rank: 'amount' })).toContain('Mancano imponibili');
    archive([doc('1', null, 30)]);
    expect(await text()).toContain('senza un fornitore identificabile');
  });

  it('rifiuta duplicati e due rettifiche dello stesso originale su rami diversi', async () => {
    archive([doc('1', a.id, 1), doc('1', b.id, 2)]);
    await expect(getPurchaseHistory(period)).rejects.toMatchObject({ code: 'BUSINESS_RULE_ERROR' });
    archive([doc('1', a.id, 1), doc('2', a.id, 2, correction('1')), doc('3', a.id, 3, correction('1')),
      doc('4', a.id, 4, correction('2')), doc('5', b.id, 5, correction('3'))]);
    await expect(getPurchaseHistory(period)).rejects.toThrow('più correzioni');
  });

  it('nega una classifica su due basi, un fornitore, limiti incoerenti e ruoli non autorizzati', async () => {
    for (const options of [{ basis: 'both' }, { supplierId: 'a8781bb5-937a-45b0-9300-58fa33e92ef8' },
      { maxRows: 0 }, { maxRows: 11 }, { rank: undefined, maxRows: 2 }])
      expect(purchasePeriod.safeParse({ ...period, ...options }).success).toBe(false);
    db.session.mockResolvedValue({ ...ctx, role: 'viewer' });
    await expect(getPurchaseHistory(period)).rejects.toMatchObject({ code: 'FORBIDDEN_ERROR' });
    expect(db.client).not.toHaveBeenCalled();
  });
});
