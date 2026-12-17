import { describe, expect, it, vi } from 'vitest';
import { applyWrite, previewWrite } from '../registry';
import { interpret } from '../interpret';
import { CATALOG, TODAY } from './fixtures';
import { ddtPriceProposalSchema } from '@/modules/documents/schemas';
import { applyDdtPrices, getDdtPriceProposal } from '@/modules/documents/ddt-prices';
import type { ActionContext } from '../contract';

vi.mock('server-only', () => ({}));
vi.mock('@/modules/documents/ddt-prices', () => ({ getDdtPriceProposal: vi.fn(), applyDdtPrices: vi.fn() }));
vi.mock('@/modules/documents/service', () => {
  const ddt = {
    id: '14800000-0000-4000-8000-000000000001', documentType: 'delivery_note', documentStatus: 'archived',
    supplierName: 'Fornitore test', documentNumber: '00-12/26', documentDate: '2026-01-03',
  };
  return { listDocuments: async () => [ddt], getDocument: async () => ddt };
});

const action = 'documents.apply_ddt_prices';
const payload = { number: '00-12/26', supplierId: null, documentId: null };
const ctx: ActionContext = { catalog: CATALOG, today: TODAY, now: new Date(), userId: 'u', organizationId: 'o', source: null,
  requestKey: '14800000-0000-4000-8000-000000000002', channel: 'telegram' };
const run = (text: string) => interpret(text, { today: TODAY, catalog: CATALOG });

describe('Prezzi provvisori da DDT', () => {
  it('mantiene zeri e separatori del numero originale', () => {
    expect(run('Usa i prezzi del DDT 00-12/26')).toMatchObject([{ type: 'write', draft: { actionId: action, payload } }]);
    expect(run('Applica i prezzi provvisori dal DDT 123 per le ricette')).toMatchObject([{ type: 'write', draft: { actionId: action, payload: { number: '123' } } }]);
  });
  it.each(['Non usare i prezzi del DDT 123', 'Usa i prezzi del DDT 123?', '«Usa i prezzi del DDT 123»', 'Usa i prezzi del DDT 123 a 5 euro'])(
    'nessuna proposta da «%s»', text => expect(run(text).some(o => o.type === 'write' && o.draft.actionId === action)).toBe(false),
  );
  it('rifiuta il viewer e i prezzi passati dal chiamante', async () => {
    await expect(previewWrite(action, payload, 'viewer', ctx)).rejects.toMatchObject({ reason: 'role' });
    await expect(previewWrite(action, { ...payload, price: 42 }, 'owner', ctx)).rejects.toMatchObject({ reason: 'schema' });
  });
  it('sul DDT storico chiede di controllare la confezione senza offrire la conferma', async () => {
    const row = { lineId: ctx.requestKey, name: 'Buste', position: 1, unit: 'pz', price: null, before: null, status: 'check', checkPack: true };
    const proposal = ddtPriceProposalSchema.parse({ fingerprint: 'b'.repeat(64), rows: [row] });
    vi.mocked(getDdtPriceProposal).mockResolvedValue({ ...proposal, toApply: [] });
    const { result } = await previewWrite(action, payload, 'owner', ctx);
    expect(result).toMatchObject({ kind: 'done', message: expect.stringMatching(/Buste.*formato.*pezzi per confezione/) });
    expect(applyDdtPrices).not.toHaveBeenCalled();
  });
  it('mostra il netto del DDT chiuso e invia solo documento, impronta e chiave', async () => {
    const row = { lineId: ctx.requestKey, name: 'Farina', position: 1, unit: 'g', price: 0.00045, before: null, status: 'apply' };
    const proposal = ddtPriceProposalSchema.parse({ fingerprint: 'a'.repeat(64), rows: [row] });
    vi.mocked(getDdtPriceProposal).mockResolvedValue({ ...proposal, toApply: proposal.rows.filter(r => r.status === 'apply') });
    const { result } = await previewWrite(action, payload, 'baker', ctx);
    expect(result.kind).toBe('ready');
    if (result.kind !== 'ready') return;
    expect(result.lines.join(' ')).toMatch(/provvisori.*Farina.*0,00045.*giacenze/i);
    expect(applyDdtPrices).not.toHaveBeenCalled();
    vi.mocked(applyDdtPrices).mockResolvedValue({ applied: 1, replayed: false });
    const receipt = await applyWrite(action, result.resolved, 'baker', ctx);
    expect(applyDdtPrices).toHaveBeenCalledWith('14800000-0000-4000-8000-000000000001', proposal.fingerprint, ctx.requestKey);
    expect(receipt.lines.join(' ')).toContain('Nessun movimento');
  });
});
