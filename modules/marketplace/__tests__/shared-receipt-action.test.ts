import { beforeEach, describe, expect, it, vi } from 'vitest';

const { prepareSharedReceipt, sharedReceiptOrder, createReceipt } = vi.hoisted(() => ({
  prepareSharedReceipt: vi.fn(), sharedReceiptOrder: vi.fn(), createReceipt: vi.fn(),
}));
vi.mock('../service', () => ({}));
vi.mock('../receiving', () => ({ prepareSharedReceipt, sharedReceiptOrder }));
vi.mock('@/modules/goods-receipts/service', () => ({ createReceipt }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw new Error('redirect ' + url); } }));

import { prepareSharedReceiptAction } from '../actions';

function submit(intent: string, choice?: string) {
  const fd = new FormData();
  fd.set('intent', intent);
  fd.set('orderId', 'shared');
  fd.set('product:line', 'ingredient');
  if (intent === 'choose') {
    fd.set('version:receipt1', 'v1');
    fd.set('version:receipt2', 'v2');
  }
  if (choice) fd.set('choice', choice);
  return prepareSharedReceiptAction({ status: 'idle' }, fd);
}

describe('Ricevimento dalla scheda dell’ordine condiviso', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    prepareSharedReceipt.mockResolvedValue('po');
    createReceipt.mockResolvedValue('draft');
  });

  it('ricalcola i carichi dopo una scelta manuale senza aprire il ricevimento', async () => {
    sharedReceiptOrder.mockResolvedValue({ id: 'shared' });
    expect(await submit('review')).toMatchObject({ status: 'review', links: { line: 'ingredient' } });
    expect(sharedReceiptOrder).toHaveBeenCalledWith('shared', { line: 'ingredient' });
    expect(prepareSharedReceipt).not.toHaveBeenCalled();
    expect(createReceipt).not.toHaveBeenCalled();
  });

  it('senza scelta esplicita non apre un secondo ricevimento', async () => {
    expect(await submit('choose')).toMatchObject({ status: 'error' });
    expect(prepareSharedReceipt).not.toHaveBeenCalled();
    expect(createReceipt).not.toHaveBeenCalled();
  });

  it('collega solo il carico scelto senza aprire una nuova bozza', async () => {
    expect(await submit('choose', 'receipt2')).toEqual({ status: 'linked', receiptId: 'receipt2' });
    expect(prepareSharedReceipt).toHaveBeenCalledWith('shared', { line: 'ingredient' }, {
      linkReceiptId: 'receipt2', versions: { receipt1: 'v1', receipt2: 'v2' },
    });
    expect(createReceipt).not.toHaveBeenCalled();
  });

  it('l’acquisto distinto conferma le versioni viste e apre solo la bozza canonica', async () => {
    await expect(submit('choose', 'distinct')).rejects.toThrow('redirect /receipts/draft');
    expect(prepareSharedReceipt).toHaveBeenCalledWith('shared', { line: 'ingredient' }, {
      distinctReceiptIds: ['receipt1', 'receipt2'], versions: { receipt1: 'v1', receipt2: 'v2' },
    });
    expect(createReceipt).toHaveBeenCalledWith({ mode: 'bakery', purchaseOrderId: 'po' });
  });

  it('non prosegue se una verifica fallisce', async () => {
    prepareSharedReceipt.mockRejectedValue(new Error('Carico cambiato'));
    expect(await submit('open')).toMatchObject({ status: 'error' });
    expect(createReceipt).not.toHaveBeenCalled();
  });
});
