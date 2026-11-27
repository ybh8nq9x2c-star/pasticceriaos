// B3 (pre-V7): vendita manuale senza data → «adesso», mai l'errore Zod grezzo.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ingestSale = vi.fn();
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('../service', () => ({ ingestSale: (...a: unknown[]) => ingestSale(...a) }));

import { recordSaleAction } from '../actions';

function form(fields: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

describe('recordSaleAction — data della vendita', () => {
  beforeEach(() => {
    ingestSale.mockReset();
    ingestSale.mockResolvedValue({ saleId: 's1', linesDeducted: 1, linesTotal: 1, linesNeedingAttention: 0, movementsCreated: 1 });
  });

  it('data vuota: non la passa al service (che usa «adesso»)', async () => {
    const res = await recordSaleAction({ status: 'idle' }, form({ soldAt: '', lines: '[]' }));
    expect(res.status).toBe('success');
    expect(ingestSale.mock.calls[0][1].soldAt).toBeUndefined();
  });

  it('data compilata: passa invariata', async () => {
    await recordSaleAction({ status: 'idle' }, form({ soldAt: '2026-11-27T08:30', lines: '[]' }));
    expect(ingestSale.mock.calls[0][1].soldAt).toBe('2026-11-27T08:30');
  });
});
