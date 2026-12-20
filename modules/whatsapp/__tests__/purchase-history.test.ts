import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getPurchaseHistory, purchasePeriod, type PurchasePeriod } from '@/modules/documents/purchase-history';
import { purchaseHistory } from '../handlers/purchase-history';
import { CATALOG, TODAY } from './fixtures';

const db = vi.hoisted(() => ({ session: vi.fn(), client: vi.fn() }));
vi.mock('@/modules/identity/service', () => ({ requireSession: db.session }));
vi.mock('@/lib/supabase/server', () => ({ createClient: db.client }));

const supplierId = 'affa127e-b391-4216-8d75-958a87479ef3';
const ctx = {
  userId: 'owner-a', organizationId: 'a', channel: 'telegram' as const,
  today: TODAY, now: new Date(TODAY), source: null, requestKey: 'fixture',
  catalog: { ...CATALOG, suppliers: [{ ...CATALOG.suppliers[0], id: supplierId }] },
};
const month: PurchasePeriod = { from: '2026-10-01', to: '2026-10-31', basis: 'delivery' };
type Row = Record<string, string | number | null>;
function doc(id: string, extra: Row = {}): Row {
  return {
    id, organization_id: 'a', supplier_id: supplierId, document_type: 'delivery_note',
    delivery_date: '2026-10-01', document_date: '2026-09-30', updated_at: '2026-12-20',
    subtotal_amount: 0.1, twin_relation: null, twin_document_id: null, einvoice: null, ...extra,
  };
}

// La fonte viene interrogata tramite il client della persona. Anche le correzioni
// devono filtrare la sede. Il mock non filtra in automatico né applica RLS.
function archive(rows: Row[], badPage = false) {
  const ranges: number[] = [];
  db.client.mockResolvedValue({
    from(table: string) {
      expect(table).toBe('commercial_documents');
      let items = [...rows];
      let fields: string[] = [];
      const read = () => items.map(row => Object.fromEntries(fields.map(k => [k, row[k]])));
      return {
        select(s: string) { fields = s.split(', '); return this; },
        eq(k: string, v: string) { items = items.filter(r => r[k] === v); return this; },
        gte(k: string, v: string) { items = items.filter(r => typeof r[k] === 'string' && r[k] >= v); return this; },
        lte(k: string, v: string) { items = items.filter(r => typeof r[k] === 'string' && r[k] <= v); return this; },
        is(k: string, v: null) { items = items.filter(r => r[k] === v); return this; },
        in(k: string, vs: string[]) { items = items.filter(r => vs.includes(String(r[k]))); return this; },
        not(k: string, op: string, v: null) {
          expect(op).toBe('is');
          items = items.filter(r => r[k] !== v);
          return { data: read(), error: null };
        },
        order(k: string) { items.sort((a, b) => String(a[k]).localeCompare(String(b[k]))); return this; },
        range(start: number, end: number) {
          ranges.push(start);
          if (badPage && start) return { error: { code: 'PGRST000', message: 'server' }, data: null };
          return { data: read().slice(start, end + 1), error: null };
        },
      };
    },
  });
  return ranges;
}

beforeEach(() => {
  vi.resetAllMocks();
  db.session.mockResolvedValue({ ...ctx, role: 'owner' });
});

