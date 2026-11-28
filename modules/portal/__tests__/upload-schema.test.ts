// P6 (Chiusura P0): metadati dell'upload dal portale validati con Zod.
import { describe, expect, it } from 'vitest';
import { parsePortalAmount, portalUploadSchema } from '../schemas';

const today = new Date().toISOString().slice(0, 10);
const ok = { documentType: 'invoice', documentNumber: ' 4471 ', documentDate: today, totalAmount: '1.234,56' };

describe('portalUploadSchema', () => {
  it('accetta un documento plausibile e normalizza numero e importo', () => {
    const r = portalUploadSchema.parse(ok);
    expect(r).toMatchObject({ documentType: 'invoice', documentNumber: '4471', documentDate: today, totalAmount: 1234.56 });
    expect(portalUploadSchema.parse({ ...ok, documentNumber: '', totalAmount: '' })).toMatchObject({ documentNumber: null, totalAmount: null });
  });

  it.each([
    ['NaN', 'NaN'], ['negativo', '-5'], ['notazione esponenziale', '1e9'], ['oltre il massimo', '20000000'],
    ['tre decimali', '1,234'], ['testo', 'mille'],
  ])('rifiuta un importo %s', (_l, v) => {
    expect(portalUploadSchema.safeParse({ ...ok, totalAmount: v }).success).toBe(false);
  });

  it('rifiuta tipo, data inesistente o non plausibile e numero troppo lungo', () => {
    expect(portalUploadSchema.safeParse({ ...ok, documentType: 'credit_note' }).success).toBe(false);
    expect(portalUploadSchema.safeParse({ ...ok, documentDate: '2026-02-30' }).success).toBe(false);
    expect(portalUploadSchema.safeParse({ ...ok, documentDate: '1990-01-01' }).success).toBe(false);
    expect(portalUploadSchema.safeParse({ ...ok, documentNumber: 'x'.repeat(61) }).success).toBe(false);
  });
});

describe('P6 round 2: formato dell\'importo verificato PRIMA della conversione', () => {
  const amount = (v: string | number) => portalUploadSchema.safeParse({ ...ok, totalAmount: v });

  it.each([
    ['1234', 1234], ['1234,5', 1234.5], ['1234,56', 1234.56], ['1.234,56', 1234.56], ['1.234.567', 1234567],
    ['1.234.567,8', 1234567.8], ['1234.56', 1234.56], ['0,99', 0.99], [' 12,30 ', 12.3],
  ])('stringa ammessa %s → %d', (v, n) => {
    const r = amount(v);
    expect(r.success && r.data.totalAmount).toBe(n);
  });

  it.each([
    ['12.3,45'],      // controesempio dello spot-check: prima diventava 123,45
    ['1.23,45'], ['12.34.56,7'], ['1.234'], ['1,234'], ['1,2,3'], ['.5'], ['5,'], ['1 234,56'], ['+5'], ['0x10'], ['1.234,567'],
  ])('stringa rifiutata %s', (v) => {
    expect(amount(v).success).toBe(false);
  });

  it('il valore non cambia mai: «12.3,45» non diventa 123.45', () => {
    expect(parsePortalAmount('12.3,45')).toBeNaN();
  });

  it.each([[12], [12.3], [12.34], [0], [10_000_000]])('numero ammesso %d', (n) => {
    const r = amount(n);
    expect(r.success && r.data.totalAmount).toBe(n);
  });

  it.each([[12.345], [0.1 + 0.2], [1.005], [-1], [Number.NaN], [Number.POSITIVE_INFINITY], [1e21]])('numero rifiutato %d (al più due decimali)', (n) => {
    expect(amount(n).success).toBe(false);
  });
});
