import { describe, expect, it } from 'vitest';
import { arrivalFields } from '../review';

const previous = { qtyPosted: 6, qtyReceived: 6, lotNumber: 'LOT-A', expiryDate: '2027-10-12' };

describe('Arrivati ora', () => {
  it('dopo un carico riparte da zero, senza riproporre i dati del lotto già entrato', () => {
    expect(arrivalFields(previous)).toEqual({ qty: '0', lot: '', expiry: '' });
  });

  it('mostra solo la nuova consegna, compresi i decimali e il lotto ancora in bozza', () => {
    expect(arrivalFields({ ...previous, qtyReceived: 13, lotNumber: 'LOT-B', expiryDate: null }))
      .toEqual({ qty: '7', lot: 'LOT-B', expiry: '' });
    expect(arrivalFields({ ...previous, qtyReceived: 6.0004 }).qty).toBe('0.0004');
  });

  it('conserva i dati del DDT ancora da registrare', () => {
    expect(arrivalFields({ ...previous, qtyPosted: 0, qtyReceived: 0 }))
      .toEqual({ qty: '0', lot: 'LOT-A', expiry: '2027-10-12' });
  });
});
