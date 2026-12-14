import { describe, expect, it } from 'vitest';
import { stockAdjustPreview } from '@/lib/stock-adjust';

// Il pannello lavora nell'unità di magazzino, dove saldo e movimenti hanno 4 decimali (NUMERIC(10,4)):
// arrotonda come il database (record_inventory_count, record_inventory_movement), non al millesimo.

describe('rettifica stock · conteggio', () => {
  it('il totale contato sostituisce il saldo e non accetta prefissi numerici ambigui', () => {
    const input = { mode: 'absolute' as const, sign: 1 as const, current: 8 };
    expect(stockAdjustPreview({ ...input, value: '6' })).toMatchObject({ newStock: 6, delta: -2 });
    for (const value of ['6 kg', '6,5.1', '-1', 'Infinity', '1e2']) {
      expect(stockAdjustPreview({ ...input, value }).valid).toBe(false);
    }
  });

  it('un saldo di 0,0004 kg contato a 0 si azzera: il server lo registra, il pannello non lo blocca', () => {
    expect(stockAdjustPreview({ mode: 'absolute', value: '0', sign: 1, current: 0.0004 }))
      .toEqual({ valid: true, delta: -0.0004, newStock: 0, willChange: true });
  });

  it('il conteggio va a 4 decimali come sul server: 0,00004 si registra 0', () => {
    expect(stockAdjustPreview({ mode: 'absolute', value: '0,00004', sign: 1, current: 0.0001 }))
      .toEqual({ valid: true, delta: -0.0001, newStock: 0, willChange: true });
  });

  it('uguale al saldo a meno del rumore dei float: nessun movimento', () => {
    expect(stockAdjustPreview({ mode: 'absolute', value: '0,3', sign: 1, current: 0.1 + 0.2 }))
      .toMatchObject({ valid: true, delta: 0, willChange: false });
  });
});

describe('rettifica stock · aggiungi o togli', () => {
  it('togli 0,0004 kg: si registra −0,0004, non «0»', () => {
    expect(stockAdjustPreview({ mode: 'delta', value: '0,0004', sign: -1, current: 0.001 }))
      .toEqual({ valid: true, delta: -0.0004, newStock: 0.0006, willChange: true });
  });

  it('aggiungi 0,0006 kg: si registra 0,0006, non 0,001', () => {
    expect(stockAdjustPreview({ mode: 'delta', value: '0,0006', sign: 1, current: 0 }))
      .toEqual({ valid: true, delta: 0.0006, newStock: 0.0006, willChange: true });
  });

  it('sotto il decimillesimo non c\'è niente da registrare (il server rifiuterebbe una quantità nulla)', () => {
    expect(stockAdjustPreview({ mode: 'delta', value: '0,00004', sign: 1, current: 1 }))
      .toMatchObject({ valid: false, willChange: false });
  });

  it('il nuovo saldo resta esatto: 1,0004 + 1 = 2,0004, così il conteggio dopo manda il saldo vero', () => {
    expect(stockAdjustPreview({ mode: 'delta', value: '1', sign: 1, current: 1.0004 }).newStock).toBe(2.0004);
  });

  it('valori normali come prima: togli 2,5 kg da 12', () => {
    expect(stockAdjustPreview({ mode: 'delta', value: '2,5', sign: -1, current: 12 }))
      .toEqual({ valid: true, delta: -2.5, newStock: 9.5, willChange: true });
  });
});