describe('Acquisti storici per data civile', () => {
  it('separa documento e consegna, senza usare l’importazione o la scadenza per colmare dati mancanti', async () => {
    archive([
      doc('primo'), doc('ultimo', { delivery_date: month.to, subtotal_amount: 0.2 }),
      doc('prima', { delivery_date: '2026-09-30' }), doc('dopo', { delivery_date: '2026-11-01' }),
      doc('senza', { delivery_date: null, document_date: month.from, subtotal_amount: 10 }),
      doc('fattura', { document_type: 'invoice', document_date: month.to, due_date: '2026-12-03', subtotal_amount: 0.3 }),
      doc('altra', { document_type: 'invoice', document_date: '2026-09-30', due_date: month.to }),
      doc('nota', { document_type: 'credit_note', document_date: month.from }),
    ]);
    const input = { ...month, basis: 'both' as const };
    expect(await getPurchaseHistory(input)).toEqual({
      delivery: { count: 2, cents: 30, missing: 0, undated: 1 },
      invoice: { count: 1, cents: 30, missing: 0 },
    });
    const text = JSON.stringify(await purchaseHistory.answer(input, ctx));
    expect(text).toContain('senza data di consegna');
    expect(text).toContain('due volte');
    expect(text).not.toContain('0,60');
    expect(text).not.toContain('Differenza');
  });

  it('distingue fornitori, organizzazioni, correzioni fuori intervallo e documenti distinti', async () => {
    archive([
      doc('a'), doc('b', { supplier_id: 'other' }), doc('c', { organization_id: 'b' }),
      doc('d', { twin_document_id: 'a', twin_relation: 'correction', organization_id: 'b' }),
      doc('e', { twin_document_id: 'a', twin_relation: 'distinct' }),
      doc('f'), doc('g', { twin_document_id: 'f', twin_relation: 'correction', delivery_date: '2026-11-02' }),
    ]);
    expect(await getPurchaseHistory({ ...month, supplierId })).toMatchObject({ delivery: { count: 2, cents: 20 } });
    expect(await getPurchaseHistory(month)).toMatchObject({ delivery: { count: 3, cents: 30 } });
  });

  it('conserva l’XML se la correzione è manuale e accetta una rettifica XML', async () => {
    const invoice = { document_type: 'invoice', document_date: month.from };
    archive([
      doc('a', { ...invoice, einvoice: 'xml' }),
      doc('b', { ...invoice, twin_document_id: 'a', twin_relation: 'correction', subtotal_amount: 120 }),
      doc('c', { ...invoice, einvoice: 'xml' }),
      doc('d', { ...invoice, einvoice: 'xml', twin_document_id: 'c', twin_relation: 'correction', subtotal_amount: 101 }),
    ]);
    expect(await getPurchaseHistory({ ...month, basis: 'invoice' })).toEqual({ invoice: { count: 2, missing: 0, cents: 10110 } });
  });

  it('non conta due volte lo stesso documento quando due rettifiche restano in conflitto', async () => {
    const correction = { twin_document_id: 'a', twin_relation: 'correction' };
    archive([doc('a'), doc('b', correction), doc('c', correction)]);
    await expect(getPurchaseHistory(month)).rejects.toMatchObject({ code: 'BUSINESS_RULE_ERROR' });
  });

  it('confronta gli imponibili dello stesso fornitore senza sommarli', async () => {
    archive([
      doc('a', { subtotal_amount: 10.1 }), doc('b', { subtotal_amount: 1.99 }),
      doc('c', { document_type: 'invoice', document_date: month.to, subtotal_amount: 12.59 }),
    ]);
    const reply = await purchaseHistory.answer({ ...month, supplierId, basis: 'both' }, ctx);
    const text = JSON.stringify(reply);
    expect(text).toContain('2 DDT per data di consegna · imponibile 12,09 €');
    expect(text).toContain('1 fattura per data del documento · imponibile 12,59 €');
    expect(text).toContain('Differenza fra consegne e fatture · -0,50 €');
    expect(text).not.toContain('24,68');
  });

  it('mantiene distinti imponibile sconosciuto, imponibile zero e assenza di documenti', async () => {
    archive([doc('zero', { subtotal_amount: 0 }), doc('senza', { subtotal_amount: null })]);
    expect(await getPurchaseHistory(month)).toMatchObject({ delivery: { count: 2, missing: 1, cents: 0 } });
    expect(JSON.stringify(await purchaseHistory.answer(month, ctx))).toContain('parziale');
    archive([doc('solo', { subtotal_amount: null })]);
    expect(JSON.stringify(await purchaseHistory.answer(month, ctx))).toContain('imponibile non disponibile');
    archive([]);
    expect(JSON.stringify(await purchaseHistory.answer(month, ctx))).toContain('nessun documento');
  });

  it('legge tutte le pagine e rifiuta l’intera lettura se ne manca una', async () => {
    const rows = Array.from({ length: 1001 }, (_, i) => doc(String(i)));
    const ranges = archive(rows);
    expect(await getPurchaseHistory(month)).toMatchObject({ delivery: { count: 1001, cents: 10010 } });
    expect(ranges).toContain(1000);
    archive(rows, true);
    await expect(getPurchaseHistory(month)).rejects.toMatchObject({ code: 'DATABASE_ERROR' });
  });

  it('rifiuta intervalli impossibili, invertiti o oltre 366 giorni, campi liberi e fornitori estranei', async () => {
    for (const extra of [{ from: '2026-09-31' }, { from: '2026-11-01' }, { from: '2025-01-01' },
      { organizationId: 'b' }, { basis: 'import' }, { supplierId: 'estraneo' }]) {
      expect(purchasePeriod.safeParse({ ...month, ...extra }).success).toBe(false);
    }
    await expect(purchaseHistory.answer({ ...month, to: '2027-01-01' }, ctx)).rejects.toMatchObject({ code: 'BUSINESS_RULE_ERROR' });
    await expect(purchaseHistory.answer({ ...month, supplierId: '16111111-2222-4333-8444-123456789123' }, ctx)).rejects.toMatchObject({ code: 'BUSINESS_RULE_ERROR' });
    expect(db.client).not.toHaveBeenCalled();
  });

  it.each(['baker','viewer'])('nega l’accesso anche se il profilo %s chiama direttamente il servizio', async role => {
    db.session.mockResolvedValue({ ...ctx, role });
    await expect(getPurchaseHistory(month)).rejects.toMatchObject({ code: 'FORBIDDEN_ERROR' });
    expect(db.client).not.toHaveBeenCalled();
  });
});
