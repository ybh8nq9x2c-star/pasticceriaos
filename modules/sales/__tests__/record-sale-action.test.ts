// B3 (pre-V7): vendita manuale senza data → «adesso», mai l'errore Zod grezzo.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const recordManualSale = vi.fn();
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('../counter-service', () => ({ recordManualSale: (...args: unknown[]) => recordManualSale(...args) }));

import { recordSaleAction } from '../actions';

function form(fields: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

describe('recordSaleAction — data della vendita', () => {
  beforeEach(() => {
    recordManualSale.mockReset();
    recordManualSale.mockResolvedValue({ kind: 'recorded', summary: { saleId: 's1', linesDeducted: 1, linesTotal: 1, linesNeedingAttention: 0, movementsCreated: 1 } });
  });

  it('data vuota: non la passa al service (che usa «adesso»)', async () => {
    const res = await recordSaleAction({ status: 'idle' }, form({ soldAt: '', lines: '[]' }));
    expect(res.status).toBe('success');
    expect(recordManualSale.mock.calls[0][0].soldAt).toBeUndefined();
  });

  it('data compilata: passa invariata', async () => {
    await recordSaleAction({ status: 'idle' }, form({ soldAt: '2026-11-27T08:30', lines: '[]' }));
    expect(recordManualSale.mock.calls[0][0].soldAt).toBe('2026-11-27T08:30');
  });

  it('inoltra l’impronta solo quando la persona sceglie Vendi comunque', async () => {
    recordManualSale.mockResolvedValueOnce({
      kind: 'confirm', fingerprint: 'prima', changed: false,
      check: { lines: [], unlinked: [], pickupsKnown: false, stockKnown: true },
    });
    const first = await recordSaleAction({ status: 'idle' }, form({ lines: '[]' }));
    expect(first).toMatchObject({ status: 'confirm', fingerprint: 'prima' });
    expect(recordManualSale.mock.calls[0][1]).toBeUndefined();
    await recordSaleAction(first, form({ confirmed: 'prima', lines: '[]' }));
    expect(recordManualSale.mock.calls[1][1]).toBe('prima');
  });
});
