// =============================================================================
// modules/portal/schemas.ts — Zod al confine del portale fornitore (P6, Chiusura P0).
// Prima l'action faceva coercizioni a mano (`parseFloat` sull'importo, regex sulla
// data) senza regole di dominio: un importo «NaN», «1e9» o negativo, o una data
// del 1900 entravano nel documento. Il token HMAC autentica, il file ha la sua
// validazione (lib/upload-validation); questo schema valida i METADATI.
// =============================================================================
import { z } from 'zod';

const MAX_TOTAL = 10_000_000; // € — oltre è un errore di battitura, non un DDT

function isRealDate(s: string): boolean {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export const portalUploadSchema = z.object({
  documentType: z.enum(['delivery_note', 'invoice'], { message: 'Tipo documento non valido.' }),
  documentNumber: z
    .string()
    .trim()
    .max(60, 'Numero documento troppo lungo (massimo 60 caratteri).')
    .nullable()
    .transform((v) => (v ? v : null)),
  documentDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Data documento non valida.')
    .refine(isRealDate, 'Data documento non valida.')
    .refine((s) => {
      const t = Date.parse(`${s}T00:00:00Z`);
      const now = Date.now();
      return t >= now - 2 * 365 * 86_400_000 && t <= now + 31 * 86_400_000;
    }, 'La data del documento deve essere degli ultimi due anni (o al più tra un mese).'),
  totalAmount: z
    .union([z.string(), z.number(), z.null()])
    .transform((v) => {
      if (v === null) return null;
      if (typeof v === 'number') return v;
      const t = v.trim();
      if (t === '') return null;
      // formato italiano: «1.234,56» o «1234,56» o «1234.56»
      const norm = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t;
      return /^\d+(\.\d{1,2})?$/.test(norm) ? Number(norm) : Number.NaN;
    })
    .refine((v) => v === null || (Number.isFinite(v) && v >= 0 && v <= MAX_TOTAL), 'Importo non valido: un numero da 0 a 10.000.000 con al più due decimali.'),
});

export type PortalUploadMeta = z.output<typeof portalUploadSchema>;
