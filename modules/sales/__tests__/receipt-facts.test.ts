import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getReceiptFacts } from '../receipt-facts';
import { getProductsByRecipeIds, getSalesDaily } from '../analytics';
import { readTickets, readTicketLines } from '../receipt-repository';
import type { SalesDay } from '../coverage';

vi.mock('@/modules/identity/service', () => ({ requireSession: async () => ({ organizationId: 'sede' }) }));
vi.mock('../analytics', () => ({ getSalesDaily: vi.fn(), getProductsByRecipeIds: vi.fn() }));
vi.mock('../receipt-repository', () => ({ readTickets: vi.fn(), readTicketLines: vi.fn() }));

const day = '2026-10-25';
const id = '11111111-aaaa-4444-8111-111111111111';
const soldAt = '2026-10-25T01:10:00Z';
const summary = { day, coverage: 'complete', receipts: 2, reversedReceipts: 1, grossAmount: 10, reversedAmount: 3,
  unitsLinked: 2, unitsUnlinked: 0, amountMissing: 0, netAmount: 7 } as SalesDay;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSalesDaily).mockResolvedValue([summary]);
  vi.mocked(readTickets).mockResolvedValue([{ id: 's', sold_at: soldAt, notes: 'pagamento=carta | riferimento riservato', total_amount: 7 }]);
  vi.mocked(getProductsByRecipeIds).mockResolvedValue([{ productName: 'Sintetico', linked: true, recipeId: id, quantity: 2, receipts: 1, unit: 'pz' }]);
  vi.mocked(readTicketLines).mockResolvedValue([{ id: 'l', sale_id: 's', recipe_id: id, quantity: 2, analytics_unit: 'pz',
    line_amount: 7, unit_price: 3.5, sales: { sold_at: soldAt, total_amount: 7 } }]);
});

describe('Verifica del dettaglio di vendita', () => {
  it('limita la lettura alla sede e al giorno italiano di 25 ore. Scarta le note dopo la classificazione', async () => {
    const data = await getReceiptFacts(day, day, 'payments');
    expect(readTickets).toHaveBeenCalledWith({ orgId: 'sede', start: '2026-10-24T22:00:00.000Z', end: '2026-10-25T23:00:00.000Z' }, true);
    expect(data.tickets).toEqual([{ id: 's', soldAt, method: 'carta', lines: [], totalAmount: 7 }]);
    expect(readTicketLines).not.toHaveBeenCalled();
  });

  it('non richiede le note per l’analisi per ora e rifiuta letture troncate', async () => {
    vi.mocked(readTickets).mockResolvedValue([]);
    await expect(getReceiptFacts(day, day, 'hours')).rejects.toThrow('non coincide');
    expect(readTickets).toHaveBeenCalledWith(expect.anything(), false);
  });

  it('usa la quadratura mensile senza estendere il periodo e verifica quantità e unità', async () => {
    const result = await getReceiptFacts(day, day, 'debut', [id]);
    expect(result.monthlyGross).toEqual({ '2026-10': 700 });
    expect(result.tickets[0].lines[0]).toMatchObject({ lineAmount: 7, quantity: 2, unit: 'pz' });
    vi.mocked(getProductsByRecipeIds).mockResolvedValue([]);
    await expect(getReceiptFacts(day, day, 'products', [id])).rejects.toThrow('non coincide');
    expect(readTickets).not.toHaveBeenCalled();
  });

  it('non legge dati se i filtri sono incompatibili o il periodo è troppo lungo', async () => {
    await expect(getReceiptFacts(day, day, 'together', [id, id])).rejects.toThrow();
    await expect(getReceiptFacts('2024-01-01', day, 'payments')).rejects.toThrow();
    expect(getSalesDaily).not.toHaveBeenCalled();
  });
});
