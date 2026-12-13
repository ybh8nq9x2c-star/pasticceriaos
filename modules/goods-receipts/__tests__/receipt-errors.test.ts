import { describe, it, expect } from 'vitest';
import { checkRepeatError, ReceiptRepeatError, parseUnitMismatch, unitMismatchText, stripRpcPrefix } from '../receipt-errors';

describe('receipt-errors (U1.4)', () => {
  it('solo P0295 con un codice di conferma valido permette di dichiarare una consegna distinta', () => {
    const warning = { message: 'Possibile doppione.', code: 'P0295', details: 'ae'.repeat(16) };
    expect(() => checkRepeatError(warning)).toThrow(ReceiptRepeatError);
    expect(() => checkRepeatError({ ...warning, details: 'errato' })).not.toThrow();
    expect(() => checkRepeatError({ ...warning, code: 'P0290' })).not.toThrow();
    expect(() => checkRepeatError(null)).not.toThrow();
  });

  it('P0212 contro il prodotto → frase da mestiere con la riga', () => {
    const msg = 'complete_purchase_receipt: unità pz della riga "Farina" incompatibile con il prodotto "Farina 00" (unità kg)';
    const m = parseUnitMismatch(msg);
    expect(m).toEqual({ rawName: 'Farina', lineUnit: 'pz', targetUnit: 'kg', against: 'product' });
    expect(unitMismatchText(m!)).toBe(
      "Farina: il DDT è in pezzi e il magazzino è in kg. Correggi l'unità o scegli il prodotto.",
    );
  });

  it("P0212 contro la riga d'ordine", () => {
    const m = parseUnitMismatch(
      'complete_purchase_receipt: unità g della riga "Burro" incompatibile con la riga d\'ordine (unità pz)',
    );
    expect(m?.against).toBe('order');
    expect(unitMismatchText(m!)).toContain("l'ordine è in pezzi");
  });

  it('messaggio diverso → null; prefisso RPC rimosso', () => {
    expect(parseUnitMismatch('altro errore')).toBeNull();
    expect(stripRpcPrefix('complete_purchase_receipt: qualcosa')).toBe('Qualcosa');
    expect(stripRpcPrefix('Messaggio: normale')).toBe('Messaggio: normale');
  });
});
