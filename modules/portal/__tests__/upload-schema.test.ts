// P6 (Chiusura P0): metadati dell'upload dal portale validati con Zod.
import { describe, expect, it } from 'vitest';
import { portalUploadSchema } from '../schemas';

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
