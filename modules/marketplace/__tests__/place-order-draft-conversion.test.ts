import { describe, it, expect, vi, beforeEach } from 'vitest';

// D12 (086): la conversione bozza → ordine condiviso annulla la bozza d'origine
// e NON ignora più l'errore dell'annullo: lo registra e lo porta al dettaglio.

const placeOrder = vi.fn();
const cancelOrder = vi.fn();
const redirect = vi.fn((url: string) => { throw new Error(`REDIRECT:${url}`); });

vi.mock('../service', () => ({ placeOrder: (...a: unknown[]) => placeOrder(...a) }));
vi.mock('@/modules/ordering/service', () => ({ cancelOrder: (...a: unknown[]) => cancelOrder(...a) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: (url: string) => redirect(url) }));

import { placeOrderAction } from '../actions';

const ORDER = '11111111-1111-4111-8111-111111111111';
const CONN = '22222222-2222-4222-8222-222222222222';
const DRAFT = '33333333-3333-4333-8333-333333333333';

function form(extra: Record<string, string> = {}): FormData {
  const fd = new FormData();
  fd.set('connectionId', CONN);
  fd.set('idempotencyKey', 'k-1');
  fd.set('lines', JSON.stringify([{ catalogItemId: 'c', quantity: 1 }]));
  for (const [k, v] of Object.entries(extra)) fd.set(k, v);
  return fd;
}

async function run(fd: FormData): Promise<string> {
  try {
    await placeOrderAction({ status: 'idle' }, fd);
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error('atteso un redirect');
}

describe('placeOrderAction · conversione di una bozza (D12)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    placeOrder.mockResolvedValue(ORDER);
  });

  it('annulla la bozza d\'origine con una nota tracciabile e non avvisa di nulla', async () => {
    cancelOrder.mockResolvedValue(undefined);
    const url = await run(form({ fromDraftId: DRAFT }));
    expect(cancelOrder).toHaveBeenCalledWith(DRAFT, `Convertita in ordine condiviso ${ORDER.slice(0, 8)}.`);
    expect(url).toBe(`REDIRECT:/marketplace/orders/${ORDER}?inviato=${CONN}`);
  });

  it('se l\'annullo fallisce: l\'ordine resta, l\'errore si registra e il dettaglio lo dichiara', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    cancelOrder.mockRejectedValue(new Error('La bozza è già stata inviata.'));
    const url = await run(form({ fromDraftId: DRAFT }));
    expect(url).toBe(`REDIRECT:/marketplace/orders/${ORDER}?inviato=${CONN}&bozza=${DRAFT}`);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][1]).toMatchObject({ draftId: DRAFT, orderId: ORDER });
    log.mockRestore();
  });

  it('senza bozza d\'origine non tenta alcun annullo', async () => {
    const url = await run(form());
    expect(cancelOrder).not.toHaveBeenCalled();
    expect(url).toBe(`REDIRECT:/marketplace/orders/${ORDER}?inviato=${CONN}`);
  });

  it('se il place fallisce la bozza non viene toccata', async () => {
    placeOrder.mockRejectedValue(new Error('Catalogo cambiato.'));
    const res = await placeOrderAction({ status: 'idle' }, form({ fromDraftId: DRAFT }));
    expect(res.status).toBe('error');
    expect(cancelOrder).not.toHaveBeenCalled();
  });
});
