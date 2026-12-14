import { describe, expect, it, vi } from 'vitest';
import type { ActionContext } from '../contract';
import { documentSummary, readDocument, supplierQuestionText } from '../reading';
import { openPractice, practice, practiceOpenPayload } from '../handlers/practice';
import { CATALOG, TODAY } from './fixtures';

vi.mock('server-only', () => ({}));
const load = vi.hoisted(() => vi.fn());
vi.mock('@/modules/goods-receipts/practice-state', () => ({ loadPractice: load, practiceClosed: () => false }));

const verdi = { ...CATALOG.suppliers[1], id: '11111111-1111-4111-8111-111111111111', email: 'ordini@mv.example.test', phone: '0612345678' };
const verde = { ...verdi, id: '22222222-2222-4222-8222-222222222222', name: 'Molino Verde', email: 'verde@example.test', phone: '0612345679' };
const both = { ...CATALOG, suppliers: [verdi, verde] };
const single = { ...CATALOG, suppliers: [verdi] };
const receiptId = '33333333-3333-4333-8333-333333333333';
const sheet = (header: string) => [
  header, 'DOCUMENTO DI TRASPORTO', 'DDT n. MV-6106 del 14/12/2026',
  'Descrizione | UM | Quantità', 'Farina 00 | kg | 7',
].join('\n');
const wrong = sheet('Molino Verde\nVia del Mulino 8\nORDINI@MV.EXAMPLE.TEST');
const ctx: ActionContext = {
  today: TODAY, now: new Date(TODAY), catalog: both, userId: 'u', organizationId: 'o', requestKey: receiptId,
  source: { eventId: 'photo', text: wrong, issues: [], sha256: null, file: vi.fn() },
};

describe('DDT · identità del mittente', () => {
  it('un solo refuso con email univoca consente di riconoscere il mittente e conserva il testo originale', () => {
    const r = readDocument(wrong, [], single);
    expect(r).toMatchObject({
      supplierId: verdi.id, supplierNotice: 'corrected', supplierSaid: verde.name,
      supplierRead: { name: verde.name, email: verdi.email }, lines: [{ quantity: 7 }],
    });
    const summary = documentSummary(r, verdi.name).join(' ');
    expect(summary).toContain(verdi.name);
    expect(summary).toContain(verde.name);
    expect(summary).not.toContain('@');
  });

  it.each([
    'Molino Verde\nordini@mv.example.test',
    'Mittente | Destinatario\nMolino Verde | Negozio\nordini@mv.example.test | verde@example.test',
    'Destinatario\tMittente\nNegozio\tMolino Verde\nverde@example.test\tordini@mv.example.test',
    'Mittente: Molino Verde, Via del Mulino 8, ordini@mv.example.test\nCliente: Negozio',
    'Molino Verde\nTel. +39 06 1234 5678',
    'Molino Verde\nverde@example.test\nTel. +39 06 1234 5678',
  ])('nome esatto ma recapito di un’altra ditta, chiede la scelta · %s', header => {
    const text = sheet(header);
    const r = readDocument(text, [], both);
    expect(r).toMatchObject({ supplierId: null, supplierNotice: 'contacts' });
    const summary = documentSummary(r, r.supplierSaid).join(' ');
    expect(summary).toContain('recapiti del mittente');
    expect(summary).not.toContain('di Molino Verde');
    expect(supplierQuestionText(text, r.supplierSaid, both)).toContain('scegli la ditta');
  });

  it('non sposta la mail del destinatario su una colonna mancante del mittente', () => {
    for (const header of [
      'Mittente | Destinatario\nMolino Verde | Negozio\nordini@mv.example.test',
      'Molino Verde\nCliente: Negozio\nordini@mv.example.test',
      'Molino Verde\nDestinatario: Negozio\nordini@mv.example.test',
      'Molino Verde\nVettore: Trasporti\nordini@mv.example.test',
    ]) {
      expect(readDocument(sheet(header), [], single)).toMatchObject({ supplierId: null, supplierRead: { email: null } });
    }
  });

  it('non bastano da soli né un nome simile né una mail in rubrica', () => {
    expect(readDocument(sheet('Molino Verde'), [], single).supplierId).toBeNull();
    expect(readDocument(sheet('Caseificio Rossi\nordini@mv.example.test'), [], single).supplierId).toBeNull();
    expect(readDocument(sheet('Molino Verde\nordini@mv.example.test\nTel. 06 1234 9999'), [], single).supplierId).toBeNull();
    expect(readDocument(sheet('Molino Verdi 2\nordini@mv.example.test'), [], {
      ...single, suppliers: [{ ...verdi, name: 'Molino Verdi 1' }],
    }).supplierId).toBeNull();
    expect(readDocument(sheet('Molino Verde\nordini@mv.example.test\nverde@example.test'), [], single).supplierId).toBeNull();
    expect(readDocument(wrong, [], { ...single, suppliers: [verdi, { ...verdi, id: 'x', name: 'Ditta Rossi' }] }).supplierId).toBeNull();
  });

  it('due nomi quasi uguali richiedono un riscontro univoco anche se il primo coincide', () => {
    expect(readDocument(sheet('Molino Verdi'), [], both)).toMatchObject({ supplierId: null, supplierNotice: 'similar' });
    expect(readDocument(sheet('Molino Verdi\nordini@mv.example.test'), [], both).supplierId).toBe(verdi.id);
    expect(readDocument(sheet('Molino Verde\nverde@example.test'), [], both).supplierId).toBe(verde.id);
    expect(readDocument(sheet('Molino Verdi'), [], single).supplierId).toBe(verdi.id);
  });

  it('una ditta comparsa tra foto e apertura rende necessaria una scelta prima di qualsiasi carico', async () => {
    const r = readDocument(wrong, [], single);
    const payload = practiceOpenPayload({ ...r, lines: r.lines.map(l => ({ ...l, doubt: l.doubt ?? null })) });
    expect(payload.supplierId).toBe(verdi.id);
    const result = await openPractice.preview(payload, ctx);
    expect(result).toMatchObject({
      kind: 'ready', lines: expect.arrayContaining([expect.stringContaining('scegli la ditta')]),
      resolved: { command: { supplierId: null, orderId: null, practice: true }, document: { supplierId: null } },
    });
  });

  it('la pratica ripresa offre le due ditte esistenti, poi la sola conferma del collegamento', async () => {
    load.mockResolvedValue({
      id: receiptId, number: 'MV-6106', date: '2026-12-14', status: 'draft', supplierId: null, documentId: null,
      document: { supplierRead: readDocument(wrong, [], both).supplierRead }, lines: [],
    });
    const result = await practice.preview({ receiptId }, ctx);
    expect(result).toMatchObject({
      kind: 'ask', field: 'practice_supplier', question: expect.stringContaining('recapiti del mittente'),
      options: [{ value: 'fornitore:' + verde.id }, { value: 'fornitore:' + verdi.id }],
    });
    expect(result.kind === 'ask' && result.question).not.toContain('/suppliers/new');
    const chosen = await practice.preview({ receiptId, answer: { kind: 'supplier', supplierId: verdi.id } }, ctx);
    expect(chosen).toMatchObject({ kind: 'ready', confirmLabel: 'Collega', resolved: { kind: 'supplier', supplierId: verdi.id } });
  });
});
