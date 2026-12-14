import { describe, expect, it, vi } from 'vitest';
import type { ActionContext } from '../contract';
import { archiveSource } from '../handlers/documents';
import { CTX } from './fixtures';
import { practiceDdt, PRACTICE_ROWS } from './ddt-practice.fixture';

vi.mock('server-only', () => ({}));

const supplierSaid = 'Molino Luna Blu';
const text = practiceDdt({ number: 'MLB-6126', supplier: supplierSaid, rows: [PRACTICE_ROWS[0]], footer: false });
const file = vi.fn(async () => { throw new Error('Il file serve soltanto dopo la conferma'); });
const ctx: ActionContext = { ...CTX, now: new Date(CTX.today + 'T08:00:00Z'), userId: 'u', organizationId: 'o',
  source: { eventId: 'e', text, issues: [], sha256: null, file }, requestKey: '00000000-0000-4000-8000-000000000000' };
const payload = archiveSource.schema.parse({
  mode: 'archive', documentType: 'delivery_note', supplierId: null, supplierSaid,
  number: 'MLB-6126', date: '2026-12-05', orderId: null,
  lines: [{ description: 'Farina 00', unit: 'kg', quantity: 40, ingredientProductId: null }],
});

describe('Archivia DDT · fornitore assente', () => {
  it('propone di conservare la pratica senza fornitore e consente di indicarne uno esistente', async () => {
    const result = await archiveSource.preview(payload, ctx);
    expect(result).toMatchObject({ kind: 'ask', field: 'supplier', question: expect.stringContaining('pratica senza fornitore'),
      options: [{ label: 'Conserva DDT', value: 'practice:hold' }] });
    expect(file).not.toHaveBeenCalled();
  });

  it.each([{ mode: 'compare' }, { documentType: 'invoice' }, { lines: [] }] as const)(
    'non offre la pratica nel caso %o', async override => {
      const result = await archiveSource.preview(archiveSource.schema.parse({ ...payload, ...override }), ctx);
      expect(result).toMatchObject({ kind: 'ask', field: 'supplier' });
      expect(result).not.toHaveProperty('options');
    });
});
