// R4 (092): le forme che arrivano alle RPC di chiusura del banco e di uscita dal magazzino.
import { describe, it, expect } from 'vitest';
import { closeCounterSchema, stockExitSchema } from '../schemas';

const KEY = '11111111-1111-4111-8111-111111111111';
const RECIPE = '22222222-2222-4222-8222-222222222222';
const LOT = '33333333-3333-4333-8333-333333333333';

describe('closeCounterSchema (092): contati, scartati, saldo visto', () => {
  const line = (over: Record<string, unknown> = {}) => ({ key: KEY, recipeId: RECIPE, counted: 7, waste: 2, expectedBalance: 92, ...over });

  it('accetta contati 7 e scartati 2 (5 conservati), anche scritti con la virgola', () => {
    expect(closeCounterSchema.parse({ lines: [line()] }).lines[0]).toMatchObject({ counted: 7, waste: 2, expectedBalance: 92 });
    expect(closeCounterSchema.parse({ lines: [line({ counted: '7,5', waste: '0' })] }).lines[0]).toMatchObject({ counted: 7.5, waste: 0 });
  });

  it('rilevazione senza scarto: contati 7, scartati 0', () => {
    expect(closeCounterSchema.safeParse({ lines: [line({ waste: 0 })] }).success).toBe(true);
  });

  it('non si scarta più di quanto si è contato', () => {
    const r = closeCounterSchema.safeParse({ lines: [line({ counted: 2, waste: 3 })] });
    expect(r.success).toBe(false);
    expect(r.error!.issues[0].message).toBe('Non puoi scartare più pezzi di quelli contati');
    expect(r.error!.issues[0].path).toEqual(['lines', 0, 'waste']);
  });

  it('numeri negativi, testo e saldo mancante sono rifiutati: nessun valore «aggiustato»', () => {
    expect(closeCounterSchema.safeParse({ lines: [line({ counted: -1, waste: -1 })] }).success).toBe(false);
    expect(closeCounterSchema.safeParse({ lines: [line({ counted: 'sette' })] }).success).toBe(false);
    expect(closeCounterSchema.safeParse({ lines: [line({ expectedBalance: undefined })] }).success).toBe(false);
    expect(closeCounterSchema.safeParse({ lines: [line({ expectedBalance: Number.NaN })] }).success).toBe(false);
  });

  it('il saldo visto può essere negativo (banco venduto oltre il registrato)', () => {
    expect(closeCounterSchema.safeParse({ lines: [line({ counted: 0, waste: 0, expectedBalance: -3 })] }).success).toBe(true);
  });

  it('almeno una riga, al massimo 200', () => {
    expect(closeCounterSchema.safeParse({ lines: [] }).success).toBe(false);
    expect(closeCounterSchema.safeParse({ lines: Array.from({ length: 201 }, () => line()) }).success).toBe(false);
  });
});

describe('stockExitSchema (092): scarto e reso con lotto e chiave', () => {
  const base = { ingredientProductId: RECIPE, kind: 'waste', quantity: '2,5', unit: 'kg' };

  it('scarto senza lotto: campi vuoti del form diventano assenti, non stringhe vuote', () => {
    const r = stockExitSchema.parse({ ...base, batchId: '', requestKey: '', notes: '' });
    expect(r).toMatchObject({ kind: 'waste', quantity: 2.5, unit: 'kg' });
    expect(r.batchId).toBeUndefined();
    expect(r.requestKey).toBeUndefined();
  });

  it('reso al fornitore con lotto e chiave', () => {
    const r = stockExitSchema.parse({ ...base, kind: 'return_to_supplier', batchId: LOT, requestKey: KEY });
    expect(r).toMatchObject({ kind: 'return_to_supplier', batchId: LOT, requestKey: KEY });
  });

  it('solo scarto e reso: un carico o una rettifica non passano da qui', () => {
    expect(stockExitSchema.safeParse({ ...base, kind: 'purchase' }).success).toBe(false);
    expect(stockExitSchema.safeParse({ ...base, kind: 'manual_adjustment' }).success).toBe(false);
  });

  it('quantità positiva; lotto e chiave devono essere identificativi validi', () => {
    expect(stockExitSchema.safeParse({ ...base, quantity: 0 }).success).toBe(false);
    expect(stockExitSchema.safeParse({ ...base, quantity: '-2' }).success).toBe(false);
    expect(stockExitSchema.safeParse({ ...base, batchId: 'BUR-A' }).success).toBe(false);
    expect(stockExitSchema.safeParse({ ...base, requestKey: 'abc' }).success).toBe(false);
  });
});
