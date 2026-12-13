import { beforeEach, describe, expect, it, vi } from 'vitest';
import { previewManualRepeat, previewOrderRepeat, previewRepeat, type DeliveryNoteCommand } from '../document-receiving';
import { receiptRepeatPreview } from '../repository';

vi.mock('../repository', () => ({ receiptRepeatPreview: vi.fn() }));
vi.mock('@/modules/identity/service', () => ({ requireOrgId: vi.fn() }));

const warning = { message: 'Possibile doppione.', review: 'ae'.repeat(16) };
const day = '2026-12-13';
const ddt: DeliveryNoteCommand = {
  mode: 'receive', supplierId: 'fornitore', number: '121', date: day, orderId: 'ordine', receiptId: 'ricevimento',
  incomplete: false,
  lines: [{
    key: 'riga', description: 'Burro', code: null, link: 'existing', productId: 'burro', newName: null, newUnit: null,
    linkKey: null, lineId: 'riga', orderLineId: null, seenPosted: 2, quantity: 5000, unit: 'g', expected: null,
    docQuantity: 5000, docUnit: 'g', basis: 'as_document', openReason: null,
  }],
};

describe('Verifica di un carico già registrato', () => {
  beforeEach(() => {
    vi.mocked(receiptRepeatPreview).mockReset().mockResolvedValue(warning);
  });

  it('confronta il DDT collegato a un ordine solo per i 3000 g nuovi dopo 2 kg già ricevuti', async () => {
    expect(await previewRepeat(ddt, new Map([['riga', 3000]]))).toEqual(warning);
    expect(receiptRepeatPreview).toHaveBeenCalledWith('fornitore', day, 'ricevimento', '121',
      [{ source: 'document', order_id: 'ordine', product_id: 'burro', quantity: 3000, unit: 'g' }]);
  });

  it('esclude le bozze e le righe già caricate', async () => {
    expect(await previewRepeat({ ...ddt, draft: true })).toBeNull();
    expect(await previewRepeat(ddt, new Map([['riga', 0]]))).toBeNull();
    expect(receiptRepeatPreview).not.toHaveBeenCalled();
  });

  it('mantiene il riferimento all’ordine anche prima di aprire il ricevimento', async () => {
    expect(await previewOrderRepeat('fornitore', day, 'ordine', null,
      [{ ingredientProductId: 'burro', unit: 'kg', quantity: 3 }])).toEqual(warning);
    expect(receiptRepeatPreview).toHaveBeenCalledWith('fornitore', day, null, null,
      [{ order_id: 'ordine', product_id: 'burro', quantity: 3, unit: 'kg' }]);
  });

  it('verifica anche un arrivo manuale senza fornitore', async () => {
    expect(await previewManualRepeat(null, day, 'burro', 'kg', 3)).toEqual(warning);
    expect(receiptRepeatPreview).toHaveBeenCalledWith(null, day, null, null,
      [{ product_id: 'burro', quantity: 3, unit: 'kg' }]);
  });
});
